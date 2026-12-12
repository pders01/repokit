import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getRepositoryFile } from "@jpahd/repository-core";
import { runGit } from "@jpahd/repository-core/git";
import { getWorkspaceFilePreview } from "@jpahd/repository-core/workspace";
import { AnnotationService } from "@jpahd/source-annotations";
import { documentContext } from "@jpahd/context-records/sources";
import { buildContextPromptDraftFromRecords } from "@jpahd/context-records/prompt";

// Intentionally accepts no repository or data directory from the environment or CLI.
const temp = await mkdtemp(join(tmpdir(), "repokit-review-"));
try {
  const cwd = join(temp, "repo");
  const privateBase = join(temp, "notes"); // Sibling of repo, never the default store.
  await mkdir(cwd);
  await mkdir(privateBase, { mode: 0o700 });
  const path = "retry.md";
  const original = "# Retry policy\nOnly retry idempotent writes.\nUse backoff.\n";
  const shifted = "<!-- reviewed -->\n" + original;

  // Fixture-only writes. Never pass request parameters to this low-level Git runner.
  async function git(...args) {
    const result = await runGit(cwd, args);
    if (result.exitCode !== 0 || result.timedOut) throw new Error(result.stderr || "Fixture Git command failed");
  }
  async function commit(text, message) {
    await writeFile(join(cwd, path), text);
    await git("add", "--", path);
    await git("-c", "user.name=Repokit example", "-c", "user.email=example@example.invalid", "commit", "-qm", message);
  }
  await git("init", "--template=", "-q", "-b", "main");
  await commit(original, "Document retry policy");

  const reviewed = await getRepositoryFile(cwd, path, "refs/heads/main");
  assert.ok(!reviewed.binary && !reviewed.truncated);
  const approved = [documentContext({
    authority: "canonical", path: reviewed.path, objectId: reviewed.objectId,
    title: "Retry policy", preview: reviewed.content,
  })];

  const service = new AnnotationService(privateBase);
  const note = await service.create(cwd, {
    ref: reviewed.ref, path: reviewed.path, startLine: 2, endLine: 2,
    body: "Retrying a non-idempotent write can repeat side effects.",
  }, { kind: "human", name: "Example reviewer" });

  await commit(shifted, "Add review marker");
  const current = await getRepositoryFile(cwd, path, "refs/heads/main");
  await writeFile(join(cwd, path), shifted.replace("Use backoff.", "Draft: revise backoff."));
  const live = await getWorkspaceFilePreview(cwd, path);
  const pinned = await getRepositoryFile(cwd, path, reviewed.ref);
  assert.notEqual(current.ref, reviewed.ref);
  assert.equal(pinned.content, original);
  assert.equal(current.content, shifted);
  assert.match(live.content, /Draft:/);

  const update = await service.update(cwd, { id: note.id, expectedRevision: note.revision, category: "invariant" });
  await assert.rejects(service.update(cwd, {
    id: note.id, expectedRevision: note.revision, state: "resolved",
  }), /revision conflict/i);
  const { items: [item] } = await service.list(cwd, { ref: current.ref });
  assert.equal(item.annotation.revision, update.revision);
  assert.equal(item.annotation.target.commit, reviewed.ref);
  assert.equal(item.annotation.target.startLine, 2);
  assert.equal(item.placement.status, "moved");
  assert.equal(item.placement.startLine, 3);

  // The host keeps the commit alongside this approved record; the document
  // citation carries the blob and path. The note body was not selected.
  const draft = buildContextPromptDraftFromRecords(approved, { maxTokens: 4096 });
  const [citation] = draft.citations;
  assert.equal(citation.source.objectId, reviewed.objectId);
  assert.notEqual(citation.source.objectId, current.objectId);
  assert.ok(!draft.text.includes(note.body));

  console.log("Pinned read preserved the reviewed bytes; live preview contains the draft.");
  console.log(`Note placement: line ${note.target.startLine} → ${item.placement.startLine}; original anchor unchanged.`);
  console.log(`Revision conflict: re-read revision ${item.annotation.revision} before deciding what to write.`);
  console.log("Citation points to the approved blob, not the current branch; private note stays out of the draft.");
} finally {
  await rm(temp, { recursive: true, force: true });
}

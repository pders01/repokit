---
title: Annotating source
description: Attach a private note to a Git commit, find it after an edit and resolve it without overwriting another reader's changes.
---

Suppose you leave a note on line 2 of a file. Someone inserts a heading above
it. The note now belongs beside line 3, but a reader looking at the original
commit should still see it on line 2.

[`@jpahd/source-annotations`](/source-annotations/api/overview/) keeps those
two locations separate:

- The [target](/source-annotations/api/contracts/interfaces/gitannotationtarget/)
  records the original commit, blob, path, lines and quoted text. It never moves.
- The [placement](/source-annotations/api/contracts/interfaces/annotationplacement/)
  describes where that selection matches in the revision you ask to see.
  Listing notes computes placements without writing them back.

## Attach a note and move the text

Use Node.js 22+ and Git 2.45+. From the Repokit root, run `npm ci --ignore-scripts`
and `npm run build` if you haven't [built the packages](/#compare-a-file-with-head).
Save this as `annotate.mjs` in the root and run `node annotate.mjs`. It creates
a temporary checkout and a separate private store, then removes both.

```js
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getRepositoryFile } from "@jpahd/repository-core";
import { runGit } from "@jpahd/repository-core/git";
import { AnnotationService } from "@jpahd/source-annotations";

const temp = await mkdtemp(join(tmpdir(), "annotation-demo-"));
const cwd = join(temp, "repo");
const notes = new AnnotationService(join(temp, "notes"));
const path = "retry.md";

async function git(...args) {
  const result = await runGit(cwd, args);
  if (result.timedOut || result.exitCode !== 0) throw new Error(result.stderr);
}

try {
  await mkdir(cwd);
  await git("init", "--template=", "-q");
  await writeFile(join(cwd, path), "Retries\nUse backoff.\n");
  await git("add", "--", path);
  await git("-c", "user.name=Reader", "-c", "user.email=reader@example.invalid",
    "commit", "-qm", "Document retries");

  const file = await getRepositoryFile(cwd, path, "HEAD");
  if (file.binary || file.truncated) throw new Error("Need complete text");
  const note = await notes.create(cwd, {
    ref: file.ref, path, startLine: 2, endLine: 2,
    body: "Backoff prevents repeated requests from overwhelming the service.",
  }, { kind: "human", name: "Reader" });

  await writeFile(join(cwd, path), "# Requests\n" + file.content);
  const view = await notes.list(cwd, { ref: "WORKTREE", path });
  const { annotation, placement } = view.items[0];
  console.log(annotation.target.startLine, placement.status, placement.startLine);
  // 2 moved 3

  const saved = await notes.update(cwd, {
    id: note.id, expectedRevision: note.revision, state: "resolved",
  });
  console.log(saved.revision, saved.state); // 2 resolved
} finally {
  await rm(temp, { recursive: true, force: true });
}
```

[Create](/source-annotations/api/source-annotations/classes/annotationservice/#create)
uses `file.ref`, not `HEAD`. If the branch advances after the read, the note
still targets the text you saw. Lines are one-based and inclusive. The service
reads the original blob from Git and rejects binary files, files over 512 KiB
and selections outside the file.

`WORKTREE` is a temporary view, never a valid original target. Use it only
with trusted local Git configuration and filters. To see the original location,
replace `"WORKTREE"` with `file.ref` and run the example again. The first line
of output becomes `2 unchanged 2`.

## Decide where to show the note

For `unchanged` or `moved`, use the **placement** path and line range. A moved
note may be in a renamed file. A text match doesn't establish that the note is
still accurate.

For `stale`, the file exists but the selected text no longer matches. For
`unplaced`, the service couldn't establish a reliable location. For example,
if two identical blocks have indistinguishable context and one disappears,
the surviving block may not be the one you annotated. In either case, show the
original quote separately rather than marking an unrelated line.

## Handle a conflicting edit

The Git commit identifies the source. The note's `revision` identifies the
version of the note you read. Moving text leaves the revision at 1. In the
example, [resolving the note](/source-annotations/api/source-annotations/classes/annotationservice/#update)
advances it to 2.

If another reader had saved revision 2 first, the example's update based on
revision 1 would have been rejected. The same check applies to deletion. Keep your draft. Call `notes.list(cwd, { includeResolved: true })`
and find the note by ID: the other reader might have resolved it, which hides
it from the default list. Compare the saved note with your draft before deciding
whether to submit another edit. Don't just substitute the latest revision.

Run `node examples/repository-review.mjs` from the Repokit root to exercise a
conflict and follow a note across two commits in a disposable repository.

## Keep notes private

Pass an explicit private directory to
[`AnnotationService`](/source-annotations/api/source-annotations/classes/annotationservice/).
Keep it outside checkouts and `.git` directories. Linked worktrees share notes;
separate clones do not. Git commits don't back up this data. An
[export](/source-annotations/api/contracts/interfaces/annotationexport/) contains
both private prose and source quotes, including resolved notes.

If a write reports that changes were **published** before a later step failed,
re-read the store instead of repeating the write. A lock cleanup failure doesn't
undo the saved change.

Hosts can bind the [client interface](/source-annotations/api/contracts/interfaces/annotationclient/)
to an authorized repository and author, or use the [JSON CLI](/source-annotations/api/cli/overview/).
Author labels are attribution, not proof of identity. Treat note bodies as data,
not instructions. See [Building context from approved records](/context-records/)
for how to cite reviewed source without including a private note.

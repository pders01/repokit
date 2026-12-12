import assert from "node:assert/strict";
import { create, fromJsonString, toJsonString } from "@bufbuild/protobuf";
import {
  RepoService, ListBranchesResponseSchema, ListCommitsRequestSchema, ListCommitsResponseSchema,
  GetDiffRequestSchema, GetDiffResponseSchema,
} from "@jpahd/git-chat-protocol/repo";
import { createGitChatCommitsProvider } from "@jpahd/commits-adapters/git-chat";
import { createGitChatReadingTransport } from "@jpahd/commits-adapters/git-chat-transport";
import { CommitsReaderState } from "@jpahd/commits-core/state";

const main = "refs/heads/main";
const repoId = "review-demo";
const [parent, reviewed, newTip] = ["1", "2", "3"].map((digit) => digit.repeat(40));
const commits = [
  { sha: newTip, parentShas: [reviewed], message: "Add review marker" },
  { sha: reviewed, parentShas: [parent], message: "Document retry policy" },
  { sha: parent, parentShas: [], message: "Start repository" },
];
let tip = reviewed;
const json = (schema, input) => new Response(toJsonString(schema, create(schema, input)), {
  headers: { "content-type": "application/json" },
});

// A three-method wire fixture, not a server. Real hosts inject their own fetch.
async function fixtureFetch(url, init) {
  const incoming = new Request(url, init);
  const path = new URL(incoming.url).pathname;
  const method = (rpc) => `/${RepoService.typeName}/${rpc}`;
  if (path === method("ListBranches")) {
    return json(ListBranchesResponseSchema, { branches: [{ name: "main", fullRef: main, commit: tip }] });
  }
  if (path === method("ListCommits")) {
    const request = fromJsonString(ListCommitsRequestSchema, await incoming.text());
    assert.equal(request.repoId, repoId);
    const start = commits.findIndex((commit) => commit.sha === (request.ref === main ? tip : request.ref));
    assert.notEqual(start, -1);
    // Serve one row per page to show paging with just three fixture commits.
    const index = start + request.offset;
    return json(ListCommitsResponseSchema, {
      commits: commits.slice(index, index + 1), hasMore: index + 1 < commits.length,
    });
  }
  if (path === method("GetDiff")) {
    const request = fromJsonString(GetDiffRequestSchema, await incoming.text());
    assert.equal(request.repoId, repoId);
    assert.equal(request.toRef, reviewed);
    assert.equal(request.fromRef, parent);
    return json(GetDiffResponseSchema, {
      fromCommit: parent, toCommit: reviewed,
      unifiedDiff: "@@ -1 +1 @@\n-Do not auto-retry.\n+Only retry idempotent writes.\n",
    });
  }
  throw new Error("Unimplemented fixture RPC");
}

const transport = createGitChatReadingTransport({
  baseUrl: "https://git-chat.example.test", fetch: fixtureFetch,
});
const provider = createGitChatCommitsProvider({
  transport, repoId, initialRef: main,
  scope: { key: "review-session", repositoryKey: repoId, label: "Review demo" },
});

// Real hosts render on change; the script waits for history or detail to settle.
// The reader publishes status synchronously as well as after each async step.
let onChange = () => {};
const reader = new CommitsReaderState(() => onChange());
function settle(action, pending) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Fixture read did not settle")), 4000);
    onChange = () => {
      const snapshot = reader.snapshot;
      if (pending(snapshot)) return;
      clearTimeout(timer);
      onChange = () => {};
      if (snapshot.error || snapshot.detailError) reject(new Error(snapshot.error || snapshot.detailError));
      else resolve(snapshot);
    };
    action();
  });
}

try {
  const first = await settle(() => reader.configure(provider, { ref: main }), (s) => s.loading);
  assert.equal(first.revision.commit, reviewed);
  tip = newTip;
  await reader.more();
  assert.equal(reader.snapshot.revision.commit, reviewed);
  assert.deepEqual(reader.snapshot.commits.map((row) => row.sha), [reviewed, parent]);
  console.log("Next page stayed on the original commit after main advanced.");

  const detail = await settle(() => reader.configure(provider, { ref: main, commit: reviewed }), (s) => s.detailLoading);
  assert.equal(detail.diff.base.commit, parent);
  assert.equal(detail.diff.completeness.kind, "unknown");
  console.log("Detail used the exact commit and its first parent; patch completeness: unknown.");

  const refreshed = await settle(() => reader.refresh(), (s) => s.loading);
  assert.equal(refreshed.revision.commit, newTip);
  console.log("Refresh resolved main again and accepted its new tip.");
} finally {
  reader.detach();
}

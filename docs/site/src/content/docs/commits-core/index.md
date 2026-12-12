---
title: Reading commit history
description: Keep history pages on one revision, open a commit independently and distinguish retry from refresh.
---

If a branch advances between pages, an offset into the new history can repeat
or skip a commit. [`CommitsReaderState`](/commits-core/api/state/classes/commitsreaderstate/)
resolves the ref once. Each page then uses the same full commit ID until the
host requests a different history or explicitly refreshes it.

For a provider backed by RPC, see [Connecting a reader to git-chat](/commits-adapters/).

The host supplies a [provider](/commits-core/api/contracts/interfaces/commitsprovider/)
and a [location](/commits-core/api/contracts/interfaces/commitslocation/).
The reader publishes [snapshots](/commits-core/api/state/interfaces/readersnapshot/);
it doesn't render a view or change a URL.

## Move a branch between pages

After [building the workspace](/#compare-a-file-with-head), save this as
`history.mjs` in the Repokit root and run `node history.mjs` with Node.js 22+.
This in-memory provider returns one row per page. It supports just one branch
and three synthetic commits, with the newest first.

```js
import assert from "node:assert/strict";
import { CommitsReaderState, RepositoryReadError } from "@jpahd/commits-core";

const ref = "refs/heads/main";
const [next, start, root] = ["3", "2", "1"].map(digit => digit.repeat(40));
const history = [next, start, root].map((sha, i) => ({
  sha, shortSha: sha.slice(0, 8), message: ["New tip", "Reviewed", "Root"][i],
  parentShas: [[start], [root], []][i], body: "",
  authorName: "Reader", authorEmail: "reader@example.invalid", authorTime: 0n,
  filesChanged: 0, additions: 0, deletions: 0,
}));
let tip = start;
const scope = { key: "demo", repositoryKey: "fixture", label: "Demo" };
function result(signal, value) {
  signal.throwIfAborted();
  return { scopeKey: scope.key, value };
}
const provider = {
  scope,
  async describe(signal) { return result(signal, { initialRef: ref }); },
  async listRefs(signal) {
    return result(signal, [{ name: "main", selector: ref, kind: "branch" }]);
  },
  async resolve(requestedRef, signal) {
    if (requestedRef !== ref) throw new RepositoryReadError("invalid");
    return result(signal, { requestedRef, commit: tip });
  },
  async list({ revision, path, offset }, signal) {
    const first = history.findIndex(row => row.sha === revision.commit);
    if (first < 0 || path !== undefined) throw new RepositoryReadError("invalid");
    const i = first + offset;
    return result(signal, {
      commits: history.slice(i, i + 1), hasMore: i + 1 < history.length,
    });
  },
  async commit(sha, signal) {
    const row = history.find(entry => entry.sha === sha);
    if (!row) throw new RepositoryReadError("invalid");
    return result(signal, row);
  },
  async diff() { throw new RepositoryReadError("unavailable"); },
};

// configure() and refresh() publish changes rather than returning promises.
let ready = Promise.withResolvers();
const reader = new CommitsReaderState(() => {
  const view = reader.snapshot;
  if (view.error) ready.reject(new Error(view.error));
  else if (!view.loading) ready.resolve(view);
});
try {
  reader.configure(provider, { ref });
  const first = await ready.promise;
  assert.equal(first.revision.commit, start);
  tip = next;
  await reader.more();
  assert.deepEqual(reader.snapshot.commits.map(row => row.sha), [start, root]);
  console.log(reader.snapshot.commits.map(row => row.message)); // Reviewed, Root

  ready = Promise.withResolvers();
  reader.refresh();
  const refreshed = await ready.promise;
  assert.equal(refreshed.revision.commit, next);
  console.log(refreshed.commits[0].message); // New tip
} finally {
  reader.detach();
}
```

The provider uses `revision.commit`, not `tip`, to calculate the offset. The
reader requests up to 80 rows per page and retains at most 400. If `hasMore`
is false, check `limitNotice` before telling a reader they've reached the end.

## Restore history or open a detail

A location has two independent commit IDs. `anchor` fixes the start of the
history. `commit` selects a detail, even outside the loaded rows. To save the
first view from the example, use `{ ref, anchor: first.revision.commit }`.
Add `commit: root` to inspect the root without moving that starting point.

Use [`locationSearch`](/commits-core/api/contracts/functions/locationsearch/)
and [`locationFromSearch`](/commits-core/api/contracts/functions/locationfromsearch/)
to round-trip these fields and the optional path. The query contains no
repository identity or permission. Bind the provider separately and validate
any [intent](/commits-core/api/contracts/interfaces/commitsintentdetail/)
against the active reader and scope before acting on it.

A detail read looks up the exact commit without a path filter, then requests
its first-parent patch with the filter. A root uses the empty tree. The example
provider has no patches: selecting a commit can therefore populate `selected`
while `detailError` reports a failure. Check `detailLoading` separately from
`loading`.

## Interpret a patch

A provider can report `complete`, `partial` or `unknown`. An empty `rawDiff`
isn't proof of an empty comparison: check `empty` and any changed-file rows.
The reader rejects patches above 2 MiB. A smaller patch can still be clipped
for display by [`patchPresentation`](/commits-core/api/contracts/functions/patchpresentation/).
Show its prefix and tail separately with a visible gap. Use plain text if
[`structuredPatchSafe`](/commits-core/api/contracts/functions/structuredpatchsafe/)
rejects the cost of comparing words.

## Recover from a failed read

- `retry()` starts history again at the accepted pin, even after a first-page
  failure. `retryDetail()` reloads the selection without restarting history.
- `refresh()` drops the pin and saved anchor. Use it when the user wants the
  current branch tip, not as an automatic response to failure.
- If `reloadRequired` is true, replace or unbind the incompatible provider.
  Changing routes, retrying or reconnecting the same binding won't clear it.
- Call `detach()` when the consumer goes away. On reconnect, call `attach()`
  and `configure()` again. A timeout ends the local wait; it doesn't prove
  the backend stopped working.

The change callback may run synchronously. Read the current snapshot inside it
rather than assuming every notification completes a request. Each instance
owns its operations; a superseded request cannot publish into a newer binding.

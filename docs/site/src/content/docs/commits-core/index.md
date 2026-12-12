---
title: Reading commit history
description: Keep history pages on one revision, open a commit independently and distinguish retry from refresh.
---

Imagine reading one commit per page. Page one shows `Reviewed`. Before you
open page two, someone pushes `New tip`. The second commit on the branch is
now `Reviewed` again. You see the same commit twice.

[`CommitsReaderState`](/commits-core/api/state/classes/commitsreaderstate/)
avoids this by looking up the branch once and keeping the resulting commit ID.
This is the **pin**. Asking for another page keeps the pin. Refreshing asks
where the branch points now.

The reader separates three jobs:

- Your application chooses a [location](/commits-core/api/contracts/interfaces/commitslocation/):
  the branch or commit to browse, an optional file and an optional selection.
- A [provider](/commits-core/api/contracts/interfaces/commitsprovider/) supplies
  the data. It might read from memory or [call git-chat](/commits-adapters/).
- The reader gives your application a [snapshot](/commits-core/api/state/interfaces/readersnapshot/)
  whenever the rows, selection or loading state changes. Your application
  decides how to display it.

## Move a branch between pages

After [building the workspace](/#run-the-examples), save this as
`history.mjs` in the Repokit root and run `node history.mjs`. The first half
sets up a provider with three commits. In the `try` block, compare what
`reader.more()` and `reader.refresh()` do after `tip = next`.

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

You should see `Reviewed` and `Root`, then `New tip`. Page two starts from the
same commit as page one and skips the row you already saw. Only the refresh
picks up the new commit.

The reader requests up to 80 rows per page and keeps at most 400. When
`hasMore` is false, check `limitNotice`: reaching the reader's limit is
different from reaching the end of Git history.

## Restore a history view or inspect a commit

A reader might be looking at yesterday's branch tip while inspecting a
commit from last month. To restore both choices, save two IDs:

- `anchor` sets the starting commit for history. In the example, save
  `first.revision.commit` to get back to `Reviewed`.
- `commit` selects the commit to inspect. It doesn't have to be on the
  current page. For example, `{ ref, anchor: start, commit: root }` keeps
  the list at `Reviewed` and opens `Root`.

Use [`locationSearch`](/commits-core/api/contracts/functions/locationsearch/)
and [`locationFromSearch`](/commits-core/api/contracts/functions/locationfromsearch/)
to save and restore those choices in a URL. The URL doesn't choose a
repository or grant access. Before handling an [action from a view](/commits-core/api/contracts/interfaces/commitsintentdetail/),
check that it still refers to the active reader and repository.

The reader first loads the selected commit's metadata without a path filter.
It then asks for the changes relative to the first parent, applying any path
filter to that patch. For a root commit it compares against an empty tree.
The example provider has no patches. You can still see the commit metadata
in `selected` even when `detailError` reports a patch failure.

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
- If `reloadRequired` is true, the provider doesn't support the required reads.
  Replace it or unbind it. Changing the URL or retrying won't help.
- Call `detach()` when closing a view. To reconnect, call `attach()` and
  `configure()` again. A timeout stops the reader waiting. The server may
  still be working.

The change callback can run before `configure()` returns. Read the current
snapshot inside it and check `loading` for history and `detailLoading` for the
selection. If you switch repositories while a read is in progress, its late
response can't replace the new view.

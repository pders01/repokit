---
title: Connecting a reader to git-chat
description: Bind an authorized repository to a read-only provider and inspect the requests it makes to git-chat.
---

The [history reader](/commits-core/) asks a provider to resolve a ref, page
through commits and load a selection. To use git-chat, the host supplies two
things: a connection it trusts and a repository the user can read.

1. [`createGitChatReadingTransport`](/commits-adapters/api/git-chat-transport/functions/creategitchatreadingtransport/)
   wraps the host's fetch function. It restricts RPCs and bounds response bytes.
2. [`createGitChatCommitsProvider`](/commits-adapters/api/git-chat/functions/creategitchatcommitsprovider/)
   binds that transport to a `repoId`, a default ref and a local scope. Pass
   the result to `reader.configure(provider, { ref })`, or pass `undefined`
   as the location to use the provider's default.

`repoId` goes to the server. `scope.key` stays with the reader and identifies
which binding issued a read. Neither is proof of access. Replace the provider
when switching repositories or accounts, even if a branch has the same name.

## Trace a read without a server

After [building the workspace](/#compare-a-file-with-head), save this as
`connection.mjs` in the Repokit root and run `node connection.mjs`. The injected
fetch handles just the history requests used below. It never makes a network
request or reads credentials.

```js
import assert from "node:assert/strict";
import { create, fromJsonString, toJsonString } from "@bufbuild/protobuf";
import {
  ListCommitsRequestSchema, ListCommitsResponseSchema, RepoService,
} from "@jpahd/git-chat-protocol/repo";
import { createGitChatCommitsProvider } from "@jpahd/commits-adapters/git-chat";
import { createGitChatReadingTransport } from "@jpahd/commits-adapters/git-chat-transport";

const branch = "refs/heads/main";
const sha = "a".repeat(40);
const requests = [];
const transport = createGitChatReadingTransport({
  baseUrl: "https://example.invalid",
  async fetch(input, init) {
    const request = new Request(input, init);
    assert.equal(new URL(request.url).pathname, `/${RepoService.typeName}/ListCommits`);
    const query = fromJsonString(ListCommitsRequestSchema, await request.text());
    assert.equal(query.repoId, "docs");
    requests.push([query.ref, query.path]);
    const page = create(ListCommitsResponseSchema, {
      commits: [{ sha, message: "Document retries" }], hasMore: false,
    });
    return new Response(toJsonString(ListCommitsResponseSchema, page), {
      headers: { "content-type": "application/json" },
    });
  },
});
const provider = createGitChatCommitsProvider({
  transport, repoId: "docs", initialRef: branch,
  scope: { key: "demo-1", repositoryKey: "docs-local", label: "Documentation" },
});

const { signal } = new AbortController();
const { value: revision } = await provider.resolve(branch, signal);
const page = await provider.list({
  revision, path: "retry.md", offset: 0, limit: 20,
}, signal);
assert.equal(page.scopeKey, provider.scope.key);
assert.deepEqual(requests, [[branch, ""], [sha, "retry.md"]]);
console.log(page.value.commits[0].message); // Document retries
```

The first `ListCommits` request resolves the branch **without a path**. The
second uses the resulting commit ID and applies the filter. If resolution
were filtered, the reader could start at the last change to `retry.md` rather
than at the branch tip.

To exercise the full reader with branch discovery, pagination, a first-parent
diff and refresh, run `node examples/commits-reader.mjs`. That example also
uses an in-process fixture.

## Which requests cross the connection?

- `describe` returns the configured `initialRef` locally.
- `listRefs` calls `ListBranches`. Use the returned selector for navigation,
  not the display name. The adapter rejects duplicate selectors and ambiguous
  names from older servers rather than guessing a namespace.
- `resolve`, `list` and `commit` use `ListCommits`. Exact lookups must return
  the requested full ID. The catalog's tag object ID need not be a commit ID.
- `diff` first looks up the exact commit, then calls `GetDiff` with its first
  parent as the base. For a root, the request uses an empty `fromRef`. The
  response must identify the expected endpoints.

A changed-file row marked `truncated` establishes a partial comparison.
Otherwise completeness is `unknown`, not `complete`. A mode-only change can
have file rows without patch text; the adapter preserves those rows rather
than declaring the comparison empty.

## Use a host connection

Choose an approved HTTP(S) base URL without credentials, query or fragment.
Supply a fetch function that applies the host's authentication policy and
preserves the request signal and redirect restrictions. The provided transport
permits POSTs only to the three reading methods. Injecting your own Connect
transport instead makes the host responsible for equivalent controls.

The transport caps response bodies at **8 MiB before JSON decoding**. The
reader's **2 MiB patch limit** is separate. Timeouts bound local waits, not
server execution. A rejected [exact path](/commits-adapters/api/common/functions/exactpath/)
isn't an empty result: don't retry without the filter, because that would
silently broaden the request.

The [adapter package](/commits-adapters/api/overview/) has no root import or
built-in native Git provider. Its RPC entries require matching commits-core,
git-chat-protocol, Protobuf, Connect and Connect-web peers. Keep one copy of
the [wire descriptors](/git-chat-protocol/). TypeScript users need standard fetch declarations for
Connect, even when running under Node without a browser.

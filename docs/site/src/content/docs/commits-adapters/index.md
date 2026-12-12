---
title: Connecting a reader to git-chat
description: Bind an authorized repository to a read-only provider and inspect the requests it makes to git-chat.
---

When the checkout is on another machine, the [history reader](/commits-core/)
can ask a git-chat server for commits instead of running Git locally.
The reader still works with branches, pages and patches. Two functions adapt
those operations to the server's remote procedure calls (RPCs):

1. [`createGitChatReadingTransport`](/commits-adapters/api/git-chat-transport/functions/creategitchatreadingtransport/)
   wraps your application's fetch function. It limits which requests can go
   out and how much data can come back.
2. [`createGitChatCommitsProvider`](/commits-adapters/api/git-chat/functions/creategitchatcommitsprovider/)
   tells the reader which repository to use over that connection. Pass the
   result to `reader.configure(provider, { ref })`. To start on the provider's
   default branch, use `reader.configure(provider, undefined)`.

The server uses `repoId` to identify a repository. The reader uses a separate
local key, `scope.key`, to recognize responses that belong to this connection.
Neither key proves the user has access. Replace the provider when switching
repositories or accounts, even if both repositories have a branch named `main`.

## Trace a read without a server

After [building the workspace](/#run-the-examples), save this as
`connection.mjs` in the Repokit root and run `node connection.mjs`.
The example supplies a local fetch function that records what the provider
would send and returns a sample response. Look at `requests` to see why
reading one file's history takes two calls.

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
simulates the server locally.

## Which requests cross the connection?

- `describe` returns the configured `initialRef` locally.
- `listRefs` calls `ListBranches`. Navigate with the returned selector
  (for example, `refs/heads/main`), not the display name (`main`). A tag
  could have the same name. The adapter rejects duplicate selectors and
  ambiguous names from older servers.
- `resolve`, `list` and `commit` use `ListCommits`. Exact lookups must return
  the requested full ID. A tag may point to a tag object rather
  than directly to a commit.
- `diff` first looks up the exact commit, then calls `GetDiff` with its first
  parent as the base. For a root, the request uses an empty `fromRef`. The
  response must identify the expected endpoints.

If any changed file is marked `truncated`, you know the comparison is
partial. Otherwise completeness is `unknown`, not `complete`. Don't use an
empty patch to conclude that nothing changed. For example, making a script
executable can change its file mode without changing a single line.

## Connect to a server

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
the [protocol descriptors](/git-chat-protocol/). Connect needs TypeScript's
standard fetch declarations even when running under Node without a browser.

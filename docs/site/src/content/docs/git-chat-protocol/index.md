---
title: Using git-chat protocol descriptors
description: Construct and round-trip a Protobuf message, handle missing ref selectors and inspect RPC signatures without contacting a server.
---

`@jpahd/git-chat-protocol` describes the messages and services defined by
git-chat. It doesn't create a connection. To read a repository through an
existing git-chat endpoint, start with [Connecting a reader to git-chat](/commits-adapters/).
To encode a message or examine the wire contract, use the descriptors directly.

## Choose an entry point

The package has three public ESM entries and no root import. The generated
reference uses the names of the source modules, not the import paths:

- `@jpahd/git-chat-protocol/repo` → [repo_pb](/git-chat-protocol/api/repo_pb/overview/):
  repository reads, configuration and provider profiles.
- `@jpahd/git-chat-protocol/chat` → [chat_pb](/git-chat-protocol/api/chat_pb/overview/):
  sessions, messages, streaming replies and knowledge cards.
- `@jpahd/git-chat-protocol/auth` → [auth_pb](/git-chat-protocol/api/auth_pb/overview/):
  authentication and session establishment.

A **message type** such as [`Branch`](/git-chat-protocol/api/repo_pb/type-aliases/branch/)
describes a value to TypeScript. Its **schema**,
[`BranchSchema`](/git-chat-protocol/api/repo_pb/variables/branchschema/), is a
runtime object used to construct, encode and decode that value. A **service
descriptor** groups RPCs and identifies their input and output schemas.

## Round-trip a branch selector

After [building the workspace](/#compare-a-file-with-head), save either example
as `protocol.mjs` in the Repokit root and run `node protocol.mjs`. Both examples
run locally without credentials or a server.

```js
import assert from "node:assert/strict";
import { create, fromBinary, fromJson, toBinary, toJson } from "@bufbuild/protobuf";
import { BranchSchema } from "@jpahd/git-chat-protocol/repo";

const branch = create(BranchSchema, {
  name: "main", fullRef: "refs/heads/main", commit: "a".repeat(40),
  committerTime: 1700000000n,
});
const bytes = toBinary(BranchSchema, branch);
const decoded = fromBinary(BranchSchema, bytes);
assert.equal(decoded.fullRef, "refs/heads/main");
assert.equal(decoded.committerTime, 1700000000n);

const json = toJson(BranchSchema, decoded);
assert.equal(json.committerTime, "1700000000");
assert.equal(json.fullRef, "refs/heads/main");
assert.equal(fromJson(BranchSchema, { full_ref: json.fullRef }).fullRef, json.fullRef);

const legacy = fromJson(BranchSchema, { name: "main" });
assert.equal(legacy.fullRef, "");
console.log(decoded.fullRef, legacy.fullRef || "selector unavailable");
```

The [field declaration](/git-chat-protocol/api/repo_pb/type-aliases/branch/#fullref)
shows `string full_ref = 5`. Binary Protobuf identifies this field by number.
The TypeScript property and default JSON spelling are `fullRef`; Protobuf JSON
also accepts `full_ref`. Use the schema-aware JSON functions rather than
`JSON.stringify` on the message: `committerTime` is a JavaScript `bigint` and
an `int64` decimal string in JSON.

A branch and a tag can both display as `main`. Use the qualified selector when
present. An older response can omit field 5, so don't invent a namespace from
`name`. A selector can move, and a tag's `commit` field can identify a tag
object. Resolve the selector to a commit before [paging through history](/commits-core/).

## Inspect an RPC without calling it

Each method on a service descriptor has a wire name, a method kind and two
message descriptors. This example prints the signatures for all three services.

```js
import { AuthService } from "@jpahd/git-chat-protocol/auth";
import { ChatService } from "@jpahd/git-chat-protocol/chat";
import { RepoService } from "@jpahd/git-chat-protocol/repo";

for (const service of [AuthService, ChatService, RepoService]) {
  for (const method of service.methods) {
    const { name, methodKind, input, output } = method;
    console.log(`${service.typeName}/${name}`, methodKind, input.name, "→", output.name);
  }
}
```

For example, `RepoService/ListCommits` is unary: one request produces one
[`ListCommitsResponse`](/git-chat-protocol/api/repo_pb/type-aliases/listcommitsresponse/).
`ChatService/SendMessage` is server-streaming: one request can produce many
[`MessageChunk`](/git-chat-protocol/api/chat_pb/type-aliases/messagechunk/)
values. Inspect `chunk.kind.case` before using `chunk.kind.value`; a `token`
contains text and `done` carries the terminal result.

These are local declarations, not a list of operations the connected server
supports or the caller may perform. For example, `RepoService` also describes
configuration updates, but the Commits reading transport allows only
`ListBranches`, `ListCommits` and `GetDiff`. There is no annotation RPC.

## Share the same descriptors

Use one copy of the protocol package and the Protobuf runtime across a client
and its adapters. The Chatworks `@jpahd/chatworks/proto/auth`, `/proto/chat`
and `/proto/repo` compatibility entries forward the same descriptor objects.
Generating a second copy from similar schemas doesn't preserve object identity.

The [generated reference](/git-chat-protocol/api/overview/) follows the committed
TypeScript artifacts. git-chat owns the `.proto` files. Compiling Repokit does
not regenerate the schema or establish compatibility with a live server.

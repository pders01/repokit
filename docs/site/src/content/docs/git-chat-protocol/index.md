---
title: Using git-chat protocol descriptors
description: Construct and round-trip a Protobuf message, handle missing ref selectors and inspect RPC signatures without contacting a server.
---

The git-chat schema calls a field `full_ref`. Your TypeScript code reads
`fullRef`. How do you know they mean the same thing?

`@jpahd/git-chat-protocol` contains **descriptors**: JavaScript objects that
describe git-chat's messages, fields and remote procedure calls (RPCs).
Protobuf uses them to translate between JavaScript values, JSON and binary
messages. You can inspect them without connecting to a server.

If you only need to browse history, the [git-chat adapter](/commits-adapters/)
already handles these conversions for you.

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

## Encode and decode a branch name

After [building the workspace](/#run-the-examples), save either example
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

A branch and a tag can both display as `main`. Their full names,
`refs/heads/main` and `refs/tags/main`, tell them apart. An older server may
omit field 5. The example prints `selector unavailable` for that case rather
than guessing which name the server meant.

Even a full name can move. A tag's `commit` field may also identify a tag
object rather than a commit. Resolve the name to a commit before
[paging through history](/commits-core/).

## Inspect an RPC without calling it

To see what to send and what to expect back, print the method name,
whether it streams, and the request and response types:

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

The [generated reference](/git-chat-protocol/api/overview/) describes the
TypeScript files included in Repokit. git-chat maintains the original
`.proto` files. Check the version running on your server before relying on
a particular field or method.

# Protocol generation

## Schema and toolchain

git-chat owns `proto/gitchat/v1/{auth,chat,repo}.proto`. This package contains
TypeScript artifacts, not schemas or generated Go. Normal builds use the
committed artifacts and do not run a generator.

| Setting | Value |
| --- | --- |
| Generator | protoc-gen-es 2.12.0 |
| Plugin | `buf.build/bufbuild/es:v2.12.0` |
| Options | `target=ts,import_extension=js` |
| Protobuf package / syntax | `gitchat.v1` / proto3 |
| Runtime Protobuf | 2.14.0 |
| Build TypeScript | 5.9.3 |

`buf.gen.yaml` uses managed mode and emits candidates into `.sync/gen`.
Connect v2 consumes service descriptors directly; no Connect-ES plugin is needed.

## Compatibility fixtures

- [legacy-descriptors.json](../test/fixtures/legacy-descriptors.json): exports,
  source hashes and descriptor bytes from Chatworks
  `679a8e2fc96223f16a64f72e5c2b87b5a9090e7e`, with `Branch` fields 1–4.
- [current-baseline.json](../test/fixtures/current-baseline.json): generated
  TypeScript and schema source hashes, canonical descriptors and generated
  Go `Branch` tags from git-chat
  `491eda05e48f891f3bfcd8c6ad5f1d52e8fb2850`. Buf 1.73.0 generated the TypeScript
  with the pinned plugin. An independent `buf build --as-file-descriptor-set
  --exclude-source-info` captured the canonical descriptors.

The consumer-neutral RPC comment update changed source hashes, not the
canonical descriptor bytes. The earlier capture from git-chat
`c644bb1b33ddb9d3e1a64a88e3990760c0d9ddb6` used a separately sourced
TypeScript snapshot; it is not the origin of the current artifacts.

Legacy comparisons permit only the additive `Branch.full_ref = 5` difference.
Canonical comparisons exclude managed language options and redundant explicit
`json_name` spellings, while checking effective JSON names. Source/descriptor
conformance is distinct from live-server behavior.

## Regenerate

Select the git-chat schema revision explicitly. From this package directory,
with Buf installed and an empty candidate directory:

```sh
GIT_CHAT=/path/to/git-chat
buf generate "$GIT_CHAT" --template buf.gen.yaml
diff -u src/gen/gitchat/v1/auth_pb.ts .sync/gen/gitchat/v1/auth_pb.ts
diff -u src/gen/gitchat/v1/chat_pb.ts .sync/gen/gitchat/v1/chat_pb.ts
diff -u src/gen/gitchat/v1/repo_pb.ts .sync/gen/gitchat/v1/repo_pb.ts
```

The remote plugin may require registry access. Review descriptor/API differences
before replacing generated files; do not hand-edit embedded descriptors.

For an approved schema change:

1. Keep the legacy fixture unchanged. Update the current fixture with the
   selected git-chat revision, independently captured canonical descriptors,
   artifact provenance and hashes. Update any affected Go metadata captures.
2. In [protocol.test.mjs](../test/protocol.test.mjs), revise the exact legacy
   comparisons only for the approved differences. This includes descriptor
   deltas, runtime/declaration export sets and any source/schema hashes that
   were expected to match the historical snapshot. Keep the independent
   current-descriptor comparison and current generated-file hash checks.
3. Extend the wire/JSON and [public type](../test/public-api.ts) checks for the
   changed contract. For an additive field, cover older-server omission and
   binary unknown-field preservation as appropriate.

```sh
npm run check
npm test
```

Consumer compatibility also requires a deduplicated Protobuf/Connect graph and
shared descriptor identity through any compatibility reexports.

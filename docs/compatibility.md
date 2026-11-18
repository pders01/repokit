# Capabilities and compatibility

## Access paths

| Capability | Direct package | git-chat RPC | Presentation |
| --- | --- | --- | --- |
| Source/history/diff reads | repository-core; Node 22+ and Git 2.45+ | RepoService | Host client or adapter |
| Commits contracts/state | commits-core; standard ESM | Provider maps supported RepoService reads | Chatworks optional Commits reader |
| Private notes and placement | source-annotations; Node 22+ and Git 2.45+ | Not implemented | Chatworks injected-client panel or host UI |
| Context selection | context-records; standard ESM | Knowledge/cards use a different model | Host-supplied source records |
| Wire descriptors | git-chat-protocol; Protobuf | Go schema is authoritative | No UI dependency |

Native filesystem helpers assume POSIX behavior; Windows parity is not guaranteed.

## Runtime and types

Native services are not browser-safe and require Node type declarations for
TypeScript. Portable annotation contracts need neither Node nor DOM types.
Connect 2.1 declarations reference `HeadersInit`, so RPC type checks need standard
DOM/fetch libraries even in Node. This does not require a browser at runtime.

Deduplicate Protobuf and Connect dependencies. Chatworks' `/proto/auth`,
`/proto/chat` and `/proto/repo` reexports must preserve descriptor object identity.

## Repository limits

Use [immutable Git reads](../packages/repository-core/README.md#bounds-and-refusals)
for commit-pinned content and [workspace reads](../packages/repository-core/docs/workspace.md#bounds-and-limitations)
for live files and status. Their completeness and refusal rules differ.

The git-chat Commits adapter rejects normalization aliases and glob/pathspec-sensitive
names. Patch completeness is unknown without structured omission evidence. Native
Git and go-git may differ in merge, ordering, message, shallow and diff semantics.
Local cancellation/deadline settlement does not imply server-side cancellation.

## Annotations

Hosts must preserve [schema 1 and its storage identity](annotations.md#storage-identity-and-portability),
revision checks and explicit import/export. Changing hosts does not require deleting
the store. git-chat does not read or synchronize local private notes.

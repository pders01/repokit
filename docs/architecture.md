# Architecture

## Access paths

Direct Node use runs the native Git and annotation services in the host process.
git-chat RPC runs supported operations on a separate Go server. Shared contracts
do not supply missing capabilities or guarantee backend parity; see
[compatibility](compatibility.md).

```text
source-annotations -------> repository-core
commits-adapters ---------> commits-core
        |
        +-----------------> git-chat-protocol
context-records            (independent)
```

git-chat owns `proto/gitchat/v1` and the Go server; Repokit ships generated
[TypeScript descriptors](../packages/git-chat-protocol/docs/GENERATION.md).

## Host and presentation boundaries

Headless packages do not import Chatworks, Lit, application state or editor APIs.
Chatworks owns optional `/source-annotations`, `/commits-reader` and
`/repository-ui` components. Editors own their commands, buffers and lifecycle.
Node hosts can embed native services; a browser or non-Node editor needs a
host-provided transport or CLI bridge for native operations.

Hosts bind repository selection, credentials, authenticated identity, request
scope and mutation policy. Neither UI events nor annotation provenance confer
authority. Source text and annotation bodies are data, not model instructions.
git-chat has no annotation RPC and does not synchronize private notes. See
[annotation storage and privacy](annotations.md#storage-identity-and-portability).

## Source identity

Use repository scope, resolved commit, path, blob and range where applicable.
Branch names and display labels are not immutable identities. Annotation placement
never rewrites its original anchor; ambiguous matches remain unplaced. Missing,
stale, refused and incomplete results are distinct from successful empty results.

Mutable workspace reads have no snapshot guarantee. Do not present editor buffers
or live files as committed Git content. Direct native Git reads require trusted
local Git configuration. Resource bounds are not an OS sandbox.

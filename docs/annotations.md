# Private source annotations

Annotations are private explanations, invariants, review notes or questions
attached to immutable Git source. Bodies may contain Markdown: treat them as
untrusted data, not instructions. Chatworks renders escaped plain text; virtual
note rows are presentation, not source edits. This format is not W3C Web
Annotation or SARIF compliant.

## Portable document schema

`export` writes exactly one JSON document. This example illustrates its shape;
the commit/blob IDs are placeholders, so it is not an importable fixture:

```json
{
  "schemaVersion": 1,
  "repository": {
    "id": "8d8a3dc4-0e93-4c65-9e9e-f3d9f137b493"
  },
  "annotations": [
    {
      "id": "b6c9e4a3-2a0c-4c4f-8d34-0b1ef3e9cc20",
      "repositoryId": "8d8a3dc4-0e93-4c65-9e9e-f3d9f137b493",
      "revision": 1,
      "createdAt": "2026-01-15T12:00:00.000Z",
      "updatedAt": "2026-01-15T12:00:00.000Z",
      "author": {
        "kind": "agent",
        "name": "local-agent",
        "sessionId": "session-42",
        "model": "example-model"
      },
      "body": "This converts the persisted value before the request boundary.",
      "category": "explanation",
      "state": "open",
      "target": {
        "kind": "git",
        "commit": "0123456789012345678901234567890123456789",
        "blob": "abcdefabcdefabcdefabcdefabcdefabcdefabcd",
        "path": "src/adapter.ts",
        "startLine": 12,
        "endLine": 13,
        "quote": {
          "exact": "const value = parse(input);\nreturn send(value);",
          "prefix": "export function adapt(input: string) {",
          "suffix": "}"
        },
        "fingerprint": "22fb8058846bc5da7a482cf3bc65c7da7993c8d24157054b1629d5af47e97b10",
        "whitespace": "exact"
      }
    }
  ]
}
```

- `schemaVersion` is `1`. The portable `repository.id` is a UUID; each record's
  `repositoryId` must match it. Before the first write, lists use a local
  `namespace-…` ID and each empty export gets a fresh UUID without creating
  storage. Neither is a remote repository identifier.
- Each record has a UUID `id`, ISO timestamps, and a `revision` starting at 1 and
  increasing on every update. `state` is `open` or `resolved`.
- `author` requires a `kind` (`human` or `agent`) and `name`. Optional `sessionId`
  and `model` are attribution, not authentication, attestation or request scope.
- `body` is required. `category` is `explanation` (default), `invariant`, `review`
  or `question`.
- A `git` target records the original commit and blob, a repository-relative path
  with `/` separators, and existing, ordered, **1-based inclusive** lines. The
  export has no machine-location fields.
- `quote.exact` is selected line content joined by `\n`; `prefix` and `suffix`
  record up to three context lines on each side. `fingerprint` is a SHA-256 text anchor.

## Placement

The original target is never rewritten. Matching is `exact` by default;
`trim-line-end` removes only trailing spaces and tabs from selected lines when
matching and fingerprinting. It preserves indentation and internal whitespace.

Listing computes placement at the requested commit or the ephemeral `WORKTREE`
projection. `WORKTREE` cannot be an original target. Use it only with trusted
local Git configuration and attributes; Git compares the index and working files
and may apply configured filters. The runner is not a sandbox for local Git
configuration.

| Status | Meaning |
| --- | --- |
| `unchanged` | The same path and line range still match. |
| `moved` | The anchor matches at a different range or after a tracked rename. |
| `stale` | The file exists but the text anchor no longer matches. |
| `unplaced` | The original object/path is unavailable, the file was deleted, or placement is ambiguous. |

The original snapshot keeps its coordinates even when text repeats. On another
snapshot, repeated text needs unambiguous context in both snapshots as well as
diff projection. Actual context lines (including blank lines) come from the
verified original blob; the stored quote fields are unchanged. Moves overlapping
diff hunks may be unplaced instead of guessed. Cross-path placement requires a
Git rename with no other newly introduced path in the comparison: another
addition or rename destination may be an alternative, so Git's pairing alone is
not trusted. Tracked renames can be followed in `WORKTREE`; untracked renames may
be unplaced. Placement does not certify that the note is still semantically
correct.

## CLI

After [building the workspace](../README.md#build-and-verify), use the installed
`source-annotations` bin or run `npm run --silent annotations -- <args>` from the root.

Commands and flags:

```text
list    [--ref <ref>] [--path <repo-relative-path>] [--include-resolved]
create  [--author-kind human|agent] [--author-name <name>]
        [--session-id <label>] [--model <label>]
update  [--id <uuid>] [--expected-revision <positive-integer>]
delete  [--id <uuid>] [--expected-revision <positive-integer>]
export
import
```

All commands accept `--cwd` (default: current directory), `--data-dir` and
`--help`. Put command-specific flags after the command. `list` defaults to
`HEAD`, excludes resolved notes, and accepts a repository-relative path filter.
Use `--ref WORKTREE` for live placement in trusted local repositories only.

Mutations read one JSON object from stdin:

| Command | Input |
| --- | --- |
| `create` | `ref`, `path`, `startLine`, `endLine`, `body`; optional `category`, `whitespace` and `author`. Without author metadata, the CLI records `{ "kind": "agent", "name": "local-agent" }`. |
| `update` | `id`, `expectedRevision` and at least one of `body`, `category`, `state`. |
| `delete` | `id` and `expectedRevision`. |
| `import` | A schema-1 `AnnotationExport` document. |

The ID and revision flags override those fields for update/delete; stdin is
still required. On revision conflict, re-read before deciding whether to retry.
Conflicting changes are not merged.

```sh
(umask 077; npm run --silent annotations -- --cwd /repo --data-dir /private/base export > /private/annotations.json)
npm run --silent annotations -- --cwd /other-repo --data-dir /private/other-base import < /private/annotations.json
```

Commands return one JSON result on stdout, or one JSON error on stderr with a
nonzero exit. Unknown flags and malformed or oversized stdin are rejected before
mutation. Help is plain text and does not access storage.

## Resource limits

| Resource | Limit |
| --- | --- |
| CLI mutation stdin | 1 MiB; import 17 MiB including framing/whitespace |
| Stored document / portable document | 16 MiB each |
| Records | 1,000 |
| UTF-8 bytes per body / path / quote field | 64 KiB / 4 KiB / 256 KiB |
| Original source | Complete regular UTF-8 blob, at most 512 KiB; no binary or truncated targets |
| Per-service expensive operations | Serialized; at most eight active/queued, ten-second queue age |
| Git work | 20 seconds and 4,096 commands aggregate; ten seconds per command |
| Resolver caches | Eight entries each for source/blob/patch; cached loops still check the budget |

Budget exhaustion refuses the operation, not a partial set of verified placements.
For mutations, the Git budget ends before the writer lock and publication; a
budget refusal means the mutation did not publish. Service calls own their Git
budget and must not be wrapped in another `withGitBudget`. Node import checks
queue capacity before validating and taking a bounded snapshot of plain JSON
input. Large imports may need smaller batches even within the byte limit. The
merged store must still fit the stored-document limit. The
[shared Git runner](../packages/repository-core/README.md#bounds-and-refusals)
requires Git 2.45 or later, uses argument vectors and disables inherited
redirection, lazy object fetching, replacement objects and fsmonitor. These
controls are not an OS sandbox.

## Storage, identity, and portability

Storage is lazy. The service constructor or CLI `--data-dir` takes precedence
over `PI_WEBUI_ANNOTATIONS_DIR`, then `~/.local/share/pi-webui/annotations`. The
historical name is a storage contract, not an application dependency. The base
must be outside every checkout and `.git` ancestry. **Use an explicit disposable
private base for tests and experiments; never use a live store.**

The local namespace is the SHA-256 of Git's canonical `--git-common-dir`, so
linked worktrees share identity. The first write allocates a separate, portable
repository UUID. Import verifies each original commit, blob, path, range, quote,
fingerprint and whitespace policy against the receiving repository before
writing. It remaps `repositoryId`, skips identical existing records and rejects
duplicate input IDs or conflicting ID reuse. UUIDs, Git object IDs and
fingerprints are canonicalized to lowercase. The receiving repository must
contain the original Git objects.

Each namespace contains one `annotations.json` with `schemaVersion`,
`repositoryId` and `annotations`; there is no sidecar or write on read.
Existing store directories must be `0700`, files `0600`. Writers use an exclusive
sibling `<namespace>.lock` directory and atomic private temporary-file rename.
Readers ignore recognized private `annotations.json.<uuid>.tmp` files. Unknown
files, symlinks, malformed records, duplicate IDs and cross-repository records
fail closed. The service does not silently change existing permissions.

### Recovery and privacy

Readers briefly retry unpublished first writes. If an error says changes were
published, do not retry the mutation: re-read the store to confirm its state.
A failed post-publication check or lock cleanup does not undo the rename. If a
lock stays busy, confirm all relevant writers are stopped before manually
removing a stale lock. Do not delete `annotations.json` to clear a lock. If an
existing namespace is missing its committed document (including after
interrupted initialization), recovery is manual: restore a known-good backup.
Temporaries are never promoted and data is never reconstructed automatically.
Losing the entire namespace can look like
a fresh install.

Canonical roots are fixed on first access, with later symlink replacements
rejected. No-follow final opens and bounded reads are not complete isolation
against same-user ancestor races. Failures remain visible. Back up the private
base while writers are stopped; Git commits are not annotation backups. Exports
contain source quotes and prose. Trusted processes, administrators, filesystem
snapshots and machine backups can still see private data.

## Client integration

Bind `AnnotationClient` from `@jpahd/source-annotations/contracts` to a host-scoped
service or bridge; the service additionally offers import/export. See the
[client example](../packages/source-annotations/README.md#neutral-contracts-contracts).
The host supplies authenticated identity, repository scope and read/write
authority. Read-only UI is not authorization. Keep bodies and quotes out of
ordinary audit logs.

Chatworks supplies `@jpahd/chatworks/source-annotations`; editors can embed the
Node service or call a host-owned CLI/bridge. Repokit and git-chat supply no
annotation RPC, and notes must not be automatically uploaded or synchronized.
Clients should show the requested ref/side, keep stale/unplaced notes separate
from current source coordinates, and surface revision conflicts.

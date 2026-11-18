# Optional working-tree reads

`@jpahd/repository-core/workspace` provides read-only access to **live working
trees** with Node 22+ and Git 2.45+. The immutable root entry does not reexport it.

```js
import {
  getWorkspaceStatus,
  captureWorkspaceDiffs,
  getWorkspaceFilePreview,
} from '@jpahd/repository-core/workspace';

const cwd = '/path/to/selected-repo';
const status = await getWorkspaceStatus(cwd);
const diffs = await captureWorkspaceDiffs(cwd, 'src/example.ts');
const preview = await getWorkspaceFilePreview(cwd, 'src/example.ts');
```

## Neutral API

Pass the host-authorized repository root as `cwd` so Git and helper-relative
paths agree.

- `getWorkspaceStatus(cwd): Promise<WorkspaceStatus>` returns `isGit`, `branch`,
  optional `head`, and `files`. A nonzero status-command exit returns
  `{ isGit: false, branch: '', files: [] }`; this is not a diagnostic distinction
  between all Git failures. An unborn branch has no `head`; an empty branch name
  is reported as `detached`. Timeouts, metadata overflow and invalid UTF-8
  metadata throw.
- `WorkspaceFile` has `path`, optional `fromPath`, porcelain `status`, `bucket`,
  and optional `additions`/`deletions`. A partially staged file produces separate
  staged and unstaged rows; an unmerged file produces one conflicted row. Binary
  numstat markers do not become invented numeric line counts. Failed secondary
  numstat commands leave counts absent.
- `ChangeBucket` is `'staged' | 'unstaged' | 'untracked' | 'conflicted'`.
- `getWorkspaceDiff(cwd, path, bucket)` returns `{ rawDiff, truncated }`. Staged
  reads compare the index, unstaged reads compare the working tree, conflicts
  use Git's normal conflict diff, and untracked reads use `git diff --no-index`
  against `/dev/null` (exit 1 means a successful difference). Git binary patches
  are retained. External diff and textconv are disabled. A rename selected only
  by its destination returns the destination/addition view, not a
  promise to return a full two-path rename patch.
- `captureWorkspaceDiffs(cwd, path): Promise<WorkspaceCapturedDiff[]>` first reads
  status and captures each matching row. If status is unavailable it rejects;
  `[]` means the path had no matching row in a successful status read. Rows
  contain `{ path, bucket, rawDiff, truncated }` with no host metadata.
- `listWorkspaceDirectory(cwd, path): Promise<WorkspaceTreeEntry[]>` returns
  `{ name, type: 'file' | 'directory' | 'symlink', size }`, directories first,
  then locale-sorted names (code-unit tie-break for equal collation). Within the
  scan budget, it returns the first **500** sorted entries, without continuation
  or a truncation flag. `size` is `lstat` metadata, including for symlinks.
  `''`/`'.'` means the root. Listings omit real directories named `.git`,
  `.pi-webui`, and `node_modules`. **The `.pi-webui` exclusion is only a
  compatibility listing filter, not a protected data store or access policy.**
  Direct reads and Git status/diffs do not apply that filter.
- `getWorkspaceFilePreview(cwd, path): Promise<WorkspaceFilePreview>` returns
  `{ path, content, size, binary, truncated, language? }`. `path` is relative;
  `language` is only the lowercased extension. NUL or invalid UTF-8 yields
  `binary: true` and empty content. A cut UTF-8 suffix in a truncated preview is
  omitted, not replaced or classified as binary. `size` is stat-time size.
- `parsePorcelain(raw)` and `parseNumstat(raw)` expose NUL-delimited
  porcelain-v1/numstat parsers. They are convenience parsers for Git output, not
  strict validators of hostile arbitrary metadata.

Diff paths are nonempty relative paths. Capture and preview also accept absolute
paths lexically inside `cwd`. Directory paths must be relative. NUL, unpaired
UTF-16 surrogates and lexical escapes outside the selected root are rejected.
Git selection uses global
`--literal-pathspecs`, not merely `--`: glob characters and `:(...)` in filenames
cannot select sibling files. This does not prohibit explicitly selected directory
paths from yielding multi-file diffs.

## Bounds and limitations

- Diffs read up to **2 MiB + 1 byte**, then clip to **2 MiB** and flag truncation.
  Decoding may replace invalid or cut UTF-8; this is not a byte-preserving patch
  transport, and truncated patches may not apply.
- Previews read up to **256 KiB + 1 byte** and return at most **256 KiB** of source
  bytes before decoding. Truncation uses stat-time size, which can become stale.
- Git metadata stdout is capped at **8 MiB**, stderr at **64 KiB**, and each
  command at **10 seconds**. Metadata overflow refuses; it does not return a
  partial inventory. These limits do not bound an entire workspace operation.
- Directory scans count **all entries**, including excluded directories. Entry
  **5,001** triggers `Workspace directory scan limit exceeded (5000 entries)`
  and closes the iterator without returning a partial list. A scanned entry
  with an undecodable name also rejects the listing. The 32-entry
  `opendir` buffer and OS may read ahead. Only after a successful scan are the
  first **500** sorted visible entries passed to `lstat`, at most **8** at a time
  per call. A failed batch settles before it throws; no later batch starts.

Listing and previews check lexical and realpath containment, not a stable chain
of directory descriptors. Symlink swaps and ancestor replacement remain possible.
Diff selection has lexical containment only. Status, counts, diffs, enumeration,
metadata and content are separate live observations, not an atomic snapshot or
mutation lock; files can change or disappear between them.

The Git helper and untracked diffs use POSIX-style null paths. These APIs provide
no OS sandbox, authorization, secret filtering or hostile-repository containment.
Native Git operations require trusted repository-local configuration; configured
filters are not isolated. Output and metadata caps do not bound all Git, OS or
concurrent caller work.

See the package [build commands](../README.md#build-and-verify).

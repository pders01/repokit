---
title: Reading a repository
description: Read a file at a Git commit and compare it with a working-tree preview.
---

[`@jpahd/repository-core`](/api/repository-core/overview/) reads Git objects
from a local repository. Its root entry reads committed content. The
[`/workspace` entry](/api/workspace/overview/) reads the index and working
tree, including changes you haven't committed.

## Compare a file with HEAD

Use Node.js 22+ and Git 2.45+ with a trusted checkout. The packages are
unpublished. From the Repokit root, build the workspaces:

```sh
npm ci --ignore-scripts
npm run build
```

Save the following code as `read.mjs` in the Repokit root, then run
`node read.mjs`:

```js
import { getRepositoryFile } from "@jpahd/repository-core";
import { getWorkspaceFilePreview } from "@jpahd/repository-core/workspace";

const cwd = process.cwd();
const path = "README.md";
const committed = await getRepositoryFile(cwd, path, "HEAD");
const live = await getWorkspaceFilePreview(cwd, path);

console.log("Commit:", committed.ref);
console.log("Blob:", committed.objectId);

if (committed.binary || live.binary) {
  console.log("No text comparison available");
} else if (committed.truncated || live.truncated) {
  console.log("At least one preview is incomplete");
} else {
  console.log("Same decoded text:", committed.content === live.content);
}
```

[`getRepositoryFile`](/api/repository-core/functions/getrepositoryfile/)
returns two IDs. `ref` identifies the commit and `objectId` identifies the
file contents. Edit `README.md` without committing and only the
[working-tree preview](/api/workspace/functions/getworkspacefilepreview/)
changes. Commit an unrelated file and the commit ID changes, but the blob ID
stays the same.

## Search and read the same revision

A branch can move between a search and a subsequent read. Use the commit ID
returned by the search instead of resolving the branch again. Replace the
contents of `read.mjs` with this example and run it again:

```js
import { getRepositoryFile, searchRepositoryFiles } from "@jpahd/repository-core";

const cwd = process.cwd();
const result = await searchRepositoryFiles(cwd, "README", "HEAD");
const [path] = result.paths;

if (path !== undefined) {
  const file = await getRepositoryFile(cwd, path, result.ref);
  console.log(file.path, file.size);
} else {
  console.log(result.incomplete ? "No match in scanned paths" : "No match");
}
```

[`searchRepositoryFiles`](/api/repository-core/functions/searchrepositoryfiles/)
matches regular file paths, not file contents. The two flags describe different limits:

- `truncated`: more than 100 matches were found. Only the first 100 are returned.
- `incomplete`: the scan stopped before the end of the tree. It examines at
  most 2 MiB of listing data and 50,000 entries. An empty list doesn’t rule
  out a match later in the tree.

Both can be true. Repeating the same bounded search isn't pagination.

## Interpret the result

- **Empty text:** Check `binary` first. Invalid UTF-8 or a NUL byte can yield
  an empty `content` string even though the file has bytes.
- **Partial text:** Commit previews retain up to 512 KiB and working-tree
  previews up to 256 KiB. A matching prefix doesn't establish file equality.
- **Unavailable object:** A missing object rejects the read. Native reads use
  `--no-lazy-fetch`; they don't fetch missing objects from a partial clone.
- **Concurrent edit:** Workspace status and file reads are separate observations.
  A file can change or disappear between calls. Use a commit for a repeatable read.

The caller chooses and authorizes the repository. Local Git configuration and
filters must be trusted. Path checks and output limits do not isolate an
untrusted checkout.

To attach a private note to the lines you read, see
[Annotating source](/source-annotations/). The
[repository API reference](/api/overview/) also covers history, diffs, blame,
and lower-level Git and stream functions.

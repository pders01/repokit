---
title: Reading a repository
description: Why Repokit keeps track of the version you read, and how to compare a committed file with local edits.
---

Repokit is a set of JavaScript and TypeScript libraries for reading Git
repositories, keeping private notes on code and choosing what to share with
an agent.

## Why Repokit?

In several projects, I've tried to use Git to give coding agents better
context about a codebase. None of those projects turned into a tool I
wanted to use day to day.

Some of the pieces were worth keeping, though. As the projects changed,
I made a point of holding on to the abstractions that seemed to work.

Repokit is my attempt to make those pieces easy to use in other projects.
I want to be able to pick the libraries I need for the next experiment
without having to rebuild the same foundation every time.

## Run the examples

The two examples below use only `@jpahd/repository-core`. You'll compare
the committed README with the copy on disk, then search for a file and read
it at the same commit.

Use Node.js 22+, npm and Git 2.45+. The packages aren't published to npm.
Run these commands once in a trusted [Repokit checkout](https://github.com/pders01/repokit):

```sh
npm ci --ignore-scripts
npm run build
```

For an example that combines three packages, run
`node examples/repository-review.mjs`. It creates a temporary repository,
[follows a note after an edit](/source-annotations/) and checks that a
[prompt built from the original file](/context-records/) cites that version
without including the note.

## Compare a file with HEAD

To see the last committed README once, `git show HEAD:README.md` is enough.
To compare it with local edits and refer back to it later, keep the commit ID.

`HEAD` normally identifies the commit you have checked out. The **working
tree** is the set of files on disk, including uncommitted edits.
[`@jpahd/repository-core`](/api/repository-core/overview/) reads the committed
version; its [workspace functions](/api/workspace/overview/) read local state.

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
returns two IDs. `ref` identifies the commit. `objectId` identifies the
**blob**, the Git object that stores the file's bytes. Committing a change
to another file changes the commit ID but leaves this blob ID alone.

On a clean checkout the example prints `Same decoded text: true`. Edit the
README without committing and run the script again. Only the
[working-tree preview](/api/workspace/functions/getworkspacefilepreview/)
changes. To reopen the version you reviewed, save the repository, path and
commit ID together.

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

Your application decides who can read each repository. Git can run filters
configured in the checkout, so only use native reads on repositories you trust.

## Local and remote reads

For a local tool, the [repository API](/api/overview/) runs Git from Node.js.
You don't need a server. If another process owns the checkout, a
[history reader](/commits-core/) can instead request pages from
[git-chat](/commits-adapters/). That connection doesn't give it access to
your private notes.

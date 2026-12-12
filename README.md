# Repokit

Repokit is a set of JavaScript and TypeScript libraries for building tools
that read Git repositories. You can use them to browse history, keep private
notes on code and choose which source text to share with an agent.

## Why Repokit?

In several projects, I've tried to use Git to give coding agents better
context about a codebase. None of those projects turned into a tool I
wanted to use day to day.

Some of the pieces were worth keeping, though. As the projects changed,
I made a point of holding on to the abstractions that seemed to work.

Repokit is my attempt to make those pieces easy to use in other projects.
I want to be able to pick the libraries I need for the next experiment
without having to rebuild the same foundation every time.

If you're trying out a file picker, you might only need `repository-core`.
The [repository review example](examples/repository-review.mjs) shows how
three packages work together to follow a private note as the code moves
and keep a prompt citation tied to the original file.

## Packages

The packages are MIT-licensed, experimental and not published to npm.
Use just the entries you need.

| Package | What it does | Runtime |
| --- | --- | --- |
| [@jpahd/repository-core](packages/repository-core/README.md) | Read committed files and compare them with local edits | Node 22+, Git 2.45+ |
| [@jpahd/source-annotations](packages/source-annotations/README.md) | Store private notes and find the annotated lines after edits | Node 22+, Git 2.45+ |
| [@jpahd/context-records](packages/context-records/README.md) | Build a prompt from selected records and trace its citations | Standard ESM |
| [@jpahd/commits-core](packages/commits-core/README.md) | Page through history and inspect commits without a UI | Standard ESM |
| [@jpahd/commits-adapters](packages/commits-adapters/README.md) | Connect the history reader to git-chat | Standard ESM; Connect/Protobuf peers |
| [@jpahd/git-chat-protocol](packages/git-chat-protocol/README.md) | Encode git-chat messages and inspect RPC signatures | Standard ESM; Protobuf |

Node applications can read a trusted checkout directly. For remote reads,
git-chat provides a [different set of operations](docs/compatibility.md).
It does not store or synchronize private annotations. Browser components
live in Chatworks. Your application chooses the repository and enforces access
in either case. Native Git reads can run locally configured filters, so use
them only with repositories and configuration you trust.

## Build and verify

Use Node.js 22+, npm and Git 2.45+ to build and test the workspace.
Native reads use `--no-lazy-fetch` so Git won't silently download missing
objects from a partial clone.

```sh
npm ci --ignore-scripts
npm run verify
```

`verify` builds in dependency order, checks types, runs Node tests and tests real
npm tarballs. Run `npm run build`, `npm run check` or `npm test` for individual
checks; `npm run test:packed` requires built output.

## Consume compiled packages

After building, run this from the checkout root in a Node ES module. Use
the returned commit ID for later reads if you want to see the same version.

```js
import { getRepositoryFile } from '@jpahd/repository-core';

const file = await getRepositoryFile(process.cwd(), 'README.md', 'HEAD');
console.log(file.ref, file.objectId);
```

### Export six tarballs

In a clean checkout of the selected full Repokit commit SHA, install as above,
then verify and pack into an empty directory outside the checkout:

```sh
npm run verify
ARTIFACTS=/absolute/path/to/empty/repokit-bundle
mkdir -p "$ARTIFACTS"
npm pack --workspaces --ignore-scripts --offline --pack-destination "$ARTIFACTS"
```

Install the compiled packages with their declared dependencies and peers.
Chatworks development tooling requires all six archives. Verify the packages in
the consuming project and [use one copy of Protobuf and Connect](docs/compatibility.md#runtime-and-types).

## Annotation CLI

```sh
npm run --silent annotations -- --cwd /repo --data-dir /private/disposable-base list
```

The installed binary is `source-annotations`. For development, always set an
explicit disposable data directory outside checkouts and `.git` ancestry.
See [CLI, storage defaults and recovery](docs/annotations.md).

## Documentation

The [Starlight site](docs/site/) pairs guides with API references generated
by TypeDoc from the packages' public entry points:

- [Reading a repository](docs/site/src/content/docs/index.md)
- [Annotating source](docs/site/src/content/docs/source-annotations/index.md)
- [Building context from approved records](docs/site/src/content/docs/context-records/index.md)
- [Reading commit history](docs/site/src/content/docs/commits-core/index.md)
- [Connecting a reader to git-chat](docs/site/src/content/docs/commits-adapters/index.md)
- [Using git-chat protocol descriptors](docs/site/src/content/docs/git-chat-protocol/index.md)

Use Node 22.23.4+ and build the workspace after the root install so TypeDoc
can resolve compiled dependencies between packages:

```sh
npm run build
npm ci --prefix docs/site --ignore-scripts
npm run docs        # http://127.0.0.1:4173/
npm run docs:build  # static site and search index in docs/site/dist/
npm --prefix docs/site run preview  # preview the build with search
```

The production build checks internal links and heading anchors. To preview
the GitHub Pages version, set `DOCS_URL` for both commands:

```sh
DOCS_URL=https://pders01.github.io/repokit/ npm run docs:build
DOCS_URL=https://pders01.github.io/repokit/ npm --prefix docs/site run preview
```

Open <http://127.0.0.1:4173/repokit/>. Pull requests and pushes to `main`
check this build without publishing it. To publish, select **GitHub Actions**
as the Pages source, then manually run **Deploy documentation** on `main`.

Edit guides in `docs/site/src/content/docs/` and API comments in each package's
`src/` directory. Restart the dev server after changing comments. The generated
`api/` directories are replaced on each build.

Two examples run locally after `npm run build`:
`node examples/repository-review.mjs` creates a temporary Git repository, and
`node examples/commits-reader.mjs` simulates git-chat responses without a
server or credentials.

- [Architecture](docs/architecture.md)
- [Capabilities and compatibility](docs/compatibility.md)
- [Annotation schema, CLI and storage](docs/annotations.md)

## License

[MIT](LICENSE). Third-party licenses and notices apply.

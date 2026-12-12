# Repokit

Headless Node/ESM libraries for bounded Git reads, private source annotations,
source-linked context and git-chat integration. Packages are MIT-licensed,
private/unpublished, and have experimental APIs.

## Packages

| Package | Responsibility | Runtime |
| --- | --- | --- |
| [@jpahd/repository-core](packages/repository-core/README.md) | Native Git inspection, immutable source reads and mutable workspace previews | Node 22+, Git 2.45+ |
| [@jpahd/source-annotations](packages/source-annotations/README.md) | Private notes, Git anchoring, storage, import/export and JSON CLI | Node 22+, Git 2.45+ |
| [@jpahd/context-records](packages/context-records/README.md) | Provenance, chronology, grouping and bounded prompt selection | Standard ESM |
| [@jpahd/commits-core](packages/commits-core/README.md) | Commit-reading contracts and presentation-independent reader state | Standard ESM |
| [@jpahd/commits-adapters](packages/commits-adapters/README.md) | Read-only git-chat Commits provider and transport helpers | Standard ESM; Connect/Protobuf peers |
| [@jpahd/git-chat-protocol](packages/git-chat-protocol/README.md) | Generated git-chat message and service descriptors | Standard ESM; Protobuf |

Native Node APIs and git-chat RPC expose different [capabilities](docs/compatibility.md).
Chatworks supplies browser UI; hosts supply repository selection and authority.
Native Git operations require trusted repository-local Git configuration; they
are not a sandbox and do not isolate configured filters.

## Build and verify

Requirements: Node.js 22+, npm and native Git 2.45+. Native reads pass
`--no-lazy-fetch` so older Git refuses instead of attempting a lazy fetch.

```sh
npm ci --ignore-scripts
npm run verify
```

`verify` builds in dependency order, checks types, runs Node tests and tests real
npm tarballs. Run `npm run build`, `npm run check` or `npm test` for individual
checks; `npm run test:packed` requires built output.

## Consume compiled packages

Import compiled public exports, with declared dependencies and peers. Portable
contracts and state can be used separately from native Node/Git entries.

```js
import { getRepositoryFile } from '@jpahd/repository-core';

const file = await getRepositoryFile('/path/to/repository', 'README.md', 'HEAD');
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

Supply the six npm archives and their third-party dependencies to consumers.
Chatworks development tooling requires the complete set. Validate the artifacts in
the consuming project and [deduplicate wire dependencies](docs/compatibility.md#runtime-and-types).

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

Edit guides in `docs/site/src/content/docs/` and API comments in each package's
`src/` directory. Restart the dev server after changing comments. The generated
`api/` directories are replaced on each build.

After `npm run build`, run `node examples/repository-review.mjs` to follow a private
note and a pinned citation across a branch move in a disposable repository.
Run `node examples/commits-reader.mjs` to exercise git-chat pagination and
patch state with an in-process wire fixture (no server or credentials required).

- [Architecture](docs/architecture.md)
- [Capabilities and compatibility](docs/compatibility.md)
- [Annotation schema, CLI and storage](docs/annotations.md)

## License

[MIT](LICENSE). Third-party licenses and notices apply.

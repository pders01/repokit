# @jpahd/source-annotations

Private/unpublished ESM for annotation storage, Git anchoring and a JSON CLI.
Requires Node 22+ and Git 2.45+. Its only runtime package dependency is
`@jpahd/repository-core`, through its `/git` entry. [MIT](LICENSE).

## Build and checks

From this directory, after the workspace install and repository-core build:

```sh
npm run build
npm run check
npm run check:contracts
npm test
```

Build before testing or checking contracts. Native entries need Node types.

## Service and resolver (`.`)

```ts
import { AnnotationService } from "@jpahd/source-annotations";

const service = new AnnotationService("/private/base");
const notes = await service.list("/repo", { ref: "HEAD" });
const note = await service.create("/repo", {
  ref: "HEAD", path: "src/example.ts", startLine: 1, endLine: 2,
  body: "Explains this conversion boundary.",
}, { kind: "human", name: "Reader" });
await service.update("/repo", {
  id: note.id, expectedRevision: note.revision, state: "resolved",
});
```

`AnnotationService` exposes `list(cwd, query?)`,
`create(cwd, input, author)`, `update(cwd, input)`,
`delete(cwd, id, expectedRevision)`, `export(cwd)` and `import(cwd, document)`.
The root also exports `gitRepositoryKey`, `resolveAnnotationRef`,
`createGitTarget` and `createGitResolver`. Resolve within an explicitly requested
repository; original targets must be immutable Git commits. `WORKTREE` is only a
listing projection and requires trusted local Git configuration and attributes.
Placement never mutates an original target, and ambiguity remains unplaced rather
than silently choosing a match.

## Neutral contracts (`./contracts`)

This type-only entry exports the portable types and `AnnotationClient` without
runtime imports, DOM or Node declarations. Bind the four client operations to a
host-selected repository and author:

```ts
import type { AnnotationClient } from "@jpahd/source-annotations/contracts";

const client: AnnotationClient = {
  list: (query) => service.list(cwd, query),
  create: (input) => service.create(cwd, input, author),
  update: (input) => service.update(cwd, input),
  delete: ({ id, expectedRevision }) => service.delete(cwd, id, expectedRevision),
};
```

Hosts bind request scope, authentication and transport. The author's optional
`sessionId` is portable attribution, not a routing scope or authenticated identity.

## JSON CLI (`./cli` and `source-annotations` bin)

The installed binary is `source-annotations`; use `--help` for flags. Commands
are `list`, `create`, `update`, `delete`, `export`, and `import`.
`./cli` exports `parseAnnotationArgs`, throwing `main(args?, usage?)`, and
`runAnnotationCli(args?, usage?)`, which reports JSON failures on stderr and sets
`process.exitCode = 1`. Importing the module does not run it.

## Storage compatibility and safeguards

The schema-1 base comes from the service constructor or CLI `--data-dir`, then
`PI_WEBUI_ANNOTATIONS_DIR`, then `~/.local/share/pi-webui/annotations`. Access is
lazy. The canonical Git common directory selects one namespace and
`annotations.json`; linked worktrees share it. The first write allocates the
portable repository UUID.

Use a disposable private base for development, outside checkouts and `.git`
ancestry. Store directories must be `0700` and files `0600`. An exclusive writer
lock and atomic rename protect publication; unsafe or corrupt storage fails closed.
If a mutation reports that changes were published despite a later failure, re-read
storage instead of retrying the mutation. Update/delete require the current revision. Import verifies anchors and rejects
conflicting IDs; export/import are explicit, not synchronization. Keep exports
private and back up with writers stopped. See the
[annotation guide](../../docs/annotations.md) for CLI inputs, resource limits
and recovery. These safeguards are not an OS sandbox.

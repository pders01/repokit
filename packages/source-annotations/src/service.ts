import { createHash } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  readdir,
  rename,
  rmdir,
  unlink,
  writeFile,
} from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import { homedir } from "node:os";
import { assertGitBudget, withGitBudget } from "@jpahd/repository-core/git";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { types } from "node:util";
import type {
  AnnotationAuthor,
  AnnotationCategory,
  AnnotationCreate,
  AnnotationExport,
  AnnotationList,
  AnnotationQuery,
  AnnotationState,
  AnnotationUpdate,
  GitAnnotationTarget,
  ResolvedAnnotation,
  SourceAnnotation,
} from "./contracts.js";
import {
  createGitResolver,
  createGitTarget,
  gitRepositoryKey,
  resolveAnnotationRef,
} from "./git-target.js";

/**
 * The store is deliberately a single bounded JSON document per repository.  A
 * namespace which has never been written gets a deterministic display id;
 * the UUID is allocated, atomically, by the first write (including import).
 */
const SCHEMA_VERSION = 1;
const MAX_RECORDS = 1_000;
const MAX_BODY_BYTES = 64 * 1024;
const MAX_PATH_BYTES = 4 * 1024;
const MAX_QUOTE_BYTES = 256 * 1024;
const MAX_FILE_BYTES = 16 * 1024 * 1024;
const MAX_EXPORT_BYTES = 16 * 1024 * 1024;
const INITIALIZATION_RETRY_MS = 1_000;
const INITIALIZATION_RETRY_DELAY_MS = 10;
const MAX_LINE = 10_000_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;
const FINGERPRINT = /^[0-9a-f]{64}$/i;
const ANNOTATION_TEMP = /^annotations\.json\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/i;

type StoredDocument = {
  schemaVersion: 1;
  repositoryId: string;
  annotations: SourceAnnotation[];
};

/**
 * Store private annotations separately from the checkout. The canonical Git
 * common directory selects the local namespace, so linked worktrees share notes.
 * The caller must authorize the repository and decide who may read or write.
 *
 * Each service serializes list, create, export and import operations. At most
 * eight can be running or waiting, with a ten-second queue limit. Operations
 * manage their own Git budgets (20 seconds and 4,096 commands); do not wrap
 * them in `withGitBudget`. A budget refusal precedes publication.
 *
 * Writes use an exclusive lock and atomic rename. If an error reports that
 * changes were published, re-read before doing anything else. A cleanup error
 * does not roll back the write.
 */
export class AnnotationService {
  private base: string;
  private baseCanonicalized = false;
  // Keep expensive Git-backed operations from piling up within one service;
  // separate service instances still coordinate through the filesystem lock.
  private expensiveTail: Promise<void> = Promise.resolve();
  private expensivePending = 0;

  /**
   * Choose the storage root without opening or creating it.
   * @param configuredBase - Private directory outside Git checkouts and .git
   * directories. If omitted or blank, use `PI_WEBUI_ANNOTATIONS_DIR`, then
   * `~/.local/share/pi-webui/annotations`. Existing store directories must
   * have mode 0700 and files 0600.
   */
  constructor(configuredBase?: string) {
    const requested = configuredBase?.trim() || process.env.PI_WEBUI_ANNOTATIONS_DIR?.trim()
      || resolve(homedir(), ".local/share/pi-webui/annotations");
    // Defer filesystem and repository-policy validation until an annotation
    // operation actually needs the store. Optional storage must not block
    // unrelated server startup.
    if (!requested) throw new Error("Annotation storage directory is empty");
    this.base = resolve(requested);
  }

  /**
   * Compute placements without changing the saved notes or creating a store.
   * @param cwd - Repository or linked worktree selected by the host.
   * @param query - Defaults to open notes at HEAD. Use `includeResolved: true`
   * when checking whether a note was resolved or deleted.
   * @returns Stored targets with separate placements at one resolved ref.
   * A missing or ambiguous anchor can produce an unplaced item.
   * @throws If the requested ref cannot be resolved, storage cannot be read
   * safely or the work budget expires. Budget exhaustion is not a partial list.
   */
  async list(cwd: string, query: AnnotationQuery = {}): Promise<AnnotationList> {
    assertQuery(query);
    return this.withExpensiveGuard(() => withGitBudget(async () => {
      const context = await this.context(cwd);
      const stored = await this.loadForReader(context);
      const repositoryId = stored?.repositoryId || context.displayId;
      const ref = await resolveAnnotationRef(cwd, query.ref);
      const resolver = await createGitResolver(cwd, ref);
      const candidates = (stored?.annotations || []).filter((annotation) =>
        query.includeResolved || annotation.state !== "resolved");
      const items: ResolvedAnnotation[] = [];
      for (const annotation of candidates) {
        assertGitBudget();
        const placement = await resolver(annotation.target);
        // A known projection owns path filtering. Falling back to the original
        // path for an unplaced target keeps old notes discoverable, while a
        // rename cannot make a note appear under a reused old path.
        const projectedPath = placement.path ?? annotation.target.path;
        if (query.path !== undefined && projectedPath !== query.path) continue;
        items.push({ annotation: clone(annotation), placement });
      }
      return { repositoryId, ref, items };
    }));
  }

  /**
   * Attach a note to committed source, not to the current contents of a live file.
   * @param cwd - Repository containing the original Git objects.
   * @param input - Use the full commit ID from the source read and a one-based,
   * inclusive range. The default category is `explanation`.
   * @param author - Attribution chosen by the host, not proof of identity.
   * @returns An open note at revision 1 with its original quote and fingerprint.
   * @throws For WORKTREE, an invalid range, a non-text or oversized source,
   * or a storage limit violation. The store holds at most 1,000 records
   * and the complete document must fit in 16 MiB.
   */
  async create(cwd: string, input: AnnotationCreate, author: AnnotationAuthor): Promise<SourceAnnotation> {
    assertCreate(input);
    assertAuthor(author);
    return this.withExpensiveGuard(async () => {
      // Let the budget finish (including its final deadline check) before any
      // filesystem mutation. Publication cannot be refused by an expired budget.
      const { target, context } = await withGitBudget(async () => {
        const target = await createGitTarget(cwd, {
          ref: input.ref,
          path: input.path,
          startLine: input.startLine,
          endLine: input.endLine,
          whitespace: input.whitespace,
        });
        assertTarget(target);
        return { target, context: await this.context(cwd) };
      });
      return this.withLock(context, async (markPublished) => {
        const { document, initialize } = await this.loadOrCreate(context);
        if (document.annotations.length >= MAX_RECORDS) throw new Error("Annotation record limit exceeded");
        const now = new Date().toISOString();
        const annotation: SourceAnnotation = {
          id: crypto.randomUUID(),
          repositoryId: document.repositoryId,
          revision: 1,
          createdAt: now,
          updatedAt: now,
          author: clone(author),
          body: input.body,
          category: input.category || "explanation",
          state: "open",
          target: clone(target),
        };
        assertAnnotation(annotation);
        document.annotations.push(annotation);
        await this.save(context, document, markPublished, initialize);
        return clone(annotation);
      });
    });
  }

  /**
   * Edit the note without moving its anchor. Set state to `resolved` to
   * hide it from default lists without deleting it.
   * @param cwd - Repository whose namespace holds the note.
   * @param input - ID, expected revision and at least one changed field.
   * @returns The saved note with its revision incremented by one.
   * @throws If the note is missing or its revision changed. Re-read and
   * compare with the pending edit instead of retrying with a newer number.
   */
  async update(cwd: string, input: AnnotationUpdate): Promise<SourceAnnotation> {
    assertUpdate(input);
    const id = normalizeId(input.id);
    const context = await withGitBudget(() => this.context(cwd));
    return this.withLock(context, async (markPublished) => {
      const document = await this.load(context);
      if (!document) throw new Error("Annotation not found");
      const index = document.annotations.findIndex((candidate) => candidate.id === id);
      if (index < 0) throw new Error("Annotation not found");
      const current = document.annotations[index]!;
      if (current.revision !== input.expectedRevision) throw new Error("Annotation revision conflict");
      const updated: SourceAnnotation = {
        ...current,
        ...(input.body === undefined ? {} : { body: input.body }),
        ...(input.category === undefined ? {} : { category: input.category }),
        ...(input.state === undefined ? {} : { state: input.state }),
        revision: current.revision + 1,
        updatedAt: new Date().toISOString(),
      };
      assertAnnotation(updated);
      document.annotations[index] = updated;
      await this.save(context, document, markPublished);
      return clone(updated);
    });
  }

  /**
   * Permanently remove a note from this store. Resolving a note is reversible;
   * deletion is not.
   * @param cwd - Repository whose namespace holds the note.
   * @param id - Annotation UUID.
   * @param expectedRevision - Revision observed when deciding to delete.
   * @throws If the note is missing or the stored revision differs.
   */
  async delete(cwd: string, id: string, expectedRevision: number): Promise<{ deleted: true }> {
    assertId(id);
    assertRevision(expectedRevision);
    const normalizedId = normalizeId(id);
    const context = await withGitBudget(() => this.context(cwd));
    return this.withLock(context, async (markPublished) => {
      const document = await this.load(context);
      if (!document) throw new Error("Annotation not found");
      const index = document.annotations.findIndex((candidate) => candidate.id === normalizedId);
      if (index < 0) throw new Error("Annotation not found");
      if (document.annotations[index]!.revision !== expectedRevision) throw new Error("Annotation revision conflict");
      document.annotations.splice(index, 1);
      await this.save(context, document, markPublished);
      return { deleted: true };
    });
  }

  /**
   * Read all notes, including resolved ones, without computing placements.
   * @param cwd - Repository to export.
   * @returns A private schema-1 document. Before the first write, each call
   * returns an empty export with a fresh UUID without initializing storage.
   * @throws If the document exceeds 16 MiB or storage is unsafe or malformed.
   */
  async export(cwd: string): Promise<AnnotationExport> {
    return this.withExpensiveGuard(() => withGitBudget(async () => {
      const context = await this.context(cwd);
      const document = await this.loadForReader(context);
      const result: AnnotationExport = {
        schemaVersion: 1,
        // Lists may use a deterministic ephemeral display id, but a portable
        // empty export must carry a logical UUID rather than a namespace hash.
        repository: { id: document?.repositoryId || crypto.randomUUID() },
        annotations: document?.annotations || [],
      };
      const bytes = Buffer.byteLength(JSON.stringify(result), "utf8");
      if (bytes > MAX_EXPORT_BYTES) throw new Error("Annotation export limit exceeded");
      return result;
    }));
  }

  /**
   * Verify original anchors against local Git objects before taking the write
   * lock. Imported records keep their annotation IDs but adopt the receiving
   * store's repository UUID.
   * @param cwd - Destination repository containing the original commits and blobs.
   * @param document - Plain JSON data in the format returned by {@link AnnotationService.export}.
   * @returns Counts of added records and identical records skipped.
   * @throws For invalid data, duplicate input IDs, conflicting existing IDs,
   * unverifiable anchors or exceeded limits. Import does not merge edits.
   */
  async import(cwd: string, document: unknown): Promise<{ imported: number; skipped: number }> {
    // Check admission before the bounded, synchronous snapshot. Like the other
    // operations, import takes its queue slot before its first await.
    this.assertExpensiveCapacity();
    const incoming = parseExport(document);
    return this.withExpensiveGuard(async () => {
      const context = await withGitBudget(async () => {
        const context = await this.context(cwd);
        // Verify before taking the write lock or allocating a repository UUID.
        for (const original of incoming.annotations) {
          assertGitBudget();
          const target = await createGitTarget(cwd, {
            ref: original.target.commit,
            path: original.target.path,
            startLine: original.target.startLine,
            endLine: original.target.endLine,
            whitespace: original.target.whitespace,
          });
          assertTarget(target);
          if (!sameTarget(target, original.target)) throw new Error(`Import anchor verification failed for ${original.id}`);
        }
        return context;
      });

      return this.withLock(context, async (markPublished) => {
        const { document: local, initialize } = await this.loadOrCreate(context);
        const byId = new Map(local.annotations.map((annotation) => [annotation.id, annotation]));
        let imported = 0;
        let skipped = 0;
        const additions: SourceAnnotation[] = [];
        for (const original of incoming.annotations) {
          const remapped = { ...original, repositoryId: local.repositoryId };
          const existing = byId.get(remapped.id);
          if (existing) {
            if (!sameJson(existing, remapped)) throw new Error(`Import annotation id collision: ${remapped.id}`);
            skipped++;
          } else {
            additions.push(remapped);
            byId.set(remapped.id, remapped);
            imported++;
          }
        }
        if (local.annotations.length + additions.length > MAX_RECORDS) throw new Error("Annotation record limit exceeded");
        if (initialize || additions.length > 0) {
          local.annotations.push(...additions);
          await this.save(context, local, markPublished, initialize);
        }
        return { imported, skipped };
      });
    });
  }

  private async context(cwd: string): Promise<Context> {
    const commonDirectory = await gitRepositoryKey(cwd);
    if (!isAbsolute(commonDirectory)) throw new Error("Git repository key must be absolute");
    // Resolve ordinary ancestor aliases (for example /tmp on macOS) only at
    // access time, while rejecting a configured final symlink.
    if (!this.baseCanonicalized) {
      this.base = canonicalPotentialPath(this.base);
      this.baseCanonicalized = true;
    }
    assertCanonicalPath(this.base);
    rejectGitAncestry(this.base);
    const namespace = createHash("sha256").update(commonDirectory).digest("hex");
    return {
      namespace,
      displayId: `namespace-${namespace}`,
      directory: join(this.base, namespace),
      annotationsPath: join(this.base, namespace, "annotations.json"),
      lockPath: join(this.base, `${namespace}.lock`),
    };
  }

  private async loadForReader(context: Context): Promise<StoredDocument | undefined> {
    const deadline = Date.now() + INITIALIZATION_RETRY_MS;
    const initial = await this.load(context).catch((error: unknown) => {
      if (!isMissingData(error)) throw error;
      return undefined;
    });
    if (initial) return initial;
    while (true) {
      const locked = await this.initializationLockActive(context);
      // Always load again after observing the lock: a first writer can publish
      // and unlock between the initial miss and this observation.
      try {
        const document = await this.load(context);
        if (document !== undefined || !locked) return document;
      } catch (error) {
        if (!isMissingData(error)) throw error;
        // A writer might have started after the unlocked probe. Recheck before
        // reporting missing committed data, including another possible handoff.
        if (!locked && !(await this.initializationLockActive(context))) return this.load(context);
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw busyInitializationError();
      await new Promise<void>((resolve) => setTimeout(resolve, Math.min(INITIALIZATION_RETRY_DELAY_MS, remaining)));
    }
  }

  private async load(context: Context): Promise<StoredDocument | undefined> {
    const baseState = await safeLstat(this.base);
    if (!baseState) return undefined;
    if (!baseState.isDirectory() || baseState.isSymbolicLink()) throw new Error("Annotation storage base is not a private directory");
    assertMode(baseState.mode, 0o700, "Annotation storage base");
    assertCanonicalPath(this.base);

    const namespaceState = await safeLstat(context.directory);
    if (!namespaceState) return undefined;
    if (!namespaceState.isDirectory() || namespaceState.isSymbolicLink()) throw new Error("Annotation namespace is not a private directory");
    assertMode(namespaceState.mode, 0o700, "Annotation namespace");
    assertCanonicalPath(context.directory);
    const names = await readdir(context.directory);
    let hasCommittedDocument = false;
    for (const name of names) {
      if (name === "annotations.json") {
        hasCommittedDocument = true;
        continue;
      }
      if (ANNOTATION_TEMP.test(name)) {
        // A crashed writer may leave a private temporary behind. It can never
        // be the committed document and is ignored; symlinks are fail-closed.
        const temporaryState = await safeLstat(join(context.directory, name));
        if (temporaryState && (!temporaryState.isFile() || temporaryState.isSymbolicLink())) {
          throw new Error("Annotation temporary file is not regular");
        }
        if (temporaryState) assertMode(temporaryState.mode, 0o600, "Annotation temporary file");
        continue;
      }
      throw new Error("Unknown annotation storage file");
    }
    if (!hasCommittedDocument) throw new Error("Annotation data is missing");
    return parseStored(await readJson(context.annotationsPath, MAX_FILE_BYTES));
  }

  private async loadOrCreate(context: Context): Promise<{ document: StoredDocument; initialize: boolean }> {
    const document = await this.load(context);
    if (document) return { document, initialize: false };
    return {
      document: { schemaVersion: 1, repositoryId: crypto.randomUUID(), annotations: [] },
      initialize: true,
    };
  }

  private async save(
    context: Context, document: StoredDocument, markPublished: () => void, initialize = false,
  ): Promise<void> {
    assertStored(document);
    const content = `${JSON.stringify(document)}\n`;
    if (Buffer.byteLength(content, "utf8") > MAX_FILE_BYTES) throw new Error("Annotation storage file is too large");
    if (initialize) {
      // Publish the UUID and initial records together. Refuse a namespace that
      // appeared after the read; an existing empty directory is not fresh data.
      assertCanonicalPath(context.directory);
      await mkdir(context.directory, { mode: 0o700 });
      if ((await readdir(context.directory)).length !== 0) {
        throw new Error("Annotation namespace was initialized concurrently");
      }
    }
    await writeAtomic(context.annotationsPath, content, markPublished);
  }

  private async initializationLockActive(context: Context): Promise<boolean> {
    const state = await safeLstat(context.lockPath);
    if (!state) return false;
    if (!state.isDirectory() || state.isSymbolicLink()) throw new Error("Annotation lock is not private");
    assertMode(state.mode, 0o700, "Annotation lock");
    return true;
  }

  private assertExpensiveCapacity(): void {
    if (this.expensivePending >= 8) throw new Error("Annotation service is busy; retry later");
  }

  private async withExpensiveGuard<T>(operation: () => Promise<T>): Promise<T> {
    this.assertExpensiveCapacity();
    this.expensivePending++;
    const queuedAt = performance.now();
    let release!: () => void;
    const previous = this.expensiveTail;
    this.expensiveTail = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try {
      if (performance.now() - queuedAt > 10_000) throw new Error("Annotation request expired while waiting; retry later");
      return await operation();
    } finally {
      this.expensivePending--;
      release();
    }
  }

  private async withLock<T>(context: Context, operation: (markPublished: () => void) => Promise<T>): Promise<T> {
    await ensurePrivateDirectory(this.base, true);
    try {
      await mkdir(context.lockPath, { mode: 0o700 });
    } catch (error) {
      if (isCode(error, "EEXIST")) {
        throw new Error("Annotation storage is busy; stale locks require manual recovery");
      }
      throw error;
    }
    let published = false;
    let failure: { error: unknown } | undefined;
    try {
      const lockState = await lstat(context.lockPath);
      if (!lockState.isDirectory() || lockState.isSymbolicLink()) throw new Error("Annotation lock is not private");
      assertMode(lockState.mode, 0o700, "Annotation lock");
      return await operation(() => { published = true; });
    } catch (error) {
      const reported = published
        ? new Error("Annotation changes were published, but a post-publication step failed; do not retry the mutation; re-read storage", { cause: error })
        : error;
      failure = { error: reported };
      throw reported;
    } finally {
      try {
        await rmdir(context.lockPath);
      } catch (error) {
        const status = published
          ? "Annotation changes were published; do not retry the mutation; re-read storage"
          : "No annotation changes were published";
        const original = failure ? `; operation error: ${failure.error instanceof Error ? failure.error.message : String(failure.error)}` : "";
        throw new Error(`Annotation lock cleanup failed. ${status}; stale locks require manual recovery${original}`, {
          cause: failure ? new AggregateError([failure.error, error]) : error,
        });
      }
    }
  }
}

interface Context {
  namespace: string;
  displayId: string;
  directory: string;
  annotationsPath: string;
  lockPath: string;
}

function assertCreate(input: AnnotationCreate): void {
  assertPlainObject(input, "Annotation create");
  assertKeys(input, ["ref", "path", "startLine", "endLine", "body", "category", "whitespace"]);
  assertRef(input.ref);
  assertPath(input.path);
  assertLine(input.startLine);
  assertLine(input.endLine);
  if (input.startLine > input.endLine) throw new Error("Annotation line range is invalid");
  assertBody(input.body);
  if (input.category !== undefined) assertCategory(input.category);
  if (input.whitespace !== undefined) assertWhitespace(input.whitespace);
}

function assertQuery(query: AnnotationQuery): void {
  assertPlainObject(query, "Annotation query");
  assertKeys(query, ["ref", "path", "includeResolved"]);
  if (query.ref !== undefined) assertRef(query.ref);
  if (query.path !== undefined) assertPath(query.path);
  if (query.includeResolved !== undefined && typeof query.includeResolved !== "boolean") throw new Error("Invalid includeResolved");
}

function assertUpdate(input: AnnotationUpdate): void {
  assertPlainObject(input, "Annotation update");
  assertKeys(input, ["id", "expectedRevision", "body", "category", "state"]);
  assertId(input.id);
  assertRevision(input.expectedRevision);
  if (input.body !== undefined) assertBody(input.body);
  if (input.category !== undefined) assertCategory(input.category);
  if (input.state !== undefined) assertState(input.state);
  if (input.body === undefined && input.category === undefined && input.state === undefined) throw new Error("Annotation update is empty");
}

function assertAuthor(author: AnnotationAuthor): void {
  assertPlainObject(author, "Annotation author");
  assertKeys(author, ["kind", "name", "sessionId", "model"]);
  if (author.kind !== "human" && author.kind !== "agent") throw new Error("Invalid annotation author kind");
  boundedString(author.name, "author name", 256, true);
  if (author.name.trim().length === 0) throw new Error("Invalid author name");
  if (author.sessionId !== undefined) boundedString(author.sessionId, "session id", 256, true);
  if (author.model !== undefined) boundedString(author.model, "model", 256, true);
}

function assertTarget(target: GitAnnotationTarget): void {
  assertPlainObject(target, "Git annotation target");
  assertKeys(target, ["kind", "commit", "blob", "path", "startLine", "endLine", "quote", "fingerprint", "whitespace"]);
  if (target.kind !== "git") throw new Error("Invalid annotation target kind");
  if (typeof target.commit !== "string" || typeof target.blob !== "string" ||
      !OBJECT_ID.test(target.commit) || !OBJECT_ID.test(target.blob)) throw new Error("Invalid Git object id");
  assertPath(target.path);
  assertLine(target.startLine);
  assertLine(target.endLine);
  if (target.startLine > target.endLine) throw new Error("Annotation target line range is invalid");
  assertPlainObject(target.quote, "Annotation quote");
  assertKeys(target.quote, ["exact", "prefix", "suffix"]);
  boundedString(target.quote.exact, "annotation quote", MAX_QUOTE_BYTES, false);
  boundedString(target.quote.prefix, "annotation quote prefix", MAX_QUOTE_BYTES, false);
  boundedString(target.quote.suffix, "annotation quote suffix", MAX_QUOTE_BYTES, false);
  if (typeof target.fingerprint !== "string" || !FINGERPRINT.test(target.fingerprint)) throw new Error("Invalid annotation fingerprint");
  assertWhitespace(target.whitespace);
}

function assertAnnotation(annotation: SourceAnnotation): void {
  assertPlainObject(annotation, "Annotation");
  assertKeys(annotation, ["id", "repositoryId", "revision", "createdAt", "updatedAt", "author", "body", "category", "state", "target"]);
  assertId(annotation.id);
  assertId(annotation.repositoryId);
  assertRevision(annotation.revision);
  assertTimestamp(annotation.createdAt, "createdAt");
  assertTimestamp(annotation.updatedAt, "updatedAt");
  if (Date.parse(annotation.updatedAt) < Date.parse(annotation.createdAt)) throw new Error("Annotation timestamps are out of order");
  assertAuthor(annotation.author);
  assertBody(annotation.body);
  assertCategory(annotation.category);
  assertState(annotation.state);
  assertTarget(annotation.target);
}

function assertStored(document: StoredDocument): void {
  assertPlainObject(document, "Annotation document");
  assertKeys(document, ["schemaVersion", "repositoryId", "annotations"]);
  if (document.schemaVersion !== SCHEMA_VERSION) throw new Error("Unsupported annotation schema");
  assertId(document.repositoryId);
  if (!Array.isArray(document.annotations) || document.annotations.length > MAX_RECORDS) throw new Error("Invalid annotation records");
  const ids = new Set<string>();
  for (const annotation of document.annotations) {
    assertAnnotation(annotation);
    if (ids.has(annotation.id)) throw new Error("Duplicate annotation id");
    ids.add(annotation.id);
    if (annotation.repositoryId !== document.repositoryId) throw new Error("Annotation repository id mismatch");
  }
}

function normalizeStoredIds(value: unknown): void {
  if (!isRecord(value)) return;
  lowercaseField(value, "repositoryId");
  if (Array.isArray(value.annotations)) {
    for (const annotation of value.annotations) normalizeAnnotationIds(annotation);
  }
}

function normalizeAnnotationIds(value: unknown): void {
  if (!isRecord(value)) return;
  lowercaseField(value, "id");
  lowercaseField(value, "repositoryId");
  const target = value.target;
  if (!isRecord(target)) return;
  lowercaseField(target, "commit");
  lowercaseField(target, "blob");
  lowercaseField(target, "fingerprint");
}

function lowercaseField(value: Record<string, unknown>, field: string): void {
  if (typeof value[field] === "string") value[field] = value[field].toLowerCase();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function normalizeId(value: unknown): string {
  assertId(value);
  return value.toLowerCase();
}

function parseStored(value: unknown): StoredDocument {
  normalizeStoredIds(value);
  assertStored(value as StoredDocument);
  return value as StoredDocument;
}

function parseExport(value: unknown): AnnotationExport {
  assertPlainObject(value, "Annotation export");
  assertKeys(value, ["schemaVersion", "repository", "annotations"]);
  if (value.schemaVersion !== SCHEMA_VERSION) throw new Error("Unsupported annotation export schema");
  assertPlainObject(value.repository, "Annotation export repository");
  assertKeys(value.repository, ["id"]);
  if (typeof value.repository.id !== "string" || !UUID.test(value.repository.id)) throw new Error("Invalid annotation repository id");
  if (types.isProxy(value.annotations) || !Array.isArray(value.annotations) || value.annotations.length > MAX_RECORDS) {
    throw new Error("Invalid annotation export records");
  }

  const document: AnnotationExport = {
    schemaVersion: 1,
    repository: { id: value.repository.id.toLowerCase() },
    annotations: [],
  };
  let size = Buffer.byteLength(JSON.stringify(document), "utf8");
  const seen = new Set<string>();
  for (let index = 0; index < value.annotations.length; index++) {
    const element = Object.getOwnPropertyDescriptor(value.annotations, index);
    if (!element?.enumerable || !("value" in element)) throw new Error("Invalid annotation export records");
    const annotation = element.value as SourceAnnotation;
    assertAnnotation(annotation);
    // Only validated, bounded data fields reach the serializer. Measure one
    // record at a time, including JSON escapes, before retaining a copy.
    const serialized = JSON.stringify(annotation);
    size += Buffer.byteLength(serialized, "utf8") + (index === 0 ? 0 : 1);
    if (size > MAX_EXPORT_BYTES) throw new Error("Annotation import limit exceeded");
    const copy = JSON.parse(serialized) as SourceAnnotation;
    normalizeAnnotationIds(copy);
    if (copy.repositoryId !== document.repository.id) throw new Error("Annotation repository id mismatch");
    if (seen.has(copy.id)) throw new Error("Import contains duplicate annotation ids");
    seen.add(copy.id);
    document.annotations.push(copy);
  }
  return document;
}

function assertCategory(value: unknown): asserts value is AnnotationCategory {
  if (value !== "explanation" && value !== "invariant" && value !== "review" && value !== "question") throw new Error("Invalid annotation category");
}
function assertState(value: unknown): asserts value is AnnotationState {
  if (value !== "open" && value !== "resolved") throw new Error("Invalid annotation state");
}
function assertWhitespace(value: unknown): void {
  if (value !== "exact" && value !== "trim-line-end") throw new Error("Invalid annotation whitespace policy");
}
function assertRef(value: unknown): asserts value is string {
  boundedString(value, "Git ref", 512, true);
  if (typeof value !== "string" || value.includes("\0") || value.includes("\n") || value.includes("\r")) throw new Error("Invalid Git ref");
}
function assertPath(value: unknown): asserts value is string {
  boundedString(value, "annotation path", MAX_PATH_BYTES, true);
  if (typeof value !== "string" || isAbsolute(value) || value.startsWith("/") || value.includes("\\") || value.split("/").some((part) => part === "" || part === "." || part === "..")) throw new Error("Invalid annotation path");
}
function assertBody(value: unknown): asserts value is string {
  boundedString(value, "annotation body", MAX_BODY_BYTES, true);
  if (value.trim().length === 0) throw new Error("Invalid annotation body");
}
function assertTimestamp(value: unknown, label: string): asserts value is string {
  boundedString(value, label, 64, true);
  if (typeof value !== "string" || new Date(value).toISOString() !== value) throw new Error(`Invalid ${label}`);
}
function assertLine(value: unknown): asserts value is number { if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > MAX_LINE) throw new Error("Invalid annotation line"); }
function assertRevision(value: unknown): asserts value is number { if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > MAX_LINE) throw new Error("Invalid annotation revision"); }
function assertId(value: unknown): asserts value is string { if (typeof value !== "string" || !UUID.test(value)) throw new Error("Invalid annotation id"); }
function boundedString(value: unknown, label: string, maxBytes: number, nonEmpty: boolean): asserts value is string {
  if (typeof value !== "string") throw new Error(`Invalid ${label}`);
  if ((nonEmpty && value.length === 0) || value.length > maxBytes || Buffer.byteLength(value, "utf8") > maxBytes || value.includes("\0")) throw new Error(`Invalid ${label}`);
}
function assertPlainObject(value: unknown, label: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || types.isProxy(value) || Array.isArray(value) ||
      Object.getPrototypeOf(value) !== Object.prototype) throw new Error(`Invalid ${label}`);
}
function assertKeys(value: Record<string, unknown>, allowed: string[]): void {
  for (const key in value) {
    if (Object.hasOwn(value, key) && !allowed.includes(key)) throw new Error(`Unknown annotation field: ${key.slice(0, 128)}`);
  }
  for (const key of allowed) {
    const field = Object.getOwnPropertyDescriptor(value, key);
    if (field && (!field.enumerable || !("value" in field))) throw new Error(`Invalid annotation field: ${key}`);
  }
  // JSON serialization consults toJSON even when that property is hidden.
  if (Object.hasOwn(value, "toJSON")) throw new Error("Unknown annotation field: toJSON");
}
function sameTarget(left: GitAnnotationTarget, right: GitAnnotationTarget): boolean { return sameJson(left, right); }
function sameJson(left: unknown, right: unknown): boolean { return stableJson(left) === stableJson(right); }
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value as Record<string, unknown>).sort().map((key) => `${JSON.stringify(key)}:${stableJson((value as Record<string, unknown>)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}
function clone<T>(value: T): T { return structuredClone(value); }
function isCode(error: unknown, code: string): boolean { return typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === code; }
function isMissingData(error: unknown): boolean { return error instanceof Error && error.message === "Annotation data is missing"; }
function busyInitializationError(): Error { return new Error("Annotation storage is busy; retry later; stale locks require manual recovery"); }

async function safeLstat(path: string) { try { return await lstat(path); } catch (error) { if (isCode(error, "ENOENT")) return undefined; throw error; } }
async function readJson(path: string, maxBytes: number): Promise<unknown> {
  let handle;
  try {
    handle = await open(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
  } catch (error) {
    if (isCode(error, "ENOENT")) throw new Error("Annotation data is missing");
    throw new Error("Annotation storage file cannot be opened");
  }
  try {
    const state = await handle.stat();
    if (!state.isFile()) throw new Error("Annotation storage contains a non-regular file");
    assertMode(state.mode, 0o600, "Annotation storage file");
    if (state.size > maxBytes) throw new Error("Annotation storage file is too large");
    const bytes = await readDescriptor(handle, maxBytes);
    assertCanonicalPath(dirname(path));
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      throw new Error("Malformed annotation UTF-8");
    }
    try { return JSON.parse(text) as unknown; } catch { throw new Error("Malformed annotation JSON"); }
  } finally {
    await handle.close();
  }
}
async function readDescriptor(handle: Awaited<ReturnType<typeof open>>, maxBytes: number): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const chunk = new Uint8Array(Math.min(64 * 1024, maxBytes + 1 - total));
    const { bytesRead } = await handle.read(chunk, 0, chunk.byteLength, null);
    if (bytesRead === 0) break;
    total += bytesRead;
    if (total > maxBytes) throw new Error("Annotation storage file is too large");
    chunks.push(chunk.subarray(0, bytesRead));
  }
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}
async function writeAtomic(path: string, content: string, markPublished: () => void): Promise<void> {
  const parent = dirname(path);
  await ensurePrivateDirectory(parent, false);
  const existing = await safeLstat(path);
  if (existing?.isSymbolicLink() || (existing && !existing.isFile())) throw new Error("Annotation storage file was replaced");
  if (existing) assertMode(existing.mode, 0o600, "Annotation storage file");
  const temporary = `${path}.${crypto.randomUUID()}.tmp`;
  try {
    await writeFile(temporary, content, { encoding: "utf8", mode: 0o600, flag: "wx" });
    const state = await lstat(temporary);
    if (!state.isFile() || state.isSymbolicLink()) throw new Error("Annotation temporary file was replaced");
    assertMode(state.mode, 0o600, "Annotation temporary file");
    assertCanonicalPath(parent);
    await rename(temporary, path);
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
  markPublished();
  const state = await lstat(path);
  if (!state.isFile() || state.isSymbolicLink()) throw new Error("Annotation storage file was replaced");
  assertMode(state.mode, 0o600, "Annotation storage file");
}
async function ensurePrivateDirectory(path: string, create: boolean): Promise<void> {
  assertCanonicalPath(path);
  const current = await safeLstat(path);
  if (!current) {
    if (!create) throw new Error(`Missing annotation directory: ${path}`);
    await mkdir(path, { recursive: true, mode: 0o700 });
  }
  const state = await lstat(path);
  if (!state.isDirectory() || state.isSymbolicLink()) throw new Error("Annotation directory is not canonical");
  assertCanonicalPath(path);
  assertMode(state.mode, 0o700, "Annotation directory");
}
function assertMode(mode: number, expected: number, label: string): void { if ((mode & 0o777) !== expected) throw new Error(`${label} must have mode ${expected.toString(8)}`); }

function assertCanonicalPath(path: string): void {
  let cursor = resolve(path).startsWith(sep) ? sep : "";
  for (const part of resolve(path).split(sep).filter(Boolean)) {
    cursor = resolve(cursor, part);
    try {
      if (lstatSync(cursor).isSymbolicLink()) throw new Error("Annotation storage path was replaced by a symlink");
    } catch (error) {
      if (!isCode(error, "ENOENT")) throw error;
      break;
    }
  }
}

function canonicalPotentialPath(input: string): string {
  const requested = resolve(input);
  try {
    if (lstatSync(requested).isSymbolicLink()) throw new Error("Annotation storage path was replaced by a symlink");
  } catch (error) {
    if (!isCode(error, "ENOENT") && !isCode(error, "ENOTDIR")) throw error;
  }
  let cursor = requested;
  const missing: string[] = [];
  while (true) {
    try {
      lstatSync(cursor);
    } catch (error) {
      if (!isCode(error, "ENOENT")) throw error;
      const parent = dirname(cursor);
      if (parent === cursor) throw new Error("Cannot resolve annotation storage directory");
      missing.push(basename(cursor));
      cursor = parent;
      continue;
    }
    // Existing dangling aliases are not missing suffixes. Resolve once, then
    // reject later replacements instead of silently rebasing the private store.
    return resolve(realpathSync(cursor), ...missing.reverse());
  }
}

function rejectGitAncestry(path: string): void {
  let cursor = path;
  while (true) {
    if (cursor === ".git" || cursor.endsWith(`${sep}.git`)) throw new Error("Annotation storage must be outside every .git ancestry");
    try {
      lstatSync(join(cursor, ".git"));
      throw new Error("Annotation storage must be outside every .git ancestry");
    } catch (error) {
      if (!isCode(error, "ENOENT") && !isCode(error, "ENOTDIR")) throw error;
    }
    const parent = dirname(cursor);
    if (parent === cursor) return;
    cursor = parent;
  }
}

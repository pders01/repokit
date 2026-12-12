/**
 * Import from `@jpahd/commits-core/state` to coordinate history, pagination and
 * selected commit detail independently of the view layer.
 *
 * @module state
 */
import {
  fullCommit, readingLocation, READER_LIMITS, RepositoryReadError,
  type ChangedFile, type CommitEntry, type CommitDiff, type CommitsLocation, type CommitsProvider,
  type ReadResult, type ReadingRef, type ReadingScope, type Revision,
} from "./contracts.js";

/** A frozen view of one reader. History and detail can be loading or fail independently. */
export interface ReaderSnapshot {
  readonly scope?: ReadingScope;
  /** Effective host location, including any accepted provider default. */
  readonly location?: CommitsLocation;
  /** Accepted history pin. It can be present before the first page succeeds. */
  readonly revision?: Revision;
  readonly refs: readonly ReadingRef[];
  readonly commits: readonly CommitEntry[];
  /** Exact metadata can arrive before the patch and remain visible if the patch fails. */
  readonly selected?: CommitEntry;
  readonly diff?: CommitDiff;
  readonly loading: boolean;
  readonly detailLoading: boolean;
  /** Whether another page may be requested within the reader's limits. */
  readonly hasMore: boolean;
  /** Nonempty when a local limit, not the end of history, stopped pagination. */
  readonly limitNotice: string;
  /** Safe history error message, empty if no history failure is reported. */
  readonly error: string;
  /** Safe failure message for the selected commit or its diff. */
  readonly detailError: string;
  /** This provider is incompatible. Route changes and reconnecting do not clear the block. */
  readonly reloadRequired: boolean;
}
interface Operation {
  slot: "history" | "detail";
  provider: CommitsProvider;
  scope: ReadingScope;
  location?: CommitsLocation;
  controller: AbortController;
}
const emptyRows: readonly never[] = Object.freeze([]);
const empty = (): ReaderSnapshot => ({ refs: emptyRows, commits: emptyRows, loading: false,
  detailLoading: false, hasMore: false, limitNotice: "", error: "", detailError: "", reloadRequired: false });
class InvalidRead extends Error {}
class ReadTimeout extends Error {}
const invalid = (): never => { throw new InvalidRead(); };
const text = (value: unknown, max = 16_384): value is string =>
  typeof value === "string" && value.length <= max;
function checkedId(value: string): string {
  try { return fullCommit(value); } catch { return invalid(); }
}
function copies<T, U>(rows: readonly T[], max: number, copy: (row: T) => U): readonly U[] {
  if (!Array.isArray(rows)) invalid();
  const length = rows.length;
  if (!Number.isSafeInteger(length) || length < 0 || length > max) invalid();
  const result: U[] = [];
  for (let i = 0; i < length; i++) {
    if (!Object.hasOwn(rows, i)) invalid();
    result.push(copy(rows[i]));
  }
  return Object.freeze(result);
}
function scopeCopy(scope: ReadingScope): ReadingScope {
  if (!scope) invalid();
  const { key, repositoryKey, worktreeKey, label } = scope;
  if (!text(key, 256) || !key || !text(repositoryKey, 256) || !repositoryKey ||
      !text(label, 1024) || !label || (worktreeKey !== undefined && !text(worktreeKey, 256))) invalid();
  return Object.freeze({ key, repositoryKey, label, ...(worktreeKey === undefined ? {} : { worktreeKey }) });
}
function commitCopy(commit: CommitEntry): CommitEntry {
  if (!commit) invalid();
  const { sha, shortSha, message, body, authorName, authorEmail, authorTime, parentShas, additions, deletions, filesChanged } = commit;
  if (!text(message) || !text(body, 65_536) || !text(shortSha, 64) || !text(authorName) || !text(authorEmail) ||
      typeof authorTime !== "bigint" || authorTime < 0n || authorTime > 8_640_000_000_000n ||
      ![additions, deletions, filesChanged].every((n) => Number.isSafeInteger(n) && n >= 0)) invalid();
  return Object.freeze({ sha: checkedId(sha), shortSha, message, body, authorName, authorEmail, authorTime,
    parentShas: copies(parentShas, 64, checkedId) as string[], additions, deletions, filesChanged });
}
function fileCopy(file: ChangedFile): ChangedFile {
  if (!file) invalid();
  const { path, fromPath, status, additions, deletions } = file;
  if (!text(path, 4096) || !text(fromPath, 4096) || !text(status, 128) ||
      ![additions, deletions].every((n) => Number.isSafeInteger(n) && n >= 0)) invalid();
  return Object.freeze({ path, fromPath, status, additions, deletions });
}
function diffCopy(diff: CommitDiff, sha: string, parent: string | undefined): CommitDiff {
  if (!diff) invalid();
  const { toCommit, base, rawDiff, completeness, empty, files } = diff;
  if (toCommit !== sha || !base ||
      (parent !== undefined ? base.kind !== "commit" || base.commit !== parent : base.kind !== "empty-tree") ||
      !text(rawDiff, READER_LIMITS.patchBytes) || new TextEncoder().encode(rawDiff).length > READER_LIMITS.patchBytes ||
      !completeness || (empty !== undefined && typeof empty !== "boolean")) invalid();
  const kind = completeness.kind;
  let evidence: CommitDiff["completeness"];
  if (kind === "partial") {
    const reason = completeness.reason;
    if (!text(reason, 1024)) invalid();
    evidence = Object.freeze({ kind, reason });
  } else if (kind === "complete" || kind === "unknown") {
    evidence = Object.freeze({ kind });
  } else {
    return invalid();
  }
  const copiedFiles = files === undefined ? undefined : copies(files, 2_000, fileCopy);
  if (empty === true && (rawDiff !== "" || copiedFiles?.length)) invalid();
  return Object.freeze({ toCommit: sha, base: parent === undefined ? Object.freeze({ kind: "empty-tree" as const })
    : Object.freeze({ kind: "commit" as const, commit: parent }), rawDiff, completeness: evidence, empty, files: copiedFiles });
}
function failure(error: unknown): string {
  if (error instanceof RepositoryReadError && error.code === "incompatible")
    return "This connection does not support bounded repository reads. Restart or update the server, then reload this page.";
  if (error instanceof ReadTimeout || (error instanceof RepositoryReadError && error.code === "timeout")) return "Read timed out. Retry explicitly.";
  if (error instanceof InvalidRead) return "Invalid or out-of-scope reading response. Retry explicitly.";
  // Backend messages may contain credentials/absolute paths. Hosts can log safely elsewhere.
  return "Unable to read this repository. Check access and availability, then Retry.";
}

/**
 * Manage a single reader's history and selection. Reads have finite local
 * deadlines; late results from superseded operations cannot update the snapshot.
 * There is no shared cache, automatic retry or navigation.
 */
export class CommitsReaderState {
  /** Read the latest frozen value after each change notification. */
  snapshot: ReaderSnapshot = Object.freeze(empty());
  private provider?: CommitsProvider;
  private location?: CommitsLocation;
  private pinned?: Revision;
  private history?: Operation;
  private detail?: Operation;
  private attached = true;
  private interrupted = false;
  private blocked = false;

  /**
   * @param changed - Called after a snapshot is published, including synchronously
   * during configuration. It may reconfigure the reader.
   * @param timeoutMs - Local wait per provider call, default 10 seconds.
   */
  constructor(private readonly changed: () => void, private readonly timeoutMs: number = READER_LIMITS.requestMs) {}

  /** Compare provider identity, not just repository or scope labels. */
  isBoundTo(provider: CommitsProvider | undefined): boolean { return this.provider === provider; }

  private publish(patch: Partial<ReaderSnapshot>, cancelPrevious?: () => void): void {
    this.replace({ ...this.snapshot, ...patch }, cancelPrevious);
  }
  private replace(snapshot: ReaderSnapshot, cancelPrevious?: () => void): void {
    this.snapshot = Object.freeze(snapshot);
    // Abort listeners can also run synchronously. They see the new snapshot and own any newer publication.
    cancelPrevious?.();
    if (this.snapshot === snapshot) this.changed();
  }
  private takeOperations(): () => void {
    const { history, detail } = this;
    this.history = this.detail = undefined;
    return () => { history?.controller.abort(); detail?.controller.abort(); };
  }
  /** Stop outstanding reads and ignore their results. Local abort does not guarantee remote cancellation. */
  detach(): void {
    this.interrupted = this.snapshot.loading || this.snapshot.detailLoading;
    this.attached = false;
    this.takeOperations()();
  }
  /** Re-enable reads after detaching. Call configure afterwards to restart interrupted work. */
  attach(): void { this.attached = true; }


  /**
   * Bind a provider and location, publishing snapshots rather than returning
   * a completion promise. Changing only the selected commit preserves history.
   *
   * @param provider - The host's provider, or undefined to unbind it.
   * @param input - History and optional selection. Pass undefined to retain
   * this binding's location or ask a new provider for its default.
   */
  configure(provider: CommitsProvider | undefined, input: CommitsLocation | undefined): void {
    let location: CommitsLocation | undefined;
    let scope: ReadingScope | undefined;
    try {
      // An omitted location keeps this binding's provider-chosen default, including on reconnect.
      location = input !== undefined ? readingLocation(input) : provider === this.provider ? this.location : undefined;
      scope = provider && scopeCopy(provider.scope);
    } catch {
      this.provider = undefined;
      this.location = undefined;
      this.pinned = undefined;
      this.blocked = false;
      this.replace({ ...empty(), error: "Invalid reading binding or location." }, this.takeOperations());
      return;
    }
    const previous = this.location;
    const providerChanged = provider !== this.provider;
    const anchorChanged = previous?.anchor !== location?.anchor;
    // Only a defined echo of the effective pin is exempt. Removing an anchor is
    // a new symbolic lookup even while its old exact lookup has no revision yet.
    const listChanged = providerChanged || previous?.ref !== location?.ref || previous?.path !== location?.path ||
      (anchorChanged && (location?.anchor === undefined || location.anchor !== this.snapshot.revision?.commit));
    if (providerChanged || previous?.ref !== location?.ref ||
        (anchorChanged && (location?.anchor === undefined || location.anchor !== this.pinned?.commit)))
      this.pinned = undefined;
    if (providerChanged) this.blocked = false;
    this.provider = provider;
    this.location = location;
    if (!this.attached) { this.interrupted = true; return; }
    if (!scope) {
      if (this.snapshot.scope || this.snapshot.error) this.replace(empty(), this.takeOperations());
      return;
    }
    const commitChanged = previous?.commit !== location?.commit;
    const restart = listChanged || this.interrupted || !this.snapshot.scope;
    this.interrupted = false;
    if (!restart && !commitChanged && !anchorChanged) return;
    if (this.blocked) {
      this.publish({ location,
        ...(restart ? { revision: undefined, refs: emptyRows, commits: emptyRows, hasMore: false, limitNotice: "" } : {}),
        ...(restart || commitChanged ? { selected: undefined, diff: undefined } : {}) });
    } else if (restart) {
      // load owns the history slot before notifying the host, which may reenter configure.
      void this.load({ ...empty(), scope, location });
    } else if (commitChanged) {
      void this.loadDetail();
    } else {
      this.publish({ location });
    }
  }

  private operation(slot: Operation["slot"], scope = this.snapshot.scope!): Operation {
    const op = { slot, provider: this.provider!, scope, location: this.location, controller: new AbortController() };
    this[slot] = op;
    return op;
  }
  private owns(op: Operation): boolean {
    return this.attached && this.provider === op.provider && this[op.slot] === op;
  }
  private ensure(op: Operation): void {
    if (!this.owns(op)) throw new DOMException("Superseded", "AbortError");
    op.controller.signal.throwIfAborted();
  }
  private fail(op: Operation, error: unknown): void {
    if (!this.owns(op)) return;
    const message = failure(error);
    const patch = op.slot === "history" ? { loading: false, error: message }
      : { detailLoading: false, detailError: message };
    if (error instanceof RepositoryReadError && error.code === "incompatible") {
      this.blocked = true;
      this.publish({ ...patch, loading: false, detailLoading: false, reloadRequired: true }, this.takeOperations());
    } else {
      this.publish(patch);
    }
  }
  private async read<T>(op: Operation, call: (signal: AbortSignal) => Promise<ReadResult<T>>): Promise<T> {
    this.ensure(op);
    const signal = op.controller.signal;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: () => void = () => {};
    try {
      const aborted = new Promise<never>((_, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener("abort", onAbort, { once: true });
        timer = setTimeout(() => op.controller.abort(new ReadTimeout()), this.timeoutMs);
      });
      // Observe cancellation before invoking provider code, which may reenter and throw.
      const pending = Promise.resolve().then(() => {
        this.ensure(op);
        return call(signal);
      });
      const result = await Promise.race([pending, aborted]);
      this.ensure(op);
      const scope = op.provider.scope;
      if (!result || result.scopeKey !== op.scope.key || !scope || scope.key !== op.scope.key ||
          scope.repositoryKey !== op.scope.repositoryKey || scope.worktreeKey !== op.scope.worktreeKey) invalid();
      return result.value;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    }
  }

  private async load(reset?: ReaderSnapshot): Promise<void> {
    if (!this.provider || !this.attached || this.blocked) return;
    const cancelPrevious = this.takeOperations();
    const op = this.operation("history", reset?.scope);
    const pinned = this.pinned;
    this.publish({ ...reset, location: op.location, loading: true, error: "", detailError: "", selected: undefined,
      diff: undefined, detailLoading: false, commits: emptyRows, revision: undefined, hasMore: false, limitNotice: "" }, cancelPrevious);
    try {
      const refs = await this.read(op, (signal) => op.provider.listRefs(signal));
      this.ensure(op);
      const selectors = new Set<string>();
      const copiedRefs = copies(refs, READER_LIMITS.refs, (ref) => {
        if (!ref) invalid();
        const { name, selector, kind } = ref;
        if (!text(name, 1024) || !text(selector, 1024) || !selector ||
            (kind !== "branch" && kind !== "tag") || selectors.has(selector)) invalid();
        selectors.add(selector);
        return Object.freeze({ name, selector, kind });
      });
      let location = op.location;
      if (!location) {
        const description = await this.read(op, (signal) => op.provider.describe(signal));
        this.ensure(op);
        location = readingLocation({ ref: description.initialRef });
        this.ensure(op);
        // Keep an accepted default even if resolution or the first page fails.
        this.location = location;
      }
      const { ref, anchor, path } = location;
      let revision: Revision;
      if (anchor) {
        const result = await this.read(op, (signal) => op.provider.commit(anchor, signal));
        this.ensure(op);
        const commit = commitCopy(result);
        if (commit.sha !== anchor) invalid();
        revision = Object.freeze({ requestedRef: ref, commit: anchor });
      } else if (pinned?.requestedRef === ref) {
        revision = pinned;
      } else {
        const resolved = await this.read(op, (signal) => op.provider.resolve(ref, signal));
        this.ensure(op);
        if (!resolved || resolved.requestedRef !== ref) invalid();
        const commit = checkedId(resolved.commit);
        if (/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(ref) && commit !== ref) invalid();
        revision = Object.freeze({ requestedRef: ref, commit });
      }
      this.ensure(op);
      this.pinned = revision;
      // Publish the effective route and pin together, preserving any newer commit-only selection.
      this.publish({ location: this.location, revision });
      const page = await this.readPage(op, revision, path, 0);
      this.ensure(op);
      const accepted = { refs: copiedRefs, commits: page.commits, hasMore: page.hasMore, loading: false };
      if (this.location?.commit && !this.detail) void this.loadDetail(accepted);
      else this.publish(accepted);
    } catch (error) {
      this.fail(op, error);
    }
  }

  private async readPage(op: Operation, revision: Revision, path: string | undefined, offset: number) {
    const limit = Math.min(READER_LIMITS.page, READER_LIMITS.loadedRows - offset);
    const result = await this.read(op, (signal) => op.provider.list(Object.freeze({ revision, path,
      limit, offset }), signal));
    this.ensure(op);
    if (!result) invalid();
    const { commits: rows, hasMore } = result;
    const commits = copies(rows, limit, commitCopy);
    if (typeof hasMore !== "boolean" || (hasMore && !commits.length) ||
        new Set(commits.map((commit) => commit.sha)).size !== commits.length) invalid();
    return { commits, hasMore };
  }

  /**
   * Append a page from the accepted commit. Does nothing while history is
   * loading or pagination is unavailable. Check snapshot.error and limitNotice
   * after the call; a local stop does not prove history is exhausted.
   */
  async more(): Promise<void> {
    const { revision, commits, hasMore, loading } = this.snapshot;
    if (!this.provider || !revision || !hasMore || loading || !this.attached || this.snapshot.reloadRequired) return;
    const offset = commits.length;
    if (offset >= READER_LIMITS.loadedRows || offset > READER_LIMITS.offset) {
      this.publish({ hasMore: false, limitNotice: "Reader row/offset limit reached; this is not the entire history." });
      return;
    }
    const previous = this.history;
    const op = this.operation("history");
    this.publish({ loading: true, error: "" }, () => previous?.controller.abort());
    try {
      const page = await this.readPage(op, revision, op.location?.path, offset);
      this.ensure(op);
      const ids = new Set(commits.map((commit) => commit.sha));
      if (page.commits.some((commit) => ids.has(commit.sha))) invalid();
      const rows = Object.freeze([...commits, ...page.commits]);
      const limited = page.hasMore && rows.length >= READER_LIMITS.loadedRows;
      this.publish({ commits: rows, hasMore: page.hasMore && !limited, loading: false,
        limitNotice: limited ? "Reader row limit reached; this is not the entire history." : "" });
    } catch (error) {
      this.fail(op, error);
    }
  }

  private async loadDetail(historyPatch?: Partial<ReaderSnapshot>): Promise<void> {
    if (!this.provider || !this.attached || this.blocked) return;
    const location = this.location;
    const sha = location?.commit;
    const previous = this.detail;
    this.detail = undefined;
    const op = sha ? this.operation("detail") : undefined;
    this.publish({ ...historyPatch, location, selected: undefined, diff: undefined, detailError: "", detailLoading: !!op },
      () => previous?.controller.abort());
    if (!op || !sha) return;
    try {
      // Exact lookup deliberately carries no path filter, even outside loaded ancestry.
      const result = await this.read(op, (signal) => op.provider.commit(sha, signal));
      this.ensure(op);
      const selected = commitCopy(result);
      if (selected.sha !== sha) invalid();
      this.ensure(op);
      this.publish({ selected });
      const diff = await this.read(op, (signal) => op.provider.diff(Object.freeze({ commit: sha,
        path: op.location?.path, base: "first-parent" }), signal));
      this.ensure(op);
      const copied = diffCopy(diff, sha, selected.parentShas[0]);
      this.ensure(op);
      this.publish({ diff: copied, detailLoading: false });
    } catch (error) {
      this.fail(op, error);
    }
  }

  /** Restart history from the first page, preserving an accepted default and pin. */
  retry(): void { void this.load(); }
  /** Reload the selected commit and its first-parent diff without restarting the list. */
  retryDetail(): void { void this.loadDetail(); }
  /** Discard the saved anchor and pin, then resolve the current ref again. */
  refresh(): void {
    if (!this.location || !this.provider || this.blocked) return;
    this.location = readingLocation({ ...this.location, anchor: undefined });
    this.pinned = undefined;
    void this.load();
  }
}

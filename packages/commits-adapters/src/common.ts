/**
 * Import from `@jpahd/commits-adapters/common` when implementing a bounded
 * provider. Helpers validate individual fields and copy responses; the host
 * still authorizes reads and verifies the requested scope and endpoints.
 *
 * @module common
 */
import type { ChangedFile, CommitEntry } from "@jpahd/commits-core/contracts";
import {
  fullCommit, READER_LIMITS, RepositoryReadError,
  type CommitsProvider, type ReadResult, type ReadingRef, type ReadingScope,
} from "@jpahd/commits-core/contracts";

/** Portable provider failure with a fixed message that omits backend paths and payloads. */
export class ReadingAdapterError extends RepositoryReadError {
  constructor(code: "invalid" | "timeout" | "unavailable" | "incompatible") {
    super(code);
    this.message = code === "invalid" ? "Invalid reading binding, query, or response."
      : code === "timeout" ? "Repository read timed out."
      : code === "incompatible" ? "Bounded repository reads are not supported by this connection." : "Repository read unavailable.";
    this.name = "ReadingAdapterError";
  }
}

/** Throw a {@link ReadingAdapterError} with code `invalid` without exposing rejected data. */
export function invalidRead(): never { throw new ReadingAdapterError("invalid"); }

/**
 * Return a string unchanged if it fits the limit, including an empty string.
 * @param maximum - Maximum UTF-16 code units, not encoded bytes.
 * @throws For a non-string or oversized value. Never clips the input.
 */
export function boundedText(value: unknown, maximum = 16_384): string {
  if (typeof value !== "string" || value.length > maximum) invalidRead();
  return value;
}

/** Require a full lowercase SHA-1 or SHA-256 ID. Does not verify that the object exists. */
export function objectId(value: unknown): string {
  try { return fullCommit(boundedText(value, 64)); } catch { return invalidRead(); }
}

/** Require a nonempty key of at most 256 UTF-16 code units without NUL, CR or LF. */
export function opaqueKey(value: unknown): string {
  const key = boundedText(value, 256);
  if (!key || /[\0\r\n]/.test(key)) invalidRead();
  return key;
}

/** Validate and freeze a copy of the binding keys and label. No authorization is inferred. */
export function captureScope(value: ReadingScope): ReadingScope {
  if (!value) invalidRead();
  const label = boundedText(value.label, 1024);
  if (!label) invalidRead();
  return Object.freeze({ key: opaqueKey(value.key), repositoryKey: opaqueKey(value.repositoryKey),
    ...(value.worktreeKey !== undefined ? { worktreeKey: opaqueKey(value.worktreeKey) } : {}), label });
}

/**
 * Check the length and syntax of a single requested revision before lookup.
 * Rejects option-like prefixes and range expressions. Does not resolve the ref.
 */
export function requestedRef(value: unknown): string {
  const ref = boundedText(value, 1024);
  if (!ref || ref.startsWith("-") || ref.startsWith("^") || ref.includes("..") || /\^[!@]/.test(ref) || /[\0\r\n]/.test(ref)) invalidRead();
  return ref;
}

/**
 * Build a frozen branch or tag entry from its short name.
 * @param nameValue - Literal short name. Even a leading `refs/` is part of this name.
 * @param kind - Selects the `refs/heads/` or `refs/tags/` namespace.
 * @returns A display name, kind and qualified selector.
 */
export function readingRef(nameValue: unknown, kind: "branch" | "tag"): ReadingRef {
  const name = boundedText(nameValue, 1024);
  if (!name || /[\x00-\x20\x7f~^:?*\[\\]/.test(name) || name.includes("..") || name.includes("@{") ||
      name.endsWith(".") || name.split("/").some((part) => !part || part.startsWith(".") || part.endsWith(".lock"))) invalidRead();
  const prefix = kind === "branch" ? "refs/heads/" : "refs/tags/";
  return Object.freeze({ name, kind, selector: requestedRef(`${prefix}${name}`) });
}

/**
 * Validate an exact path without silently normalizing it. Undefined and the
 * empty string are accepted for unfiltered queries.
 * @throws For unsupported spellings including absolute paths, empty or dot
 * components, backslashes, leading colons and glob metacharacters.
 */
export function exactPath(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  const path = boundedText(value, 4096);
  // Native Git log interprets pathspec magic/globs; neither current API promises literal mode.
  // Fail explicitly for such filenames instead of claiming an expanded match was exact history.
  if (path.includes("\0") || path.includes("\\") || path.startsWith("/") || path.startsWith(":") || /[*?\[\]]/.test(path) ||
      (path !== "" && path.split("/").some((part) => part === ".." || part === "." || part === ""))) invalidRead();
  return path;
}

/**
 * Copy and freeze a pinned page request. Limit must be 1–80 and offset
 * 0–10,000, both integers. The path is checked with {@link exactPath}.
 */
export function listQuery(query: Parameters<CommitsProvider["list"]>[0]) {
  if (!query || !query.revision || !Number.isSafeInteger(query.limit) || query.limit < 1 || query.limit > READER_LIMITS.page ||
      !Number.isSafeInteger(query.offset) || query.offset < 0 || query.offset > READER_LIMITS.offset) invalidRead();
  return Object.freeze({ revision: Object.freeze({ requestedRef: requestedRef(query.revision.requestedRef),
    commit: objectId(query.revision.commit) }), path: exactPath(query.path), limit: query.limit, offset: query.offset });
}

/** Require a full commit ID, an optional exact path and first-parent comparison. Return a frozen copy. */
export function diffQuery(query: Parameters<CommitsProvider["diff"]>[0]) {
  if (!query || query.base !== "first-parent") invalidRead();
  return Object.freeze({ commit: objectId(query.commit), path: exactPath(query.path), base: "first-parent" as const });
}
function count(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) invalidRead();
  return value;
}
/**
 * Validate and copy commit fields, including at most 64 parent IDs and a
 * bigint timestamp in Unix seconds. The frozen result drops wire metadata.
 */
export function commitValue(value: CommitEntry): CommitEntry {
  if (!value || !Array.isArray(value.parentShas) || value.parentShas.length > 64 ||
      typeof value.authorTime !== "bigint" || value.authorTime < 0n || value.authorTime > 8_640_000_000_000n) invalidRead();
  return Object.freeze({ sha: objectId(value.sha), shortSha: boundedText(value.shortSha, 64),
    message: boundedText(value.message), body: boundedText(value.body, 65_536),
    authorName: boundedText(value.authorName), authorEmail: boundedText(value.authorEmail), authorTime: value.authorTime,
    parentShas: Object.freeze(value.parentShas.map(objectId)) as unknown as string[],
    filesChanged: count(value.filesChanged), additions: count(value.additions), deletions: count(value.deletions) });
}

/**
 * Validate and freeze a page of distinct commits.
 * @param value - Provider rows and an explicit continuation flag.
 * @param limit - Maximum rows requested for this page.
 * @throws For duplicate IDs, too many rows or an empty page claiming more results.
 */
export function pageValue(value: { commits: readonly CommitEntry[]; hasMore: boolean }, limit: number) {
  if (!value || !Array.isArray(value.commits) || value.commits.length > limit || typeof value.hasMore !== "boolean" ||
      (value.hasMore && !value.commits.length)) invalidRead();
  const commits = Object.freeze(value.commits.map(commitValue));
  if (new Set(commits.map((commit) => commit.sha)).size !== commits.length) invalidRead();
  return Object.freeze({ commits, hasMore: value.hasMore });
}

/** Return patch text unchanged or reject it above 2 MiB in UTF-8. This does not certify completeness. */
export function patchText(value: unknown): string {
  const text = boundedText(value, READER_LIMITS.patchBytes);
  if (new TextEncoder().encode(text).byteLength > READER_LIMITS.patchBytes) invalidRead();
  return text;
}

/** Copy and freeze up to 2,000 changed-file rows after checking text lengths and nonnegative counts. */
export function changedFiles(value: readonly ChangedFile[]): readonly ChangedFile[] {
  if (!Array.isArray(value) || value.length > 2_000) invalidRead();
  return Object.freeze(value.map((file) => {
    if (!file) invalidRead();
    return Object.freeze({ path: boundedText(file.path, 4096), fromPath: boundedText(file.fromPath, 4096),
      status: boundedText(file.status, 128), additions: count(file.additions), deletions: count(file.deletions) });
  }));
}

/** Wrap a value with the binding's scope key. Only the envelope is frozen; copy mutable data first. */
export function resultValue<T>(scope: ReadingScope, value: T): ReadResult<T> {
  return Object.freeze({ scopeKey: scope.key, value });
}

/** Require an integer deadline in milliseconds from 1 to 10,000, defaulting to 10,000. */
export function readTimeout(value: number = READER_LIMITS.requestMs): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > READER_LIMITS.requestMs) invalidRead();
  return value;
}
/**
 * Bound the local wait even if a transport ignores cancellation.
 * @param parent - Caller signal. An already aborted signal prevents dispatch.
 * @param timeoutMs - Local deadline in milliseconds. Use {@link readTimeout} to validate it.
 * @param operation - Pass the supplied child signal to the underlying read.
 * @returns The result if the operation completes before cancellation.
 * @throws The caller's abort reason, a timeout or an adapter error. Other
 * operation failures become `unavailable` without exposing their messages.
 */
export async function readOperation<T>(parent: AbortSignal, timeoutMs: number,
  operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
  parent.throwIfAborted();
  const controller = new AbortController();
  const relay = () => controller.abort(parent.reason);
  let rejectAbort: (reason: unknown) => void = () => {};
  const abort = () => rejectAbort(controller.signal.reason);
  const cancelled = new Promise<never>((_, reject) => { rejectAbort = reject; });
  controller.signal.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(() => controller.abort(new ReadingAdapterError("timeout")), timeoutMs);
  try {
    const pending = Promise.resolve().then(() => {
      parent.addEventListener("abort", relay, { once: true });
      // Abort may have happened before or during registration; there is no replay for late listeners.
      if (parent.aborted) relay();
      controller.signal.throwIfAborted();
      return operation(controller.signal);
    });
    const result = await Promise.race([pending, cancelled]);
    controller.signal.throwIfAborted();
    return result;
  } catch (error) {
    if (controller.signal.aborted) throw controller.signal.reason;
    if (error instanceof ReadingAdapterError) throw error;
    // Never carry backend paths, tokens, failures or request payloads in public errors.
    throw new ReadingAdapterError("unavailable");
  } finally {
    clearTimeout(timer);
    parent.removeEventListener("abort", relay);
    controller.signal.removeEventListener("abort", abort);
  }
}

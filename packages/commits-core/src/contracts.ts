/**
 * Import from `@jpahd/commits-core/contracts` to implement a provider, encode
 * a location or prepare a bounded patch for display.
 *
 * @module contracts
 */

/** A history row or exact commit lookup, independent of transport metadata. */
export interface CommitEntry {
  /** Full lowercase commit ID used for lookup and comparison. */
  sha: string;
  /** Abbreviation for display only. */
  shortSha: string;
  message: string;
  authorName: string;
  authorEmail: string;
  /** Author time in Unix seconds, not JavaScript milliseconds. */
  authorTime: bigint;
  filesChanged: number;
  additions: number;
  deletions: number;
  body: string;
  /** Parents in Git order. An empty array identifies a root commit. */
  parentShas: string[];
}

/** One file reported by a comparison. The previous path can identify a rename. */
export interface ChangedFile {
  path: string;
  status: string;
  additions: number;
  deletions: number;
  fromPath: string;
}

/**
 * Host-assigned identity for a provider binding. Use a new binding when the
 * repository, worktree or authorization context changes. Keys are not credentials.
 */
export interface ReadingScope {
  /** Opaque binding key that every ReadResult must echo. */
  readonly key: string;
  readonly repositoryKey: string;
  readonly worktreeKey?: string;
  readonly label: string;
}

/** A requested ref paired with the full commit ID that pins all pages of this history. */
export interface Revision {
  readonly requestedRef: string;
  readonly commit: string;
}

/** A read result is accepted only for the scope of the operation that requested it. */
export interface ReadResult<T> {
  readonly scopeKey: string;
  readonly value: T;
}

/** Evidence about omissions. Unknown means the provider cannot certify a complete patch. */
export type Completeness =
  | { readonly kind: "complete" }
  | { readonly kind: "partial"; readonly reason: string }
  | { readonly kind: "unknown" };

/** A comparison of the selected commit with its first parent, or the empty tree for a root. */
export interface CommitDiff {
  readonly toCommit: string;
  readonly base: { readonly kind: "commit"; readonly commit: string }
    | { readonly kind: "empty-tree" };
  /** Patch text retained before any display clipping. At most 2 MiB in UTF-8. */
  readonly rawDiff: string;
  readonly completeness: Completeness;
  /** True only for a confirmed empty comparison. Missing text alone is not evidence of emptiness. */
  readonly empty: boolean | undefined;
  readonly files?: readonly ChangedFile[];
}

/** A display name and an unambiguous selector. Branches and tags may have the same name. */
export interface ReadingRef {
  readonly name: string;
  readonly selector: string;
  readonly kind: "branch" | "tag";
}

/**
 * A portable failure category instead of a potentially sensitive backend message.
 * An incompatible provider blocks further reads until the binding is replaced or cleared.
 */
export class RepositoryReadError extends Error {
  constructor(readonly code: "invalid" | "timeout" | "unavailable" | "incompatible") {
    super(`Repository read ${code}.`);
    this.name = "RepositoryReadError";
  }
}

/**
 * Six read-only operations bound to one repository scope. Return the same
 * scope key on every result and pass the supplied abort signal to underlying
 * work. Hosts, not the reader, authorize access and select the repository.
 */
export interface CommitsProvider {
  /** Stable binding for the lifetime of this provider. */
  readonly scope: ReadingScope;
  /** Supply a default ref when the host has not configured a location. */
  describe(signal: AbortSignal): Promise<ReadResult<{ initialRef: string }>>;
  /** Return up to 2,000 branches and tags with distinct selectors. */
  listRefs(signal: AbortSignal): Promise<ReadResult<readonly ReadingRef[]>>;
  /** Preserve the requested spelling and resolve it to a full commit ID. */
  resolve(ref: string, signal: AbortSignal): Promise<ReadResult<Revision>>;
  /**
   * Page from revision.commit, not the moving requestedRef. Honor the exact
   * path, offset and limit. Avoid repeated commits and never advertise another
   * page after returning no rows.
   */
  list(query: {
    readonly revision: Revision;
    readonly path?: string;
    readonly limit: number;
    readonly offset: number;
  }, signal: AbortSignal): Promise<ReadResult<{
    commits: readonly CommitEntry[];
    hasMore: boolean;
  }>>;
  /** Look up this exact ID independently of the visible page and path filter. */
  commit(sha: string, signal: AbortSignal): Promise<ReadResult<CommitEntry>>;
  /** Return a first-parent comparison for the selected commit and optional exact path. */
  diff(query: {
    readonly commit: string;
    readonly path?: string;
    readonly base: "first-parent";
  }, signal: AbortSignal): Promise<ReadResult<CommitDiff>>;
}

/** Host-owned navigation state. The history starting point and the selected detail are independent. */
export interface CommitsLocation {
  /** Requested ref, for example refs/heads/main. */
  readonly ref: string;
  /** Full commit ID to restore a particular history even if ref moves. */
  readonly anchor?: string;
  /** Literal path filter for history and patch, not for exact commit metadata. */
  readonly path?: string;
  /** Full commit ID to inspect, even if it is outside the loaded rows. */
  readonly commit?: string;
}

/** A requested host action. It neither performs navigation nor authorizes execution. */
export type CommitsIntent =
  | { readonly kind: "location"; readonly location: CommitsLocation }
  | { readonly kind: "refresh" }
  | { readonly kind: "explain"; readonly commit: string; readonly subject: string }
  | { readonly kind: "return" };

/** Check both instance and scope against the active reader before accepting an intent. */
export interface CommitsIntentDetail {
  readonly instanceKey: string;
  readonly scopeKey: string;
  readonly intent: CommitsIntent;
}

/** Optional host actions offered alongside history navigation. */
export type ReaderAction = "explain" | "return";

/** Reader memory/render limits, not claims about backend transport limits. */
export const READER_LIMITS = Object.freeze({
  page: 80,
  offset: 10_000,
  loadedRows: 400,
  refs: 2_000,
  patchBytes: 2 * 1024 * 1024,
  renderPatchBytes: 256 * 1024,
  renderPatchLines: 4_000,
  wordPairCells: 65_536,
  wordTotalCells: 524_288,
  requestMs: 10_000,
});

/**
 * @returns The input unchanged if it is a full lowercase SHA-1 or SHA-256 ID.
 * @throws For abbreviated or malformed IDs. This does not check object existence.
 */
export function fullCommit(value: string): string {
  if (typeof value !== "string" || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value))
    throw new Error("Expected a full commit object ID.");
  return value;
}

/**
 * Validate a location and freeze a copy of its declared fields. The core
 * preserves path spelling; individual providers may reject unsupported paths.
 * @throws For invalid ref, path, anchor or commit syntax.
 */
export function readingLocation(value: CommitsLocation): CommitsLocation {
  const { ref, path, anchor, commit } = value;
  if (typeof ref !== "string" || !ref || ref.length > 1024 || /[\0\r\n]/.test(ref))
    throw new Error("Invalid history ref.");
  if (path !== undefined && (typeof path !== "string" || path.length > 4096 || path.includes("\0")))
    throw new Error("Invalid exact-path filter.");
  return Object.freeze({ ref, ...(anchor !== undefined ? { anchor: fullCommit(anchor) } : {}),
    ...(path !== undefined ? { path } : {}), ...(commit !== undefined ? { commit: fullCommit(commit) } : {}) });
}

/**
 * Encode a validated location as a query string without a leading question
 * mark. Set anchor explicitly to preserve a pin. No scope or provider is encoded.
 */
export function locationSearch(location: CommitsLocation): string {
  const clean = readingLocation(location);
  const params = new URLSearchParams({ ref: clean.ref });
  for (const key of ["anchor", "path", "commit"] as const)
    if (clean[key] !== undefined) params.set(key, clean[key]);
  return params.toString();
}

/** Parse a query string with {@link readingLocation}. An absent ref defaults to HEAD. */
export function locationFromSearch(search: string): CommitsLocation {
  const params = new URLSearchParams(search);
  return readingLocation({ ref: params.get("ref") ?? "HEAD",
    ...(params.has("anchor") ? { anchor: params.get("anchor")! } : {}),
    ...(params.has("path") ? { path: params.get("path")! } : {}),
    ...(params.has("commit") ? { commit: params.get("commit")! } : {}) });
}

/**
 * Check whether paired removed and added lines fit the word comparison limits.
 * @param raw - Already bounded patch text.
 * @returns False when a pair or the total exceeds the cell budget. Use plain
 * text instead. True does not establish patch validity or completeness.
 */
export function structuredPatchSafe(raw: string): boolean {
  const lines = raw.split(/\r\n?|\n/);
  const isDel = (line: string) => line.startsWith("-") && !line.startsWith("---");
  const isAdd = (line: string) => line.startsWith("+") && !line.startsWith("+++");
  let total = 0;
  let i = 0;
  while (i < lines.length) {
    if (!isDel(lines[i])) { i++; continue; }
    const start = i;
    while (i < lines.length && isDel(lines[i])) i++;
    const added = i;
    while (i < lines.length && isAdd(lines[i])) i++;
    const pairs = Math.min(added - start, i - added);
    for (let pair = 0; pair < pairs; pair++) {
      const before = lines[start + pair].slice(1), after = lines[added + pair].slice(1);
      if (before === after) continue;
      const cells = (before.split(/(\s+)/).length + 1) * (after.split(/(\s+)/).length + 1);
      total += cells;
      if (cells > READER_LIMITS.wordPairCells || total > READER_LIMITS.wordTotalCells) return false;
    }
  }
  return true;
}

/** Match Chatworks' CRLF/CR/LF split, but retain literal separators in the returned slice. */
function patchPrefixEnd(raw: string, lines: number): number {
  for (const match of raw.matchAll(/\r\n?|\n/g)) {
    if (--lines === 0) return match.index;
  }
  return raw.length;
}

/**
 * Limit a patch display to 256 KiB and 4,000 lines without modifying the input.
 * @returns The whole text or a clipped prefix and a separate plain-text tail.
 * Mark the gap; joining these parts can invent a diff hunk. Local clipping is
 * independent of the provider's completeness report.
 */
export function patchPresentation(raw: string): { text: string; clipped: boolean; tail?: string } {
  const bytes = new TextEncoder().encode(raw);
  if (bytes.length <= READER_LIMITS.renderPatchBytes && patchPrefixEnd(raw, READER_LIMITS.renderPatchLines) === raw.length)
    return { text: raw, clipped: false };
  const tailBytes = 4096, tailLines = 64;
  // Decode only to locate UTF-16 offsets, then slice the original text. This preserves
  // BOMs, literal line endings and even unpaired surrogates, without splitting UTF-8.
  const prefix = (limit: number) => {
    let end = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes.subarray(0, limit), { stream: true }).length;
    if (raw[end - 1] === "\r" && raw[end] === "\n") end--;
    return raw.slice(0, end);
  };
  let start = Math.max(0, bytes.length - tailBytes);
  while (start < bytes.length && (bytes[start] & 0xc0) === 0x80) start++;
  start = raw.length - new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes.subarray(start)).length;
  if (raw[start - 1] === "\r" && raw[start] === "\n") start++;
  let tail = raw.slice(start);
  const endings = [...tail.matchAll(/\r\n?|\n/g)];
  if (endings.length >= tailLines) {
    const boundary = endings[endings.length - tailLines];
    tail = tail.slice(boundary.index + boundary[0].length);
  }
  const beginning = prefix(READER_LIMITS.renderPatchBytes - tailBytes);
  const text = beginning.slice(0, patchPrefixEnd(beginning, READER_LIMITS.renderPatchLines - tailLines));
  // The ending is separate plain text, never concatenated into synthetic diff hunks.
  // No English prose is parsed or used to infer completeness.
  return { text, tail, clipped: true };
}

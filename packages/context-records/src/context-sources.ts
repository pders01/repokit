/**
 * Import from `@jpahd/context-records/sources` to construct records and link
 * statements to the sources they describe. Constructors use the data you
 * supply; they do not read Git, open sessions or verify source text.
 *
 * @module sources
 */
import type {
  ArtifactInput,
  BranchInput,
  ChangeBucket,
  ChangeInput,
  CommitInput,
  DocumentInput,
} from "./inputs.js";

/** A session or an entry within it. Citations distinguish revisions of the same session entry. */
export interface SessionContextSource {
  kind: "session";
  sessionId: string;
  /** Part of the grouping key, not an authorization decision. */
  access: "app-owned" | "external";
  revision: string;
  entryId?: string;
}

/** A tracked path and its blob. The host retains any repository and commit needed to reopen it. */
export interface DocumentContextSource {
  kind: "document";
  path: string;
  objectId: string;
  sessionId?: string;
}

/** One working-tree path and change bucket, optionally scoped to a session. */
export interface ChangeContextSource {
  kind: "change";
  path: string;
  bucket: ChangeBucket;
  sessionId?: string;
  /** HEAD at observation time. Local edits can differ even when this ID is unchanged. */
  head?: string;
}

/** A branch observed at a particular head relative to a target branch. Grouping uses only the branch name. */
export interface BranchContextSource {
  kind: "branch";
  branch: string;
  head: string;
  targetBranch: string;
}

/** A commit ID, optionally scoped to a specific path. Both contribute to the grouping key. */
export interface CommitContextSource {
  kind: "commit";
  commit: string;
  path?: string;
}

/** A captured path identified by session, tool call and path, not by a Git blob. */
export interface ArtifactContextSource {
  kind: "artifact";
  sessionId: string;
  toolCallId: string;
  path: string;
}

/** A citation target. Narrow by kind to read the fields available for that source. */
export type ContextSource =
  | SessionContextSource
  | DocumentContextSource
  | ChangeContextSource
  | BranchContextSource
  | CommitContextSource
  | ArtifactContextSource;

/** How a piece of text contributes to a record, independent of its authority. */
export type ContextStatementRole =
  | "summary"
  | "outcome"
  | "next-step"
  | "scope"
  | "status"
  | "detail";

/** One piece of text with at least one source. Drafts cite all linked sources, in order. */
export interface ContextStatement {
  role: ContextStatementRole;
  text: string;
  sources: readonly [ContextSource, ...ContextSource[]];
}

/** Canonical material describes authored sources, derived material summarizes them, and observed material reports state. */
export type ContextProvenance = "canonical" | "derived" | "observed";

/** Host-maintained status. Draft builders skip stale records; they do not check for newer source data. */
export type ContextFreshness = "current" | "stale" | "immutable" | "snapshot";

interface ContextRecordBase<S extends ContextSource> {
  /** Record identifier, not necessarily unique across revisions of the same source. */
  id: string;
  /** Primary source used for grouping. Statements can cite additional sources. */
  source: S;
  provenance: ContextProvenance;
  freshness: ContextFreshness;
  title: ContextStatement;
  statements: readonly ContextStatement[];
  /** Ordering timestamp in milliseconds. Use a consistent time base across the collection. */
  updatedAt: number;
}

/** A derived session summary assembled by the host, not a verified transcript. */
export interface SessionContextRecord extends ContextRecordBase<SessionContextSource> {
  category: "session-outcome";
}

/** Canonical document title and optional preview linked to a particular blob. */
export interface DocumentContextRecord extends ContextRecordBase<DocumentContextSource> {
  category: "document";
}

/** A snapshot of one path's status and optional change counts. */
export interface ChangeContextRecord extends ContextRecordBase<ChangeContextSource> {
  category: "change";
}

/** An observation of how a branch compares with its target at one point in time. */
export interface BranchContextRecord extends ContextRecordBase<BranchContextSource> {
  category: "branch";
}

/** Canonical commit message and change counts linked to an immutable commit. */
export interface CommitContextRecord extends ContextRecordBase<CommitContextSource> {
  category: "commit";
}

/** A tool observation whose scope statements can cite both the artifact and each affected path. */
export interface ArtifactContextRecord extends ContextRecordBase<ArtifactContextSource> {
  category: "artifact";
}

/** A source-linked title and statements. Narrow by category to recover the primary source type. */
export type ContextRecord =
  | SessionContextRecord
  | DocumentContextRecord
  | ChangeContextRecord
  | BranchContextRecord
  | CommitContextRecord
  | ArtifactContextRecord;

/**
 * Link a document title and optional preview to a blob. The host must verify
 * that the supplied text belongs to that object.
 * @param document - A canonical tracked document. A preview is not necessarily the entire file.
 * @param sessionId - Optional session scope for grouping the path.
 * @returns A current record with `updatedAt: 0`. Supply an ordering timestamp
 * on a copy or keep revisions in chronological input order when timestamps tie.
 * @throws If the input authority is not canonical.
 */
export function documentContext(
  document: DocumentInput,
  sessionId?: string,
): DocumentContextRecord {
  if (document.authority !== "canonical") {
    throw new Error("Knowledge document is not a canonical tracked source");
  }
  const source: DocumentContextSource = {
    kind: "document",
    path: document.path,
    objectId: document.objectId,
    ...(sessionId ? { sessionId } : {}),
  };
  return {
    id: `document:${contextSourceKey(source)}`,
    category: "document",
    source,
    provenance: "canonical",
    freshness: "current",
    title: linkedStatement("summary", document.title, source),
    statements: document.preview
      ? [linkedStatement("summary", document.preview, source)]
      : [],
    updatedAt: 0,
  };
}

/**
 * Describe one working-tree change without embedding a patch.
 * @param file - Path, status and bucket with optional line counts and rename origin.
 * @param scope - Optional session, observed HEAD and update time in milliseconds.
 * @returns An observed snapshot. A HEAD alone does not identify the working file's bytes.
 */
export function changeContext(
  file: ChangeInput,
  scope: { sessionId?: string; head?: string; updatedAt?: number } = {},
): ChangeContextRecord {
  const source: ChangeContextSource = {
    kind: "change",
    path: file.path,
    bucket: file.bucket,
    ...(scope.sessionId ? { sessionId: scope.sessionId } : {}),
    ...(scope.head ? { head: scope.head } : {}),
  };
  const counts = changeCounts(file);
  return {
    id: `change:${contextSourceKey(source)}`,
    category: "change",
    source,
    provenance: "observed",
    freshness: "snapshot",
    title: linkedStatement("summary", file.path, source),
    statements: [
      linkedStatement("status", `${file.status}${counts}`, source),
      ...(file.fromPath
        ? [linkedStatement("detail", `Renamed from ${file.fromPath}`, source)]
        : []),
    ],
    updatedAt: scope.updatedAt ?? 0,
  };
}

/**
 * Describe integration or divergence from a target branch.
 * @param status - Host-supplied comparison. Error text is included when present.
 * @param updatedAt - Observation time in milliseconds.
 * @returns An observed snapshot, not a live check of either branch.
 */
export function branchContext(
  status: BranchInput,
  updatedAt = 0,
): BranchContextRecord {
  const source: BranchContextSource = {
    kind: "branch",
    branch: status.branch,
    head: status.head,
    targetBranch: status.targetBranch,
  };
  const state = status.integrated
    ? `Integrated into ${status.targetBranch}`
    : `${status.ahead} ahead, ${status.behind} behind ${status.targetBranch}`;
  return {
    id: `branch:${contextSourceKey(source)}`,
    category: "branch",
    source,
    provenance: "observed",
    freshness: "snapshot",
    title: linkedStatement("summary", status.branch, source),
    statements: [
      linkedStatement("status", state, source),
      ...(status.error ? [linkedStatement("detail", status.error, source)] : []),
    ],
    updatedAt,
  };
}

/**
 * Link a commit subject, optional body and change counts to the supplied commit.
 * @param commit - Verified metadata with author time in Unix seconds.
 * @param path - Optional path for grouping and citation. Does not filter the supplied counts.
 * @returns A canonical, immutable record with author time converted to milliseconds.
 */
export function commitContext(
  commit: CommitInput,
  path?: string,
): CommitContextRecord {
  const source: CommitContextSource = {
    kind: "commit",
    commit: commit.sha,
    ...(path ? { path } : {}),
  };
  const changeSummary = `${commit.filesChanged} files, +${commit.additions}, -${commit.deletions}`;
  return {
    id: `commit:${contextSourceKey(source)}`,
    category: "commit",
    source,
    provenance: "canonical",
    freshness: "immutable",
    title: linkedStatement("summary", commit.subject, source),
    statements: [
      ...(commit.body ? [linkedStatement("detail", commit.body, source)] : []),
      linkedStatement("status", changeSummary, source),
    ],
    updatedAt: commit.authoredAt * 1_000,
  };
}

/**
 * Record the scope of a tool capture without including the diff bodies.
 * @param artifact - A capture with affected paths, buckets and any error text.
 * @param sessionId - Session that owns the tool call.
 * @returns A snapshot with one scope statement per diff, citing both the
 * artifact and the corresponding change.
 */
export function artifactContext(
  artifact: ArtifactInput,
  sessionId: string,
): ArtifactContextRecord {
  const source: ArtifactContextSource = {
    kind: "artifact",
    sessionId,
    toolCallId: artifact.toolCallId,
    path: artifact.path,
  };
  return {
    id: `artifact:${contextSourceKey(source)}`,
    category: "artifact",
    source,
    provenance: "observed",
    freshness: "snapshot",
    title: linkedStatement("summary", artifact.path, source),
    statements: [
      ...artifact.diffs.map((diff) => linkedStatement(
        "scope",
        diff.path,
        source,
        {
          kind: "change",
          sessionId,
          path: diff.path,
          bucket: diff.bucket,
        },
      )),
      ...(artifact.error ? [linkedStatement("status", artifact.error, source)] : []),
    ],
    updatedAt: artifact.capturedAt,
  };
}

/**
 * Associate text with its supporting sources. No source content is fetched.
 * @param role - Purpose of the statement within the record.
 * @param text - Text that can appear in the rendered draft.
 * @param source - First citation target.
 * @param additionalSources - Other targets whose labels may also be disclosed.
 * @returns The statement with source references in the supplied order.
 */
export function linkedStatement(
  role: ContextStatementRole,
  text: string,
  source: ContextSource,
  ...additionalSources: ContextSource[]
): ContextStatement {
  return { role, text, sources: [source, ...additionalSources] };
}

/**
 * Compute a grouping key, not a revision identifier or an access boundary.
 * For example, document versions at the same path and session share a key
 * even if their blob IDs differ. Commit sources include the commit ID.
 * @param source - Primary source of a record in a single repository.
 * @returns A stable string for grouping or requesting the newest record.
 */
export function contextSourceKey(source: ContextSource): string {
  switch (source.kind) {
    case "session":
      return joinKey(source.kind, source.access, source.sessionId, source.entryId);
    case "document":
      return joinKey(source.kind, source.sessionId, source.path);
    case "change":
      return joinKey(source.kind, source.sessionId, source.bucket, source.path);
    case "branch":
      return joinKey(source.kind, source.branch);
    case "commit":
      return joinKey(source.kind, source.commit, source.path);
    case "artifact":
      return joinKey(source.kind, source.sessionId, source.toolCallId, source.path);
    default:
      return assertNever(source);
  }
}

/**
 * Combine title, statement text and selected primary source fields for local search.
 * @param record - A record the caller is allowed to expose in search results.
 * @returns Space-separated, locale-lowercased text. This can include private paths and identifiers.
 */
export function contextSearchText(record: ContextRecord): string {
  return [
    record.title.text,
    ...record.statements.map((statement) => statement.text),
    contextSourceSearchText(record.source),
  ]
    .join(" ")
    .toLocaleLowerCase();
}

function contextSourceSearchText(source: ContextSource): string {
  switch (source.kind) {
    case "session":
      return `${source.sessionId} ${source.entryId ?? ""}`;
    case "document":
      return `${source.path} ${source.objectId}`;
    case "change":
      return `${source.path} ${source.bucket} ${source.head ?? ""}`;
    case "branch":
      return `${source.branch} ${source.head} ${source.targetBranch}`;
    case "commit":
      return `${source.commit} ${source.path ?? ""}`;
    case "artifact":
      return `${source.sessionId} ${source.toolCallId} ${source.path}`;
    default:
      return assertNever(source);
  }
}

function changeCounts(file: ChangeInput): string {
  const additions = file.additions ?? 0;
  const deletions = file.deletions ?? 0;
  return additions || deletions ? ` · +${additions} -${deletions}` : "";
}

function joinKey(...parts: Array<string | undefined>): string {
  return parts
    .filter((part): part is string => part !== undefined && part !== "")
    .map((part) => encodeURIComponent(part))
    .join(":");
}

function assertNever(value: never): never {
  throw new Error(`Unhandled context source: ${String(value)}`);
}

/**
 * Import from `@jpahd/context-records/aggregation` to inspect the history of
 * each source without losing superseded records.
 *
 * @module aggregation
 */
import { assertContextPolicy } from "./context-policy.js";
import { contextCitationKey } from "./context-source-identity.js";
import {
  contextSourceKey,
  type ContextRecord,
  type ContextSource,
  type ContextStatement,
} from "./context-sources.js";

/** Whether a record remains in the group's current set. This is independent of freshness. */
export type ContextRecordDisposition = "current" | "superseded";

/** A later equivalent record replaces a duplicate; a newer summary can also replace different derived text. */
export type ContextSupersessionReason =
  | "newer-derived-record"
  | "duplicate-derived-content"
  | "duplicate-source-content";

/** One record and its disposition within a single source group's history. */
export interface ContextChronologyEntry {
  record: ContextRecord;
  disposition: ContextRecordDisposition;
  /** Zero-based index in this group's chronology, not in the input array. */
  position: number;
  /** Index of the replacing entry, which may itself have been superseded. */
  supersededByPosition?: number;
  reason?: ContextSupersessionReason;
}

/** Revisions and observations that share a source key. */
export interface ContextSourceGroup {
  /** Stable grouping key. It need not identify a specific revision. */
  key: string;
  /** Source of the last entry in chronology, not necessarily the one a user approved. */
  source: ContextSource;
  /** Oldest first, preserving input order for equal timestamps. */
  chronology: readonly ContextChronologyEntry[];
  /** All non-superseded entries in chronological order. This can include stale records. */
  current: readonly ContextRecord[];
}

/** Two views over the same records, neither of which implies approval for a prompt. */
export interface ContextAggregation {
  /** Groups ordered by newest update first, then by key. */
  groups: readonly ContextSourceGroup[];
  /** Non-superseded records across all groups, newest first. */
  currentRecords: readonly ContextRecord[];
}

/**
 * Group records by source key and mark superseded entries without deleting them.
 * Equivalent content includes freshness and citation identities, not just
 * visible text. Distinct canonical records and observations can remain current
 * together. Only the newest derived summary in each group remains current.
 *
 * @param records - Records from one repository. Later input wins timestamp ties.
 * @returns Per-source histories and a combined view of non-superseded records.
 * @throws If a record's category and provenance disagree.
 */
export function aggregateContextRecords(
  records: readonly ContextRecord[],
): ContextAggregation {
  const grouped = new Map<string, Array<{ record: ContextRecord; inputPosition: number; contentKey: string }>>();
  records.forEach((record, inputPosition) => {
    assertContextPolicy(record);
    const key = contextSourceKey(record.source);
    const values = grouped.get(key) ?? [];
    values.push({ record, inputPosition, contentKey: recordContentKey(record) });
    grouped.set(key, values);
  });

  const groups = [...grouped.entries()].map(([key, values]) => {
    values.sort(compareChronology);
    const newestDerivedPosition = findNewestDerivedPosition(values);
    const newestEquivalentPositions = new Map(values.map(({ contentKey }, position) => [contentKey, position] as const));
    const chronology = values.map(({ record, contentKey }, position): ContextChronologyEntry => {
      const equivalentPosition = newestEquivalentPositions.get(contentKey);
      if (equivalentPosition !== undefined && equivalentPosition !== position) {
        return {
          record,
          disposition: "superseded",
          position,
          supersededByPosition: equivalentPosition,
          reason: record.provenance === "derived"
            ? "duplicate-derived-content"
            : "duplicate-source-content",
        };
      }
      if (
        record.provenance === "derived" &&
        newestDerivedPosition !== undefined &&
        position !== newestDerivedPosition
      ) {
        return {
          record,
          disposition: "superseded",
          position,
          supersededByPosition: newestDerivedPosition,
          reason: "newer-derived-record",
        };
      }
      return { record, disposition: "current", position };
    });
    const current = chronology
      .filter((entry) => entry.disposition === "current")
      .map((entry) => entry.record);
    const latest = values.at(-1)?.record;
    if (!latest) throw new Error(`Context group ${key} is empty`);
    return {
      key,
      source: latest.source,
      chronology,
      current,
    } satisfies ContextSourceGroup;
  });

  groups.sort((left, right) =>
    newestTimestamp(right) - newestTimestamp(left) || left.key.localeCompare(right.key)
  );
  const currentRecords = groups
    .flatMap((group) => group.current)
    .sort((left, right) =>
      right.updatedAt - left.updatedAt ||
      contextSourceKey(left.source).localeCompare(contextSourceKey(right.source)) ||
      left.id.localeCompare(right.id)
    );
  return { groups, currentRecords };
}

function compareChronology(
  left: { record: ContextRecord; inputPosition: number },
  right: { record: ContextRecord; inputPosition: number },
): number {
  return left.record.updatedAt - right.record.updatedAt ||
    left.inputPosition - right.inputPosition;
}

function findNewestDerivedPosition(
  values: readonly { record: ContextRecord }[],
): number | undefined {
  for (let position = values.length - 1; position >= 0; --position) {
    if (values[position]?.record.provenance === "derived") return position;
  }
  return undefined;
}

function recordContentKey(record: ContextRecord): string {
  return JSON.stringify({
    category: record.category,
    provenance: record.provenance,
    source: contextCitationKey(record.source),
    freshness: record.freshness,
    title: statementKey(record.title),
    statements: record.statements.map(statementKey),
  });
}

function statementKey(statement: ContextStatement) {
  return [statement.role, statement.text, statement.sources.map(contextCitationKey)] as const;
}

function newestTimestamp(group: ContextSourceGroup): number {
  return group.chronology.at(-1)?.record.updatedAt ?? 0;
}

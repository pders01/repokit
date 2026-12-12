/**
 * Import from `@jpahd/context-records/policy` to check a record's declared
 * provenance and obtain a display label. These checks do not authorize access.
 *
 * @module policy
 */
import type { ContextRecord, ContextProvenance } from "./context-sources.js";

/** How to distinguish authored sources, summaries and observations when presenting a record. */
export type ContextPresentationKind =
  | "canonical-source"
  | "derived-annotation"
  | "observed-state";

/** Presentation metadata for one record. It never grants permission to edit the checkout. */
export interface ContextPolicy {
  authority: ContextProvenance;
  presentation: ContextPresentationKind;
  label: "canonical source" | "derived annotation" | "observed state";
  checkoutWrite: "forbidden";
}

const policies: Record<ContextProvenance, ContextPolicy> = {
  canonical: {
    authority: "canonical",
    presentation: "canonical-source",
    label: "canonical source",
    checkoutWrite: "forbidden",
  },
  derived: {
    authority: "derived",
    presentation: "derived-annotation",
    label: "derived annotation",
    checkoutWrite: "forbidden",
  },
  observed: {
    authority: "observed",
    presentation: "observed-state",
    label: "observed state",
    checkoutWrite: "forbidden",
  },
};

/**
 * Get a fresh copy of the presentation policy for a record.
 * @param record - A record with provenance appropriate to its category.
 * @returns Authority, presentation kind, human-readable label and write restriction.
 * @throws If {@link assertContextPolicy} rejects the record.
 */
export function contextPolicy(record: ContextRecord): ContextPolicy {
  assertContextPolicy(record);
  return { ...policies[record.provenance] };
}

/**
 * Check that documents and commits are canonical, session outcomes are derived,
 * and changes, branches and artifacts are observed.
 *
 * @param record - A typed record from the host, not arbitrary JSON.
 * @throws For an unknown category or mismatched provenance. A successful check
 * does not verify the source, freshness, accuracy or permission to share it.
 */
export function assertContextPolicy(record: ContextRecord): void {
  const expected = expectedProvenance(record);
  if (record.provenance !== expected) {
    throw new Error(
      `Invalid ${record.category} context authority: expected ${expected}, received ${record.provenance}`,
    );
  }
}

function expectedProvenance(record: ContextRecord): ContextProvenance {
  switch (record.category) {
    case "document":
    case "commit":
      return "canonical";
    case "session-outcome":
      return "derived";
    case "change":
    case "branch":
    case "artifact":
      return "observed";
    default:
      return assertNever(record);
  }
}

function assertNever(value: never): never {
  throw new Error(`Unhandled context category: ${String(value)}`);
}

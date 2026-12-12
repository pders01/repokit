/**
 * Import from `@jpahd/context-records` for the combined API. The host supplies
 * source data, keeps each collection scoped to one repository and decides
 * which records may be disclosed. Drafting does not read files or send data.
 *
 * @module context-records
 */
export * from "./inputs.js";
export * from "./context-sources.js";
export * from "./context-policy.js";
export * from "./context-aggregation.js";
export * from "./context-prompt.js";

import { contextSourceKey, type ContextSource } from "./context-sources.js";

/** Identity of a citation target, not a historical ID for live observations. */
export function contextCitationKey(source: ContextSource): string {
  const group = contextSourceKey(source);
  switch (source.kind) {
    case "session": return JSON.stringify([group, source.revision]);
    case "document": return JSON.stringify([group, source.objectId]);
    case "change": return JSON.stringify([group, source.head ?? null]);
    case "branch": return JSON.stringify([group, source.head, source.targetBranch]);
    case "commit":
    case "artifact": return JSON.stringify([group]);
  }
}

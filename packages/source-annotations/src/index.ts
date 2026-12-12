/**
 * Import from `@jpahd/source-annotations` to store private notes in Node.js.
 * Use the service for persistence or the Git helpers to compute targets and
 * placements without a store. The root also re-exports the portable types.
 *
 * @module source-annotations
 */
export { AnnotationService } from "./service.js";
export {
  createGitResolver,
  createGitTarget,
  gitRepositoryKey,
  resolveAnnotationRef,
} from "./git-target.js";
export type * from "./contracts.js";

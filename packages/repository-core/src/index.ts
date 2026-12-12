/**
 * Read files, history and diffs from local Git objects. Import these exports
 * from `@jpahd/repository-core`. For uncommitted changes use the separate
 * `@jpahd/repository-core/workspace` entry.
 *
 * @module repository-core
 */
export type * from "./contracts.js";
export {
  compareRepositoryRefs,
  describeKnowledgeDocument,
  getRepositoryBlame,
  getRepositoryDiff,
  getRepositoryFile,
  getRepositoryInfo,
  listKnowledgeDocuments,
  listRepositoryCommits,
  listRepositoryRefs,
  listRepositoryTree,
  parseRepositoryBlame,
  repositoryPath,
} from "./repository.js";
export { searchRepositoryFiles } from "./file-search.js";

/** A patch preview returned by {@link getRepositoryDiff}. */
export interface RepositoryDiff {
  rawDiff: string;
  /** The preview ended at the byte limit, possibly in the middle of a hunk. */
  truncated: boolean;
}

/** Local checkout state at the time of the read. */
export interface RepositoryInfo {
  root: string;
  branch: string;
  /** Local origin/HEAD hint, falling back to the current branch. */
  defaultBranch: string;
  /** Full HEAD commit ID. Use this rather than shortHead to pin reads. */
  head: string;
  shortHead: string;
}

/** A local branch or tag with the namespace prefix removed from its name. */
export interface RepositoryRef {
  name: string;
  kind: "branch" | "tag";
  /** Commit object ID, not an annotated tag object ID. */
  commit: string;
  /** Committer time in Unix seconds, or zero for an annotated tag. */
  committedAt: number;
  subject: string;
}

/** A single tree entry. Its object ID can identify a blob, tree or submodule commit. */
export interface RepositoryTreeEntry {
  name: string;
  path: string;
  type: "file" | "directory" | "symlink" | "submodule";
  size: number;
  objectId: string;
}

/** A preview returned by {@link getRepositoryFile}, tied to a specific Git tree. */
export interface RepositoryFile {
  /** Repository-relative blob path. */
  path: string;
  /** Resolved commit ID, even if the request used a branch name. */
  ref: string;
  /** Decoded text, or an empty string when binary is true. */
  content: string;
  /** Full blob size in bytes, not the length of the decoded string. */
  size: number;
  /** The preview contains NUL or cannot be decoded as UTF-8. */
  binary: boolean;
  /** The blob exceeds 512 KiB. An unfinished final UTF-8 character is omitted. */
  truncated: boolean;
  /** Blob ID. The same bytes can appear at several paths or commits. */
  objectId: string;
  /** Lowercase filename extension, when present. */
  language?: string;
}

/** One history row. Use the full sha for selection; shortSha is for display. */
export interface RepositoryCommit {
  sha: string;
  shortSha: string;
  subject: string;
  body: string;
  authorName: string;
  authorEmail: string;
  /** Author timestamp in Unix seconds. */
  authoredAt: number;
  /** Git parent order. The first entry is the default diff base. */
  parentShas: string[];
  filesChanged: number;
  additions: number;
  deletions: number;
}

/** One changed path. A rename or copy can also carry its previous path. */
export interface RepositoryChangedFile {
  path: string;
  fromPath?: string;
  status: "added" | "modified" | "deleted" | "renamed" | "copied" | "type-changed" | "unknown";
  additions: number;
  deletions: number;
}

/** Resolved endpoints and line totals for the returned rows, not necessarily every change. */
export interface RepositoryComparison {
  baseRef: string;
  headRef: string;
  files: RepositoryChangedFile[];
  additions: number;
  deletions: number;
}

/** One-based source line and its attribution. The author timestamp is in Unix seconds. */
export interface RepositoryBlameLine {
  line: number;
  text: string;
  commit: string;
  authorName: string;
  authorEmail: string;
  authoredAt: number;
  summary: string;
}

/** Markdown title and excerpt with a caller-supplied blob identity. */
export interface KnowledgeDocument {
  authority: "canonical";
  path: string;
  title: string;
  preview: string;
  objectId: string;
  modified: boolean;
}

/** Markdown discovered in a pinned commit, never a mutable filesystem preview. */
export interface RepositoryMarkdownDocument extends KnowledgeDocument {
  ref: string;
}

/** A path search has separate limits on scanning the tree and returning matches. */
export interface RepositoryFileSearch {
  /** Full commit ID to pass to {@link getRepositoryFile} for the next read. */
  ref: string;
  /** Ranked paths of matching regular files. */
  paths: string[];
  /** More than 100 matches were found in the scanned entries. */
  truncated: boolean;
  /** The scan stopped early (2 MiB or 50,000 entries) or encountered a partial record. */
  incomplete: boolean;
}

/**
 * Import types from `@jpahd/context-records/inputs` to adapt host data to the
 * record constructors. The host verifies identities and supplies source text.
 *
 * @module inputs
 */
/** The version of a working-tree change. A partially staged path can have two buckets. */
export type ChangeBucket = "staged" | "unstaged" | "untracked" | "conflicted";

/** A tracked document whose text and object ID the host has verified together. */
export interface DocumentInput {
  authority: "canonical";
  path: string;
  title: string;
  /** Text to include as a summary. An empty preview leaves only the title. */
  preview: string;
  /** Full blob ID, not the commit ID or branch name. */
  objectId: string;
}

/** Status for one path and bucket. This describes the change, not the patch contents. */
export interface ChangeInput {
  path: string;
  /** Previous path, rendered as a rename when present. */
  fromPath?: string;
  status: string;
  bucket: ChangeBucket;
  additions?: number;
  deletions?: number;
}

/** A branch comparison supplied by the host, including any diagnostic to display. */
export interface BranchInput {
  branch: string;
  head: string;
  targetBranch: string;
  /** When true, the status reports integration instead of the ahead/behind counts. */
  integrated: boolean;
  ahead: number;
  behind: number;
  error?: string;
}

/** Metadata and change counts for a verified Git commit. */
export interface CommitInput {
  sha: string;
  subject: string;
  body: string;
  /** Author timestamp in Unix seconds. The record converts this to milliseconds. */
  authoredAt: number;
  filesChanged: number;
  additions: number;
  deletions: number;
}

/** A tool's capture of affected paths. The record includes any error text supplied here. */
export interface ArtifactInput {
  toolCallId: string;
  path: string;
  /** Capture time in milliseconds, used directly as the record's updatedAt. */
  capturedAt: number;
  diffs: readonly { path: string; bucket: ChangeBucket }[];
  error?: string;
}

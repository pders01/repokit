import { extname } from "node:path";
import type {
  KnowledgeDocument,
  RepositoryBlameLine,
  RepositoryChangedFile,
  RepositoryCommit,
  RepositoryComparison,
  RepositoryFile,
  RepositoryInfo,
  RepositoryRef,
  RepositoryTreeEntry,
  RepositoryDiff,
  RepositoryMarkdownDocument,
} from "./contracts.js";
import { runGit } from "./git.js";
import { resolveCommit } from "./commit.js";
import { parseRepositoryLog, REPOSITORY_LOG_FORMAT } from "./repository-log.js";
import { decodeTextPreview } from "./text-preview.js";

const MAX_FILE_BYTES = 512 * 1024;
const MAX_DIFF_BYTES = 2 * 1024 * 1024;
const MAX_TREE_ENTRIES = 2_000;
const MAX_COMPARE_FILES = 2_000;
const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/**
 * Read the current HEAD and branch without contacting a remote.
 *
 * @param cwd - Repository root selected by the caller.
 * @returns The checkout state, with `branch: "detached"` for a detached HEAD.
 * @throws If HEAD has no commit yet. Use workspace status for an unborn branch.
 */
export async function getRepositoryInfo(cwd: string): Promise<RepositoryInfo> {
  const [head, branch, remoteDefault] = await Promise.all([
    gitRequired(cwd, ["rev-parse", "--verify", "HEAD"]),
    gitRequired(cwd, ["branch", "--show-current"]),
    git(cwd, [
      "symbolic-ref",
      "--quiet",
      "--short",
      "refs/remotes/origin/HEAD",
    ]),
  ]);
  const branchName = branch.stdout.trim() || "detached";
  const defaultBranch =
    remoteDefault.exitCode === 0
      ? remoteDefault.stdout.trim().replace(/^origin\//, "")
      : branchName;
  const sha = head.stdout.trim();
  return {
    root: cwd,
    branch: branchName,
    defaultBranch,
    head: sha,
    shortHead: sha.slice(0, 8),
  };
}

/**
 * List local branches and tags that point to commits. Tree and blob tags are omitted.
 * @param cwd - Repository root.
 * @returns Local names and commit IDs. Annotated commit tags are peeled.
 */
export async function listRepositoryRefs(
  cwd: string,
): Promise<RepositoryRef[]> {
  const result = await gitRequired(cwd, [
    "for-each-ref",
    "--sort=-committerdate",
    "--format=%(refname)%00%(objecttype)%00%(objectname)%00%(*objecttype)%00%(*objectname)%00%(committerdate:unix)%00%(subject)",
    "refs/heads",
    "refs/tags",
  ]);
  return result.stdout
    .split("\n")
    .filter(Boolean)
    .flatMap((line): RepositoryRef[] => {
      const [fullName = "", type, objectId, peeledType, peeledId, timestamp, subject = ""] = line.split("\0");
      const commit = type === "commit" ? objectId : type === "tag" && peeledType === "commit" ? peeledId : undefined;
      if (commit === undefined) return []; // Tree and blob tags are not commit refs.
      if (!OBJECT_ID.test(commit)) throw new Error("Invalid Git ref commit ID");
      const kind = fullName.startsWith("refs/heads/") ? "branch" : "tag";
      const prefix = kind === "branch" ? "refs/heads/" : "refs/tags/";
      return [{ name: fullName.slice(prefix.length), kind, commit, committedAt: Number(timestamp) || 0, subject }];
    });
}

/**
 * List one directory in a commit, without descending into subdirectories.
 *
 * @param cwd - Repository root.
 * @param ref - Commit ID or ref to resolve.
 * @param path - Repository-relative directory; the empty string selects the root.
 * @returns Up to 2,000 entries, with directories first. There is no continuation
 * token or completeness flag. A full result may omit other entries.
 */
export async function listRepositoryTree(
  cwd: string,
  ref = "HEAD",
  path = "",
): Promise<RepositoryTreeEntry[]> {
  const safeRef = await resolveCommit(cwd, ref);
  const safePath = repositoryPath(path, true);
  const target = safePath ? `${safeRef}:${safePath}` : safeRef;
  const result = await gitRequired(cwd, ["ls-tree", "-z", "-l", target]);
  return result.stdout
    .split("\0")
    .filter(Boolean)
    .slice(0, MAX_TREE_ENTRIES)
    .flatMap((entry): RepositoryTreeEntry[] => {
      const tab = entry.indexOf("\t");
      if (tab < 0) return [];
      const [mode = "", objectType = "", objectId = "", rawSize = "-"] = entry
        .slice(0, tab)
        .split(/\s+/);
      const name = entry.slice(tab + 1);
      const type = treeEntryType(mode, objectType);
      return [
        {
          name,
          path: safePath ? `${safePath}/${name}` : name,
          type,
          size: Number(rawSize) || 0,
          objectId,
        },
      ];
    })
    .sort(
      (left, right) =>
        Number(right.type === "directory") -
          Number(left.type === "directory") ||
        left.name.localeCompare(right.name),
    );
}

/**
 * Read a blob at a single commit. Edits in the index or working tree are ignored.
 *
 * @param cwd - Repository root.
 * @param path - Repository-relative Git path, using forward slashes.
 * @param ref - Commit ID or ref. Pass a previous result's `ref` to repeat the read.
 * @returns A preview of at most 512 KiB with the resolved commit and blob IDs.
 * Check `binary` and `truncated` before using the content as a complete text file.
 * @throws If the path is invalid, Git cannot resolve the commit or read the blob,
 * or a command exceeds its deadline. Missing objects are not fetched implicitly.
 *
 * @example
 * ```ts
 * import { getRepositoryFile } from "@jpahd/repository-core";
 *
 * const file = await getRepositoryFile(process.cwd(), "README.md");
 * if (!file.binary && !file.truncated) console.log(file.content);
 * ```
 */
export async function getRepositoryFile(
  cwd: string,
  path: string,
  ref = "HEAD",
): Promise<RepositoryFile> {
  const safePath = repositoryPath(path);
  const safeRef = await resolveCommit(cwd, ref);
  const object = `${safeRef}:${safePath}`;
  const [sizeResult, objectResult, contentResult] = await Promise.all([
    gitRequired(cwd, ["cat-file", "-s", object]),
    gitRequired(cwd, ["rev-parse", object]),
    gitRequired(cwd, ["cat-file", "blob", object], MAX_FILE_BYTES + 1),
  ]);
  const size = Number(sizeResult.stdout.trim()) || 0;
  const bytes = contentResult.bytes;
  const truncated = size > MAX_FILE_BYTES || bytes.byteLength > MAX_FILE_BYTES;
  const content = decodeBlobPreview(bytes, truncated);
  const binary = content === undefined;
  return {
    path: safePath,
    ref: safeRef,
    content: content ?? "",
    size,
    binary,
    truncated,
    objectId: objectResult.stdout.trim(),
    language: extname(safePath).slice(1).toLowerCase() || undefined,
  };
}

/**
 * Read a page of history in Git date order.
 *
 * @param cwd - Repository root.
 * @param options - Use `{}` for HEAD. Supply a full commit ID as `ref` to keep
 * pages stable, and optionally a literal `path`. The default limit is 50 (1–200)
 * and the default offset is zero (0–100,000).
 * @returns The requested rows and whether another row was found.
 * @throws For shallow history, oversized metadata or invalid log encoding.
 */
export async function listRepositoryCommits(
  cwd: string,
  options: { ref?: string; path?: string; limit?: number; offset?: number },
): Promise<{ commits: RepositoryCommit[]; hasMore: boolean }> {
  await assertFullHistory(cwd);
  const ref = await resolveCommit(cwd, options.ref || "HEAD");
  const path = repositoryPath(options.path || "", true);
  const limit = boundedInteger(options.limit, 50, 1, 200);
  const offset = boundedInteger(options.offset, 0, 0, 100_000);
  const args = [
    "log",
    ref,
    `--max-count=${limit + 1}`,
    `--skip=${offset}`,
    "--date-order",
    "--no-color",
    "--no-show-signature",
    "--no-notes",
    "--encoding=UTF-8",
    `--format=${REPOSITORY_LOG_FORMAT}`,
    "--shortstat",
  ];
  if (path) args.push("--", `:(literal)${path}`);
  const result = await gitRequired(cwd, args);
  const commits = parseRepositoryLog(result.bytes);
  return { commits: commits.slice(0, limit), hasMore: commits.length > limit };
}

/**
 * Produce patch text between two commits, optionally for a single literal path.
 *
 * @param cwd - Repository root.
 * @param options - `toRef` defaults to HEAD. Omit `fromRef` for the first parent
 * or, for a verified root commit, the empty tree.
 * @returns Up to 2 MiB of patch text, possibly including Git binary patches.
 * @throws For shallow history, unavailable parents or invalid UTF-8.
 */
export async function getRepositoryDiff(
  cwd: string,
  options: { fromRef?: string; toRef?: string; path?: string },
): Promise<RepositoryDiff> {
  await assertFullHistory(cwd);
  const toRef = await resolveCommit(cwd, options.toRef || "HEAD");
  let fromRef: string;
  if (options.fromRef) {
    fromRef = await resolveCommit(cwd, options.fromRef);
  } else {
    const parents = await gitRequired(cwd, ["rev-list", "--parents", "--max-count=1", toRef]);
    const [commit, ...parentIds] = parents.stdout.slice(0, -1).split(" ");
    if (!parents.stdout.endsWith("\n") || commit !== toRef ||
        parentIds.some((id) => !OBJECT_ID.test(id) || id.length !== toRef.length)) {
      throw new Error("Git commit parent metadata could not be verified");
    }
    fromRef = parentIds[0] ?? (await gitRequired(cwd, ["hash-object", "-t", "tree", "/dev/null"])).stdout.trim();
  }
  // Force revision interpretation even if a named parent object is missing.
  const args = ["diff", "--no-ext-diff", "--no-textconv", "--binary", fromRef, toRef, "--"];
  const path = repositoryPath(options.path || "", true);
  if (path) args.push(`:(literal)${path}`);
  const result = await gitRequired(cwd, args, MAX_DIFF_BYTES + 1);
  const truncated = result.bytes.byteLength > MAX_DIFF_BYTES;
  const bytes = truncated
    ? result.bytes.subarray(0, MAX_DIFF_BYTES)
    : result.bytes;
  const rawDiff = decodeTextPreview(bytes, truncated);
  if (rawDiff === undefined) throw new Error("Git diff could not be decoded as UTF-8 without loss");
  return { rawDiff, truncated };
}

/**
 * Compare two committed trees with rename detection. For patch text use
 * {@link getRepositoryDiff} instead.
 *
 * @param cwd - Repository root.
 * @param baseRef - Starting commit or ref.
 * @param headRef - Destination commit or ref.
 * @returns Both resolved commit IDs and statistics for up to 2,000 changed files.
 */
export async function compareRepositoryRefs(
  cwd: string,
  baseRef: string,
  headRef: string,
): Promise<RepositoryComparison> {
  const [base, head] = await Promise.all([
    resolveCommit(cwd, baseRef),
    resolveCommit(cwd, headRef),
  ]);
  const [statusResult, statsResult] = await Promise.all([
    gitRequired(cwd, [
      "diff",
      "--name-status",
      "-z",
      "--find-renames",
      base,
      head,
    ]),
    gitRequired(cwd, ["diff", "--numstat", "-z", "--find-renames", base, head]),
  ]);
  const files = parseChangedFiles(statusResult.stdout).slice(
    0,
    MAX_COMPARE_FILES,
  );
  const stats = parseNumstat(statsResult.stdout);
  let additions = 0;
  let deletions = 0;
  for (const file of files) {
    const value =
      stats.get(file.path) ??
      (file.fromPath ? stats.get(file.fromPath) : undefined);
    file.additions = value?.additions ?? 0;
    file.deletions = value?.deletions ?? 0;
    additions += file.additions;
    deletions += file.deletions;
  }
  return { baseRef: base, headRef: head, files, additions, deletions };
}

/**
 * Attribute each line of a committed file to the commit that last changed it.
 *
 * @param cwd - Repository root.
 * @param path - Repository-relative file path.
 * @param ref - Revision containing the file. The working tree is never used.
 * @returns One attribution per line, in file order.
 * @throws If the repository is shallow or Git cannot read the requested file.
 */
export async function getRepositoryBlame(
  cwd: string,
  path: string,
  ref = "HEAD",
): Promise<RepositoryBlameLine[]> {
  const safePath = repositoryPath(path);
  await assertFullHistory(cwd);
  const args = ["blame", "--no-textconv", "--line-porcelain", await resolveCommit(cwd, ref)];
  args.push("--", safePath);
  const result = await gitRequired(cwd, args);
  return parseRepositoryBlame(result.stdout);
}

/**
 * Find regular `.md` and `.mdx` blobs in one commit, ignoring live edits.
 *
 * @param cwd - Repository root.
 * @param ref - Commit ID or ref to resolve.
 * @returns Metadata from the first 250 candidates. Non-text previews are omitted.
 * @throws If a required object cannot be read. An unreadable object is not
 * treated as an absent document.
 */
export async function listKnowledgeDocuments(
  cwd: string,
  ref = "HEAD",
): Promise<RepositoryMarkdownDocument[]> {
  const commit = await resolveCommit(cwd, ref);
  const tracked = await gitRequired(cwd, ["ls-tree", "-r", "-z", "--full-tree", commit]);
  const entries = tracked.stdout.split("\0").flatMap((entry) => {
    const match = /^100(?:644|755) blob ([0-9a-f]+)\t(.*)$/s.exec(entry);
    return match && /\.(?:md|mdx)$/.test(match[2]) ? [{ objectId: match[1], path: match[2] }] : [];
  }).slice(0, 250);
  const documents: RepositoryMarkdownDocument[] = [];
  for (const { path, objectId } of entries) {
    repositoryPath(path);
    if (!OBJECT_ID.test(objectId)) throw new Error("Invalid Git Markdown blob ID");
    const { bytes } = await gitRequired(cwd, ["cat-file", "blob", objectId], MAX_FILE_BYTES + 1);
    const content = decodeBlobPreview(bytes);
    if (content !== undefined) documents.push({
      ...describeKnowledgeDocument(path, content, objectId, false),
      ref: commit,
    });
  }
  return documents;
}

function decodeBlobPreview(bytes: Uint8Array, truncated = bytes.byteLength > MAX_FILE_BYTES): string | undefined {
  return decodeTextPreview(bytes.subarray(0, MAX_FILE_BYTES), truncated);
}

/**
 * Extract the first level-one Markdown heading and a 240-character excerpt.
 * The path is the fallback title. The caller supplies the blob ID and modified
 * flag; this function does not verify the text against Git.
 */
export function describeKnowledgeDocument(path: string, content: string, objectId: string, modified: boolean): KnowledgeDocument {
  const title = content.match(/^#\s+(.+)$/m)?.[1]?.trim() || path;
  const body = content.replace(/^#\s+.+$/m, "").replace(/\s+/g, " ").trim();
  return { authority: "canonical", path, title, preview: body.slice(0, 240), objectId, modified };
}

function parseChangedFiles(raw: string): RepositoryChangedFile[] {
  const values = raw.split("\0").filter(Boolean);
  const files: RepositoryChangedFile[] = [];
  for (let index = 0; index < values.length;) {
    const code = values[index++] || "";
    const status = statusName(code[0] || "");
    if (code.startsWith("R") || code.startsWith("C")) {
      const fromPath = values[index++] || "";
      const path = values[index++] || "";
      if (path)
        files.push({ path, fromPath, status, additions: 0, deletions: 0 });
    } else {
      const path = values[index++] || "";
      if (path) files.push({ path, status, additions: 0, deletions: 0 });
    }
  }
  return files;
}

function parseNumstat(
  raw: string,
): Map<string, { additions: number; deletions: number }> {
  const values = raw.split("\0");
  const result = new Map<string, { additions: number; deletions: number }>();
  for (let index = 0; index < values.length;) {
    const record = values[index++] || "";
    if (!record) continue;
    const firstTab = record.indexOf("\t");
    const secondTab = record.indexOf("\t", firstTab + 1);
    if (firstTab < 0 || secondTab < 0) throw new Error("Invalid Git numstat record");
    const added = record.slice(0, firstTab);
    const deleted = record.slice(firstTab + 1, secondTab);
    const path = record.slice(secondTab + 1);
    const value = {
      additions: Number(added) || 0,
      deletions: Number(deleted) || 0,
    };
    if (path) {
      result.set(path, value);
    } else {
      const fromPath = values[index++] || "";
      const toPath = values[index++] || "";
      if (fromPath) result.set(fromPath, value);
      if (toPath) result.set(toPath, value);
    }
  }
  return result;
}

/** Parse the text output of `git blame --line-porcelain` into line attributions. */
export function parseRepositoryBlame(raw: string): RepositoryBlameLine[] {
  const lines = raw.split("\n");
  const metadata = new Map<
    string,
    Omit<RepositoryBlameLine, "line" | "text">
  >();
  const output: RepositoryBlameLine[] = [];
  let commit = "";
  let line = 0;
  let current = { authorName: "", authorEmail: "", authoredAt: 0, summary: "" };
  for (const value of lines) {
    const header = value.match(/^([0-9a-f]{40}|[0-9a-f]{64}) \d+ (\d+)(?: \d+)?$/);
    if (header) {
      commit = header[1] || "";
      line = Number(header[2]) || output.length + 1;
      const cached = metadata.get(commit);
      current = cached
        ? { ...cached }
        : { authorName: "", authorEmail: "", authoredAt: 0, summary: "" };
    } else if (value.startsWith("author ")) current.authorName = value.slice(7);
    else if (value.startsWith("author-mail "))
      current.authorEmail = value.slice(12).replace(/[<>]/g, "");
    else if (value.startsWith("author-time "))
      current.authoredAt = Number(value.slice(12)) || 0;
    else if (value.startsWith("summary ")) current.summary = value.slice(8);
    else if (value.startsWith("\t")) {
      const shared = { commit, ...current };
      metadata.set(commit, shared);
      output.push({ line, text: value.slice(1), ...shared });
    }
  }
  return output;
}

function treeEntryType(
  mode: string,
  objectType: string,
): RepositoryTreeEntry["type"] {
  if (mode === "120000") return "symlink";
  if (mode === "160000" || objectType === "commit") return "submodule";
  return objectType === "tree" ? "directory" : "file";
}

function statusName(code: string): RepositoryChangedFile["status"] {
  switch (code) {
    case "A":
      return "added";
    case "M":
      return "modified";
    case "D":
      return "deleted";
    case "R":
      return "renamed";
    case "C":
      return "copied";
    case "T":
      return "type-changed";
    default:
      return "unknown";
  }
}

/**
 * Strip a leading `./` from a Git object path. Backslashes remain literal.
 * @param path - A repository-relative path, not a filesystem access grant.
 * @param allowEmpty - Permit an empty path to designate the tree root.
 * @throws For absolute paths, NUL, parent components or a disallowed empty path.
 */
export function repositoryPath(path: string, allowEmpty = false): string {
  // Git object paths are POSIX names, not host filesystem paths. A literal
  // backslash must never silently retarget an immutable read to another blob.
  const normalized = path.replace(/^\.\//, "");
  if (
    (!normalized && !allowEmpty) ||
    normalized.includes("\0") ||
    normalized.startsWith("/") ||
    normalized.split("/").includes("..")
  ) {
    throw new Error("Invalid repository path");
  }
  return normalized;
}

async function assertFullHistory(cwd: string): Promise<void> {
  // Pretty-format %P and traversal hide parents at a shallow boundary. Without
  // a partial-history contract, never label that boundary an actual root/end.
  const result = await gitRequired(cwd, ["rev-parse", "--is-shallow-repository"]);
  if (result.stdout.trim() !== "false") throw new Error("Repository history is shallow or cannot be verified as complete");
}

function boundedInteger(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  return Number.isSafeInteger(value)
    ? Math.max(min, Math.min(max, value!))
    : fallback;
}

async function gitRequired(cwd: string, args: string[], maxBytes?: number) {
  const result = await git(cwd, args, maxBytes);
  if (result.timedOut)
    throw new Error("Git command timed out");
  if (result.exitCode !== 0)
    throw new Error(result.stderr.trim() || `git ${args[0]} failed`);
  return result;
}

async function git(cwd: string, args: string[], maxBytes?: number) {
  const result = await runGit(cwd, args, maxBytes);
  if (maxBytes === undefined) {
    if (result.stdoutTruncated) throw new Error("Git metadata output limit exceeded");
    try { result.stdout = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(result.bytes); }
    catch { throw new Error("Git metadata could not be decoded as UTF-8 without loss"); }
  }
  return result;
}

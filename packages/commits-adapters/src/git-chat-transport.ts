/**
 * Import from `@jpahd/commits-adapters/git-chat-transport` to supply a
 * restricted Connect-web transport to the git-chat Commits provider.
 *
 * @module git-chat-transport
 */
import { createConnectTransport } from "@connectrpc/connect-web";
import type { Transport } from "@connectrpc/connect";
import { invalidRead, ReadingAdapterError, readOperation, readTimeout } from "./common.js";

/** Maximum bytes retained per response before Connect decodes JSON: 8 MiB. */
export const GIT_CHAT_RESPONSE_BYTES = 8 * 1024 * 1024;
const MAX_EMPTY_CHUNKS = 64;
const READS_PER_TURN = 256;

/** Host-supplied fetch function. Honor the supplied signal and redirect policy when adding authentication. */
export type ReadingFetch = (input: Request | string | URL, init?: RequestInit) => Promise<Response>;

/** Connection details chosen by the host rather than derived from repository data. */
export interface GitChatReadingTransportOptions {
  /** Explicit host-approved same-origin proxy/API base; never includes credentials. */
  readonly baseUrl: string;
  /** Host owns authentication/cookie policy. This helper does not claim a session. */
  readonly fetch: ReadingFetch;
  /** Milliseconds allowed for a fetch including body consumption, 1–10,000. Default 10,000. */
  readonly timeoutMs?: number;
}

/**
 * Create a Connect JSON transport that permits POST requests only to
 * ListBranches, ListCommits and GetDiff under the configured base URL.
 * Requests disallow redirects. The host chooses the trusted origin and
 * authenticates requests; URL validation alone does not establish trust.
 *
 * @param options - Absolute HTTP(S) base URL, injected fetch and optional deadline.
 * @returns A transport that bounds response bytes before decoding. It
 * cancels oversized bodies and refuses more than 64 consecutive empty chunks.
 * @throws For invalid settings, including credentials, query or fragment
 * in the URL. No request is made during construction.
 */
export function createGitChatReadingTransport(options: GitChatReadingTransportOptions): Transport {
  let base: URL;
  try { base = new URL(options.baseUrl); } catch { return invalidRead(); }
  if (!["http:", "https:"].includes(base.protocol) || base.username || base.password || base.href.includes("?") || base.href.includes("#") ||
      typeof options.fetch !== "function") invalidRead();
  const baseUrl = base.href.replace(/\/+$/, "");
  const authenticatedFetch = options.fetch;
  const timeoutMs = readTimeout(options.timeoutMs);
  const allowed = new Set(["ListBranches", "ListCommits", "GetDiff"].map((method) => `${baseUrl}/gitchat.v1.RepoService/${method}`));
  const boundedFetch: ReadingFetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    if (!allowed.has(url) || method !== "POST") invalidRead();
    const parent = init?.signal ?? (input instanceof Request ? input.signal : new AbortController().signal);
    const deadline = performance.now() + timeoutMs;
    return readOperation(parent, timeoutMs, async (signal) => {
      const check = () => {
        signal.throwIfAborted();
        if (performance.now() >= deadline) throw new ReadingAdapterError("timeout");
      };
      check();
      const response = await authenticatedFetch(input, { ...init, signal, redirect: "error" });
      try {
        check();
        if (response.redirected) invalidRead();
      } catch (error) {
        // A host fetch may return after our local wait ended. Cancel late or redirected bodies.
        void response.body?.cancel().catch(() => {});
        throw error;
      }
      if (!response.body) return response;
      const reader = response.body.getReader();
      let cancelled = false, drained = false;
      const cancel = () => {
        if (cancelled || drained) return;
        cancelled = true;
        void reader.cancel().catch(() => {});
      };
      signal.addEventListener("abort", cancel, { once: true });
      try {
        check();
        const declared = Number(response.headers.get("content-length"));
        if (Number.isFinite(declared) && declared > GIT_CHAT_RESPONSE_BYTES) invalidRead();
        let bytes = new Uint8Array(0);
        let size = 0, emptyChunks = 0;
        for (let reads = 0; ; reads++) {
          // Ready reads can otherwise monopolize microtasks and delay host/client abort timers.
          if (reads && reads % READS_PER_TURN === 0) {
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            check();
          }
          const next = await reader.read();
          check();
          if (next.done) { drained = true; break; }
          const length = next.value.byteLength;
          if (!length) {
            if (++emptyChunks > MAX_EMPTY_CHUNKS) invalidRead();
            continue;
          }
          emptyChunks = 0;
          const end = size + length;
          if (end > GIT_CHAT_RESPONSE_BYTES) invalidRead();
          if (end > bytes.length) {
            const grown = new Uint8Array(Math.min(GIT_CHAT_RESPONSE_BYTES, Math.max(4096, bytes.length * 2, end)));
            grown.set(bytes.subarray(0, size));
            bytes = grown;
          }
          // Copy immediately: a small view may back onto a large or reused host buffer.
          bytes.set(next.value, size);
          size = end;
        }
        // Preserve status and headers (including protocol errors/cookies), not just success JSON.
        const bounded = new Response(bytes.subarray(0, size), {
          status: response.status, statusText: response.statusText, headers: response.headers,
        });
        check();
        return bounded;
      } finally {
        signal.removeEventListener("abort", cancel);
        cancel();
        reader.releaseLock();
      }
    });
  };
  return createConnectTransport({ baseUrl, fetch: boundedFetch as typeof globalThis.fetch, useBinaryFormat: false,
    useHttpGet: false, defaultTimeoutMs: timeoutMs });
}

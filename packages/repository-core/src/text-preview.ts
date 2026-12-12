/**
 * Import from `@jpahd/repository-core/text-preview` for UTF-8 preview decoding.
 *
 * @module
 */

/**
 * Decode UTF-8 without replacing malformed bytes.
 * @param bytes - The retained file prefix.
 * @param truncated - If true, omit an unfinished final UTF-8 character.
 * @returns Text, including an empty string for empty input, or `undefined`
 * for NUL bytes or invalid UTF-8.
 */
export function decodeTextPreview(bytes: Uint8Array, truncated: boolean): string | undefined {
  if (bytes.includes(0)) return undefined;
  try {
    // Streaming decode keeps an incomplete final code point buffered. There is
    // deliberately no flush for a truncated preview; malformed interior bytes
    // and incomplete sequences in a complete file still fail closed.
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: truncated });
  } catch {
    return undefined;
  }
}

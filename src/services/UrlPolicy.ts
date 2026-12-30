/**
 * External link policy for everything that reaches `shell.openExternal()`.
 *
 * Link targets come from remote metadata (mod pages, modpack descriptions,
 * changelogs) and from the renderer. Only web URLs may leave the app: launching
 * `file:`, `javascript:` or custom OS protocol handlers from such strings turns
 * a single link into local code execution.
 */

const MAX_URL_LENGTH = 2048;

export function isAllowedExternalUrl(candidate: unknown): candidate is string {
  if (typeof candidate !== 'string') return false;
  const trimmed = candidate.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_URL_LENGTH) return false;

  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

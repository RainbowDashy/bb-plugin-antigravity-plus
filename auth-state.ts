import { statSync } from "node:fs";
import { isAbsolute, join } from "node:path";

/** Host-stamped non-secret env var tracking `<appDataDir>/cache/acp-auth-state.json` metadata. */
export const BB_ANTIGRAVITY_AUTH_STATE_ENV = "BB_ANTIGRAVITY_AUTH_STATE";

/** Host-stamped non-secret env var tracking resolved `agy` binary metadata and one-shot recovery epochs. */
export const BB_ANTIGRAVITY_WORKER_STATE_ENV = "BB_ANTIGRAVITY_WORKER_STATE";

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

/**
 * Returns a non-secret filesystem metadata stamp for Antigravity CLI's
 * `<appDataDir>/cache/acp-auth-state.json` (`file:<mtimeNs>:<ino>:<size>` or `"absent"`).
 *
 * Never reads file contents, credentials, or OS keychain items.
 * Returns `undefined` when `appDataDir` is empty or metadata cannot be inspected
 * (for example, a non-ENOENT filesystem error), so callers avoid spurious reloads.
 */
export function readAgyAuthStateStamp(appDataDir: string | undefined): string | undefined {
  const trimmed = typeof appDataDir === "string" ? appDataDir.trim() : "";
  if (!trimmed) return undefined;
  const authStatePath = join(trimmed, "cache", "acp-auth-state.json");
  try {
    const stat = statSync(authStatePath, { bigint: true });
    if (!stat.isFile()) return undefined;
    return `file:${stat.mtimeNs}:${stat.ino}:${stat.size}`;
  } catch (error) {
    return isMissing(error) ? "absent" : undefined;
  }
}

/**
 * Returns a non-secret filesystem metadata stamp for a resolved Antigravity CLI executable
 * (`bin:<mtimeNs>:<ino>:<size>`), following symlinks so symlinked upgrades advance the stamp.
 * Returns `undefined` for relative, missing, or non-regular paths without throwing.
 */
export function readAgyBinaryStamp(binaryPath: string | undefined): string | undefined {
  const trimmed = typeof binaryPath === "string" ? binaryPath.trim() : "";
  if (!trimmed || !isAbsolute(trimmed)) return undefined;
  try {
    const stat = statSync(trimmed, { bigint: true });
    if (!stat.isFile()) return undefined;
    return `bin:${stat.mtimeNs}:${stat.ino}:${stat.size}`;
  } catch {
    return undefined;
  }
}

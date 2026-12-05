/**
 * After a new deploy, a tab opened earlier still has the old page list. Opening a
 * page it hasn't loaded yet asks for a file that no longer exists, and the page
 * crashes. Reloading picks up the new version, so the error pages below do that
 * once on their own instead of showing an error.
 */

const RELOADED_AT = "gitpulse:stale-build-reload";

export function isStaleBuildError(error: unknown): boolean {
  const e = error as { name?: string; message?: string } | null;
  const text = `${e?.name ?? ""} ${e?.message ?? ""}`;
  return /ChunkLoadError|Loading (CSS )?chunk [\w-]+ failed|Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i.test(
    text,
  );
}

/** Reloads once per minute at most, so a real outage can't cause a reload loop. Returns true if it reloaded. */
export function reloadForNewBuild(): boolean {
  try {
    const last = Number(window.sessionStorage.getItem(RELOADED_AT) || 0);
    if (Date.now() - last < 60_000) return false;
    window.sessionStorage.setItem(RELOADED_AT, String(Date.now()));
  } catch {
    // Storage blocked: still reload once; the guard just won't survive it.
  }
  window.location.reload();
  return true;
}

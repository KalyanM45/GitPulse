const DEVICE_KEY = "gitpulse-device";

/**
 * A random id for this browser, kept in localStorage. The API uses it to tell
 * "the same browser signed in again" (e.g. after the GitHub popup) from a new
 * device, so one browser shows up as one session, and on shared pages to count
 * one browser's visits as one session. It identifies nothing else.
 */
export function deviceId(): string | null {
  try {
    let id = localStorage.getItem(DEVICE_KEY);
    if (!id) {
      id = crypto.randomUUID().replace(/-/g, "");
      localStorage.setItem(DEVICE_KEY, id);
    }
    return id;
  } catch {
    return null; // storage blocked: the API falls back to one session per sign-in (or per IP and browser)
  }
}

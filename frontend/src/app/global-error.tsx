"use client";

import { useEffect } from "react";
import { reportProblem } from "@/lib/report";
import { isStaleBuildError, reloadForNewBuild } from "@/lib/stale-build";

/** Last resort, when the root layout itself fails: plain HTML, since the app's styles may not have loaded. */
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error(error);
    if (isStaleBuildError(error)) reloadForNewBuild();
    else reportProblem("page", error);
  }, [error]);

  return (
    <html lang="en">
      <body style={{ background: "#05070a", color: "#e6e8eb", fontFamily: "system-ui, sans-serif", margin: 0 }}>
        <div style={{ minHeight: "100vh", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 12, padding: 24, textAlign: "center" }}>
          <p style={{ fontSize: 16, fontWeight: 600, margin: 0 }}>GitPulse ran into a problem</p>
          <p style={{ fontSize: 13, opacity: 0.7, margin: 0 }}>Your data is safe. Reload the page to try again.</p>
          <button
            type="button"
            onClick={() => (isStaleBuildError(error) ? window.location.reload() : reset())}
            style={{ marginTop: 8, padding: "8px 16px", borderRadius: 8, border: "1px solid #2a2f37", background: "#11151b", color: "inherit", cursor: "pointer" }}
          >
            Reload
          </button>
        </div>
      </body>
    </html>
  );
}

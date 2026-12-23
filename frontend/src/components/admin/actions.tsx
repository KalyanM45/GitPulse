import type { AdminAction } from "@/lib/auth";

/** What an admin did, as a sentence: "Changed plan of x@y.com to Pro". */
export function actionText(a: AdminAction): string {
  const who = a.target || "someone";
  switch (a.action) {
    case "console_opened":
      return `Signed in to the console${a.detail ? ` ${a.detail}` : ""}`;
    case "plan_changed":
      return `Changed the plan of ${who} to ${a.detail}`;
    case "admin_added":
      return `Made ${who} an admin`;
    case "admin_removed":
      return `Removed ${who} as an admin`;
    case "email_sent":
      return `Emailed ${who}: ${a.detail}`;
    case "invite_sent":
      return `Invited ${who}: ${a.detail}`;
    case "shared_emailed":
      return `Emailed ${who} about their shared page: ${a.detail}`;
    case "emails_stopped":
      return `Unsubscribed ${who} from emails`;
    case "invite_written":
      return `Wrote an invite for ${who}: ${a.detail}`;
    case "password_set":
      return `Set a new password for ${who}`;
    case "password_reset_sent":
      return `Emailed ${who} a password reset link`;
    case "session_ended":
      return `Ended a session of ${who}`;
    case "signed_out_everywhere":
      return `Signed ${who} out everywhere (${a.detail})`;
    case "shared_added":
      return `Added the shared profile ${who}`;
    case "shared_new_link":
      return `Made a new link for ${who}`;
    case "shared_new_code":
      return `Made a new access code for ${who}`;
    case "shared_synced":
      return `Synced the shared profile ${who}`;
    case "shared_removed":
      return `Removed the shared profile ${who}`;
    case "ranks_list_updated":
      return "Started an update of the ranks list";
    case "problem_fixed":
      return `Marked an error as fixed: ${a.detail}`;
    case "problem_reopened":
      return `Reopened an error: ${a.detail}`;
    default:
      return [a.action.replace(/_/g, " "), a.target, a.detail].filter(Boolean).join(" · ");
  }
}

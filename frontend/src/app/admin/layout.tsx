import type { Metadata } from "next";
import { AdminConsole } from "@/components/admin/console";

export const metadata: Metadata = {
  title: { default: "Admin · GitPulse", template: "%s · GitPulse" },
  robots: { index: false, follow: false },
};

/** The admin console: its own frame and its own sign-in, apart from the app. */
export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return <AdminConsole>{children}</AdminConsole>;
}

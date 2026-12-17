"use client";

import { motion } from "framer-motion";
import { usePathname } from "next/navigation";
import { useCallback, useState, type ReactNode } from "react";
import { MobileSidebar, Sidebar } from "@/components/shell/sidebar";
import { SyncFailedNotice } from "@/components/shell/sync-failed-notice";
import { Topbar } from "@/components/shell/topbar";

/**
 * The dashboard frame: backdrop, sidebar, top bar and the animated page area.
 * Shared by the real dashboard ((app)/layout.tsx) and the demo (demo/layout.tsx),
 * which differ only in who may enter and whose data the pages read.
 *
 * `banner` renders above the page content (the demo uses it to say whose
 * dashboard you're looking at).
 */
export function AppShell({ children, banner }: { children: ReactNode; banner?: ReactNode }) {
  const [menu, setMenu] = useState(false);
  // Stable, so the drawer's effect (Escape key, scroll lock) isn't torn down and
  // set up again on every render of the shell.
  const openMenu = useCallback(() => setMenu(true), []);
  const closeMenu = useCallback(() => setMenu(false), []);
  const pathname = usePathname();

  return (
    <div data-app-shell className="relative min-h-dvh bg-base">
      <Sidebar />
      <MobileSidebar open={menu} onClose={closeMenu} />

      <div className="lg:pl-60">
        <Topbar onMenu={openMenu} />

        <main id="main" className="px-5 py-8 lg:px-8 lg:py-10">
          <div className="mx-auto max-w-7xl">
            {banner}
            <SyncFailedNotice />
            {/* Page transition, keyed on the route so each page fades/slides in. */}
            <motion.div
              key={pathname}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
            >
              {children}
            </motion.div>
          </div>
        </main>
      </div>
    </div>
  );
}

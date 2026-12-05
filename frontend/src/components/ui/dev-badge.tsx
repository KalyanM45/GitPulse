import { IS_DEV } from "@/lib/app-env";

/** Marks the dev copy next to the wordmark, so it's never mistaken for prod. */
export function DevBadge() {
  if (!IS_DEV) return null;
  return (
    <span
      title="Development copy: test builds, separate data, admins only"
      className="rounded-md border border-warning/40 bg-warning/10 px-1.5 py-0.5 text-[10px] font-semibold tracking-wider text-warning"
    >
      DEV
    </span>
  );
}

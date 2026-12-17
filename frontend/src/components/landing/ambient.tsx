import { Backdrop } from "./backdrop";

/** Fine grid that fades out from the top of the page. */
function GridOverlay() {
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-0"
      style={{
        backgroundImage: `linear-gradient(to right, rgba(255,255,255,0.04) 1px, transparent 1px),
                          linear-gradient(to bottom, rgba(255,255,255,0.04) 1px, transparent 1px)`,
        backgroundSize: "64px 64px",
        maskImage: "radial-gradient(ellipse 100% 60% at 50% 0%, #000 20%, transparent 75%)",
        WebkitMaskImage: "radial-gradient(ellipse 100% 60% at 50% 0%, #000 20%, transparent 75%)",
      }}
    />
  );
}

/**
 * The landing background, in the app's flat style: the page colour, a faint
 * grid, a few contribution cells lighting up and a commit graph along the
 * bottom. No colour blobs, blur or glow.
 */
export function Ambient() {
  return (
    <div aria-hidden className="absolute inset-0 -z-10 overflow-hidden">
      <div className="absolute inset-0 bg-base" />
      <GridOverlay />
      <Backdrop />
      {/* One soft warm light at the top, kept very low so it reads as depth, not glow. */}
      <div className="absolute inset-x-0 top-0 h-[60vh] bg-[radial-gradient(ellipse_60%_50%_at_50%_0%,rgba(247,107,21,0.07),transparent)]" />
    </div>
  );
}

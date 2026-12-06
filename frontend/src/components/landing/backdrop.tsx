/**
 * GitHub-flavoured background motion for the landing page, kept deliberately
 * faint so it reads as texture, not decoration:
 *
 * - Contribution cells: a few squares of the 64px grid (GridOverlay) light up and
 *   fade like days on a contribution graph.
 * - Commit graph: a branch that splits off and merges back along the bottom, with
 *   a pulse running down the main line.
 *
 * Pure CSS (keyframes in globals.css), no JavaScript and no client component.
 * Only opacity, transform and a small SVG stroke animate; nothing is blurred. Both
 * stop for reduced motion (the OS setting or the in-app toggle).
 */

const GRID = 64;
const COLS = 30; // 1920px wide; the rest is masked away
const ROWS = 10;

/** Small seeded generator, so the server and the browser draw the same cells. */
function seeded(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

const CELLS = (() => {
  const rand = seeded(45);
  const taken = new Set<string>();
  const cells: { col: number; row: number; peak: number; dur: number; delay: number; tone: number }[] = [];
  while (cells.length < 34) {
    const col = Math.floor(rand() * COLS);
    const row = 1 + Math.floor(rand() * (ROWS - 1)); // row 0 sits behind the nav
    const key = `${col}:${row}`;
    if (taken.has(key)) continue;
    taken.add(key);
    cells.push({
      col,
      row,
      peak: 0.3 + rand() * 0.5,
      dur: 7 + rand() * 7,
      delay: -rand() * 14, // start mid-cycle, so the page doesn't open with a blank grid
      tone: Math.floor(rand() * 3),
    });
  }
  return cells;
})();

// Contribution-graph shades, in the brand indigo instead of GitHub green.
const TONES = ["rgba(99,102,241,0.16)", "rgba(129,140,248,0.22)", "rgba(165,180,252,0.18)"];

function ContributionCells() {
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-0"
      style={{
        // Same fade as the grid, so cells only appear where the grid is visible.
        maskImage: "radial-gradient(ellipse 100% 60% at 50% 0%, #000 20%, transparent 75%)",
        WebkitMaskImage: "radial-gradient(ellipse 100% 60% at 50% 0%, #000 20%, transparent 75%)",
      }}
    >
      {CELLS.map((c) => (
        <span
          key={`${c.col}:${c.row}`}
          className="landing-cell absolute rounded-[7px]"
          style={
            {
              left: c.col * GRID + 14,
              top: c.row * GRID + 14,
              width: GRID - 28,
              height: GRID - 28,
              background: TONES[c.tone],
              boxShadow: "inset 0 0 0 1px rgba(165,180,252,0.10)",
              "--cell-peak": c.peak,
              animationDuration: `${c.dur.toFixed(1)}s`,
              animationDelay: `${c.delay.toFixed(1)}s`,
            } as React.CSSProperties
          }
        />
      ))}
    </div>
  );
}

// Commit graph geometry, in a 1600 × 120 box.
const MAIN = "M0 78 H1600";
const FEATURE = "M300 78 C350 78 350 34 400 34 H700 C750 34 750 78 800 78";
const FIX = "M1020 78 C1070 78 1070 108 1120 108 H1300 C1350 108 1350 78 1400 78";
const COMMITS: [number, number][] = [
  [140, 78], [300, 78], [470, 34], [600, 34], [800, 78], [930, 78],
  [1020, 78], [1200, 108], [1400, 78], [1520, 78],
];

function CommitGraph() {
  return (
    <div
      aria-hidden
      className="landing-commits pointer-events-none absolute inset-x-0 bottom-[3%] h-[120px]"
      style={{
        maskImage: "linear-gradient(to right, transparent, #000 18%, #000 82%, transparent)",
        WebkitMaskImage: "linear-gradient(to right, transparent, #000 18%, #000 82%, transparent)",
      }}
    >
      <svg viewBox="0 0 1600 120" preserveAspectRatio="xMidYMid slice" className="h-full w-full">
        <g fill="none" strokeWidth="1.5" strokeLinecap="round">
          <path d={MAIN} stroke="rgba(255,255,255,0.07)" />
          <path d={FEATURE} stroke="rgba(129,140,248,0.16)" />
          <path d={FIX} stroke="rgba(56,189,248,0.13)" />
          {/* The pulse: one short dash travelling along each line. */}
          <path d={MAIN} pathLength={1000} stroke="rgba(165,180,252,0.55)" className="landing-pulse" />
          <path
            d={FEATURE}
            pathLength={1000}
            stroke="rgba(165,180,252,0.45)"
            className="landing-pulse"
            style={{ animationDelay: "-4s", animationDuration: "11s" }}
          />
        </g>
        {COMMITS.map(([x, y]) => (
          <circle
            key={`${x}:${y}`}
            cx={x}
            cy={y}
            r="3.5"
            fill="#05070a"
            stroke={y === 78 ? "rgba(255,255,255,0.16)" : y < 78 ? "rgba(129,140,248,0.35)" : "rgba(56,189,248,0.3)"}
            strokeWidth="1.5"
          />
        ))}
      </svg>
    </div>
  );
}

export function Backdrop() {
  return (
    <>
      <ContributionCells />
      <CommitGraph />
    </>
  );
}

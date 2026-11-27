// Desktop-only Classic rail resize (owner, Nov 28): the totals
// side column resizes by dragging its left edge with the mouse;
// the width persists per device (localStorage). Desktop builds
// only — the live web POS is never patched.
//
// Usage: node scripts/patch-classic-resize.mjs <pos-repo-dir>
// Exit 0 = patched or already present. Exit 1 = an anchor drifted.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const posRepo = process.argv[2] || "pos-repo";
const file = join(posRepo, "apps", "app", "app", "till", "ClassicTillView.tsx");

const HOOK_ANCHOR = `  const [pctEditor, setPctEditor] = useState<"service" | "tax" | null>(null);`;
const HOOK_NEW = `  const [pctEditor, setPctEditor] = useState<"service" | "tax" | null>(null);
  // Desktop (owner, Nov 28): the totals rail resizes by dragging
  // its left edge; the width persists per device.
  const [railWidth, setRailWidth] = useState<number>(() => {
    try {
      const saved = Number(window.localStorage.getItem("desktop-rail-width"));
      return saved >= 260 && saved <= 560 ? saved : 340;
    } catch {
      return 340;
    }
  });
  const startRailDrag = (e: { clientX: number; preventDefault: () => void }) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = railWidth;
    let lastW = startW;
    const onMove = (ev: MouseEvent) => {
      lastW = Math.min(560, Math.max(260, startW + (startX - ev.clientX)));
      setRailWidth(lastW);
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      try {
        window.localStorage.setItem("desktop-rail-width", String(lastW));
      } catch {}
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };`;

const ASIDE_ANCHOR = `    <aside
      className="flex min-h-0 w-[320px] shrink-0 flex-col gap-1 lg:w-[340px]"
      aria-label="Bill totals"
    >`;
const ASIDE_NEW = `    <aside
      className="relative flex min-h-0 shrink-0 flex-col gap-1"
      style={{ width: railWidth }}
      aria-label="Bill totals"
    >
      <div
        onMouseDown={startRailDrag}
        title="Drag to resize"
        className="absolute -left-1 top-0 z-20 h-full w-2 cursor-col-resize"
      />`;

let src;
try {
  src = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
} catch (e) {
  console.error(`PATCH FAILED: cannot read ${file}: ${e.message}`);
  process.exit(1);
}

if (src.includes("desktop-rail-width")) {
  console.log("Classic rail resize already present — patch skipped.");
  process.exit(0);
}

for (const [name, anchor] of [
  ["rail hook anchor", HOOK_ANCHOR],
  ["rail aside anchor", ASIDE_ANCHOR],
]) {
  const count = src.split(anchor).length - 1;
  if (count !== 1) {
    console.error(
      `PATCH FAILED: expected exactly 1 match of the ${name} in ${file}, found ${count}. Upstream changed — review manually.`,
    );
    process.exit(1);
  }
}

src = src.replace(HOOK_ANCHOR, HOOK_NEW);
src = src.replace(ASIDE_ANCHOR, ASIDE_NEW);
writeFileSync(file, src);
console.log("Classic rail drag-resize patched into ClassicTillView.");

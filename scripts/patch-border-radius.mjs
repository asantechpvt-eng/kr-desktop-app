// Desktop-only border-radius patch (owner, Nov 28): every button
// and every field in the desktop app gets a 5px border radius.
// Appends one global rule to the POS globals.css at desktop build
// time; the live web POS is never patched.
//
// Usage: node scripts/patch-border-radius.mjs <pos-repo-dir>
// Exit 0 = patched or already present. Exit 1 = globals.css not
// found (upstream changed — fail loudly).

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const posRepo = process.argv[2] || "pos-repo";
const file = join(posRepo, "apps", "app", "app", "globals.css");

const MARKER = "/* desktop: 5px radius on every button and field */";
const RULE = `
${MARKER}
button,
input,
select,
textarea {
  border-radius: 5px !important;
}
`;

let src;
try {
  // Normalize CRLF -> LF first (Windows runner / build PC clone
  // with autocrlf on — the v0.1.22 lesson).
  src = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
} catch (e) {
  console.error(`PATCH FAILED: cannot read ${file}: ${e.message}`);
  process.exit(1);
}

if (src.includes(MARKER)) {
  console.log("Border-radius rule already present — patch skipped.");
  process.exit(0);
}

writeFileSync(file, src.replace(/\s*$/, "\n") + RULE);
console.log("Border-radius 5px rule appended to globals.css.");

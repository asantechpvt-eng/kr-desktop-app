// Desktop-only demand no-queue patch (owner, Nov 28 via WhatsApp:
// section DEMANDS must send ONLY when the mobile is CONNECTED to
// the till — NO queued system for demands. If not connected, the
// demand does not queue up to send later; it sends only live while
// connected).
//
// The live POS queues demands composed offline in a device outbox
// (lib/section-offline.ts) on TWO surfaces — My Section
// (section staff) and the Demands page (purchaser picks a section)
// — and drains them on reconnect. In the desktop app that queue
// must not exist for demands:
//   1. submitDemand's network-failure branch no longer enqueues;
//      the form stays filled and a plain "Tab connect nahi hai —
//      demand nahi gayi" error shows, so the demand can be sent
//      again once connected.
//   2. The drain sender refuses every op (failed, visible,
//      discardable) so a demand queued under an older build can
//      never land later by itself.
// Stock count saves keep their own queue — the owner's rule is
// demands only. Applied ONLY to desktop builds; live is never
// patched.
//
// Usage: node scripts/patch-demand-noqueue.mjs <pos-repo-dir>
// Exit 0 = patched or already present. Exit 1 = an anchor was not
// found exactly once (upstream changed — fail loudly).

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const posRepo = process.argv[2] || "pos-repo";
const sectionFile = join(posRepo, "apps", "app", "app", "my-section", "MySectionApp.tsx");
const demandsFile = join(posRepo, "apps", "app", "app", "demands", "DemandsApp.tsx");

const MARKER = "Demand queue band hai";

const SECTION_SUBMIT_ANCHOR = `      if (isNetworkFailure(err)) {
        const box = demandOutboxRef.current;
        if (box) {
          await box.enqueue({
            clientRef,
            lines: payload.map((l) => ({
              ingredientId: l.ingredientId,
              qty: l.qty,
              urgency: l.urgency,
            })),
            note: note.trim() || null,
          });
          setQueuedDemands(box.list());
        }
        setLines([]);
        setNote("");
        setNotice(
          "You're offline — the demand is saved on this device and will send automatically when the internet returns.",
        );
        setError(null);
      } else {`;

const SECTION_SUBMIT_NEW = `      if (isNetworkFailure(err)) {
        // Desktop app (owner, Nov 28): demands are NEVER queued —
        // a demand sends only while connected to the till. The
        // form stays filled so it can be sent again once connected.
        setError(
          "Tab connect nahi hai — demand nahi gayi. Connection aane par dobara bhejein.",
        );
        setNotice("");
      } else {`;

const DEMANDS_SUBMIT_ANCHOR = `      if (isNetworkFailure(e)) {
        const box = demandOutboxRef.current;
        if (box) {
          await box.enqueue({
            clientRef,
            lines: payload.map((l) => ({
              ingredientId: l.ingredientId,
              qty: l.qty,
              urgency: l.urgency,
            })),
            note: formNote.trim() || null,
            sectionId: formSection,
          });
          setQueuedDemands(box.list());
        }
        setFormLines([]);
        setFormNote("");
        flash("Demand queued offline — it will send when you're back online.");
      } else {`;

const DEMANDS_SUBMIT_NEW = `      if (isNetworkFailure(e)) {
        // Desktop app (owner, Nov 28): demands are NEVER queued —
        // a demand sends only while connected to the till. The
        // form stays filled so it can be sent again once connected.
        setError(
          "Tab connect nahi hai — demand nahi gayi. Connection aane par dobara bhejein.",
        );
      } else {`;

const SENDER_ANCHOR = `      async (op): Promise<SectionDemandSendResult> => {
        let res: Response;`;

const SENDER_NEW = `      async (op): Promise<SectionDemandSendResult> => {
        // Desktop app (owner, Nov 28): demands never send from a
        // queue — connected only. A legacy queued op stays failed
        // (visible, discardable) instead of landing later. The
        // boolean (not a bare return) keeps the code below
        // reachable for the type checker — a bare return made it
        // unreachable and broke narrowing in the catch below
        // (TS18046, caught by the 2.27.7 CI build).
        const queueDisabled: boolean = true;
        if (queueDisabled) {
          return {
            ok: false,
            retryable: false,
            reason: "Demand queue band hai — demand sirf connected honay par jati hai.",
          };
        }
        let res: Response;`;

function read(file) {
  try {
    // Normalize CRLF -> LF first (Windows runner / build PC clone).
    return readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  } catch {
    return null;
  }
}

function count(haystack, needle) {
  return haystack.split(needle).length - 1;
}

const section = read(sectionFile);
const demands = read(demandsFile);
if (section === null || demands === null) {
  console.error("Cannot read MySectionApp.tsx / DemandsApp.tsx");
  process.exit(1);
}

const sectionDone = section.includes(MARKER);
const demandsDone = demands.includes(MARKER);

// Validate every anchor BEFORE writing anything.
if (!sectionDone) {
  if (count(section, SECTION_SUBMIT_ANCHOR) !== 1 || count(section, SENDER_ANCHOR) !== 1) {
    console.error("MySectionApp anchors not found exactly once — upstream changed; failing loudly.");
    process.exit(1);
  }
}
if (!demandsDone) {
  if (count(demands, DEMANDS_SUBMIT_ANCHOR) !== 1 || count(demands, SENDER_ANCHOR) !== 1) {
    console.error("DemandsApp anchors not found exactly once — upstream changed; failing loudly.");
    process.exit(1);
  }
}

if (!sectionDone) {
  writeFileSync(
    sectionFile,
    section.replace(SECTION_SUBMIT_ANCHOR, SECTION_SUBMIT_NEW).replace(SENDER_ANCHOR, SENDER_NEW),
  );
  console.log("MySectionApp: demand queue removed (connected-only).");
} else {
  console.log("MySectionApp already patched — skipped.");
}

if (!demandsDone) {
  writeFileSync(
    demandsFile,
    demands.replace(DEMANDS_SUBMIT_ANCHOR, DEMANDS_SUBMIT_NEW).replace(SENDER_ANCHOR, SENDER_NEW),
  );
  console.log("DemandsApp: demand queue removed (connected-only).");
} else {
  console.log("DemandsApp already patched — skipped.");
}

console.log("Demand no-queue patch done.");

// Desktop-only demand auto-deliver patch (owner, Nov 29:
// "demand jani chahye cashier ka pc on ho ya na ho" — a section
// demand must reach the cashier in EVERY condition, PC on or
// off; "manager jb apna account login kr k dakhy usk pas foran
// demand ani chahye"; the purchaser must also see demands the
// moment he opens his account on his mobile).
//
// This REVERSES the Nov 28 connected-only demand rule
// (patch-demand-noqueue.mjs, which runs BEFORE this patch in
// workflow order — this patch composes on top of its output):
//   1. submitDemand's network-failure branch saves the demand
//      on the device again (the pre-Nov-28 outbox enqueue) and
//      tells staff plainly: "Demand bhej di gayi hai — PC on
//      hotay hi cashier ko mil jayegi." Staff never re-sends.
//   2. The drain sender is restored — queued demands auto-send
//      on reconnect (server dedupes on clientRef, migration 086).
//   3. The demand carries its ORIGINAL send time end-to-end:
//      the outbox op's createdAt rides the drain POST as
//      clientSentAt, the API stores it in
//      stock_demands.client_sent_at (desktop migration 901),
//      and the Demands screen shows that time (with a
//      "Received <time>" note when the till PC was off).
//   4. A demand landing while the Demands screen is open
//      appears at once: the create route rings the tenant
//      realtime doorbell ("demand.created") and DemandsApp
//      refetches on it (30 s visible-tab poll as safety net).
// Orders keep the Nov 28 no-queue popup rule; stock counts
// already queue. Applied ONLY to desktop builds; live is
// never patched.
//
// Usage: node scripts/patch-demand-autodeliver.mjs <pos-repo-dir>
// Exit 0 = patched or already present. Exit 1 = an anchor was
// not found exactly once (upstream changed — fail loudly).

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const posRepo = process.argv[2] || "pos-repo";
const sectionFile = join(posRepo, "apps", "app", "app", "my-section", "MySectionApp.tsx");
const demandsFile = join(posRepo, "apps", "app", "app", "demands", "DemandsApp.tsx");
const routeFile = join(posRepo, "apps", "app", "app", "api", "inventory", "demands", "route.ts");
const serverFile = join(posRepo, "apps", "app", "lib", "section-inventory-server.ts");

const NOTICE = "Demand bhej di gayi hai — PC on hotay hi cashier ko mil jayegi.";

// --- MySectionApp.tsx -------------------------------------------------------

const SECTION_SUBMIT_ANCHOR = `      if (isNetworkFailure(err)) {
        // Desktop app (owner, Nov 28): demands are NEVER queued —
        // a demand sends only while connected to the till. The
        // form stays filled so it can be sent again once connected.
        setError(
          "Tab connect nahi hai — demand nahi gayi. Connection aane par dobara bhejein.",
        );
        setNotice("");
      } else {`;

const SECTION_SUBMIT_NEW = `      if (isNetworkFailure(err)) {
        // Desktop app (owner, Nov 29 — reverses the Nov 28
        // connected-only rule): a demand must reach the cashier
        // in every condition, PC on or off. Offline it is saved
        // on this device and auto-sends on reconnect (server
        // dedupes on clientRef, migration 086) — staff never
        // re-sends by hand.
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
          "${NOTICE}",
        );
        setError(null);
      } else {`;

const SECTION_ONLINE_ANCHOR = `      await apiPost("/api/inventory/demands", {
        lines: payload,
        note: note.trim() || null,
        clientRef,
      });`;

const SECTION_ONLINE_NEW = `      await apiPost("/api/inventory/demands", {
        lines: payload,
        note: note.trim() || null,
        clientRef,
        // The original send time (owner, Nov 29) — the cashier
        // sees when staff actually sent the demand.
        clientSentAt: new Date().toISOString(),
      });`;

// --- DemandsApp.tsx ---------------------------------------------------------

const DEMANDS_SUBMIT_ANCHOR = `      if (isNetworkFailure(e)) {
        // Desktop app (owner, Nov 28): demands are NEVER queued —
        // a demand sends only while connected to the till. The
        // form stays filled so it can be sent again once connected.
        setError(
          "Tab connect nahi hai — demand nahi gayi. Connection aane par dobara bhejein.",
        );
      } else {`;

const DEMANDS_SUBMIT_NEW = `      if (isNetworkFailure(e)) {
        // Desktop app (owner, Nov 29 — reverses the Nov 28
        // connected-only rule): a demand must reach the cashier
        // in every condition, PC on or off. Offline it is saved
        // on this device and auto-sends on reconnect (server
        // dedupes on clientRef, migration 086) — staff never
        // re-sends by hand. The picked section rides the op so
        // the drain sends it to the same section.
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
        flash("${NOTICE}");
      } else {`;

const DEMANDS_ONLINE_ANCHOR = `      await apiPost("/api/inventory/demands", {
        sectionId: formSection,
        lines: payload,
        note: formNote.trim() || null,
        clientRef,
      });`;

const DEMANDS_ONLINE_NEW = `      await apiPost("/api/inventory/demands", {
        sectionId: formSection,
        lines: payload,
        note: formNote.trim() || null,
        clientRef,
        // The original send time (owner, Nov 29) — the cashier
        // sees when staff actually sent the demand.
        clientSentAt: new Date().toISOString(),
      });`;

const DEMANDS_IMPORT_ANCHOR = `import { useCallback, useEffect, useMemo, useRef, useState } from "react";`;

const DEMANDS_IMPORT_NEW = `import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRealtimeOptional } from "@/app/components/RealtimeProvider";`;

const DEMANDS_INTERFACE_ANCHOR = `  created_at: string;
  /** 081: this demand is itself a re-demand of an earlier one. */`;

const DEMANDS_INTERFACE_NEW = `  created_at: string;
  /** Desktop (owner, Nov 29): when staff actually sent the
   *  demand (device time) — null on demands raised before this
   *  existed. The card shows this time, not the arrival time. */
  client_sent_at: string | null;
  /** 081: this demand is itself a re-demand of an earlier one. */`;

const DEMANDS_TITLE_ANCHOR = `                      <SectionName section={{ id: d.section_id, name: d.section_name }} />
                      {" — "}
                      {new Date(d.created_at).toLocaleString("en-PK")}`;

const DEMANDS_TITLE_NEW = `                      <SectionName section={{ id: d.section_id, name: d.section_name }} />
                      {" — "}
                      {new Date(d.client_sent_at ?? d.created_at).toLocaleString("en-PK")}`;

const DEMANDS_META_ANCHOR = `                    Raised by {d.requested_by_name ?? "—"}
                    {d.branch_name ? \` · \${d.branch_name}\` : ""}
                    {d.note ? \` · \${d.note}\` : ""}`;

const DEMANDS_META_NEW = `                    Raised by {d.requested_by_name ?? "—"}
                    {d.branch_name ? \` · \${d.branch_name}\` : ""}
                    {d.note ? \` · \${d.note}\` : ""}
                    {d.client_sent_at &&
                    new Date(d.created_at).getTime() -
                      new Date(d.client_sent_at).getTime() >
                      120_000
                      ? \` · Received \${new Date(d.created_at).toLocaleString("en-PK")}\`
                      : ""}`;

const DEMANDS_EFFECT_ANCHOR = `  useEffect(() => {
    void loadAll();
  }, [loadAll]);`;

const DEMANDS_EFFECT_NEW = `  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Desktop app (owner, Nov 29): a demand landing while this
  // screen is open — e.g. a queued demand auto-delivered from a
  // tablet the moment the till PC came back on — must appear at
  // once for the manager / purchaser already logged in. The
  // create route rings the tenant doorbell ("demand.created");
  // refetch on it, with a 30 s visible-tab poll as the safety
  // net (the house realtime pattern).
  const realtime = useRealtimeOptional();
  useEffect(() => {
    if (!realtime) return;
    return realtime.subscribe((event) => {
      if (event === "demand.created") {
        void loadDemands(statusFilter).catch(() => {});
      }
    });
  }, [realtime, loadDemands, statusFilter]);
  useEffect(() => {
    const id = setInterval(() => {
      if (document.visibilityState === "visible") {
        void loadDemands(statusFilter).catch(() => {});
      }
    }, 30_000);
    return () => clearInterval(id);
  }, [loadDemands, statusFilter]);`;

// --- Shared sender anchors (both apps) --------------------------------------

const SENDER_ANCHOR = `      async (op): Promise<SectionDemandSendResult> => {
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

const SENDER_NEW = `      async (op): Promise<SectionDemandSendResult> => {
        let res: Response;`;

const SENDER_BODY_ANCHOR = `              note: op.note,
              clientRef: op.clientRef,`;

const SENDER_BODY_NEW = `              note: op.note,
              clientRef: op.clientRef,
              // The ORIGINAL send time (owner, Nov 29): when
              // staff actually sent this demand on the device,
              // not when the till PC came back on.
              clientSentAt: new Date(op.createdAt).toISOString(),`;

// --- route.ts ---------------------------------------------------------------

const ROUTE_IMPORT_ANCHOR = `import { pgErrorResponse } from "@/lib/pg-errors";`;

const ROUTE_IMPORT_NEW = `import { pgErrorResponse } from "@/lib/pg-errors";
import { emitTenantEvent } from "@/lib/realtime";`;

const ROUTE_PARSE_ANCHOR = `  if (clientRef === undefined) return badRequest("clientRef is invalid");`;

const ROUTE_PARSE_NEW = `  if (clientRef === undefined) return badRequest("clientRef is invalid");
  // Desktop app (owner, Nov 29): a demand composed offline on a
  // tablet carries the ORIGINAL send time (clientSentAt) so the
  // manager / purchaser sees when staff actually sent it, not
  // when the till PC came back on. Display-only: an unparseable
  // or absurd value is ignored (null) — never a reason to
  // refuse the demand itself.
  const clientSentAtRaw = body.clientSentAt;
  const clientSentAtDate =
    typeof clientSentAtRaw === "string" ? new Date(clientSentAtRaw) : null;
  const clientSentAt =
    clientSentAtDate !== null &&
    !Number.isNaN(clientSentAtDate.getTime()) &&
    clientSentAtDate.getTime() > Date.now() - 30 * 24 * 60 * 60 * 1000 &&
    clientSentAtDate.getTime() < Date.now() + 24 * 60 * 60 * 1000
      ? clientSentAtDate.toISOString()
      : null;`;

const ROUTE_CREATE_ANCHOR = `      const demand = await createDemand(client, session, {
        sectionId,
        branchId,
        lines,
        note: note ?? null,
        clientRef,
      });`;

const ROUTE_CREATE_NEW = `      const demand = await createDemand(client, session, {
        sectionId,
        branchId,
        lines,
        note: note ?? null,
        clientRef,
        clientSentAt,
      });`;

const ROUTE_EMIT_ANCHOR = `    // The created demand rides back in full for the stock-value`;

const ROUTE_EMIT_NEW = `    // Desktop app (owner, Nov 29): ring the tenant doorbell so
    // an open Demands screen (manager / purchaser already
    // logged in) shows the new demand at once — including one
    // auto-delivered from a tablet queue when the till PC came
    // back on. Fire-and-forget: a failed publish can never fail
    // the demand (lib/realtime swallows its own errors).
    if (!("duplicate" in result && result.duplicate)) {
      void emitTenantEvent(session.tenantId, "demand.created", {
        demandId: result.demand.id,
      });
    }
    // The created demand rides back in full for the stock-value`;

// --- section-inventory-server.ts --------------------------------------------

const SERVER_VIEW_ANCHOR = `  created_at: string;
  lines: DemandLineView[];`;

const SERVER_VIEW_NEW = `  created_at: string;
  /** Desktop (owner, Nov 29): when staff actually sent the
   *  demand (device time, migration 901) — null on demands
   *  raised before this existed. */
  client_sent_at: string | null;
  lines: DemandLineView[];`;

const SERVER_HEAD_ANCHOR = `         d.created_at
    FROM stock_demands d`;

const SERVER_HEAD_NEW = `         d.created_at, d.client_sent_at
    FROM stock_demands d`;

const SERVER_PRESENT_ANCHOR = `    redemand_followup: followup,
    created_at: String(head.created_at),
    lines,`;

const SERVER_PRESENT_NEW = `    redemand_followup: followup,
    created_at: String(head.created_at),
    client_sent_at: head.client_sent_at ? String(head.client_sent_at) : null,
    lines,`;

const SERVER_ARGS_ANCHOR = `    clientRef?: string | null;
  },
): Promise<DemandView> {`;

const SERVER_ARGS_NEW = `    clientRef?: string | null;
    /** Desktop (owner, Nov 29): the ORIGINAL send time of a
     *  demand composed offline (device clock, ISO) — stored in
     *  stock_demands.client_sent_at (migration 901) so the
     *  manager / purchaser sees when staff actually sent it.
     *  Null/absent for demands raised online. */
    clientSentAt?: string | null;
  },
): Promise<DemandView> {`;

const SERVER_INSERT_ANCHOR = `    \`INSERT INTO stock_demands (tenant_id, branch_id, section_id, requested_by, note, source_demand_id, client_ref)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id\`,
    [
      session.tenantId,
      args.branchId,
      args.sectionId,
      session.userId,
      args.note,
      args.sourceDemandId ?? null,
      args.clientRef ?? null,
    ],`;

const SERVER_INSERT_NEW = `    \`INSERT INTO stock_demands (tenant_id, branch_id, section_id, requested_by, note, source_demand_id, client_ref, client_sent_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id\`,
    [
      session.tenantId,
      args.branchId,
      args.sectionId,
      session.userId,
      args.note,
      args.sourceDemandId ?? null,
      args.clientRef ?? null,
      args.clientSentAt ?? null,
    ],`;

// --- driver -----------------------------------------------------------------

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

const files = [
  {
    path: sectionFile,
    label: "MySectionApp",
    marker: NOTICE,
    edits: [
      [SECTION_SUBMIT_ANCHOR, SECTION_SUBMIT_NEW],
      [SENDER_ANCHOR, SENDER_NEW],
      [SENDER_BODY_ANCHOR, SENDER_BODY_NEW],
      [SECTION_ONLINE_ANCHOR, SECTION_ONLINE_NEW],
    ],
  },
  {
    path: demandsFile,
    label: "DemandsApp",
    marker: NOTICE,
    edits: [
      [DEMANDS_SUBMIT_ANCHOR, DEMANDS_SUBMIT_NEW],
      [SENDER_ANCHOR, SENDER_NEW],
      [SENDER_BODY_ANCHOR, SENDER_BODY_NEW],
      [DEMANDS_ONLINE_ANCHOR, DEMANDS_ONLINE_NEW],
      [DEMANDS_IMPORT_ANCHOR, DEMANDS_IMPORT_NEW],
      [DEMANDS_INTERFACE_ANCHOR, DEMANDS_INTERFACE_NEW],
      [DEMANDS_TITLE_ANCHOR, DEMANDS_TITLE_NEW],
      [DEMANDS_META_ANCHOR, DEMANDS_META_NEW],
      [DEMANDS_EFFECT_ANCHOR, DEMANDS_EFFECT_NEW],
    ],
  },
  {
    path: routeFile,
    label: "demands route",
    marker: "clientSentAt",
    edits: [
      [ROUTE_IMPORT_ANCHOR, ROUTE_IMPORT_NEW],
      [ROUTE_PARSE_ANCHOR, ROUTE_PARSE_NEW],
      [ROUTE_CREATE_ANCHOR, ROUTE_CREATE_NEW],
      [ROUTE_EMIT_ANCHOR, ROUTE_EMIT_NEW],
    ],
  },
  {
    path: serverFile,
    label: "section-inventory-server",
    marker: "client_sent_at",
    edits: [
      [SERVER_VIEW_ANCHOR, SERVER_VIEW_NEW],
      [SERVER_HEAD_ANCHOR, SERVER_HEAD_NEW],
      [SERVER_PRESENT_ANCHOR, SERVER_PRESENT_NEW],
      [SERVER_ARGS_ANCHOR, SERVER_ARGS_NEW],
      [SERVER_INSERT_ANCHOR, SERVER_INSERT_NEW],
    ],
  },
];

// Validate every anchor in every file BEFORE writing anything.
const loaded = [];
for (const f of files) {
  const src = read(f.path);
  if (src === null) {
    console.error(`Cannot read ${f.label} (${f.path})`);
    process.exit(1);
  }
  const done = src.includes(f.marker);
  if (!done) {
    for (const [anchor] of f.edits) {
      if (count(src, anchor) !== 1) {
        console.error(
          `${f.label}: an anchor was not found exactly once — upstream changed; failing loudly. Anchor starts: ${anchor.slice(0, 80)}...`,
        );
        process.exit(1);
      }
    }
  }
  loaded.push({ ...f, src, done });
}

for (const f of loaded) {
  if (f.done) {
    console.log(`${f.label} already patched — skipped.`);
    continue;
  }
  let out = f.src;
  for (const [anchor, replacement] of f.edits) {
    out = out.replace(anchor, replacement);
  }
  writeFileSync(f.path, out);
  console.log(`${f.label}: demand auto-deliver patched.`);
}

console.log("Demand auto-deliver patch done.");

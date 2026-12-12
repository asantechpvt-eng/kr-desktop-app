// Desktop-only "mismatch never blocks punching" (owner HARD
// requirement, Nov 29 2026): the total-mismatch error and its
// popup are removed PERMANENTLY from the offline desktop
// build — the cashier's punching must never stop under any
// circumstance. If the client's expected total ever differs
// from the server-computed hisaab, the order still SAVES with
// the server-computed totals; the difference is recorded in
// orders.price_variance_paisa (server − client, the same
// signed convention the offline path already uses) and
// logged ([DESKTOP_MISMATCH_NEVER_BLOCK]). The sibling
// round-off refusals soften the same way (server-derived
// round-off: auto → nearest rupee, anything else → 0). The
// offline_sale landing treats a sold-totals mismatch the
// same: land at recomputed totals, fold the difference into
// price_variance_paisa, log it. The till client stops
// asserting an expected total and the mismatch popup branch
// is deleted, so the popup cannot appear even against an
// older server. All other validations (auth, session,
// stock, permissions, payment integrity) are UNCHANGED.
// Desktop builds only — live is never patched; the
// 900 schema-parity fix stays.
//
// Usage: node scripts/patch-mismatch-never-block.mjs <pos-repo-dir>
// Exit 0 = patched or already present. Exit 1 = anchor drifted.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const posRepo = process.argv[2] || "pos-repo";
const tillFile = join(posRepo, "apps", "app", "lib", "till.ts");
const updateFile = join(posRepo, "apps", "app", "lib", "till-order-update.ts");
const offlineFile = join(posRepo, "apps", "app", "lib", "offline.ts");
const offlineSavedFile = join(posRepo, "apps", "app", "lib", "offline-saved-orders.ts");
const tillAppFile = join(posRepo, "apps", "app", "app", "till", "TillApp.tsx");

const read = (f) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");

// [file, find, replace, expectedCount]
const EDITS = [
  // ---- till.ts: PreparedOrder carries the recorded difference.
  [
    tillFile,
    `  roundOffPaisa: number;
  payableTotalPaisa: number;
}`,
    `  roundOffPaisa: number;
  payableTotalPaisa: number;
  /** Desktop never-block (owner Nov 29 2026): signed
   *  difference between the server-computed payable total
   *  and the total the client said it expected (server −
   *  client, the price_variance_paisa convention) — 0 when
   *  the client sent no expectation or it matched. A
   *  mismatch NEVER refuses the save on desktop; it is
   *  recorded on the order and logged instead. */
  expectedMismatchPaisa: number;
}`,
    1,
  ],
  // ---- till.ts: an unknown round-off mode no longer refuses.
  [
    tillFile,
    `  if (rawMode !== undefined && roundOffMode === undefined) {
    return fail(400, {
      error: "Round-off mode must be off, auto or manual",
      code: "ROUND_OFF_MISMATCH",
    });
  }`,
    `  if (rawMode !== undefined && roundOffMode === undefined) {
    // Desktop never-block (owner Nov 29 2026): an unknown
    // round-off mode must not stop punching — fall back to
    // inferring the mode from the amount (validateRoundOff
    // does exactly that when mode is undefined).
    console.error("[DESKTOP_MISMATCH_NEVER_BLOCK] unknown round-off mode ignored", JSON.stringify({ rawMode }));
  }`,
    1,
  ],
  // ---- till.ts: a non-integer round-off no longer refuses.
  [
    tillFile,
    `  if (body.roundOffPaisa !== undefined) {
    if (!Number.isInteger(body.roundOffPaisa)) {
      return fail(400, { error: "roundOffPaisa must be an integer" });
    }
    requestedRoundOff = body.roundOffPaisa as number;
  }`,
    `  if (body.roundOffPaisa !== undefined) {
    if (!Number.isInteger(body.roundOffPaisa)) {
      // Desktop never-block (owner Nov 29 2026): a malformed
      // round-off must not stop punching — ignore it (0).
      console.error("[DESKTOP_MISMATCH_NEVER_BLOCK] non-integer roundOffPaisa ignored", JSON.stringify({ roundOffPaisa: body.roundOffPaisa }));
    } else {
      requestedRoundOff = body.roundOffPaisa as number;
    }
  }`,
    1,
  ],
  // ---- till.ts: an invalid round-off falls back to the
  //      server-derived one instead of refusing the save.
  [
    tillFile,
    `  if (validatedRoundOff === null) {
    return fail(400, {
      error:
        roundOffMode === "manual"
          ? "Round-off mismatch: the manual round-off must be within Rs 100 of the bill total and the total must stay positive"
          : \`Round-off mismatch: the bill rounds by \${roundOffPaisa(bill.grandTotalPaisa).roundOffPaisa} paisa, not \${requestedRoundOff}\`,
      code: "ROUND_OFF_MISMATCH",
    });
  }
  requestedRoundOff = validatedRoundOff;`,
    `  if (validatedRoundOff === null) {
    // Desktop never-block (owner Nov 29 2026): a round-off
    // the engine cannot validate must not stop punching —
    // the server-derived round-off rules instead (auto →
    // the nearest-rupee adjustment; anything else → 0, the
    // exact total), and the difference is logged.
    console.error("[DESKTOP_MISMATCH_NEVER_BLOCK] round-off mismatch — saving with server round-off", JSON.stringify({
      roundOffMode: roundOffMode ?? null,
      requestedRoundOff,
      exactTotalPaisa: bill.grandTotalPaisa,
    }));
    requestedRoundOff =
      roundOffMode === "auto"
        ? roundOffPaisa(bill.grandTotalPaisa).roundOffPaisa
        : 0;
  } else {
    requestedRoundOff = validatedRoundOff;
  }`,
    1,
  ],
  // ---- till.ts: THE mismatch — record + log, never refuse.
  [
    tillFile,
    `  // Client-sent totals are never trusted: if the client states what it
  // expects the total to be, it must match the engine exactly — the
  // PAYABLE (rounded) total when a round-off is on, the exact total
  // when it is not.
  if (body.expectedTotalPaisa !== undefined) {
    const expected = body.expectedTotalPaisa;
    if (!Number.isInteger(expected) || (expected as number) < 0) {
      return fail(400, { error: "expectedTotalPaisa must be a non-negative integer" });
    }
    if (expected !== payableTotalPaisa) {
      // TEMPORARY DIAGNOSTIC (Nov 3, 2026): delivery fee root cause.
      // Log exactly what the server received when totals mismatch.
      console.error("[DELIVERY_FEE_DEBUG] TOTAL_MISMATCH", JSON.stringify({
        orderType,
        bodyType: body.type,
        bodyDeliveryFeePaisa: body.deliveryFeePaisa,
        computedDeliveryFee: deliveryFeePaisa,
        expected,
        computed: payableTotalPaisa,
        roundOffPaisa: requestedRoundOff,
        bodyKeys: Object.keys(body),
      }));
      return fail(400, {
        error: \`Total mismatch: client expected \${expected} paisa, the billing engine computed \${payableTotalPaisa} paisa\`,
        code: "TOTAL_MISMATCH",
        computedTotalPaisa: payableTotalPaisa,
        expectedTotalPaisa: expected,
      });
    }
  }`,
    `  // Client-sent totals are never trusted: the engine's
  // PAYABLE (rounded) total is the money. Desktop
  // never-block (owner Nov 29 2026): if the client states
  // what it expects the total to be and it differs, the
  // order STILL SAVES at the server-computed total — the
  // difference rides on the order as
  // price_variance_paisa (expectedMismatchPaisa) and is
  // logged here. Punching never stops on a mismatch.
  let expectedMismatchPaisa = 0;
  if (body.expectedTotalPaisa !== undefined) {
    const expected = body.expectedTotalPaisa;
    if (!Number.isInteger(expected) || (expected as number) < 0) {
      console.error("[DESKTOP_MISMATCH_NEVER_BLOCK] invalid expectedTotalPaisa ignored", JSON.stringify({ orderType, expected }));
    } else if (expected !== payableTotalPaisa) {
      expectedMismatchPaisa = payableTotalPaisa - (expected as number);
      console.error("[DESKTOP_MISMATCH_NEVER_BLOCK] total mismatch — saving with server totals", JSON.stringify({
        orderType,
        bodyType: body.type,
        bodyDeliveryFeePaisa: body.deliveryFeePaisa,
        computedDeliveryFee: deliveryFeePaisa,
        expected,
        computed: payableTotalPaisa,
        mismatchPaisa: expectedMismatchPaisa,
        roundOffPaisa: requestedRoundOff,
        bodyKeys: Object.keys(body),
      }));
    }
  }`,
    1,
  ],
  // ---- till.ts: the prepared order carries the difference.
  [
    tillFile,
    `    roundOffPaisa: requestedRoundOff,
    payableTotalPaisa,
  };
}`,
    `    roundOffPaisa: requestedRoundOff,
    payableTotalPaisa,
    expectedMismatchPaisa,
  };
}`,
    1,
  ],
  // ---- till.ts: persistNewOrder records it on the order.
  [
    tillFile,
    `        service_percent_override, tax_percent_override, public_order_id,
        round_off_paisa, client_ref)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,$37,$38,$39,$40,$41)`,
    `        service_percent_override, tax_percent_override, public_order_id,
        round_off_paisa, client_ref, price_variance_paisa)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,$37,$38,$39,$40,$41,$42)`,
    1,
  ],
  [
    tillFile,
    `      prepared.roundOffPaisa,
      args.clientRef ?? null,
    ],`,
    `      prepared.roundOffPaisa,
      args.clientRef ?? null,
      // Desktop never-block (owner Nov 29 2026): the
      // client-vs-server total difference, recorded — the
      // save itself was never refused.
      prepared.expectedMismatchPaisa,
    ],`,
    1,
  ],
  // ---- till-order-update.ts: an edit-save records it too.
  [
    updateFile,
    `         delivery_phone = $27,
         -- Order note (owner order, Dec 12 2026): the cashier's
         -- free-text note — an explicit null clears a note the
         -- cashier removed; absent keeps the stored one.
         online_note = $28,
         updated_at = now()`,
    `         delivery_phone = $27,
         -- Order note (owner order, Dec 12 2026): the cashier's
         -- free-text note — an explicit null clears a note the
         -- cashier removed; absent keeps the stored one.
         online_note = $28,
         price_variance_paisa = $29,
         updated_at = now()`,
    1,
  ],
  [
    updateFile,
    `        deliveryPhone !== undefined ? deliveryPhone : order.delivery_phone,
        body.note !== undefined ? parseOrderNote(body.note) : order.online_note,
      ],
    );
    await insertOrderItems(client, session.tenantId, id, prepared);`,
    `        deliveryPhone !== undefined ? deliveryPhone : order.delivery_phone,
        body.note !== undefined ? parseOrderNote(body.note) : order.online_note,
        prepared.expectedMismatchPaisa,
      ],
    );
    await insertOrderItems(client, session.tenantId, id, prepared);`,
    1,
  ],
  // ---- offline.ts: the op's round-off becomes adjustable.
  [
    offlineFile,
    `  const roundOff = op.roundOffPaisa ?? 0;`,
    `  let roundOff = op.roundOffPaisa ?? 0;`,
    1,
  ],
  // ---- offline.ts: an invalid op round-off lands with none.
  [
    offlineFile,
    `  const validatedRoundOff = validateRoundOff(
    bill.grandTotalPaisa,
    roundOff,
    op.roundOffMode as RoundOffMode | undefined,
  );`,
    `  const validatedRoundOff = validateRoundOff(
    bill.grandTotalPaisa,
    roundOff,
    op.roundOffMode as RoundOffMode | undefined,
  );
  if (validatedRoundOff === null) {
    // Desktop never-block (owner Nov 29 2026): an op
    // round-off the engine cannot validate must not refuse
    // the landing — the sale lands at the exact total.
    console.error("[DESKTOP_MISMATCH_NEVER_BLOCK] offline_sale round-off invalid — landing with no round-off", JSON.stringify({
      roundOff,
      mode: op.roundOffMode ?? null,
    }));
    roundOff = 0;
  }`,
    1,
  ],
  // ---- offline.ts: sold-totals mismatch lands + records.
  [
    offlineFile,
    `  if (
    !skipTotalsCheck &&
    (bill.subtotalPaisa !== t.subtotalPaisa ||
      storedDiscountTotal(bill) !== t.discountTotalPaisa ||
      bill.serviceTotalPaisa !== t.serviceTotalPaisa ||
      bill.taxTotalPaisa !== t.taxTotalPaisa ||
      bill.grandTotalPaisa + roundOff !== t.grandTotalPaisa ||
      validatedRoundOff === null)
  ) {
    return fail(422, {
      error:
        \`Sold totals do not match the snapshot recomputation \` +
        \`(sold grand \${t.grandTotalPaisa}, recomputed \${bill.grandTotalPaisa}, round-off \${roundOff})\`,
      code: "TOTALS_INCONSISTENT",
      retryable: false,
    });
  }`,
    `  // Desktop never-block (owner Nov 29 2026): a sold-totals
  // mismatch no longer refuses the landing — the sale lands
  // at the recomputed totals, the grand-total difference
  // folds into price_variance_paisa below, and the mismatch
  // is logged. (Payment integrity below is unchanged.)
  let soldMismatchPaisa = 0;
  if (
    !skipTotalsCheck &&
    (bill.subtotalPaisa !== t.subtotalPaisa ||
      storedDiscountTotal(bill) !== t.discountTotalPaisa ||
      bill.serviceTotalPaisa !== t.serviceTotalPaisa ||
      bill.taxTotalPaisa !== t.taxTotalPaisa ||
      bill.grandTotalPaisa + roundOff !== t.grandTotalPaisa)
  ) {
    soldMismatchPaisa = t.grandTotalPaisa - (bill.grandTotalPaisa + roundOff);
    console.error("[DESKTOP_MISMATCH_NEVER_BLOCK] offline_sale totals mismatch — landing with recomputed totals", JSON.stringify({
      soldGrand: t.grandTotalPaisa,
      recomputedGrand: bill.grandTotalPaisa + roundOff,
      mismatchPaisa: soldMismatchPaisa,
      roundOff,
    }));
  }`,
    1,
  ],
  // ---- offline.ts: the difference folds into the variance.
  [
    offlineFile,
    `  const priceVariancePaisa = varianceSkipped ? 0 : currentGrand - bill.grandTotalPaisa;`,
    `  const priceVariancePaisa =
    (varianceSkipped ? 0 : currentGrand - bill.grandTotalPaisa) + soldMismatchPaisa;`,
    1,
  ],
  // ---- offline.ts: PreparedOrder construction (new field).
  [
    offlineFile,
    `    roundOffPaisa: roundOff,
    payableTotalPaisa: bill.grandTotalPaisa + roundOff,
  };`,
    `    roundOffPaisa: roundOff,
    payableTotalPaisa: bill.grandTotalPaisa + roundOff,
    expectedMismatchPaisa: 0,
  };`,
    1,
  ],
  // ---- offline-saved-orders.ts: PreparedOrder construction.
  [
    offlineSavedFile,
    `    roundOffPaisa: 0,
    payableTotalPaisa: bill.grandTotalPaisa,
  };`,
    `    roundOffPaisa: 0,
    payableTotalPaisa: bill.grandTotalPaisa,
    expectedMismatchPaisa: 0,
  };`,
    1,
  ],
  // ---- TillApp: the till stops asserting an expected total.
  [
    tillAppFile,
    `      expectedTotalPaisa: couponCode.trim() ? undefined : pricedNow.grandTotalPaisa + pricedRoundOff,`,
    `      // Desktop never-block (owner Nov 29 2026): the till
      // no longer asserts an expected total — the
      // server-computed hisaab rules, so punching can never
      // stop on a mismatch (and no mismatch popup exists).
      expectedTotalPaisa: undefined,`,
    1,
  ],
  // ---- TillApp: the mismatch popup branch is deleted.
  [
    tillAppFile,
    `      case "TOTAL_MISMATCH": {
        const expected = typeof data?.expectedTotalPaisa === "number" ? data.expectedTotalPaisa : null;
        const computed = typeof data?.computedTotalPaisa === "number" ? data.computedTotalPaisa : null;
        const diff = expected !== null && computed !== null ? Math.abs(expected - computed) : null;
        const diffTxt = diff !== null && diff > 0 ? \` Farq: \${rs(diff)}.\` : "";
        return {
          title: "Order Save Nahi Hua!",
          message: \`Total ka hisab match nahi hua.\${diffTxt}\`,
          steps: refreshSteps,
        };
      }
      case "ROUND_OFF_MISMATCH": {
        return {
          title: "Round Off Match Nahi Hua!",
          message: "Round off ka hisab bill se match nahi hua.",
          steps: refreshSteps,
        };
      }
`,
    `      // Desktop never-block (owner Nov 29 2026): the
      // TOTAL_MISMATCH / ROUND_OFF_MISMATCH popup branches
      // are deleted — the server never returns those codes
      // on desktop (a mismatch saves at server totals), and
      // the till no longer asserts an expected total, so
      // the "Total ka hisab match nahi hua" popup cannot
      // appear under any circumstance.
`,
    1,
  ],
];

let till;
try {
  till = read(tillFile);
} catch (e) {
  console.error(`PATCH FAILED: cannot read ${tillFile}: ${e.message}`);
  process.exit(1);
}

if (till.includes("DESKTOP_MISMATCH_NEVER_BLOCK")) {
  console.log("Mismatch never-block already present — patch skipped.");
  process.exit(0);
}

const byFile = new Map();
for (const [file, find, , expected] of EDITS) {
  if (!byFile.has(file)) byFile.set(file, read(file));
  const src = byFile.get(file);
  const count = src.split(find).length - 1;
  if (count !== expected) {
    console.error(
      `PATCH FAILED: anchor found ${count}x (expected ${expected}x) in ${file}: ${find.slice(0, 90)}...`,
    );
    process.exit(1);
  }
}
for (const [file, find, replace] of EDITS) {
  byFile.set(file, byFile.get(file).split(find).join(replace));
}
for (const [file, src] of byFile) writeFileSync(file, src);
console.log(
  "Mismatch never-block applied (server saves at computed totals + records price_variance_paisa; offline landing likewise; till sends no expected total; mismatch popup deleted).",
);

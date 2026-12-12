// Desktop-only: till-selected payment method carries into the F6
// Pay popup PRE-SELECTED (owner, Dec 12 2026 ~22:48 PKT — serious
// money bug): "Card select kr k card sy payment ho rahi but my
// today m cash m ja rahi h payment" + "F6 sy popup ata h waha sy
// phr sy dropdown sy select krna prta payment method".
//
// ROOT CAUSE: the Classic rail tender (Cash/Card/…) lives in
// classicTender state, but payModalInitialMethodId only pre-
// selected the Owner/ENT house khata tenders — for Card it
// returned null, so the F6 PayModal defaulted its first row to
// CASH. The cashier selected Card on the till, pressed F6, paid
// in the popup without re-selecting, and the payment recorded
// as CASH (My Today cash, drawer expected cash inflated).
//
// FIX: payModalInitialMethodId also maps the till-selected
// tender — card -> the tenant's card method, credit -> the
// credit method, cash -> the cash method. Changing the method
// inside the popup still works and records exactly as chosen
// (PayModal rows are untouched). POS-wide bug (pin 2c6be059);
// the same fix is ported to the POS repo branch
// till-note-hooks-fix for the staging/live line.
//
// Usage: node scripts/patch-pay-method-carry.mjs <pos-repo-dir>
// Exit 0 = patched or already present. Exit 1 = anchor drifted.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const posRepo = process.argv[2] || "pos-repo";
const tillFile = join(posRepo, "apps", "app", "app", "till", "TillApp.tsx");

const read = (f) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");

function count(haystack, needle) {
  return haystack.split(needle).length - 1;
}

function fail(msg) {
  console.error(`patch-pay-method-carry: ${msg}`);
  process.exit(1);
}

const OLD = `  const payModalInitialMethodId = useMemo((): string | null => {
    if (customer?.isOwnerKhata && canChargeKhata && online) {
      return payModalMethods.find((m) => m.is_owner_khata)?.id ?? null;
    }
    if (customer?.isRestaurantKhata && canChargeEntertainment && online) {
      return payModalMethods.find((m) => m.is_restaurant_khata)?.id ?? null;
    }
    return null;
  }, [customer, canChargeKhata, canChargeEntertainment, online, payModalMethods]);`;

const NEW = `  const payModalInitialMethodId = useMemo((): string | null => {
    if (customer?.isOwnerKhata && canChargeKhata && online) {
      return payModalMethods.find((m) => m.is_owner_khata)?.id ?? null;
    }
    if (customer?.isRestaurantKhata && canChargeEntertainment && online) {
      return payModalMethods.find((m) => m.is_restaurant_khata)?.id ?? null;
    }
    // Till-selected tender carries into the popup PRE-SELECTED
    // (owner, Dec 12 2026 — Card selected on the till, F6 popup
    // defaulted to Cash, payment recorded as cash in My Today).
    // Changing it inside the popup still records as chosen.
    if (classicTender === "card") {
      return payModalMethods.find((m) => m.type === "card")?.id ?? null;
    }
    if (classicTender === "credit") {
      return creditMethod?.id ?? null;
    }
    if (classicTender === "cash") {
      return payModalMethods.find((m) => m.type === "cash")?.id ?? null;
    }
    return null;
  }, [customer, canChargeKhata, canChargeEntertainment, online, payModalMethods, classicTender, creditMethod]);`;

const src = read(tillFile);

if (src.includes(NEW)) {
  console.log("Pay method carry already present — patch skipped.");
  process.exit(0);
}
if (count(src, OLD) !== 1) {
  fail("payModalInitialMethodId anchor drifted.");
}

writeFileSync(tillFile, src.replace(OLD, NEW));
console.log(
  "TillApp.tsx: F6 Pay popup pre-selects the till-selected tender (Cash/Card/Credit).",
);
console.log("Pay method carry patch applied.");

// Desktop-only "Allow Price Change" per-item flag (owner,
// Nov 29 2026 — Candela rule): the Classic bill grid's Rate
// cell is editable ONLY for items whose flag is ON; every
// other item refuses with "You are not allowed to change the
// price of this product". The column itself is added by
// db-init/902 (menu_items.allow_price_change, default false).
// This patch only plumbs the flag through the item API + the
// item edit screen, exactly like allow_partial_qty /
// sell_by_weight (absent = not provided; PUT keeps the stored
// value). Desktop builds only — live is never patched.
//
// Usage: node scripts/patch-allow-price-change.mjs <pos-repo-dir>
// Exit 0 = patched or already present. Exit 1 = anchor drifted.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const posRepo = process.argv[2] || "pos-repo";
const storeFile = join(posRepo, "apps", "app", "lib", "item-store.ts");
const payloadFile = join(posRepo, "apps", "app", "lib", "item-payload.ts");
const postFile = join(posRepo, "apps", "app", "app", "api", "menu", "items", "route.ts");
const putFile = join(posRepo, "apps", "app", "app", "api", "menu", "items", "[id]", "route.ts");
const clientFile = join(posRepo, "apps", "app", "lib", "client.ts");
const managerFile = join(posRepo, "apps", "app", "app", "menu", "items", "ItemsManager.tsx");

const read = (f) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");

// [file, find, replace, expectedCount]
const EDITS = [
  // ---- item-store: the flag rides every item read.
  [
    storeFile,
    `"id, category_id, name, name_ur, description, image_url, sku, price_paisa, prep_minutes, tax_profile_id, is_available, sort_order, allow_partial_qty, sell_by_weight, created_at, updated_at";`,
    `"id, category_id, name, name_ur, description, image_url, sku, price_paisa, prep_minutes, tax_profile_id, is_available, sort_order, allow_partial_qty, sell_by_weight, allow_price_change, created_at, updated_at";`,
    1,
  ],
  // ---- item-payload: type field (undefined-keeps rule).
  [
    payloadFile,
    `  sell_by_weight: boolean | undefined;
  // "Suggest image" pick (lib/photo-suggest.ts): an opaque id minted by`,
    `  sell_by_weight: boolean | undefined;
  // Allow price change (desktop Classic, owner Nov 29 2026):
  // the per-item switch that lets the cashier change this
  // item's rate in the bill grid (Candela rule). Same
  // undefined-keeps rule as allow_partial_qty.
  allow_price_change: boolean | undefined;
  // "Suggest image" pick (lib/photo-suggest.ts): an opaque id minted by`,
    1,
  ],
  // ---- item-payload: parse.
  [
    payloadFile,
    `  // Sell by weight: absent = not provided (PUT keeps the stored
  // value); present must be a boolean.
  let sellByWeight: boolean | undefined;
  if (body.sellByWeight !== undefined) {
    const v = optBool(body.sellByWeight);
    if (v === undefined) return { error: "sellByWeight must be a boolean" };
    sellByWeight = v;
  }`,
    `  // Sell by weight: absent = not provided (PUT keeps the stored
  // value); present must be a boolean.
  let sellByWeight: boolean | undefined;
  if (body.sellByWeight !== undefined) {
    const v = optBool(body.sellByWeight);
    if (v === undefined) return { error: "sellByWeight must be a boolean" };
    sellByWeight = v;
  }

  // Allow price change: absent = not provided (PUT keeps the
  // stored value); present must be a boolean.
  let allowPriceChange: boolean | undefined;
  if (body.allowPriceChange !== undefined) {
    const v = optBool(body.allowPriceChange);
    if (v === undefined) return { error: "allowPriceChange must be a boolean" };
    allowPriceChange = v;
  }`,
    1,
  ],
  // ---- item-payload: return object.
  [
    payloadFile,
    `    sell_by_weight: sellByWeight,`,
    `    sell_by_weight: sellByWeight,
    allow_price_change: allowPriceChange,`,
    1,
  ],
  // ---- POST /api/menu/items: write the flag ($15; desi extras
  // shift to $16).
  [
    postFile,
    `      const extraPlaceholders = extraVals.map((_, i) => \`,$\${15 + i}\`).join("");`,
    `      const extraPlaceholders = extraVals.map((_, i) => \`,$\${16 + i}\`).join("");`,
    1,
  ],
  [
    postFile,
    `           (tenant_id, category_id, name, name_ur, description, image_url, sku, price_paisa, prep_minutes, tax_profile_id, is_available, sort_order, allow_partial_qty, sell_by_weight\${extraCols})
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14\${extraPlaceholders}) RETURNING id\`,`,
    `           (tenant_id, category_id, name, name_ur, description, image_url, sku, price_paisa, prep_minutes, tax_profile_id, is_available, sort_order, allow_partial_qty, sell_by_weight, allow_price_change\${extraCols})
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15\${extraPlaceholders}) RETURNING id\`,`,
    1,
  ],
  [
    postFile,
    `          parsed.sell_by_weight ?? false,
          ...extraVals,`,
    `          parsed.sell_by_weight ?? false,
          parsed.allow_price_change ?? false,
          ...extraVals,`,
    1,
  ],
  // ---- PUT /api/menu/items/[id]: keep-or-write the flag ($14;
  // desi sets shift to $14+len, id to $15+len).
  [
    putFile,
    `        "SELECT image_url, allow_partial_qty, sell_by_weight FROM menu_items WHERE id = $1",`,
    `        "SELECT image_url, allow_partial_qty, sell_by_weight, allow_price_change FROM menu_items WHERE id = $1",`,
    1,
  ],
  [
    putFile,
    `      // sell_by_weight follows the same undefined-keeps rule.
      const sellByWeight =
        parsed.sell_by_weight ?? (prev.rows[0].sell_by_weight as boolean | null) ?? false;`,
    `      // sell_by_weight follows the same undefined-keeps rule.
      const sellByWeight =
        parsed.sell_by_weight ?? (prev.rows[0].sell_by_weight as boolean | null) ?? false;
      // allow_price_change follows the same undefined-keeps rule.
      const allowPriceChange =
        parsed.allow_price_change ?? (prev.rows[0].allow_price_change as boolean | null) ?? false;`,
    1,
  ],
  [
    putFile,
    `      if (desi.kitchenSections) {
        desiVals.push(parsed.kitchen_section);
        desiSets.push(\`kitchen_section = $\${13 + desiVals.length}\`);
      }
      if (desi.signature) {
        desiVals.push(parsed.is_signature);
        desiSets.push(\`is_signature = $\${13 + desiVals.length}\`);
      }`,
    `      if (desi.kitchenSections) {
        desiVals.push(parsed.kitchen_section);
        desiSets.push(\`kitchen_section = $\${14 + desiVals.length}\`);
      }
      if (desi.signature) {
        desiVals.push(parsed.is_signature);
        desiSets.push(\`is_signature = $\${14 + desiVals.length}\`);
      }`,
    1,
  ],
  [
    putFile,
    `           sort_order = $9, image_url = $10, prep_minutes = $11, allow_partial_qty = $12, sell_by_weight = $13\${desiSets.length ? \`, \${desiSets.join(", ")}\` : ""}, updated_at = now()
         WHERE id = $\${14 + desiVals.length} RETURNING id\`,`,
    `           sort_order = $9, image_url = $10, prep_minutes = $11, allow_partial_qty = $12, sell_by_weight = $13, allow_price_change = $14\${desiSets.length ? \`, \${desiSets.join(", ")}\` : ""}, updated_at = now()
         WHERE id = $\${15 + desiVals.length} RETURNING id\`,`,
    1,
  ],
  [
    putFile,
    `          allowPartialQty,
          sellByWeight,
          ...desiVals,`,
    `          allowPartialQty,
          sellByWeight,
          allowPriceChange,
          ...desiVals,`,
    1,
  ],
  // ---- client.ts ItemRow: the till reads the flag off the line.
  [
    clientFile,
    `  sell_by_weight?: boolean;
  variants: VariantRow[]; addon_group_ids: string[];`,
    `  sell_by_weight?: boolean;
  /** Allow price change (desktop Classic, owner Nov 29 2026):
   *  the per-item switch that lets the cashier change this
   *  item's rate in the bill grid. Optional for the same
   *  stale-snapshot reason — absent reads as not allowed. */
  allow_price_change?: boolean;
  variants: VariantRow[]; addon_group_ids: string[];`,
    1,
  ],
  // ---- ItemsManager: form default.
  [
    managerFile,
    `  sellByWeight: false,
  // Desi pack fields (043): only rendered/sent when the tenant is a`,
    `  sellByWeight: false,
  // Allow price change (desktop Classic, owner Nov 29 2026): the
  // per-item switch that lets the cashier change this item's
  // rate in the bill grid.
  allowPriceChange: false,
  // Desi pack fields (043): only rendered/sent when the tenant is a`,
    1,
  ],
  // ---- ItemsManager: edit-load mapping.
  [
    managerFile,
    `      sellByWeight: item.sell_by_weight ?? false,`,
    `      sellByWeight: item.sell_by_weight ?? false,
      allowPriceChange: item.allow_price_change ?? false,`,
    1,
  ],
  // ---- ItemsManager: submit payload.
  [
    managerFile,
    `      sellByWeight: form.sellByWeight,`,
    `      sellByWeight: form.sellByWeight,
      allowPriceChange: form.allowPriceChange,`,
    1,
  ],
  // ---- ItemsManager: the toggle itself.
  [
    managerFile,
    `            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" checked={form.sellByWeight} onChange={(e) => setForm({ ...form, sellByWeight: e.target.checked })} className="mt-0.5" />
              <span>
                Sell by weight (grams) — the till sells this item by grams (250g, 500g, 750g…), priced from the Full (1kg) price — or the base price if there is no Full variant
              </span>
            </label>`,
    `            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" checked={form.sellByWeight} onChange={(e) => setForm({ ...form, sellByWeight: e.target.checked })} className="mt-0.5" />
              <span>
                Sell by weight (grams) — the till sells this item by grams (250g, 500g, 750g…), priced from the Full (1kg) price — or the base price if there is no Full variant
              </span>
            </label>

            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" checked={form.allowPriceChange} onChange={(e) => setForm({ ...form, allowPriceChange: e.target.checked })} className="mt-0.5" />
              <span>
                Allow Price Change — the cashier can change this item's rate on the bill (Classic grid); off means the rate is locked
              </span>
            </label>`,
    1,
  ],
  // ---- ItemsManager: preview summary row.
  [
    managerFile,
    `                <SummaryRow label="Sell by weight">
                  {form.sellByWeight ? "Yes — sold by grams, priced from the Full (1kg) price" : "No — sold by the plate"}
                </SummaryRow>`,
    `                <SummaryRow label="Sell by weight">
                  {form.sellByWeight ? "Yes — sold by grams, priced from the Full (1kg) price" : "No — sold by the plate"}
                </SummaryRow>
                <SummaryRow label="Allow Price Change">
                  {form.allowPriceChange ? "Yes — cashier can change the rate on the bill" : "No — rate locked on the bill"}
                </SummaryRow>`,
    1,
  ],
];

let store;
try {
  store = read(storeFile);
} catch (e) {
  console.error(`PATCH FAILED: cannot read ${storeFile}: ${e.message}`);
  process.exit(1);
}

if (store.includes("allow_price_change")) {
  console.log("Allow Price Change flag already present — patch skipped.");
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
  "Allow Price Change flag applied (item API + edit screen toggle; column from db-init/902).",
);

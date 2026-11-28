// Desktop-only Classic entry row + shortcuts (owner, Nov 29 2026):
//  - Candela-style entry row: [Code] [Item search] [Qty] [Price].
//    Code + Enter adds by exact item code; name + Enter adds as
//    before; after an add, Qty/Price bind to the JUST-ADDED line
//    and edit it (the CashCarry flow). Focus returns to Code.
//  - A shortcut key for EVERY Classic action: F1 = Shortcuts
//    list, F2 = New Order, Alt+letter for the rest, +/-/Delete
//    on the selected line. Till-wide keys (F9 KOT, F6 Pay, F4
//    Print Bill, F7 Hold, F8 Void, F10, F11, F12) are untouched
//    and never double-fire. Keys show on the buttons.
//  - De-congested top block: bigger gaps/padding, taller fields.
// Desktop builds only — the live web POS is never patched.
//
// Usage: node scripts/patch-classic-entry.mjs <pos-repo-dir>
// Exit 0 = patched or already present. Exit 1 = an anchor drifted.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const posRepo = process.argv[2] || "pos-repo";
const classicFile = join(posRepo, "apps", "app", "app", "till", "ClassicTillView.tsx");
const desiFile = join(posRepo, "apps", "app", "app", "till", "DesiTill.tsx");
const tillFile = join(posRepo, "apps", "app", "app", "till", "TillApp.tsx");

const read = (f) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");

const KEY_SPAN = (k) =>
  `{" "}<span className="ml-1 text-[10px] font-semibold opacity-60">${k}</span>`;

// [file, find, replace, expectedCount]
const EDITS = [
  // ---- Imports: code matcher + price helpers + shortcuts type.
  [
    classicFile,
    `import { formatPaisa, rupeesToPaisa } from "@/lib/money";`,
    `import { formatPaisa, paisaToRupeesInput, rupeesToPaisa } from "@/lib/money";
import { codeMatchTier } from "@/lib/item-search";
import type { TillShortcuts } from "@/lib/keyboard-shortcuts";`,
    1,
  ],
  // ---- New "shortcuts" panel kind.
  [
    classicFile,
    `type PanelKind =
  | "price"
  | "table"
  | "held"
  | "return"
  | "last"
  | "order"
  | "cashier"
  | null;`,
    `type PanelKind =
  | "price"
  | "table"
  | "held"
  | "return"
  | "last"
  | "order"
  | "cashier"
  | "shortcuts"
  | null;`,
    1,
  ],
  // ---- Destructure the new line-price setter.
  [
    classicFile,
    `    onSetQty,
    onSetPortion,`,
    `    onSetQty,
    onSetLinePrice,
    onSetPortion,`,
    1,
  ],
  // ---- Entry state: Code field + just-added-line binding.
  [
    classicFile,
    `  const [highlight, setHighlight] = useState(0);`,
    `  const [highlight, setHighlight] = useState(0);
  // Desktop (owner, Nov 29 2026): Candela-style entry row — a
  // small Code field first (type the item code, Enter adds it),
  // then the name search, then Qty + Price at the end. After an
  // add, Qty/Price bind to the JUST-ADDED line (the CashCarry
  // flow): editing them edits that line. Typing a new code or
  // name unbinds them back to "next add" defaults.
  const codeRef: RefObject<HTMLInputElement | null> = useRef(null);
  const [codeQuery, setCodeQuery] = useState("");
  const [lastAddedItemId, setLastAddedItemId] = useState<string | null>(null);
  const [entryQtyText, setEntryQtyText] = useState("1");
  const [entryPriceText, setEntryPriceText] = useState("");
  const justAddedLine =
    lastAddedItemId === null
      ? undefined
      : [...cartLines].reverse().find((l) => l.item?.id === lastAddedItemId);
  const entryBound =
    justAddedLine !== undefined && codeQuery === "" && search === "";`,
    1,
  ],
  // ---- Price preview for the highlighted match (unbound Price box).
  [
    classicFile,
    `  useEffect(() => {
    setHighlight(0);
  }, [search]);`,
    `  useEffect(() => {
    setHighlight(0);
  }, [search]);
  const entryPreviewOption = entryOptions[highlight] ?? null;
  const entryPreviewPricePaisa =
    entryPreviewOption === null
      ? null
      : entryPreviewOption.kind === "deal"
        ? entryPreviewOption.deal.price_paisa
        : entryPreviewOption.item.price_paisa;`,
    1,
  ],
  // ---- clearEntry also clears the Code field; focus to Code.
  [
    classicFile,
    `  const clearEntry = () => {
    onSearch("");
    setEntryQty(1);
    setEntryError(null);
    entryRef.current?.focus();
  };`,
    `  const clearEntry = () => {
    onSearch("");
    setCodeQuery("");
    setEntryQty(1);
    setEntryError(null);
    codeRef.current?.focus();
  };`,
    1,
  ],
  // ---- Mount focus goes to the Code field (Candela flow).
  [
    classicFile,
    `  useEffect(() => {
    entryRef.current?.focus();
  }, []);`,
    `  useEffect(() => {
    codeRef.current?.focus();
  }, []);`,
    1,
  ],
  // ---- Adds record the just-added item; focus returns to Code.
  [
    classicFile,
    `  const addEntryItem = (target: ItemRow) => {
    onAddItemQty(target, entryQty);
    onSearch("");
    setEntryQty(1);
    entryRef.current?.focus();
  };`,
    `  const addEntryItem = (target: ItemRow) => {
    onAddItemQty(target, entryQty);
    setLastAddedItemId(target.id);
    onSearch("");
    setCodeQuery("");
    setEntryQty(1);
    codeRef.current?.focus();
  };`,
    1,
  ],
  [
    classicFile,
    `  const addEntryDeal = (deal: DealRow) => {
    onAddDeal(deal);
    onSearch("");
    setEntryQty(1);
    entryRef.current?.focus();
  };`,
    `  const addEntryDeal = (deal: DealRow) => {
    onAddDeal(deal);
    setLastAddedItemId(null);
    onSearch("");
    setCodeQuery("");
    setEntryQty(1);
    codeRef.current?.focus();
  };`,
    1,
  ],
  // ---- Code submit + Qty/Price commits; Qty Enter is bound-aware.
  [
    classicFile,
    `  const onQtyKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      submitEntry();
    } else if (e.key === "Escape") {
      e.preventDefault();
      clearEntry();
    }
  };`,
    `  // Desktop (owner, Nov 29 2026): the Code field adds by exact
  // item code only — the same code the tiles show (#024 / sku),
  // resolved against the full menu with its position, exactly
  // like the search's code tier. An unknown code answers with
  // the entry error line, never a crash.
  const submitCode = () => {
    const q = codeQuery.trim();
    if (!q) return;
    setEntryError(null);
    const idx = allItems.findIndex(
      (item, i) => codeMatchTier(item, i, q) === 0,
    );
    if (idx === -1) {
      setEntryError(\`No item with code "\${q}" — check the code and try again.\`);
      return;
    }
    addEntryItem(allItems[idx]);
  };
  const onCodeKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      submitCode();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      // The code box is where focus sits after every add — the
      // arrows move the bill-row selection from here too (the
      // same rule as the name box; moveSelection runs on the
      // key press, long after its const is initialised).
      e.preventDefault();
      moveSelection(e.key === "ArrowUp" ? -1 : 1);
    } else if (e.key === "Escape") {
      e.preventDefault();
      if (codeQuery.trim()) clearEntry();
    }
  };
  // Desktop (owner, Nov 29 2026): Qty/Price commit for the
  // just-added line — the same commit rules as the grid's QTY
  // cell (0 removes the line; partial-qty items take any
  // positive number; everything else whole pieces). A weight
  // line's qty is its grams — the entry Qty box shows 1 and
  // stays out of the way (grams are set in the grid).
  const commitEntryQty = () => {
    if (!entryBound || !justAddedLine) return;
    if (justAddedLine.byWeight) return;
    const n = Number(entryQtyText);
    if (!Number.isFinite(n)) return;
    if (n <= 0) onSetQty(justAddedLine.key, 0);
    else if (justAddedLine.item?.allow_partial_qty)
      onSetQty(justAddedLine.key, n);
    else onSetQty(justAddedLine.key, Math.max(1, Math.round(n)));
  };
  const commitEntryPrice = () => {
    if (!entryBound || !justAddedLine || !onSetLinePrice) return;
    if (justAddedLine.byWeight) return;
    const paisa = rupeesToPaisa(entryPriceText);
    if (paisa === null || paisa <= 0) return;
    onSetLinePrice(justAddedLine.key, paisa);
  };
  // Keep the bound Qty/Price boxes showing the line's live
  // values (an edit in the grid shows here too).
  useEffect(() => {
    if (!entryBound || !justAddedLine) return;
    setEntryQtyText(justAddedLine.byWeight ? "1" : String(justAddedLine.qty));
    setEntryPriceText(paisaToRupeesInput(justAddedLine.unitPricePaisa));
  }, [
    entryBound,
    justAddedLine?.key,
    justAddedLine?.qty,
    justAddedLine?.unitPricePaisa,
  ]);
  const onQtyKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      // Bound to the just-added line: Enter commits the qty
      // edit and returns to the Code field. Unbound: the old
      // behaviour — Enter adds the highlighted match.
      if (entryBound) {
        commitEntryQty();
        codeRef.current?.focus();
      } else {
        submitEntry();
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      clearEntry();
    }
  };
  const onPriceKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      commitEntryPrice();
      codeRef.current?.focus();
    } else if (e.key === "Escape") {
      e.preventDefault();
      clearEntry();
    }
  };`,
    1,
  ],
  // ---- Entry row JSX: Code | Item | Qty | Price with captions.
  [
    classicFile,
    `        <form
          className="grid items-end gap-3 lg:grid-cols-[minmax(0,1fr)_110px]"
          onSubmit={(e) => {
            e.preventDefault();
            submitEntry();
          }}
        >
          <div>
            <input
              ref={entryRef}
              className={entryInputCls}
              style={{ marginTop: 0 }}
              type="text"
              autoFocus
              placeholder="Type the item name — Enter adds it"
              value={search}
              onChange={(e) => {
                setEntryError(null);
                onSearch(e.target.value);
              }}
              onKeyDown={onEntryKeyDown}
              aria-label="Item name — type to search, Enter to add"
              aria-expanded={entryOptions.length > 0}
              aria-controls="classic-entry-matches"
              role="combobox"
              aria-autocomplete="list"
            />
          </div>
          {/* Round 42 (owner, Nov 16 2026, his screenshot image-399):
              the Price box is GONE from the entry row — the row is
              search + qty only now. The price was dead space: the
              matched item's price already shows in the dropdown
              while typing, and in the grid's PRICE column once the
              item is added. Removing it (150px) frees the row. */}
          <div>
            <input
              className={entryInputCls}
              style={{ marginTop: 0 }}
              type="number"
              min={1}
              step={1}
              value={entryQty}
              onChange={(e) =>
                setEntryQty(Math.max(1, Math.floor(Number(e.target.value) || 1)))
              }
              onKeyDown={onQtyKeyDown}
              aria-label="Quantity to add — Enter adds the item"
            />
          </div>
        </form>`,
    `        {/* Desktop (owner, Nov 29 2026): Candela-style entry row —
            Code | Item search | Qty | Price. Code + Enter adds by
            item code; name + Enter adds as before; after an add,
            Qty/Price edit the just-added line (CashCarry flow). */}
        <form
          className="grid items-end gap-3 lg:grid-cols-[110px_minmax(0,1fr)_110px_130px]"
          onSubmit={(e) => {
            e.preventDefault();
            submitEntry();
          }}
        >
          <div>
            <label
              htmlFor="classic-entry-code"
              className="mb-1 block text-[11px] font-bold uppercase tracking-wide text-faint"
            >
              Code
            </label>
            <input
              id="classic-entry-code"
              ref={codeRef}
              className={entryInputCls + " desktop-entry-code"}
              style={{ marginTop: 0 }}
              type="text"
              autoFocus
              placeholder="Code"
              value={codeQuery}
              onChange={(e) => {
                setEntryError(null);
                setCodeQuery(e.target.value);
              }}
              onKeyDown={onCodeKeyDown}
              aria-label="Item code — type the code, Enter adds the item"
            />
          </div>
          <div>
            <label
              htmlFor="classic-entry-name"
              className="mb-1 block text-[11px] font-bold uppercase tracking-wide text-faint"
            >
              Item
            </label>
            <input
              id="classic-entry-name"
              ref={entryRef}
              className={entryInputCls}
              style={{ marginTop: 0 }}
              type="text"
              placeholder="Type the item name — Enter adds it"
              value={search}
              onChange={(e) => {
                setEntryError(null);
                onSearch(e.target.value);
              }}
              onKeyDown={onEntryKeyDown}
              aria-label="Item name — type to search, Enter to add"
              aria-expanded={entryOptions.length > 0}
              aria-controls="classic-entry-matches"
              role="combobox"
              aria-autocomplete="list"
            />
          </div>
          <div>
            <label
              htmlFor="classic-entry-qty"
              className="mb-1 block text-[11px] font-bold uppercase tracking-wide text-faint"
            >
              Qty
            </label>
            <input
              id="classic-entry-qty"
              className={entryInputCls}
              style={{ marginTop: 0 }}
              type="text"
              inputMode="decimal"
              value={entryBound ? entryQtyText : String(entryQty)}
              onChange={(e) => {
                if (entryBound) setEntryQtyText(e.target.value);
                else
                  setEntryQty(
                    Math.max(1, Math.floor(Number(e.target.value) || 1)),
                  );
              }}
              onBlur={() => commitEntryQty()}
              onKeyDown={onQtyKeyDown}
              disabled={entryBound && (justAddedLine?.byWeight ?? false)}
              aria-label="Quantity — Enter adds the item, or edits the last line"
            />
          </div>
          <div>
            <label
              htmlFor="classic-entry-price"
              className="mb-1 block text-[11px] font-bold uppercase tracking-wide text-faint"
            >
              Price
            </label>
            <input
              id="classic-entry-price"
              className={entryInputCls}
              style={{ marginTop: 0 }}
              type="text"
              inputMode="decimal"
              value={
                entryBound
                  ? entryPriceText
                  : entryPreviewPricePaisa !== null
                    ? paisaToRupeesInput(entryPreviewPricePaisa)
                    : ""
              }
              onChange={(e) => setEntryPriceText(e.target.value)}
              onBlur={() => commitEntryPrice()}
              onKeyDown={onPriceKeyDown}
              disabled={!entryBound || (justAddedLine?.byWeight ?? false)}
              aria-label="Price of the last added line — edit to change it"
            />
          </div>
        </form>`,
    1,
  ],
  // ---- Dropdown item names are NEVER truncated (owner rule).
  [
    classicFile,
    `                    <span className="block truncate font-semibold text-ink">
                      {opt.kind === "deal"
                        ? opt.deal.name
                        : opt.item.name}`,
    `                    <span className="block break-words font-semibold text-ink">
                      {opt.kind === "deal"
                        ? opt.deal.name
                        : opt.item.name}`,
    1,
  ],
  // ---- De-congest + flatten the top block (owner, Nov 29 2026):
  // bigger gaps/padding, taller fields, and NO wrapper bars —
  // the rounded background containers behind the header /
  // customer / recent / entry rows are gone; fields sit flat
  // on the surface with hairline dividers between rows.
  [
    classicFile,
    `className="desktop-classic-root flex min-h-0 flex-auto h-full flex-col gap-0.5"`,
    `className="desktop-classic-root flex min-h-0 flex-auto h-full flex-col gap-2"`,
    1,
  ],
  [
    classicFile,
    `className="grid shrink-0 gap-3 rounded-2xl border border-line bg-panel px-4 py-0 shadow-md lg:grid-cols-[200px_minmax(0,1fr)_220px]"`,
    `className="grid shrink-0 gap-3 border-b border-line px-4 py-2 lg:grid-cols-[200px_minmax(0,1fr)_220px]"`,
    1,
  ],
  [
    classicFile,
    `className="flex flex-wrap items-center gap-1.5 rounded-xl border border-line bg-inset/40 px-3 py-0.5"`,
    `className="flex flex-wrap items-center gap-2.5 px-1 py-1"`,
    1,
  ],
  [
    classicFile,
    `className="flex shrink-0 flex-nowrap items-center gap-1.5 rounded-2xl border border-line bg-panel px-3 py-0 shadow-md"`,
    `className="flex shrink-0 flex-nowrap items-center gap-2.5 border-b border-line px-3 py-1.5"`,
    1,
  ],
  [
    classicFile,
    `className="flex shrink-0 items-center gap-2 rounded-2xl border border-line bg-panel px-3 py-0 shadow-md"`,
    `className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-1.5"`,
    1,
  ],
  [
    classicFile,
    `<div className="flex min-h-0 min-w-0 flex-1 flex-col gap-0.5">`,
    `<div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">`,
    1,
  ],
  [
    classicFile,
    `<section className="relative shrink-0 rounded-2xl border border-line bg-panel px-4 py-0 shadow-md">`,
    `<section className="relative shrink-0 border-b border-line px-4 py-2.5">`,
    1,
  ],
  [
    classicFile,
    `className="flex shrink-0 flex-nowrap items-center gap-1 overflow-x-auto rounded-2xl border border-line bg-panel py-0 pl-20 pr-3 shadow-md"`,
    `className="flex shrink-0 flex-nowrap items-center gap-1.5 overflow-x-auto border-t border-line py-1.5 pl-20 pr-3"`,
    1,
  ],
  // Bill grid: flat border, no rounded card / shadow / bg bar.
  [
    classicFile,
    `className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-2xl border border-line bg-panel shadow-md"`,
    `className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden border border-line"`,
    1,
  ],
  // View switcher: no pill container behind the two buttons.
  [
    classicFile,
    `className="flex items-center gap-1 rounded-xl border border-line bg-raised p-0.5"`,
    `className="flex items-center gap-1"`,
    1,
  ],
  // Outer wrapper: edge-to-edge, no padding box around Classic
  // (DesiTill's Classic wrapper, after patch-desktop-ui).
  [
    desiFile,
    `className="flex min-h-0 flex-auto h-full flex-col px-1.5 py-1 sm:px-2"`,
    `className="flex min-h-0 flex-auto h-full flex-col px-0 py-0"`,
    1,
  ],
  // The -8 compensated the wrapper's vertical padding — gone now.
  [
    classicFile,
    `? { height: cardHeightPx - 8 }`,
    `? { height: cardHeightPx }`,
    1,
  ],
  // Header text vertically centred (owner, Nov 29 2026).
  [
    classicFile,
    `<div className="flex items-start gap-2">
          {/* Back arrow`,
    `<div className="flex items-center gap-2">
          {/* Back arrow`,
    1,
  ],
  [
    classicFile,
    `<p className="flex justify-between gap-2">
              <span className="text-muted">Order #</span>`,
    `<p className="flex items-center justify-between gap-2">
              <span className="text-muted">Order #</span>`,
    1,
  ],
  [
    classicFile,
    `<p className="flex justify-between gap-2">
              <span className="shrink-0 text-muted">Cashier</span>`,
    `<p className="flex items-center justify-between gap-2">
              <span className="shrink-0 text-muted">Cashier</span>`,
    1,
  ],
  [
    classicFile,
    `<div className="space-y-0.5 text-xs">
          <p className="flex justify-between gap-2">
            <span className="text-muted">Opening float</span>`,
    `<div className="flex flex-col justify-center space-y-0.5 text-xs">
          <p className="flex items-center justify-between gap-2">
            <span className="text-muted">Opening float</span>`,
    1,
  ],
  [
    classicFile,
    `<p className="flex justify-between gap-2">
            <span className="text-muted">Expected cash</span>`,
    `<p className="flex items-center justify-between gap-2">
            <span className="text-muted">Expected cash</span>`,
    1,
  ],
  [
    classicFile,
    `className="h-8 w-40 rounded-lg border border-line bg-panel px-2 text-[11px] font-semibold text-ink outline-none"`,
    `className="h-9 w-40 rounded-lg border border-line bg-panel px-2 text-xs font-semibold text-ink outline-none"`,
    1,
  ],
  [
    classicFile,
    `className="h-8 rounded-lg border border-line bg-panel px-2 text-[11px] font-semibold text-ink outline-none"`,
    `className="h-9 rounded-lg border border-line bg-panel px-2 text-xs font-semibold text-ink outline-none"`,
    1,
  ],
  [
    classicFile,
    `"h-7 w-full rounded-xl border border-line bg-inset px-3 text-sm text-ink placeholder:text-faint outline-none transition field-focus focus:ring-2"`,
    `"h-10 w-full rounded-xl border border-line bg-inset px-3 text-base text-ink placeholder:text-faint outline-none transition field-focus focus:ring-2"`,
    1,
  ],
  [
    classicFile,
    `<div className="relative flex items-center justify-between border-t border-line bg-inset/50 px-3 py-1 text-xs">`,
    `<div className="relative flex items-center justify-between border-t border-line bg-inset/50 px-3 py-1.5 text-xs">`,
    1,
  ],
  // ---- Shortcut handler: a key for EVERY Classic action.
  [
    classicFile,
    `    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Leave guard: Exit navigates away, which drops the in-memory`,
    `    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Desktop (owner, Nov 29 2026): a shortcut key for EVERY
  // Classic action. The till-wide keys (F9 KOT, F6 Pay, F4
  // Print Bill, F7 Hold, F8 Void, F10 type, F11 Save, F12
  // Print) stay TillApp's — this handler never touches them
  // and skips any key currently mapped to one of them, so an
  // owner remap can never double-fire. Classic adds F1
  // (Shortcuts list), F2 (New Order) and Alt+letter for the
  // rest, plus +/-/Delete on the selected bill line. Same
  // once-registered + ref pattern as the arrow handler above;
  // a Modal (scroll-lock) or an open Classic panel owns the
  // keys, and Alt keys never fire while typing in a field.
  const classicKeysRef = useRef({
    overlaysOpen: false,
    mappedKeys: [] as string[],
    run: (_id: string) => {},
  });
  useEffect(() => {
    classicKeysRef.current = {
      overlaysOpen:
        anyPanelOpen || cashierFeature !== null || exitArmed || newOrderArmed,
      mappedKeys: Object.values(shortcuts),
      run: (id: string) => {
        switch (id) {
          case "help":
            togglePanel("shortcuts");
            break;
          case "new-order":
            if (cartLines.length === 0) onClearCart();
            else setNewOrderArmed(true);
            break;
          case "table":
            togglePanel("table");
            break;
          case "waiter-orders":
            onOpenWaiterOrders?.();
            break;
          case "retrieve":
            togglePanel("held");
            break;
          case "view-all":
            onOpenRecentAll?.();
            break;
          case "my-today":
            onOpenMyToday();
            break;
          case "expenses":
            onOpenTillExpenses();
            break;
          case "receipts":
            onOpenTillReceipts();
            break;
          case "float":
            onCorrectFloat();
            break;
          case "close":
            onCloseSession();
            break;
          case "cashier":
            togglePanel("cashier");
            break;
          case "exit":
            guardExit();
            break;
          case "clear":
            if (cartLines.length > 0) onClearCart();
            break;
          case "split":
            if (onSplitPay && !selfMode && cartLines.length > 0) onSplitPay();
            break;
          case "exact":
            setTenderedText((grandTotal / 100).toFixed(2));
            break;
          case "discount":
            onOpenDiscount();
            break;
          case "round-off":
            onToggleRoundOff();
            break;
          case "put-on-credit":
            if (showPutOnCredit && !selfMode && cartLines.length > 0)
              onPutClassicOnCredit?.();
            break;
          case "service-pct":
            // The percent editors live in ClassicRail — a
            // CustomEvent toggles them (listener patched there).
            window.dispatchEvent(
              new CustomEvent("classic-pct-toggle", { detail: "service" }),
            );
            break;
          case "tax-pct":
            window.dispatchEvent(
              new CustomEvent("classic-pct-toggle", { detail: "tax" }),
            );
            break;
          case "sidebar":
            toggleClassicSidebar();
            break;
          case "self-order":
            if (selfOrdersEnabled && (selfStaffName || selfMode))
              onToggleSelfMode?.();
            break;
          case "portion": {
            const line = cartLines.find((l) => l.key === selectedLineKey);
            if (
              line &&
              line.item &&
              !line.byWeight &&
              !isPerPieceOnly(line.item.name)
            ) {
              const cur = portionOfSnapshot(
                line.variantName,
                line.item.variants,
                line.item.name,
              );
              if (cur)
                (onSetClassicPortion ?? onSetPortion)(
                  line.key,
                  cur === "Half" ? "Full" : "Half",
                );
            }
            break;
          }
          case "qty-plus": {
            const line = cartLines.find((l) => l.key === selectedLineKey);
            if (line && !line.byWeight)
              onSetQty(line.key, Math.round((line.qty + 1) * 1000) / 1000);
            break;
          }
          case "qty-minus": {
            const line = cartLines.find((l) => l.key === selectedLineKey);
            if (line && !line.byWeight)
              onSetQty(
                line.key,
                Math.max(0, Math.round((line.qty - 1) * 1000) / 1000),
              );
            break;
          }
          case "line-delete": {
            const line = cartLines.find((l) => l.key === selectedLineKey);
            if (line) onSetQty(line.key, 0);
            break;
          }
          default: {
            // tender-1 … tender-5 — the rail's payment chips.
            const m = /^tender-(\\d)$/.exec(id);
            if (m && !selfMode && cartLines.length > 0) {
              const t = classicTenders[Number(m[1]) - 1];
              if (t) onClassicTenderChange?.(t.key);
            }
          }
        }
      },
    };
  });
  useEffect(() => {
    const ALT_KEYS: Record<string, string> = {
      t: "table",
      w: "waiter-orders",
      r: "retrieve",
      v: "view-all",
      y: "my-today",
      e: "expenses",
      i: "receipts",
      f: "float",
      l: "close",
      m: "cashier",
      x: "exit",
      c: "clear",
      s: "split",
      a: "exact",
      d: "discount",
      o: "round-off",
      p: "put-on-credit",
      g: "service-pct",
      u: "tax-pct",
      b: "sidebar",
      j: "self-order",
      h: "portion",
      "1": "tender-1",
      "2": "tender-2",
      "3": "tender-3",
      "4": "tender-4",
      "5": "tender-5",
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.repeat || e.defaultPrevented) return;
      if (e.ctrlKey || e.metaKey) return;
      if (document.documentElement.style.overflow === "hidden") return;
      const st = classicKeysRef.current;
      if (st.overlaysOpen) return;
      const target = e.target as HTMLElement | null;
      const typing =
        target !== null &&
        (target.tagName === "INPUT" ||
          target.tagName === "SELECT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable === true);
      let id: string | null = null;
      if (!e.altKey && (e.key === "F1" || e.key === "F2")) {
        // Function keys work from fields too (the till-wide rule).
        if (st.mappedKeys.includes(e.key)) return;
        id = e.key === "F1" ? "help" : "new-order";
      } else if (e.altKey && !typing) {
        id = ALT_KEYS[e.key.toLowerCase()] ?? null;
      } else if (!e.altKey && !typing) {
        if (e.key === "+" || e.key === "=") id = "qty-plus";
        else if (e.key === "-") id = "qty-minus";
        else if (e.key === "Delete") id = "line-delete";
      }
      if (!id) return;
      e.preventDefault();
      st.run(id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Leave guard: Exit navigates away, which drops the in-memory`,
    1,
  ],
  // ---- ClassicRail: Alt+G / Alt+U percent-editor listener.
  [
    classicFile,
    `  const [pctEditor, setPctEditor] = useState<"service" | "tax" | null>(null);`,
    `  const [pctEditor, setPctEditor] = useState<"service" | "tax" | null>(null);
  // Desktop (owner, Nov 29 2026): Alt+G / Alt+U toggle these
  // editors from the Classic key handler in the parent (a
  // CustomEvent, since the handler lives up there).
  useEffect(() => {
    const onPctToggle = (e: Event) => {
      const which = (e as CustomEvent<string>).detail;
      if (which === "service" || which === "tax")
        setPctEditor((p) => (p === which ? null : which));
    };
    window.addEventListener("classic-pct-toggle", onPctToggle);
    return () =>
      window.removeEventListener("classic-pct-toggle", onPctToggle);
  }, []);`,
    1,
  ],
  // ---- Key labels on the function bar + footer + rail buttons.
  [
    classicFile,
    `            KOT Send
          </button>`,
    `            KOT Send${KEY_SPAN("{shortcuts.kot}")}
          </button>`,
    1,
  ],
  [
    classicFile,
    `            Table
          </button>`,
    `            Table${KEY_SPAN("Alt+T")}
          </button>`,
    1,
  ],
  [
    classicFile,
    `title="Choose a table for this dine-in order"`,
    `title="Choose a table for this dine-in order (Alt+T)"`,
    1,
  ],
  [
    classicFile,
    `            Waiter Orders
          </button>`,
    `            Waiter Orders${KEY_SPAN("Alt+W")}
          </button>`,
    1,
  ],
  [
    classicFile,
    `title="Unpaid orders the waiters punched — pay from here"`,
    `title="Unpaid orders the waiters punched — pay from here (Alt+W)"`,
    1,
  ],
  [
    classicFile,
    `            Hold
          </button>`,
    `            Hold${KEY_SPAN("{shortcuts.hold}")}
          </button>`,
    1,
  ],
  [
    classicFile,
    `            Retrieve
          </button>`,
    `            Retrieve${KEY_SPAN("Alt+R")}
          </button>`,
    1,
  ],
  [
    classicFile,
    `title="Held and saved bills — resume, pay, print or delete"`,
    `title="Held and saved bills — resume, pay, print or delete (Alt+R)"`,
    2,
  ],
  [
    classicFile,
    `            Void
          </button>`,
    `            Void${KEY_SPAN("{shortcuts.voidOrder}")}
          </button>`,
    1,
  ],
  [
    classicFile,
    `            Print
          </button>`,
    `            Print${KEY_SPAN("{shortcuts.printBill}")}
          </button>`,
    1,
  ],
  [
    classicFile,
    `            Pay
          </button>`,
    `            Pay${KEY_SPAN("{shortcuts.pay}")}
          </button>`,
    1,
  ],
  [
    classicFile,
    `title="Pay — opens the pay popup"`,
    `title={\`Pay — opens the pay popup (\${shortcuts.pay})\`}`,
    1,
  ],
  [
    classicFile,
    `            My today
          </button>`,
    `            My today${KEY_SPAN("Alt+Y")}
          </button>`,
    1,
  ],
  [
    classicFile,
    `title="Your session summary — sales, drawer and expected cash"`,
    `title="Your session summary — sales, drawer and expected cash (Alt+Y)"`,
    1,
  ],
  [
    classicFile,
    `              {formatPaisa(tillExpensesTotalPaisa)}
            </span>
          </button>`,
    `              {formatPaisa(tillExpensesTotalPaisa)}
            </span>${KEY_SPAN("Alt+E")}
          </button>`,
    1,
  ],
  [
    classicFile,
    `title="Record money paid out of the drawer"`,
    `title="Record money paid out of the drawer (Alt+E)"`,
    1,
  ],
  [
    classicFile,
    `              {formatPaisa(tillReceiptsTotalPaisa)}
            </span>
          </button>`,
    `              {formatPaisa(tillReceiptsTotalPaisa)}
            </span>${KEY_SPAN("Alt+I")}
          </button>`,
    1,
  ],
  [
    classicFile,
    `title="Record money received into the drawer"`,
    `title="Record money received into the drawer (Alt+I)"`,
    1,
  ],
  [
    classicFile,
    `            Float
          </button>`,
    `            Float${KEY_SPAN("Alt+F")}
          </button>`,
    1,
  ],
  [
    classicFile,
    `title="Correct a mistyped opening float (reason required)"`,
    `title="Correct a mistyped opening float (reason required) (Alt+F)"`,
    1,
  ],
  [
    classicFile,
    `            Close
          </button>`,
    `            Close${KEY_SPAN("Alt+L")}
          </button>`,
    1,
  ],
  [
    classicFile,
    `title="Close this till session — cash count and closing slip"`,
    `title="Close this till session — cash count and closing slip (Alt+L)"`,
    1,
  ],
  [
    classicFile,
    `            Cashier
          </button>`,
    `            Cashier${KEY_SPAN("Alt+M")}
          </button>`,
    1,
  ],
  [
    classicFile,
    `title="Every cashier feature — expenses, day close, drawer, sessions and more"`,
    `title="Every cashier feature — expenses, day close, drawer, sessions and more (Alt+M)"`,
    1,
  ],
  [
    classicFile,
    `            {exitArmed ? "Leave?" : "Exit"}
          </button>`,
    `            {exitArmed ? "Leave?" : "Exit"}${KEY_SPAN("Alt+X")}
          </button>`,
    1,
  ],
  [
    classicFile,
    `title="Leave the counter"`,
    `title="Leave the counter (Alt+X)"`,
    1,
  ],
  [
    classicFile,
    `                Clear
              </button>`,
    `                Clear${KEY_SPAN("Alt+C")}
              </button>`,
    1,
  ],
  [
    classicFile,
    `title="Clear the bill"`,
    `title="Clear the bill (Alt+C)"`,
    1,
  ],
  [
    classicFile,
    `                New Order
              </button>`,
    `                New Order${KEY_SPAN("F2")}
              </button>`,
    1,
  ],
  [
    classicFile,
    `title="Start a new bill — clears the working bill only; saved orders stay in Recent Orders"`,
    `title="Start a new bill — clears the working bill only; saved orders stay in Recent Orders (F2)"`,
    1,
  ],
  [
    classicFile,
    `                  Split payment
                </button>`,
    `                  Split payment${KEY_SPAN("Alt+S")}
                </button>`,
    1,
  ],
  [
    classicFile,
    `title="Split this bill across payment methods — opens the payment screen (Add payment)"`,
    `title="Split this bill across payment methods — opens the payment screen (Add payment) (Alt+S)"`,
    1,
  ],
  [
    classicFile,
    `              <button
                type="button"
                onClick={onTenderedExact}
                className="min-h-10 shrink-0 rounded-lg border border-emerald-500/40 bg-emerald-500/[0.07] px-2.5 py-1.5 text-xs font-semibold text-(--desi-good-text) transition hover:bg-emerald-500/[0.12] active:scale-95"
              >
                Exact
              </button>`,
    `              <button
                type="button"
                onClick={onTenderedExact}
                title="Tendered — exact amount (Alt+A)"
                className="min-h-10 shrink-0 rounded-lg border border-emerald-500/40 bg-emerald-500/[0.07] px-2.5 py-1.5 text-xs font-semibold text-(--desi-good-text) transition hover:bg-emerald-500/[0.12] active:scale-95"
              >
                Exact${KEY_SPAN("Alt+A")}
              </button>`,
    1,
  ],
  [
    classicFile,
    `            Put on credit
          </button>`,
    `            Put on credit${KEY_SPAN("Alt+P")}
          </button>`,
    1,
  ],
  [
    classicFile,
    `title="Put this bill on the customer's khata — settles the full amount on credit, no cash taken"`,
    `title="Put this bill on the customer's khata — settles the full amount on credit, no cash taken (Alt+P)"`,
    1,
  ],
  [
    classicFile,
    `            aria-label="Round off the bill total to the nearest rupee"`,
    `            aria-label="Round off the bill total to the nearest rupee"
            title="Round off (Alt+O)"`,
    1,
  ],
  [
    classicFile,
    `{classicTenders.map((t) => {`,
    `{classicTenders.map((t, ti) => {`,
    1,
  ],
  [
    classicFile,
    `                  title={
                    t.key === "owner"`,
    `                  title={(
                    t.key === "owner"`,
    1,
  ],
  [
    classicFile,
    `                            : "Cash — pay with cash"
                  }`,
    `                            : "Cash — pay with cash") + \` (Alt+\${ti + 1})\`
                  }`,
    1,
  ],
  [
    classicFile,
    `title={sidebarHidden ? "Open sidebar" : "Hide sidebar"}`,
    `title={\`\${sidebarHidden ? "Open sidebar" : "Hide sidebar"} (Alt+B)\`}`,
    1,
  ],
  [
    classicFile,
    `title="See all of today's orders"`,
    `title="See all of today's orders (Alt+V)"`,
    1,
  ],
  [
    classicFile,
    `            View all{recentRows.length > 0 ? \` (\${recentRows.length})\` : ""}
          </button>`,
    `            View all{recentRows.length > 0 ? \` (\${recentRows.length})\` : ""}${KEY_SPAN("Alt+V")}
          </button>`,
    1,
  ],
  [
    classicFile,
    `          Saved orders{heldOrders.length > 0 ? \` (\${heldOrders.length})\` : ""}
        </button>`,
    `          Saved orders{heldOrders.length > 0 ? \` (\${heldOrders.length})\` : ""}${KEY_SPAN("Alt+R")}
        </button>`,
    1,
  ],
  // ---- Shortcuts panel: Cashier menu entry + panel + list.
  [
    classicFile,
    `    | "refresh"
    | "log-out";`,
    `    | "refresh"
    | "shortcuts"
    | "log-out";`,
    1,
  ],
  [
    classicFile,
    `      | "refresh"
      | "log-out",`,
    `      | "refresh"
      | "shortcuts"
      | "log-out",`,
    1,
  ],
  [
    classicFile,
    `  {
    id: "log-out",
    label: "Log Out",
    hint: "End the login — the till session stays open",
  },
];`,
    `  {
    id: "shortcuts",
    label: "Shortcuts",
    hint: "Keyboard shortcuts for this counter (F1)",
  },
  {
    id: "log-out",
    label: "Log Out",
    hint: "End the login — the till session stays open",
  },
];`,
    1,
  ],
  [
    classicFile,
    `                  if (feature === "print-last") {
                    togglePanel("last");
                    return;
                  }`,
    `                  if (feature === "print-last") {
                    togglePanel("last");
                    return;
                  }
                  if (feature === "shortcuts") {
                    togglePanel("shortcuts");
                    return;
                  }`,
    1,
  ],
  [
    classicFile,
    `                            : "Order"
                          : "Cashier"`,
    `                            : "Order"
                          : openPanel === "shortcuts"
                            ? "Keyboard shortcuts"
                            : "Cashier"`,
    1,
  ],
  [
    classicFile,
    `                              : "Order"
                              : "Cashier"}`,
    `                              : "Order"
                              : openPanel === "shortcuts"
                                ? "Shortcuts"
                                : "Cashier"}`,
    1,
  ],
  [
    classicFile,
    `            {openPanel === "cashier" && (`,
    `            {openPanel === "shortcuts" && (
              <ShortcutsList shortcuts={shortcuts} />
            )}
            {openPanel === "cashier" && (`,
    1,
  ],
  [
    classicFile,
    `function CashierMenu({`,
    `/** Desktop (owner, Nov 29 2026): the Shortcuts list — every
 *  key on this counter, in plain words. Till keys read the
 *  live (remappable) mapping; Classic keys are fixed. */
function ShortcutsList({ shortcuts }: { shortcuts: TillShortcuts }) {
  const tillKeys: [string, string][] = [
    [shortcuts.kot, "K.O.T — send to kitchen"],
    [shortcuts.pay, "Pay — open the pay popup"],
    [shortcuts.printBill, "Print Bill — unpaid bill, one slip"],
    [shortcuts.printInvoice, "Print Invoice — bill, one slip"],
    [shortcuts.save, "Save — save the order as pending"],
    [shortcuts.hold, "Hold — hold the order"],
    [shortcuts.voidOrder, "Void — void the order"],
    [shortcuts.takeawayDelivery, "TakeAway / Delivery — switch order type"],
  ];
  const classicKeys: [string, string][] = [
    ["F1", "Shortcuts — this list"],
    ["F2", "New Order"],
    ["Alt + T", "Table"],
    ["Alt + W", "Waiter Orders"],
    ["Alt + R", "Retrieve — held and saved bills"],
    ["Alt + V", "View all — today's orders"],
    ["Alt + Y", "My today"],
    ["Alt + E", "Expenses"],
    ["Alt + I", "Receipts — money in"],
    ["Alt + F", "Float — correct opening float"],
    ["Alt + L", "Close — close the session"],
    ["Alt + M", "Cashier menu"],
    ["Alt + X", "Exit"],
    ["Alt + C", "Clear the bill"],
    ["Alt + S", "Split payment"],
    ["Alt + A", "Exact — tendered exact amount"],
    ["Alt + D", "Discount"],
    ["Alt + O", "Round off on / off"],
    ["Alt + P", "Put on credit"],
    ["Alt + G", "Service charge percent"],
    ["Alt + U", "Tax percent"],
    ["Alt + B", "Show / hide sidebar"],
    ["Alt + J", "Self Order on / off"],
    ["Alt + H", "Half / Full — selected line"],
    ["Alt + 1 to 5", "Payment type — Cash, Card, Credit, Owner, Entertainment"],
    ["+ / -", "Quantity +1 / -1 — selected line"],
    ["Delete", "Remove the selected line"],
    ["Up / Down", "Move the line selection"],
    ["Escape", "Close the open panel"],
  ];
  const section = (title: string, rows: [string, string][]) => (
    <div className="mt-2">
      <p className="text-[11px] font-bold uppercase tracking-wide text-faint">
        {title}
      </p>
      <ul className="mt-1 space-y-0.5">
        {rows.map(([k, label]) => (
          <li
            key={k + label}
            className="flex items-baseline justify-between gap-3 text-sm"
          >
            <span className="text-ink2">{label}</span>
            <span className="tnum shrink-0 rounded-md border border-line bg-inset px-1.5 py-0.5 text-[11px] font-bold text-ink">
              {k}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
  return (
    <div className="desktop-shortcuts-list">
      <p className="text-sm text-muted">
        Every action on this counter has a key. The till keys can
        be changed in Settings — Keyboard Shortcuts.
      </p>
      {section("Till keys", tillKeys)}
      {section("Classic keys", classicKeys)}
    </div>
  );
}

function CashierMenu({`,
    1,
  ],
  // ---- TillApp: setLinePrice + prop.
  [
    tillFile,
    `    setCart((cs) =>
      clean <= 0 ? cs.filter((l) => l.key !== key) : cs.map((l) => (l.key === key ? { ...l, qty: clean } : l)),
    );
    touch();
  }`,
    `    setCart((cs) =>
      clean <= 0 ? cs.filter((l) => l.key !== key) : cs.map((l) => (l.key === key ? { ...l, qty: clean } : l)),
    );
    touch();
  }

  /** Desktop Classic (owner, Nov 29 2026): set one cart line's
   *  unit price from the entry row's Price box (the CashCarry
   *  flow — the top Price field edits the just-added line). The
   *  unit price the bill shows is base + variant delta, so the
   *  base moves and the delta (and the addons) stay as they are.
   *  A non-positive price is refused, never applied. */
  function setLinePrice(key: string, unitPricePaisa: number) {
    const clean = Math.round(unitPricePaisa);
    if (!Number.isFinite(clean) || clean <= 0) return;
    setCart((cs) =>
      cs.map((l) =>
        l.key === key
          ? { ...l, basePricePaisa: clean - l.variantDeltaPaisa }
          : l,
      ),
    );
    touch();
  }`,
    1,
  ],
  [
    tillFile,
    `          onSetQty={setQty}`,
    `          onSetQty={setQty}
          onSetLinePrice={setLinePrice}`,
    1,
  ],
  // ---- DesiTillProps: the optional setter.
  [
    desiFile,
    `  onSetQty: (key: string, qty: number) => void;`,
    `  onSetQty: (key: string, qty: number) => void;
  /** Desktop Classic (owner, Nov 29 2026): set one line's unit
   *  price from the entry row's Price box. Optional — only the
   *  Classic entry row uses it. */
  onSetLinePrice?: (key: string, unitPricePaisa: number) => void;`,
    1,
  ],
];

let classic;
try {
  classic = read(classicFile);
} catch (e) {
  console.error(`PATCH FAILED: cannot read ${classicFile}: ${e.message}`);
  process.exit(1);
}

if (classic.includes("desktop-entry-code")) {
  console.log("Classic entry + shortcuts already present — patch skipped.");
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
  "Classic entry + shortcuts applied (Code/Qty/Price entry row, F1/F2/Alt keys, Shortcuts panel, de-congested top).",
);

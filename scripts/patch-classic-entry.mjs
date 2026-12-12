// Desktop-only Classic entry row + shortcuts (owner, Nov 29 2026):
//  - Candela-style entry row: [Code] [Item search] [Qty] [Price].
//    Code + Enter resolves the exact item code (the item's own
//    sku always wins over the position fallback — 19 KKR codes
//    collide) and moves the cursor to Qty; Enter in Qty adds
//    the item to the bill below at that quantity (owner,
//    Dec 12 2026 — code → Qty → Enter adds). Name + Enter
//    adds as before; Qty + Price follow
//    the SELECTED bill line (after an add the just-added line
//    is selected — the CashCarry flow; clicking any line
//    rebinds Qty to it). Price is a READ-ONLY readout of the
//    selected line's rate — it sets nothing (Candela has no
//    price field in the entry area at all). A rate changes ONLY
//    in the bill grid's Rate cell, and only for items whose
//    Allow Price Change flag is ON (patch-allow-price-change +
//    db-init/902). Focus returns to Code after every add.
//  - The "/" key cycles focus Table No. → Code → Item search →
//    Qty → Round off → Tendered → Table No.; Shift+"/" ("?")
//    cycles backward.
//  - Professional bordering: full-strength line variables on
//    every field/panel (light-theme readable), BILL + PAYMENT
//    as defined rail panels, edge-to-edge layout kept.
//  - A shortcut key for EVERY Classic action: F1 = Shortcuts
//    list, F2 = New Order, Alt+letter for the rest, +/-/Delete
//    on the selected line. Till-wide keys (F9 KOT, F6 Pay, F4
//    Print Bill, F7 Hold, F8 Void, F10, F11, F12) are untouched
//    and never double-fire. Keys show on the buttons.
//  - De-congested top block: bigger gaps/padding, taller fields.
//  - Nov 29 batch (owner testing 2.27.13): the Code field gets
//    its OWN dropdown (exactly like the name dropdown, from
//    the code — the one-line preview is gone) and the Item
//    field answers NAMES only (the shared lookup also matched
//    codes, which read as the Code field leaking into the
//    search field); entry captions removed; Qty stepper
//    arrows + +/- keys that work from the entry fields (the
//    just-added line is selected on add); a Code column in
//    the bill grid; an "Items: N · Qty: M" count line; a
//    transient "Added: <name> × <qty>" confirmation (fixed
//    height — never shifts layout); prominent green Change;
//    rail padding + bigger Total (patch-desktop-ui); focus
//    lands in Code after a successful Pay.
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
const classicEntryLibFile = join(posRepo, "apps", "app", "lib", "till-classic-entry.ts");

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
import { codeMatchTier, itemDisplayCode, normalizeCodeDigits, normalizeNameText } from "@/lib/item-search";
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
  // then the name search, then Qty + Price at the end. Qty and
  // Price follow the SELECTED bill line (owner, Nov 29 2026):
  // after an add the just-added line is selected (the CashCarry
  // flow), and clicking any other line rebinds Qty to it.
  // Price is a READ-ONLY readout of the selected line's rate —
  // it sets nothing
  // (Candela has no price-setting field in the entry area; a
  // rate changes only in the bill grid's Rate cell, and only
  // for items whose Allow Price Change flag is ON). Typing a
  // new code or name unbinds Qty back to "next add" defaults.
  const codeRef: RefObject<HTMLInputElement | null> = useRef(null);
  const [codeQuery, setCodeQuery] = useState("");
  const [codeHighlight, setCodeHighlight] = useState(0);
  const [lastAddedItemId, setLastAddedItemId] = useState<string | null>(null);
  const [entryQtyText, setEntryQtyText] = useState("1");
  // Desktop (owner, Nov 29 2026): the transient "Added: <name>
  // × <qty>" confirmation under the entry row (fixed-height
  // line — it never shifts the layout), and the add counter
  // that keys the select-the-just-added-line effect (once per
  // add, never fighting later arrow-key selection).
  const [addedNote, setAddedNote] = useState<string | null>(null);
  const [addSeq, setAddSeq] = useState(0);
  // Desktop (owner, Dec 12 2026): code → Qty → Enter adds.
  // The Code field no longer adds on its Enter: the resolved
  // item waits here as the PENDING add while the cursor sits
  // in the Quantity field; Enter in Qty adds it to the bill
  // below at the typed quantity. Typing a new code or name
  // clears the pending item — a new resolution starts.
  const [pendingCodeItem, setPendingCodeItem] = useState<ItemRow | null>(null);
  const focusQtyField = () => {
    const qty = document.getElementById("classic-entry-qty");
    if (qty instanceof HTMLInputElement) {
      qty.focus();
      qty.select();
    }
  };
  const pendCodeItem = (item: ItemRow) => {
    setPendingCodeItem(item);
    setEntryQty(1);
    focusQtyField();
  };
  useEffect(() => {
    setPendingCodeItem(null);
  }, [codeQuery, search]);
  const selectedAddSeqRef = useRef(0);
  const justAddedLine =
    lastAddedItemId === null
      ? undefined
      : [...cartLines].reverse().find((l) => l.item?.id === lastAddedItemId);
  // The entry row's binding (which line Qty edits and Price
  // reads out) is derived after selectedLineKey below — it
  // follows the SELECTED line (owner, Nov 29 2026), with the
  // just-added line as the no-selection fallback.`,
    1,
  ],
  // ---- Entry binding follows the SELECTED line.
  [
    classicFile,
    `  const [selectedLineKey, setSelectedLineKey] = useState<string | null>(null);`,
    `  const [selectedLineKey, setSelectedLineKey] = useState<string | null>(null);
  // Desktop (owner, Nov 29 2026): the entry row's Qty + Price
  // FOLLOW THE SELECTED LINE — "koi b item select karun neeche
  // to uski upar bar mein price nahi change ho rahi, first item
  // ki price tik gayi hai" (whichever item I select below, the
  // price up top does not change). Selecting any grid line
  // (click or arrows) shows THAT line's rate in Price and its
  // quantity in Qty. After an add the just-added line is the
  // selected one (the addSeq effect), so the CashCarry flow is
  // unchanged; with no selection the just-added line answers.
  // Typing a new code/name unbinds back to "next add" defaults,
  // exactly as before. Price stays READ-ONLY (Candela rule).
  const selectedLine = cartLines.find((l) => l.key === selectedLineKey);
  const boundLine = selectedLine ?? justAddedLine;
  const boundActive =
    boundLine !== undefined && codeQuery === "" && search === "";
  // Keep the bound Qty box showing the bound line's live
  // quantity (selection changes and grid edits show here too).
  useEffect(() => {
    if (!boundActive || !boundLine) return;
    setEntryQtyText(boundLine.byWeight ? "1" : String(boundLine.qty));
  }, [boundActive, boundLine?.key, boundLine?.qty]);`,
    1,
  ],
  // ---- Code resolver (sku wins) + live code preview.
  [
    classicFile,
    `  useEffect(() => {
    setHighlight(0);
  }, [search]);`,
    `  useEffect(() => {
    setHighlight(0);
  }, [search]);
  // Desktop (owner, Nov 29 2026): resolve a typed code against
  // the full menu. The item's OWN code (sku) always wins over
  // the position fallback: 19 KKR codes collide (e.g. "51" is
  // both Malai Boti's sku and the 51st item's position code,
  // "10" is both Chicken Corn Soup's sku and the 10th item's
  // position code) — a cashier typing a code means the item
  // that CARRIES it. Only when no sku matches does the
  // position code (the #NNN the tiles show for sku-less items)
  // answer. -1 = no item carries this code.
  const resolveCodeIndex = (items: ItemRow[], q: string): number => {
    const qBody = q.trim().toLowerCase().replace(/^#+/, "");
    const qDigits = normalizeCodeDigits(q);
    const bySku = items.findIndex((item) => {
      if (!item.sku) return false;
      const body = item.sku.trim().toLowerCase();
      const bodyDigits = normalizeCodeDigits(body);
      return (
        (qDigits !== null && bodyDigits !== null && qDigits === bodyDigits) ||
        body === qBody
      );
    });
    if (bySku !== -1) return bySku;
    return items.findIndex((item, i) => codeMatchTier(item, i, q) === 0);
  };
  // The Code field's own dropdown matches (owner, Nov 29 2026:
  // "same jasy search name sy drop down ata h wasy e code sy
  // ay" — exactly like the name-search dropdown, from the
  // code). EXACT MATCH ONLY (owner, Nov 29 2026: "jo item
  // code search kru bss wohi item ho sb na show hon" — typing
  // "3" showed eight items #3/#13/#23/#30...; only the item
  // that CARRIES the typed code may show: "3" → #3 alone,
  // "33" → #33 alone). resolveCodeIndex answers it (the
  // item's own sku wins; the position code is the fallback).
  // No prefix/substring matches here, and NAME matches never
  // appear — the Code field answers codes only, exactly as
  // the Item field answers names only. Enter is unchanged:
  // it adds this exact match; an unknown code gets the
  // "No item with code …" error.
  const codeOptions = useMemo(() => {
    const q = codeQuery.trim();
    if (!q) return [] as { item: ItemRow; index: number }[];
    const exactIdx = resolveCodeIndex(allItems, q);
    return exactIdx === -1
      ? ([] as { item: ItemRow; index: number }[])
      : [{ item: allItems[exactIdx], index: exactIdx }];
    // resolveCodeIndex is a stable pure helper over its args.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [codeQuery, allItems]);
  useEffect(() => {
    setCodeHighlight(0);
  }, [codeQuery]);`,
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
    setPendingCodeItem(null);
    codeRef.current?.focus();
  };`,
    1,
  ],
  // ---- Mount focus goes to the Code field (Candela flow).
  // ---- The just-added line becomes the selected line (so
  // +/- and the arrows act on the line just punched), once
  // per add; the "Added:" confirmation clears itself.
  [
    classicFile,
    `  useEffect(() => {
    entryRef.current?.focus();
  }, []);`,
    `  useEffect(() => {
    codeRef.current?.focus();
  }, []);
  // Desktop (owner, Nov 29 2026): the just-added line becomes
  // the selected line — +/- and the arrows act on the line
  // the cashier just punched (Candela flow). Keyed on the add
  // counter so it fires once per add and never fights later
  // arrow-key selection; retries on cart changes until the
  // fresh line lands.
  useEffect(() => {
    if (addSeq === 0 || selectedAddSeqRef.current === addSeq) return;
    if (lastAddedItemId === null) return;
    const line = [...cartLines]
      .reverse()
      .find((l) => l.item?.id === lastAddedItemId);
    if (!line) return;
    selectedAddSeqRef.current = addSeq;
    setSelectedLineKey(line.key);
  }, [addSeq, cartLines, lastAddedItemId]);
  // Desktop (owner, Nov 29 2026): the "Added: <name> × <qty>"
  // confirmation clears itself after 2.5s — a new add restarts
  // the timer through the state change.
  useEffect(() => {
    if (!addedNote) return;
    const t = setTimeout(() => setAddedNote(null), 2500);
    return () => clearTimeout(t);
  }, [addedNote]);`,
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
    setAddSeq((s) => s + 1);
    setAddedNote(\`Added: \${target.name} × \${entryQty}\`);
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
    setAddedNote(\`Added: \${deal.name}\`);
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
    `  // Desktop (owner, Dec 12 2026): the Code field resolves by
  // exact item code only — resolveCodeIndex (the item's own
  // sku first, the position code only as a fallback) — and
  // Enter moves the cursor to the Quantity field with the
  // item PENDING; Enter in Qty adds it to the bill below.
  // An unknown code answers with the entry error line, never
  // a crash and never a silent no-op.
  const submitCode = () => {
    const q = codeQuery.trim();
    if (!q) return;
    setEntryError(null);
    const target = codeOptions[codeHighlight] ?? codeOptions[0];
    if (!target) {
      setEntryError(\`No item with code "\${q}" — check the code and try again.\`);
      return;
    }
    pendCodeItem(target.item);
  };
  const onCodeKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      submitCode();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      // The code dropdown OPEN: the arrows move its highlight
      // (the dropdown owns them, exactly like the name box).
      // CLOSED: the arrows move the bill-row selection — the
      // code box is where focus sits after every add (the same
      // rule as the name box; moveSelection runs on the key
      // press, long after its const is initialised).
      e.preventDefault();
      if (codeOptions.length > 0) {
        setCodeHighlight((h) =>
          e.key === "ArrowDown"
            ? Math.min(codeOptions.length - 1, h + 1)
            : Math.max(0, h - 1),
        );
      } else {
        moveSelection(e.key === "ArrowUp" ? -1 : 1);
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      if (codeQuery.trim()) clearEntry();
    }
  };
  // Desktop (owner, Nov 29 2026): Qty commit for the bound
  // (selected) line — the same commit rules as the grid's QTY
  // cell (0 removes the line; partial-qty items take any
  // positive number; everything else whole pieces). A weight
  // line's qty is its grams — the entry Qty box shows 1 and
  // stays out of the way (grams are set in the grid). Price
  // has NO commit and no state: it is a read-only readout of
  // the selected line's rate (Candela rule — a rate changes
  // only in the grid's Rate cell).
  const commitEntryQty = () => {
    if (!boundActive || !boundLine) return;
    if (boundLine.byWeight) return;
    const n = Number(entryQtyText);
    if (!Number.isFinite(n)) return;
    if (n <= 0) onSetQty(boundLine.key, 0);
    else if (boundLine.item?.allow_partial_qty)
      onSetQty(boundLine.key, n);
    else onSetQty(boundLine.key, Math.max(1, Math.round(n)));
  };
  // Desktop (owner, Nov 29 2026): the Qty field's stepper
  // arrows — bound: step the selected line's quantity by 1
  // (the same onSetQty rules as the grid cell: 0 removes the
  // line); unbound: step the next add's quantity (min 1). A
  // weight line's grams are set in the grid, never here.
  const stepEntryQty = (dir: 1 | -1) => {
    setEntryError(null);
    if (boundActive && boundLine) {
      if (boundLine.byWeight) return;
      const next = Math.round((boundLine.qty + dir) * 1000) / 1000;
      onSetQty(boundLine.key, Math.max(0, next));
      return;
    }
    setEntryQty((q) => Math.max(1, q + dir));
  };
  const onQtyKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      // Desktop (owner, Dec 12 2026): a pending code item
      // adds HERE — Enter in Qty puts the resolved item on
      // the bill below at the typed quantity, then the cursor
      // returns to the Code field for the next item.
      if (pendingCodeItem) {
        const item = pendingCodeItem;
        setPendingCodeItem(null);
        addEntryItem(item);
        return;
      }
      // Bound to the selected line: Enter commits the qty
      // edit and returns to the Code field. Unbound: the old
      // behaviour — Enter adds the highlighted match.
      if (boundActive) {
        commitEntryQty();
        codeRef.current?.focus();
      } else {
        submitEntry();
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      clearEntry();
    }
  };`,
    1,
  ],
  // ---- Entry row JSX: Code | Item | Qty | Price (no captions;
  // Code gets its own dropdown; Qty gets stepper arrows; the
  // "Added:" confirmation line sits under the form).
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
            Code | Item search | Qty | Price, with NO captions
            above the fields (owner: they only waste space — the
            placeholders + aria-labels say what each box is).
            Code + Enter adds by item code, with its own dropdown
            under the field (exactly like the name dropdown);
            name + Enter adds as before; after an add, Qty edits
            the just-added line (CashCarry flow) while Price is a
            read-only readout of that line's rate — it sets
            nothing. */}
        <form
          className="grid items-end gap-3 lg:grid-cols-[110px_minmax(0,1fr)_110px_130px]"
          onSubmit={(e) => {
            e.preventDefault();
            submitEntry();
          }}
        >
          <div className="relative">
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
              aria-expanded={codeOptions.length > 0}
              aria-controls="classic-code-matches"
              role="combobox"
              aria-autocomplete="list"
            />
            {codeOptions.length > 0 && (
              <ul
                id="classic-code-matches"
                role="listbox"
                aria-label="Matching items by code"
                className="desktop-code-matches absolute left-0 top-full z-30 mt-1 w-[300px] max-w-[80vw] overflow-hidden rounded-xl border border-line bg-panel shadow-xl"
              >
                {codeOptions.map((opt, i) => (
                  <li
                    key={opt.item.id}
                    role="option"
                    aria-selected={i === codeHighlight}
                  >
                    <button
                      type="button"
                      className={\`flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm \${
                        i === codeHighlight
                          ? "bg-(--desi-sel-bg)"
                          : "hover:bg-raised"
                      }\`}
                      onMouseDown={(e) => {
                        // MouseDown fires before the input blurs, so
                        // the pick lands before the dropdown closes.
                        e.preventDefault();
                        setEntryError(null);
                        pendCodeItem(opt.item);
                      }}
                      onMouseEnter={() => setCodeHighlight(i)}
                    >
                      <span className="min-w-0">
                        <span className="block break-words font-semibold text-ink">
                          {opt.item.name}
                        </span>
                        <span className="block text-xs text-muted">
                          {itemDisplayCode(opt.item.sku, opt.index)}
                          {opt.item.sell_by_weight
                            ? \` · \${formatPaisa(perKgRatePaisa(opt.item.price_paisa, opt.item.variants))} /kg\`
                            : ""}
                        </span>
                      </span>
                      <span className="tnum shrink-0 font-bold text-ink">
                        {formatPaisa(opt.item.price_paisa)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div>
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
            <div className="relative">
              <input
                id="classic-entry-qty"
                className={entryInputCls + " pr-8"}
                style={{ marginTop: 0 }}
                type="text"
                inputMode="decimal"
                value={boundActive ? entryQtyText : String(entryQty)}
                onChange={(e) => {
                  if (boundActive) setEntryQtyText(e.target.value);
                  else
                    setEntryQty(
                      Math.max(1, Math.floor(Number(e.target.value) || 1)),
                    );
                }}
                onBlur={() => commitEntryQty()}
                onKeyDown={onQtyKeyDown}
                disabled={boundActive && (boundLine?.byWeight ?? false)}
                aria-label="Quantity — Enter adds the item, or edits the last line"
              />
              {/* Desktop (owner, Nov 29 2026): visible stepper
                  arrows — bound they step the selected line,
                  unbound the next add's quantity. MouseDown +
                  preventDefault keeps focus in the field (no
                  blur-commit race); tabIndex -1 keeps the Tab
                  order Code → Item → Qty → Price. */}
              <span className="absolute right-1 top-1/2 flex -translate-y-1/2 flex-col">
                <button
                  type="button"
                  tabIndex={-1}
                  disabled={boundActive && (boundLine?.byWeight ?? false)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    stepEntryQty(1);
                  }}
                  className="flex h-4 w-5 items-center justify-center rounded text-muted transition hover:bg-raised hover:text-ink disabled:opacity-40"
                  aria-label="Quantity plus"
                >
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={2.5}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="h-3 w-3"
                  >
                    <path d="M6 15l6-6 6 6" />
                  </svg>
                </button>
                <button
                  type="button"
                  tabIndex={-1}
                  disabled={boundActive && (boundLine?.byWeight ?? false)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    stepEntryQty(-1);
                  }}
                  className="flex h-4 w-5 items-center justify-center rounded text-muted transition hover:bg-raised hover:text-ink disabled:opacity-40"
                  aria-label="Quantity minus"
                >
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={2.5}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="h-3 w-3"
                  >
                    <path d="M6 9l6 6 6-6" />
                  </svg>
                </button>
              </span>
            </div>
          </div>
          <div>
            <input
              id="classic-entry-price"
              className={entryInputCls}
              style={{ marginTop: 0 }}
              type="text"
              inputMode="decimal"
              value={
                boundActive && boundLine
                  ? paisaToRupeesInput(boundLine.unitPricePaisa)
                  : ""
              }
              placeholder="Price"
              readOnly
              disabled
              aria-label="Price — the selected line's rate (change it in the bill grid)"
            />
          </div>
        </form>
        {/* Desktop (owner, Nov 29 2026): the "Added: <name> ×
            <qty>" confirmation — a FIXED-height line, so it
            never shifts the layout when it appears or clears. */}
        <div
          className="desktop-added-note mt-0.5 h-4 text-xs font-semibold text-(--desi-good-text)"
          aria-live="polite"
        >
          {pendingCodeItem
            ? \`Pending: \${pendingCodeItem.name} — set the quantity, Enter adds it\`
            : addedNote ?? ""}
        </div>`,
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
    `className="flex flex-wrap items-center gap-1.5 rounded-xl border border-line bg-inset/40 px-3 py-0"`,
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
    // py-1, not py-2.5 (owner, Nov 29 2026): the captions are
    // gone, so the section's top/bottom padding is dead space
    // around the fields — the row sits tight, hairline only.
    `<section className="relative shrink-0 border-b border-line px-4 py-1">`,
    1,
  ],
  [
    classicFile,
    `className="flex shrink-0 flex-nowrap items-center gap-1 overflow-x-auto rounded-2xl border border-line bg-panel py-0 pl-20 pr-3 shadow-md"`,
    `className="flex shrink-0 flex-nowrap items-center [justify-content:safe_center] gap-1 overflow-x-auto border-t border-line3 bg-panel py-1.5 pl-20 pr-3"`,
    1,
  ],
  // Bill grid: defined panel — full-strength border + panel
  // background (professional structure, owner Nov 29 2026);
  // no floating rounded card / shadow.
  [
    classicFile,
    `className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-2xl border border-line bg-panel shadow-md"`,
    `className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden border border-line3 bg-panel"`,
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
    `"h-10 w-full rounded-xl border border-line3 bg-panel px-3 text-base text-ink placeholder:text-faint outline-none transition field-focus focus:ring-2"`,
    1,
  ],
  [
    classicFile,
    `<div className="relative flex items-center justify-between border-t border-line bg-inset/50 py-0.5 pl-20 pr-3 text-xs">`,
    `<div className="relative flex items-center justify-between border-t border-line bg-inset/50 py-1.5 pl-20 pr-3 text-xs">`,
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
  // Print Bill, F7 Hold, F8 Void, F10 cycle order type, F11 Save, F12
  // Print) stay TillApp's — this handler never touches them
  // and skips any key currently mapped to one of them, so an
  // owner remap can never double-fire. Classic adds F1
  // (Shortcuts list), F2 (New Order) and Alt+letter for the
  // rest, plus +/-/Delete on the selected bill line. Same
  // once-registered + ref pattern as the arrow handler above;
  // a Modal (scroll-lock) or an open Classic panel owns the
  // keys. Alt+letter never types into a field, so Alt keys fire
  // from fields too (owner, Dec 12 2026).
  const classicKeysRef = useRef({
    overlaysOpen: false,
    dropdownOpen: false,
    codeEmpty: true,
    searchEmpty: true,
    mappedKeys: [] as string[],
    cycleFocus: (_dir: 1 | -1) => {},
    recentSel: null as number | null,
    recentMove: (_dir: 1 | -1) => {},
    recentOpen: () => {},
    run: (_id: string) => {},
  });
  useEffect(() => {
    classicKeysRef.current = {
      overlaysOpen:
        anyPanelOpen || cashierFeature !== null || exitArmed || newOrderArmed,
      dropdownOpen: entryOptions.length > 0,
      codeEmpty: codeQuery === "",
      searchEmpty: search === "",
      mappedKeys: Object.values(shortcuts),
      // Desktop (owner, Nov 29 2026): "/" cycles focus Table
      // No. → Code → Item search → Qty → Round off → Tendered
      // → Table No., and
      // Shift+"/" ("?") cycles BACKWARD through the same stops
      // ("shift slash sy wapis b ja sky"). Round off is the
      // rail's manual box when it is enabled, else its toggle.
      // Fields that are not on screen (Tendered hides for
      // non-cash tenders) are skipped; when focus is in none
      // of them, "/" lands on Table No. and "?" on the last stop.
      cycleFocus: (dir: 1 | -1) => {
        const roundEl = document.getElementById(
          "classic-round-to",
        ) as HTMLInputElement | null;
        const order = [
          "classic-entry-table",
          "classic-entry-code",
          "classic-entry-name",
          "classic-entry-qty",
          roundEl && !roundEl.disabled
            ? "classic-round-to"
            : "classic-round-off-toggle",
          "classic-tendered",
        ];
        const targets = order
          .map((id) => document.getElementById(id))
          .filter(
            (el): el is HTMLElement =>
              el !== null &&
              !(el as HTMLInputElement | HTMLButtonElement).disabled,
          );
        if (targets.length === 0) return;
        const curId = (document.activeElement as HTMLElement | null)?.id;
        const idx = targets.findIndex((el) => el.id === curId);
        const next =
          idx === -1
            ? dir === 1
              ? targets[0]
              : targets[targets.length - 1]
            : targets[(idx + dir + targets.length) % targets.length];
        next.focus();
        if (next instanceof HTMLInputElement) next.select();
      },
      // Desktop (owner, Nov 29 2026): Numpad 4 / 6 walk the
      // Recent strip chips ("num lock waly 4 or 6 sy recent
      // tab waly order ko select kr sky"), Enter opens the
      // selected one exactly like a click (the chip's own
      // element is clicked, so every behaviour — resume,
      // detail, disabled-while-busy, on-bill no-op — is the
      // click behaviour, nothing new invented). Movement
      // STOPS at both ends (no wrap). The selected chip
      // carries a prominent accent ring in the strip JSX.
      recentSel: recentSelIdx,
      recentMove: (dir: 1 | -1) => {
        const chips = document.querySelectorAll("[data-strip-chip]");
        if (chips.length === 0) return;
        const cur =
          recentSelIdx === null || recentSelIdx >= chips.length
            ? dir === 1
              ? -1
              : chips.length
            : recentSelIdx;
        const next = Math.min(
          chips.length - 1,
          Math.max(0, cur + dir),
        );
        setRecentSelIdx(next);
        chips[next]?.scrollIntoView({
          block: "nearest",
          inline: "nearest",
        });
      },
      recentOpen: () => {
        if (recentSelIdx === null) return;
        const el = document.querySelector(
          \`[data-strip-chip="\${recentSelIdx}"]\`,
        ) as HTMLElement | null;
        el?.click();
      },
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
            // The selected line; before any selection exists,
            // the just-added line (the one the cashier just
            // punched — it is also selected on add now).
            const line =
              cartLines.find((l) => l.key === selectedLineKey) ??
              justAddedLine;
            if (line && !line.byWeight)
              onSetQty(line.key, Math.round((line.qty + 1) * 1000) / 1000);
            break;
          }
          case "qty-minus": {
            const line =
              cartLines.find((l) => l.key === selectedLineKey) ??
              justAddedLine;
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
      // Desktop (owner, Nov 29 2026): +/- must work from the
      // entry fields too — after an add, focus sits in the
      // Code field, and Plus there must grow the selected
      // line ("plus press krny sy quantity increase honi
      // chahye"). They count as qty keys only while that
      // field is EMPTY (a typed code/name may legitimately
      // contain "-" or "+"); the Qty field always counts
      // (a "+" or "-" can never be part of a quantity). Every
      // other text field keeps its native keys, and Delete
      // never fires from a field (it deletes text there).
      const entryField =
        target !== null &&
        ((target.id === "classic-entry-code" && st.codeEmpty) ||
          (target.id === "classic-entry-name" && st.searchEmpty) ||
          target.id === "classic-entry-qty");
      // "/" cycles focus (Table No. → Code → Search → Qty →
      // Round off → Tendered) from anywhere on the counter,
      // Shift+"/"
      // ("?") cycles BACKWARD through the same stops (owner,
      // Nov 29 2026) — but never while the search dropdown
      // owns the keys, and neither ever types its character.
      if (!e.altKey && (e.key === "/" || e.key === "?")) {
        if (st.dropdownOpen) return;
        e.preventDefault();
        st.cycleFocus(e.key === "?" ? -1 : 1);
        return;
      }
      // Numpad 4 / 6 + Enter on the Recent strip — only when
      // NOT typing (numpad digits must still type numbers in
      // Code / Qty / Tendered), never with Alt (Alt+4/5 are
      // tenders; Alt+6 is unmapped but stays native), and the
      // overlay / scroll-lock guards above already ran.
      if (
        !e.altKey &&
        !typing &&
        (e.code === "Numpad4" || e.code === "Numpad6")
      ) {
        e.preventDefault();
        st.recentMove(e.code === "Numpad4" ? -1 : 1);
        return;
      }
      if (!e.altKey && !typing && e.key === "Enter" && st.recentSel !== null) {
        e.preventDefault();
        st.recentOpen();
        return;
      }
      let id: string | null = null;
      if (!e.altKey && (e.key === "F1" || e.key === "F2")) {
        // Function keys work from fields too (the till-wide rule).
        if (st.mappedKeys.includes(e.key)) return;
        id = e.key === "F1" ? "help" : "new-order";
      } else if (e.altKey) {
        // Alt+letter never types into a field (the browser inserts
        // no character for an Alt combo; Ctrl+Alt/AltGr is already
        // excluded above), so Alt shortcuts fire from fields too —
        // owner, Dec 12 2026: Alt+V (View all) did nothing with the
        // cursor in the Code field. Bare keys that DO type
        // (+/-/Delete/numpad/Enter) keep their typing guards below.
        id = ALT_KEYS[e.key.toLowerCase()] ?? null;
      } else if (!e.altKey && (!typing || entryField)) {
        if (e.key === "+" || e.key === "=") id = "qty-plus";
        else if (e.key === "-") id = "qty-minus";
        else if (e.key === "Delete" && !typing) id = "line-delete";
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
  // ---- Bottom bar de-crowd (owner, Nov 29 2026: "bottom bar
  // pr shortcut key lgany sy bar lg gai h... fzzol button agr
  // koi h to hta do"): KOT Send and Pay leave the bar — both
  // are duplicated on the same screen (the grid footer's KOT
  // button and the rail's big Pay button), and their keys
  // (F9 / F6, till-wide) keep working without the buttons.
  // These removals run BEFORE the key-label tuples below, so
  // those tuples' KOT/Pay hints simply no-op.
  [
    classicFile,
    `          <button
            type="button"
            className={barBtn + " desktop-fkey-hot"}
            disabled={kotDisabled || cartLines.length === 0}
            onClick={onKot}
            title={\`Send to kitchen (\${shortcuts.kot})\`}
          >
            KOT Send
          </button>
`,
    ``,
    1,
  ],
  [
    classicFile,
    `          <button
            type="button"
            className={barBtn + " desktop-fkey-hot"}
            disabled={payPopupDisabled || selfMode}
            onClick={() => openClassicPayPopup()}
            title="Pay — opens the pay popup"
          >
            Pay
          </button>
`,
    ``,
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
    `            id="classic-round-off-toggle"
            aria-label="Round off the bill total to the nearest rupee"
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
    [shortcuts.cycleOrderType, "Order type — cycle Dine-In / TakeAway / Delivery"],
  ];
  const classicKeys: [string, string][] = [
    ["F1", "Shortcuts — this list"],
    ["F2", "New Order"],
    ["Slash / Shift+Slash", "Move: Code → Search → Qty → Round off → Tendered (Shift = back)"],
    ["Numpad 4 / 6 + Enter", "Recent orders — move across the chips, Enter opens the selected one"],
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
  // ---- Professional bordering (owner, Nov 29 2026: "side cart
  // ka design bilkul bakwas hai, classic bordering bohat weak
  // hai, structure professional banao"): full-strength line
  // variables on every field/panel so borders READ in the
  // light theme (line #d7ecdd melts; line3 #93c7a5 holds),
  // BILL + PAYMENT as defined rail panels. Edge-to-edge,
  // zebra rows, selected highlight, F6/F9 colour all kept.
  [
    classicFile,
    `  const barBtn =
    "shrink-0 whitespace-nowrap rounded-lg border border-line bg-panel px-2 py-1 text-xs font-semibold text-ink2 transition hover:bg-raised hover:text-ink active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40";`,
    `  const barBtn =
    "shrink-0 whitespace-nowrap rounded-lg border border-line3 bg-panel px-2 py-1 text-xs font-semibold text-ink2 transition hover:bg-raised hover:text-ink active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40";`,
    1,
  ],
  [
    classicFile,
    `className={\`grid sticky top-0 z-10 items-center gap-2 border-b border-line bg-panel px-3 py-1.5 \${GRID_COLS}\`}`,
    `className={\`grid sticky top-0 z-10 min-w-[936px] items-center gap-2 border-b border-line3 bg-inset px-3 py-1 \${GRID_COLS}\`}`,
    1,
  ],
  [
    classicFile,
    `    <div className="border-b border-line">`,
    `    <div className="border-b border-line2">`,
    1,
  ],
  [
    classicFile,
    `      <div className="min-h-0 overflow-y-auto space-y-0.5 rounded-2xl border border-line bg-panel p-1.5 shadow-md">`,
    `      <div className="min-h-0 overflow-y-auto space-y-1 rounded-[5px] border border-line3 bg-panel px-4 py-3 shadow-md">`,
    1,
  ],
  [
    classicFile,
    `        <div className="border-t border-line pt-1.5">
          <div className="desktop-net-total">`,
    `        <div className="border-t border-line3 pt-2">
          <div className="desktop-net-total">`,
    1,
  ],
  [
    classicFile,
    `          <div className="border-t border-line pt-1.5">
            <p className="px-1 pb-1 text-[11px] font-bold uppercase tracking-wide text-faint">Payment</p>`,
    `          <div className="mt-1.5 rounded-[5px] border border-line3 bg-inset/40 px-3.5 py-3">
            <p className="px-0 pb-1.5 text-[11px] font-bold uppercase tracking-wide text-faint">Payment</p>`,
    1,
  ],
  [
    classicFile,
    `                className="tnum min-w-0 flex-1 rounded-lg border border-line bg-panel px-2.5 py-1.5 text-sm font-semibold text-ink outline-none transition focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/30"`,
    `                className="tnum min-w-0 flex-1 rounded-lg border border-line3 bg-panel px-2.5 py-1.5 text-sm font-semibold text-ink outline-none transition focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/30"`,
    1,
  ],
  [
    classicFile,
    `            className="h-9 w-[112px] shrink-0 rounded-lg border border-line bg-raised px-3 text-right text-base font-medium text-ink outline-none placeholder:text-faint focus:border-(--desi-accent) focus:ring-2 focus:ring-(--desi-accent-ring) disabled:opacity-50"`,
    `            className="h-9 w-[112px] shrink-0 rounded-lg border border-line3 bg-panel px-3 text-right text-base font-medium text-ink outline-none placeholder:text-faint focus:border-(--desi-accent) focus:ring-2 focus:ring-(--desi-accent-ring) disabled:opacity-50"`,
    1,
  ],
  // QTY cell + grams editor inputs (same class string, 2x).
  [
    classicFile,
    `className="tnum h-10 w-[88px] rounded-lg border border-line bg-raised px-2 text-right text-base font-semibold text-ink outline-none focus:border-(--desi-accent) focus:ring-2 focus:ring-(--desi-accent-ring)"`,
    `className="tnum desktop-cell-input h-7 w-[88px] rounded-lg border border-line3 bg-panel px-2 text-right text-sm font-semibold text-ink outline-none focus:border-(--desi-accent) focus:ring-2 focus:ring-(--desi-accent-ring)"`,
    2,
  ],
  // ---- Grid Rate cell: inline rate edit, gated by the item's
  // Allow Price Change flag (Candela rule). The entry Price
  // box never edits a line — THIS cell is the only rate edit.
  [
    classicFile,
    `function ClassicBillRow({
  line,
  index,
  selected,
  onSelect,
  onSetQty,
  onSetPortion,
  onSetWeightGrams,
}: {
  line: DesiCartLineView;
  index: number;
  selected: boolean;
  onSelect: () => void;
  onSetQty: (key: string, qty: number) => void;
  onSetPortion: (key: string, portion: Portion) => void;
  onSetWeightGrams: (key: string, grams: number) => void;
}) {`,
    `function ClassicBillRow({
  line,
  index,
  codeLabel,
  selected,
  onSelect,
  onSetQty,
  onSetLinePrice,
  onSetPortion,
  onSetWeightGrams,
}: {
  line: DesiCartLineView;
  index: number;
  codeLabel: string;
  selected: boolean;
  onSelect: () => void;
  onSetQty: (key: string, qty: number) => void;
  onSetLinePrice?: (key: string, unitPricePaisa: number) => void;
  onSetPortion: (key: string, portion: Portion) => void;
  onSetWeightGrams: (key: string, grams: number) => void;
}) {`,
    1,
  ],
  [
    classicFile,
    `                  onSetQty={onSetQty}
                  // Round 14: the row's portion buttons use the`,
    `                  onSetQty={onSetQty}
                  onSetLinePrice={onSetLinePrice}
                  codeLabel={codeLabelOf(l)}
                  // Round 14: the row's portion buttons use the`,
    1,
  ],
  [
    classicFile,
    `  const [qtyText, setQtyText] = useState<string | null>(null);`,
    `  const [qtyText, setQtyText] = useState<string | null>(null);
  // Desktop (owner, Nov 29 2026): the grid Rate cell — the ONLY
  // place a rate changes (Candela rule), and only for items
  // whose Allow Price Change flag is ON. A weight line's rate
  // is its per-kg price; the same gate applies. Typing commits
  // on blur / Enter through TillApp's setLinePrice (per-bill
  // only — the item's saved price never changes).
  const priceChangeAllowed = line.item?.allow_price_change ?? false;
  const [priceText, setPriceText] = useState<string | null>(null);
  const [priceError, setPriceError] = useState<string | null>(null);
  const commitPrice = (raw: string) => {
    setPriceText(null);
    if (!priceChangeAllowed || !onSetLinePrice) return;
    const paisa = rupeesToPaisa(raw);
    if (paisa === null || paisa <= 0) return;
    if (paisa !== line.unitPricePaisa) onSetLinePrice(line.key, paisa);
  };`,
    1,
  ],
  [
    classicFile,
    `  useEffect(() => {
    if (!selected) {
      setGramsOpen(false);
      setGramsError(null);
    }
  }, [selected]);`,
    `  useEffect(() => {
    if (!selected) {
      setGramsOpen(false);
      setGramsError(null);
      setPriceText(null);
      setPriceError(null);
    }
  }, [selected]);`,
    1,
  ],
  [
    classicFile,
    `      <span className="tnum pt-0.5 text-right text-sm text-muted">
        {formatPaisa(line.unitPricePaisa)}
      </span>`,
    `      <span className="flex justify-end">
        <input
          className="tnum desktop-cell-input h-7 w-[88px] rounded-lg border border-line3 bg-panel px-2 text-right text-sm font-semibold text-ink outline-none focus:border-(--desi-accent) focus:ring-2 focus:ring-(--desi-accent-ring)"
          type="text"
          inputMode="decimal"
          value={priceText ?? paisaToRupeesInput(line.unitPricePaisa)}
          readOnly={!priceChangeAllowed}
          onChange={(e) => {
            setPriceText(e.target.value);
            setPriceError(null);
          }}
          onBlur={(e) => commitPrice(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              commitPrice((e.target as HTMLInputElement).value);
              (e.target as HTMLInputElement).blur();
            }
            if (e.key === "Escape") {
              setPriceText(null);
              (e.target as HTMLInputElement).blur();
            }
          }}
          onFocus={() => {
            if (!priceChangeAllowed)
              setPriceError(
                "You are not allowed to change the price of this product",
              );
          }}
          onClick={(e) => e.stopPropagation()}
          aria-label={\`Price for \${line.name}\`}
        />
      </span>`,
    1,
  ],
  [
    classicFile,
    `      </div>
      {/* Grams editor — the weight line's grams control, inline`,
    `      </div>
      {priceError !== null && (
        <p
          className="px-3 pb-1.5 text-xs font-medium text-(--desi-bad-text)"
          role="alert"
        >
          {priceError}
        </p>
      )}
      {/* Grams editor — the weight line's grams control, inline`,
    1,
  ],
  // ---- TillApp: setLinePrice + prop.
  [
    tillFile,
    `    if (link) applyLinePortion(key, link.portion, true, link.qty);
    setCart((cs) =>
      finalQty <= 0 ? cs.filter((l) => l.key !== key) : cs.map((l) => (l.key === key ? { ...l, qty: finalQty } : l)),
    );
    touch();
  }`,
    `    if (link) applyLinePortion(key, link.portion, true, link.qty);
    setCart((cs) =>
      finalQty <= 0 ? cs.filter((l) => l.key !== key) : cs.map((l) => (l.key === key ? { ...l, qty: finalQty } : l)),
    );
    touch();
  }

  /** Desktop Classic (owner, Nov 29 2026): set one cart line's
   *  unit price — called ONLY from the bill grid's Rate cell,
   *  and only for items whose Allow Price Change flag is ON
   *  (Candela rule; the entry Price box is a read-only readout
   *  and never edits a line). Per-bill only: the item's saved
   *  price never changes. The unit price the bill shows is
   *  base + variant delta, so the base moves and the delta
   *  (and the addons) stay as they are. A non-positive price
   *  is refused, never applied. */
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
   *  price from the bill grid's Rate cell (Allow Price Change
   *  items only). Optional — only the Classic grid uses it. */
  onSetLinePrice?: (key: string, unitPricePaisa: number) => void;`,
    1,
  ],
  // ---- Nov 29 batch (owner testing 2.27.13) ----
  // Item field answers NAMES only: the shared entry lookup
  // also matched codes (a code typed here opened this
  // dropdown with code matches — the owner read it as the
  // Code field leaking into the search field). Codes have
  // their own field + dropdown now.
  [
    classicFile,
    `  const nameMatches = useMemo(
    () => findClassicEntryItems(allItems, search),
    [search, allItems],
  );`,
    `  // Desktop (owner, Nov 29 2026): the Item field answers NAMES
  // only — "name search m name sy ay or code wali field m code
  // ay". The shared entry lookup also matched codes (a code
  // typed here opened this dropdown with code matches, which
  // read as the Code field leaking into the search field);
  // codes have their own field + dropdown now, so this lookup
  // is name-substring only (same ≥2-char rule, same spelling
  // normalisation, best 8 in menu order).
  const nameMatches = useMemo(() => {
    const q = search.trim();
    if (q.length < 2) return [];
    const nq = normalizeNameText(q);
    return allItems
      .filter((it) => normalizeNameText(it.name).includes(nq))
      .slice(0, 8);
  }, [search, allItems]);`,
    1,
  ],
  // findClassicEntryItems is no longer used by the view.
  [
    classicFile,
    `  findClassicEntryItems,
`,
    ``,
    1,
  ],
  // Bill grid: a Code column after Sr# (the same code the Code
  // field accepts). GRID_COLS is the desktop-ui output. The
  // ITEM track keeps a 180px floor (item 38, owner Nov 29
  // 2026): at a narrow window the column used to collapse to
  // ~1 character and names stacked letter-by-letter. With the
  // floor (and the header/rows' min-w-[936px] below) the grid
  // scrolls horizontally inside its own scroller instead —
  // names stay readable and are never truncated.
  [
    classicFile,
    `"grid-cols-[40px_minmax(0,1fr)_112px_96px_104px_104px_124px_32px]";`,
    `"grid-cols-[40px_56px_minmax(180px,1fr)_112px_96px_104px_104px_124px_32px]";`,
    1,
  ],
  [
    classicFile,
    `              {["Sr#", "Item", "Price", "Qty", "Grams", "Portion", "Total", ""].map(
                (h, i) => (
                  <span
                    key={i}
                    className={\`text-[11px] font-semibold uppercase tracking-[0.09em] text-faint \${
                      i >= 2 && i <= 7 ? "text-right" : ""
                    }\`}
                  >`,
    `              {["Sr#", "Code", "Item", "Price", "Qty", "Grams", "Portion", "Total", ""].map(
                (h, i) => (
                  <span
                    key={i}
                    className={\`text-[11px] font-semibold uppercase tracking-[0.09em] text-faint \${
                      i >= 3 ? "text-right" : ""
                    }\`}
                  >`,
    1,
  ],
  // Half / Full shortcut label (owner order, Dec 12 2026): the
  // Alt+H key (Classic handler, portion case — toggles the
  // selected line) is written tiny next to the Portion header,
  // one label for the column, same 10px/60% KEY_SPAN style as
  // the function-bar keys. The header is aria-hidden, so the
  // hint is visual only — no a11y change.
  [
    classicFile,
    `                    {h}
                  </span>`,
    `                    {h}
                    {h === "Portion" ? (
                      <span className="ml-1 text-[10px] font-semibold opacity-60">Alt+H</span>
                    ) : null}
                  </span>`,
    1,
  ],
  // The Code cell in each bill row (after Sr#).
  [
    classicFile,
    `      <span className="tnum pt-0.5 text-center text-sm text-muted">
        {index + 1}
      </span>`,
    `      <span className="tnum pt-0.5 text-center text-sm text-muted">
        {index + 1}
      </span>
      <span className="tnum text-sm text-muted">{codeLabel}</span>`,
    1,
  ],
  // codeLabelOf + the grid count total (quantities as shown).
  [
    classicFile,
    `  const cartCount = cartLines.reduce((n, l) => n + l.qty, 0);`,
    `  const cartCount = cartLines.reduce((n, l) => n + l.qty, 0);
  // Desktop (owner, Nov 29 2026): the bill grid's Code column
  // shows the SAME code the Code field accepts — the item's
  // own sku, else its menu-position code (itemDisplayCode,
  // the one derivation the tiles + search share). A line with
  // no menu item (a deal) shows "—".
  const codeLabelOf = (l: DesiCartLineView): string => {
    if (!l.item) return "—";
    const idx = allItems.findIndex((it) => it.id === l.item?.id);
    if (idx === -1) return l.item.sku ? \`#\${l.item.sku}\` : "—";
    return itemDisplayCode(l.item.sku, idx);
  };
  // The count line under the grid counts quantities AS SHOWN
  // in the QTY column (a weight line shows 1 portion).
  const gridQtyTotal =
    Math.round(
      cartLines.reduce((n, l) => n + (l.byWeight ? 1 : l.qty), 0) * 1000,
    ) / 1000;`,
    1,
  ],
  // Count line under the grid: "Items: N · Qty: M".
  [
    classicFile,
    `              <span className="text-muted">
                {cartLines.length} line{cartLines.length === 1 ? "" : "s"} ·{" "}
                {cartCount} item{cartCount === 1 ? "" : "s"}
              </span>`,
    `              <span className="tnum text-muted">
                Items: {cartLines.length} · Qty: {gridQtyTotal}
              </span>`,
    1,
  ],
  // Change prominent: big + bold green when > 0, subtle at 0.
  [
    classicFile,
    `                  <span className="tnum font-semibold text-(--desi-good-text)">
                    {formatPaisa(changePaisa)}
                  </span>`,
    `                  {/* Desktop (owner, Nov 29 2026): change due is
                      big + bold green so the cashier cannot miss
                      it; an exact tender (0) stays subtle. */}
                  <span
                    className={\`tnum text-(--desi-good-text) \${
                      changePaisa > 0
                        ? "text-lg font-extrabold"
                        : "font-semibold"
                    }\`}
                  >
                    {formatPaisa(changePaisa)}
                  </span>`,
    1,
  ],
  // After a successful Pay: focus lands in the Code field.
  [
    classicFile,
    `  const paidCardActive =
    paidSummary !== null &&
    cartLines.length === 0 &&
    savedOrderNumber === null;`,
    `  const paidCardActive =
    paidSummary !== null &&
    cartLines.length === 0 &&
    savedOrderNumber === null;
  // Desktop (owner, Nov 29 2026): a successful Pay leaves an
  // empty bill — focus goes straight to the Code field so the
  // next bill starts from the keyboard with no click (the Paid
  // card retires the moment the first line lands, as before).
  // Only payment success sets paidSummary, so hold / void
  // never trigger this.
  useEffect(() => {
    if (paidCardActive) codeRef.current?.focus();
  }, [paidCardActive]);`,
    1,
  ],
  // ---- Compact grid rows (owner, Nov 29 2026: "atleast 12,15
  // tk to nzr any chahye ya atleast 10 to show ho ak screen
  // pr"): rows ~29px — no vertical padding, category/variant/
  // addons ride on the SAME line as the name (smaller, muted,
  // after it; names still never truncate), cell inputs and
  // buttons drop to h-7. Density from layout, not tiny text.
  [
    classicFile,
    `cursor-pointer items-start gap-2 px-3 py-1.5`,
    `cursor-pointer items-center gap-2 px-3 py-0 min-w-[936px]`,
    1,
  ],
  [
    classicFile,
    `      <div className="min-w-0">
        <p className="break-words text-sm font-semibold leading-snug text-ink">
          {portionDisplayName(line.name, portion)}
        </p>
        {(line.addonLines.length > 0 ||
          (line.variantName !== null && portion === null) ||
          (line.categoryName !== null && line.categoryName !== "")) && (
          <p className="mt-0.5 break-words text-xs text-muted">
            {[
              line.variantName !== null && portion === null
                ? line.variantName
                : null,
              ...line.addonLines,
              line.categoryName,
            ]
              .filter((s): s is string => s !== null && s !== "")
              .join(" · ")}
          </p>
        )}
      </div>`,
    `      <div className="min-w-0">
        <p className="break-words text-sm font-semibold leading-snug text-ink">
          {portionDisplayName(line.name, portion)}
          {(line.addonLines.length > 0 ||
            (line.variantName !== null && portion === null) ||
            (line.categoryName !== null && line.categoryName !== "")) && (
            <span className="text-xs font-normal text-muted">
              {" · "}
              {[
                line.variantName !== null && portion === null
                  ? line.variantName
                  : null,
                ...line.addonLines,
                line.categoryName,
              ]
                .filter((s): s is string => s !== null && s !== "")
                .join(" · ")}
            </span>
          )}
        </p>
      </div>`,
    1,
  ],
  [
    classicFile,
    `tnum flex h-8 w-[76px]`,
    `tnum flex h-7 w-[76px]`,
    1,
  ],
  [
    classicFile,
    `flex h-8 w-7 items-center`,
    `flex h-7 w-7 items-center`,
    1,
  ],
  [
    classicFile,
    `tnum pt-0.5 text-center`,
    `tnum text-center`,
    1,
  ],
  [
    classicFile,
    `tnum pt-0.5 text-right text-sm font-bold text-ink`,
    `tnum text-right text-sm font-bold text-ink`,
    1,
  ],
  [
    classicFile,
    `flex flex-wrap justify-end gap-1 pt-0.5`,
    `flex flex-wrap justify-end gap-1`,
    2,
  ],
  // ---- Capital G for grams (owner, Nov 29 2026: "g ka
  // capitalize kro G hona chahye gram wala") — Classic grid
  // surfaces only; lib/by-weight.ts (which also feeds slip
  // line names) is untouched, slips keep their format.
  [
    classicFile,
    `            title="Sell this line by weight instead — converts to 1000g, then set grams here"
          >
            g
          </button>`,
    `            title="Sell this line by weight instead — converts to 1000G, then set grams here"
          >
            G
          </button>`,
    1,
  ],
  [
    classicFile,
    `          >
            {formatWeightGrams(grams ?? 0)}
          </button>`,
    `          >
            {formatWeightGrams(grams ?? 0).replace(/(\\d)g$/, "$1G")}
          </button>`,
    1,
  ],
  [
    classicFile,
    `\${formatWeightGrams(grams ?? 0)}`,
    `\${formatWeightGrams(grams ?? 0).replace(/(\\d)g$/, "$1G")}`,
    1,
  ],
  [
    classicFile,
    `<span className="text-xs font-semibold text-muted">g</span>`,
    `<span className="text-xs font-semibold text-muted">G</span>`,
    1,
  ],
  [
    classicFile,
    `            >
              {formatWeightGrams(g)}
            </button>`,
    `            >
              {formatWeightGrams(g).replace(/(\\d)g$/, "$1G")}
            </button>`,
    1,
  ],
  [
    classicFile,
    `\${formatWeightGrams(g)}`,
    `\${formatWeightGrams(g).replace(/(\\d)g$/, "$1G")}`,
    1,
  ],
  [
    classicFile,
    `{formatWeightGrams(previewGrams)}`,
    `{formatWeightGrams(previewGrams).replace(/(\\d)g$/, "$1G")}`,
    1,
  ],
  [
    classicEntryLibFile,
    `return \`Maximum \${WEIGHT_MAX_GRAMS}g — type \${WEIGHT_MAX_GRAMS}g or less.\`;`,
    `return \`Maximum \${WEIGHT_MAX_GRAMS}G — type \${WEIGHT_MAX_GRAMS}G or less.\`;`,
    1,
  ],
  [
    classicEntryLibFile,
    `return \`Minimum \${WEIGHT_MIN_GRAMS}g — type \${WEIGHT_MIN_GRAMS}g or more.\`;`,
    `return \`Minimum \${WEIGHT_MIN_GRAMS}G — type \${WEIGHT_MIN_GRAMS}G or more.\`;`,
    1,
  ],
  // ---- Customer strip hugs its content (owner, Nov 29 2026:
  // "add credit person k agy wo extra space b htao or jb
  // customer name wali field name k hisb sy adjust ho bht
  // lmbi b ni"): the compact strip no longer grows into a
  // long empty stretch — it sizes to the customer (180–420px,
  // the name span is shrink-0 so a long name still gets its
  // room, never truncated), and the delivery/dine fields
  // follow immediately. Compact (Classic) classes only; the
  // full Cards card keeps its layout.
  [
    tillFile,
    `compact ? "relative min-w-[180px] flex-[0.75]" : "relative mt-3"`,
    `compact ? "relative min-w-[180px] max-w-[420px] shrink-0" : "relative mt-3"`,
    1,
  ],
  [
    tillFile,
    `compact ? "min-w-0 flex-1" : undefined`,
    `compact ? "min-w-0 shrink-0" : undefined`,
    2,
  ],
  [
    tillFile,
    `compact ? "min-w-0 flex-1 rounded-xl border border-line bg-inset px-3 py-1 text-xs`,
    `compact ? "w-56 shrink-0 rounded-xl border border-line bg-inset px-3 py-1 text-xs`,
    1,
  ],
  // ---- Numpad 4 / 6 Recent-strip selection (owner, Nov 29
  // 2026): state + chip markers + a prominent accent ring on
  // the selected chip (OPEN chips keep their own colour, the
  // ring rides on top; PAID chips also take the soft accent
  // fill). The key handler above moves/opens via these.
  [
    classicFile,
    `const [selectedLineKey, setSelectedLineKey] = useState<string | null>(null);`,
    `const [selectedLineKey, setSelectedLineKey] = useState<string | null>(null);
  // Desktop (owner, Nov 29 2026): Numpad 4 / 6 walk the Recent
  // strip chips; Enter opens the selected one like a click.
  const [recentSelIdx, setRecentSelIdx] = useState<number | null>(null);`,
    1,
  ],
  [
    classicFile,
    `stripChips.map((chip) =>`,
    `stripChips.map((chip, chipIdx) =>`,
    1,
  ],
  [
    classicFile,
    `                  aria-current="true"
                  title="On the bill now"
                  className="tnum min-h-8 shrink-0 whitespace-nowrap rounded-lg border border-(--desi-accent) bg-(--desi-accent-soft) px-2 py-1 text-xs font-bold text-(--desi-accent-text)"`,
    `                  aria-current="true"
                  data-strip-chip={chipIdx}
                  title="On the bill now"
                  className={\`tnum min-h-8 shrink-0 whitespace-nowrap rounded-lg border border-(--desi-accent) bg-(--desi-accent-soft) px-2 py-1 text-xs font-bold text-(--desi-accent-text)\${chipIdx === recentSelIdx ? " ring-2 ring-(--desi-accent)" : ""}\`}`,
    1,
  ],
  [
    classicFile,
    `                  key={chip.order.id}
                  type="button"
                  disabled={busy}`,
    `                  key={chip.order.id}
                  data-strip-chip={chipIdx}
                  type="button"
                  disabled={busy}`,
    1,
  ],
  [
    classicFile,
    `                  className={\`tnum min-h-8 shrink-0 whitespace-nowrap rounded-lg border px-2 py-1 text-xs font-semibold text-ink transition disabled:opacity-40 \${`,
    `                  className={\`tnum min-h-8 shrink-0 whitespace-nowrap rounded-lg border px-2 py-1 text-xs font-semibold text-ink transition disabled:opacity-40\${chipIdx === recentSelIdx ? " ring-2 ring-(--desi-accent)" : ""} \${`,
    1,
  ],
  [
    classicFile,
    `                key={chip.row.id}
                type="button"`,
    `                key={chip.row.id}
                data-strip-chip={chipIdx}
                type="button"`,
    1,
  ],
  [
    classicFile,
    `                className="tnum min-h-8 shrink-0 whitespace-nowrap rounded-lg border border-line bg-panel px-2 py-1 text-xs font-semibold text-ink transition hover:bg-raised"`,
    `                className={\`tnum min-h-8 shrink-0 whitespace-nowrap rounded-lg border border-line bg-panel px-2 py-1 text-xs font-semibold text-ink transition hover:bg-raised\${chipIdx === recentSelIdx ? " bg-(--desi-accent-soft) ring-2 ring-(--desi-accent)" : ""}\`}`,
    1,
  ],
  // ---- New Order / paid-card New Order return focus to Code
  // (owner, Dec 12 2026: the cursor stays on the Code field
  // by default — starting a fresh bill must land it there,
  // not on the unmounted button / document body).
  [
    classicFile,
    `                    onClick={() => {
                      setNewOrderArmed(false);
                      onClearCart();
                    }}`,
    `                    onClick={() => {
                      setNewOrderArmed(false);
                      onClearCart();
                      codeRef.current?.focus();
                    }}`,
    1,
  ],
  [
    classicFile,
    `                onNewOrder={onNewOrderAfterPaid}`,
    `                onNewOrder={() => {
                  onNewOrderAfterPaid();
                  codeRef.current?.focus();
                }}`,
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

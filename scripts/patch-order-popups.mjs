// Desktop-only order popups (owner, Nov 29 2026 — items 15–19):
// ONE popup design + behaviour for Classic and Cards — the owner
// could tell which view he opened a popup from, and ordered them
// made one and the same ("classic or card wala saved popup aik
// hona chahiye").
//
//  - Saved Orders: Classic's own "Held & Saved Bills" panel is
//    REMOVED; Classic's Saved orders / Retrieve buttons + Alt+R
//    now open DesiTill's Saved Orders dialog (the Cards one) via
//    a new onOpenSavedOrders prop — the same pattern as
//    onOpenRecentAll. The unified dialog gains: category chips
//    (Recent Orders' own type + Paid/Unpaid), Up/Down selection
//    (the selection F6/F12 act on; F6 pay kept from Classic's
//    panel), a "Save current bill" button (Classic's, kept),
//    scroll-into-view, and a wider card (max-w-4xl — the
//    owner first asked for much wider, then corrected it:
//    "popup ki width apny bht zyada kr di h"; button fonts
//    stay compact for the small cashier screen).
//  - Recent Orders (View all — already ONE dialog for both
//    views): Up/Down move the focused row, Enter opens it, and
//    the card goes max-w-4xl (same width as Saved — unified).
//  - Refund (item 19): PAID cards in the Recent Orders popup get
//    a Refund button wired to TillApp's EXISTING shared VoidModal
//    (mandatory reason + own PIN + audit + CANCEL slip — the
//    machinery already existed; only the card button was missing).
//  - Table picker: Classic's inline copy is REMOVED; Classic's
//    Table button + Alt+T open DesiTill's TablePickerDialog via
//    onOpenTablePicker (the two were identical copies).
//  - Waiter Orders (item 37, owner Nov 29 2026): the Waiter
//    Orders popup matches the unified popups — same width
//    (max-w-4xl), same chrome, Up/Down selection + Enter,
//    compact buttons (its rows already are the shared
//    detailed card; Alt+W and all actions unchanged).
//  - Cards gains the popup shortcuts Classic already had:
//    Alt+R Saved Orders, Alt+V View all, Alt+W Waiter Orders,
//    Alt+T table picker (Classic keeps its own handler).
//
// Arrow-vs-search rule (same as the Classic grid): text fields
// keep their native arrows; arrows move the selection only when
// focus is on a card/button.
//
// Desktop builds only — the live web POS is never patched.
// Slips/print code is untouched.
//
// Usage: node scripts/patch-order-popups.mjs <pos-repo-dir>
// Exit 0 = patched or already present. Exit 1 = an anchor drifted.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const posRepo = process.argv[2] || "pos-repo";
const classicFile = join(posRepo, "apps", "app", "app", "till", "ClassicTillView.tsx");
const desiFile = join(posRepo, "apps", "app", "app", "till", "DesiTill.tsx");
const waiterFile = join(posRepo, "apps", "app", "app", "till", "WaiterOrdersModal.tsx");

const read = (f) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");

// [file, find, replace, expectedCount]
const EDITS = [
  // ---- DesiTill: destructure onSplitPay (unified popup's F6/Pay
  // keeps Classic's split-modal entry when opened from Classic).
  [
    desiFile,
    `    onPayNow,
    payDisabled,`,
    `    onPayNow,
    onSplitPay,
    payDisabled,`,
    1,
  ],
  // ---- DesiTill: refs for the unified Saved Orders popup.
  [
    desiFile,
    `  const savedOrdersOpenRef = useRef(savedOrdersOpen);
  savedOrdersOpenRef.current = savedOrdersOpen;`,
    `  const savedOrdersOpenRef = useRef(savedOrdersOpen);
  savedOrdersOpenRef.current = savedOrdersOpen;
  // Desktop (owner, Nov 29 2026): the unified Saved Orders popup
  // (one popup for Classic + Cards) — panel ref for scroll-into-
  // view, the visible (searched + filtered) list for the Up/Down
  // selection keys, and the pay routes for F6 (the same routes
  // the Pay button runs; Classic keeps its split-modal entry).
  const savedOrdersPanelRef = useRef<HTMLDivElement | null>(null);
  const searchedSavedOrdersRef = useRef<
    { view: SavedOrderView; index: number }[]
  >([]);
  const paySavedOrderRef = useRef(onPaySavedOrder);
  paySavedOrderRef.current = onPaySavedOrder;
  const payNowRef = useRef(onPayNow);
  payNowRef.current = onPayNow;
  const splitPayRef = useRef(onSplitPay);
  splitPayRef.current = onSplitPay;
  const isClassicRef = useRef(false);`,
    1,
  ],
  // ---- DesiTill: F12 listener gains Up/Down selection + F6 pay.
  [
    desiFile,
    `  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "F12" || e.repeat) return;
      if (!savedOrdersOpenRef.current) return;
      const list = savedOrdersRef.current;
      if (list.length === 0) return;
      const idx = Math.min(savedPrintIdxRef.current, list.length - 1);
      e.preventDefault();
      printSavedBillDirectRef.current(list[idx].order);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);`,
    `  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!savedOrdersOpenRef.current) return;
      // Desktop (owner, Nov 29 2026): Up/Down move the selected
      // card in the unified Saved Orders popup (the same
      // selection F6/F12 act on). Text fields keep their native
      // arrows — the Classic grid's rule.
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        if (document.documentElement.style.overflow === "hidden") return;
        const t = e.target as HTMLElement | null;
        if (
          t &&
          (t.tagName === "INPUT" ||
            t.tagName === "TEXTAREA" ||
            t.tagName === "SELECT" ||
            t.isContentEditable)
        ) {
          return;
        }
        const visible = searchedSavedOrdersRef.current;
        if (visible.length === 0) return;
        e.preventDefault();
        const pos = visible.findIndex(
          (x) => x.index === savedPrintIdxRef.current,
        );
        const next =
          pos === -1
            ? e.key === "ArrowDown"
              ? 0
              : visible.length - 1
            : Math.min(
                visible.length - 1,
                Math.max(0, pos + (e.key === "ArrowDown" ? 1 : -1)),
              );
        setSavedPrintIdx(visible[next].index);
        return;
      }
      if (e.key === "F6" && !e.repeat) {
        // F6 pays the selected card (Classic's held-panel key,
        // kept in the unified popup): the on-panel bill through
        // the panel's own pay flow (Classic keeps its split
        // modal), any other through the list pay flow — exactly
        // the Pay button's routes. The till's own F-key listener
        // skips while this dialog is open (overlay report), so
        // there is no double-fire.
        const list = savedOrdersRef.current;
        if (list.length === 0) return;
        const idx = Math.min(savedPrintIdxRef.current, list.length - 1);
        const view = list[idx];
        if (view.offlinePaid) return;
        e.preventDefault();
        setSavedOrdersOpen(false);
        if (view.onPanel) {
          if (isClassicRef.current) splitPayRef.current?.();
          else payNowRef.current();
        } else {
          paySavedOrderRef.current(view.order);
        }
        return;
      }
      if (e.key !== "F12" || e.repeat) return;
      const list = savedOrdersRef.current;
      if (list.length === 0) return;
      const idx = Math.min(savedPrintIdxRef.current, list.length - 1);
      e.preventDefault();
      printSavedBillDirectRef.current(list[idx].order);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // Desktop (owner, Nov 29 2026): keep the selected Saved Orders
  // card in view while the Up/Down keys move it.
  useEffect(() => {
    if (!savedOrdersOpen) return;
    savedOrdersPanelRef.current
      ?.querySelector(\`[data-saved-row="\${savedPrintIdx}"]\`)
      ?.scrollIntoView({ block: "nearest" });
  }, [savedPrintIdx, savedOrdersOpen]);`,
    1,
  ],
  // ---- DesiTill: category-filter state for the unified popup.
  [
    desiFile,
    `  const [savedSearch, setSavedSearch] = useState("");`,
    `  const [savedSearch, setSavedSearch] = useState("");
  // Desktop (owner, Nov 29 2026): the unified Saved Orders popup
  // carries the same category chips as Recent Orders (type +
  // Paid/Unpaid) — dialog-local, composing with the search.
  const [savedTab, setSavedTab] = useState<RecentTab>("all");
  const [savedStatus, setSavedStatus] = useState<RecentStatusFilter>("all");`,
    1,
  ],
  // ---- DesiTill: searchedSavedOrders composes type + status.
  [
    desiFile,
    `  const searchedSavedOrders = useMemo(
    () =>
      filterListRows(
        savedOrders.map((view, index) => ({ view, index })),
        savedSearch,
        ({ view }) => [
          view.order.order_number,
          view.order.public_order_id,
          view.placeLabel,
          view.customerLabel,
          view.order.waiter_name,
          view.statusLabel,
        ],
      ),
    [savedOrders, savedSearch],
  );`,
    `  const searchedSavedOrders = useMemo(
    () =>
      filterListRows(
        savedOrders
          .map((view, index) => ({ view, index }))
          // Desktop (owner, Nov 29 2026): the category chips —
          // type via the Recent Orders mapping, Paid = the
          // offline-paid rows (the only paid state a saved bill
          // can carry), Unpaid = the rest. The ORIGINAL index
          // rides along, so F6/F12 never renumber.
          .filter(
            ({ view }) =>
              (savedTab === "all" ||
                tabForOrderType(view.order.type) === savedTab) &&
              (savedStatus === "all" ||
                (savedStatus === "paid"
                  ? view.offlinePaid
                  : !view.offlinePaid)),
          ),
        savedSearch,
        ({ view }) => [
          view.order.order_number,
          view.order.public_order_id,
          view.placeLabel,
          view.customerLabel,
          view.order.waiter_name,
          view.statusLabel,
        ],
      ),
    [savedOrders, savedSearch, savedTab, savedStatus],
  );
  searchedSavedOrdersRef.current = searchedSavedOrders;`,
    1,
  ],
  // ---- DesiTill: Recent Orders drawer keys gain Up/Down + Enter.
  [
    desiFile,
    `  const onRecentDrawerKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "F6" && e.key !== "F4" && e.key !== "F9") return;`,
    `  const onRecentDrawerKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    // Desktop (owner, Nov 29 2026): Up/Down move the focused row
    // (the same selection F6/F4/F9 act on); Enter opens the
    // focused row, like tapping it. Text fields keep their
    // native arrows — the Classic grid's rule.
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const t = e.target as HTMLElement | null;
      if (
        t &&
        (t.tagName === "INPUT" ||
          t.tagName === "TEXTAREA" ||
          t.tagName === "SELECT" ||
          t.isContentEditable)
      ) {
        return;
      }
      const panel = recentAllPanelRef.current;
      if (!panel) return;
      const rowEls = Array.from(
        panel.querySelectorAll<HTMLElement>("[data-recent-row]"),
      );
      if (rowEls.length === 0) return;
      e.preventDefault();
      e.stopPropagation();
      const cur = rowEls.findIndex(
        (el) => el.dataset.recentRow === focusedRecentRowIdRef.current,
      );
      const next =
        cur === -1
          ? e.key === "ArrowDown"
            ? 0
            : rowEls.length - 1
          : Math.min(
              rowEls.length - 1,
              Math.max(0, cur + (e.key === "ArrowDown" ? 1 : -1)),
            );
      const el = rowEls[next];
      el.focus();
      el.scrollIntoView({ block: "nearest" });
      return;
    }
    if (e.key === "Enter") {
      const t = e.target as HTMLElement | null;
      if (t && t.dataset && t.dataset.recentRow) {
        const rows = searchedTabbedRecentAllRows ?? [];
        const row = rows.find((r) => r.id === t.dataset.recentRow);
        if (row) {
          e.preventDefault();
          setRecentAllOpen(false);
          void openRecentDetail(row);
        }
      }
      return;
    }
    if (e.key !== "F6" && e.key !== "F4" && e.key !== "F9") return;`,
    1,
  ],
  // ---- DesiTill: isClassicRef + Cards popup shortcuts (Alt+R/V/W/T/H).
  [
    desiFile,
    `  const isClassic = viewMode === "classic" && isDesktop;`,
    `  const isClassic = viewMode === "classic" && isDesktop;
  isClassicRef.current = isClassic;
  // Desktop (owner, Nov 29 2026): Cards gets the popup shortcuts
  // Classic already has — Alt+R Saved Orders, Alt+V View all,
  // Alt+W Waiter Orders, Alt+T table picker, Alt+H Half / Full
  // on the last line. Classic keeps its own handler (this one
  // stands down there); open dialogs keep their keys.
  useEffect(() => {
    if (isClassic) return;
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.repeat) return;
      const k = e.key.toLowerCase();
      if (k !== "r" && k !== "v" && k !== "w" && k !== "t" && k !== "h") return;
      if (document.documentElement.style.overflow === "hidden") return;
      // Alt+letter never types into a field (the browser inserts no
      // character for an Alt combo), so these fire from fields too —
      // owner, Dec 12 2026: Alt+V (View all) did nothing with the
      // cursor in a field. Open dialogs still keep their keys (the
      // check below); the scroll-lock guard above still applies.
      if (
        savedOrdersOpen ||
        recentAllOpen ||
        tablePickerOpen ||
        waiterOrdersOpen ||
        recentDetail != null
      ) {
        return;
      }
      e.preventDefault();
      if (k === "r") setSavedOrdersOpen(true);
      else if (k === "v") void openRecentAll();
      else if (k === "w") onOpenWaiterOrders();
      else if (k === "h") {
        // Half / Full on the last line (owner order, Dec 12 2026):
        // Cards has no selected line — the line the cashier is
        // working on is the last one added. Same guards as
        // Classic's portion case: a real item, not by weight, and
        // a current portion (portionOfSnapshot is null for
        // per-piece items, so they never toggle).
        const last = cartLines[cartLines.length - 1];
        const cur =
          last && last.item && !last.byWeight
            ? portionOfSnapshot(last.variantName, last.item.variants, last.item.name)
            : null;
        if (last && cur) onSetPortion(last.key, cur === "Half" ? "Full" : "Half");
      }
      else setTablePickerOpen(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // openRecentAll is a hoisted function declaration; the dialog
    // states above re-register this listener on open/close.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    isClassic,
    savedOrdersOpen,
    recentAllOpen,
    tablePickerOpen,
    waiterOrdersOpen,
    recentDetail,
    onOpenWaiterOrders,
  ]);`,
    1,
  ],
  // ---- DesiTill: Half / Full shortcut label (owner order, Dec 12
  // 2026): the Alt+H key (Cards handler above — toggles the last
  // line) is written tiny next to the portion toggle, but ONLY on
  // the last line, the line Alt+H acts on. One label, same 10px /
  // 60% style as the Classic keys; no-underline so the dotted
  // underline of the toggle does not run under the hint. Lines
  // with no portion (per-piece, deals) show no toggle and no hint.
  [
    desiFile,
    `                        ({portion}) ·{" "}
                      </button>`,
    `                        ({portion}) ·{" "}
                        {l.key === cartLines[cartLines.length - 1]?.key ? (
                          <span className="ml-1 text-[10px] font-semibold no-underline opacity-60">
                            Alt+H
                          </span>
                        ) : null}
                      </button>`,
    1,
  ],
  // ---- DesiTill: Classic opens the unified dialogs.
  [
    desiFile,
    `            onOpenRecentAll={() => void openRecentAll()}`,
    `            onOpenRecentAll={() => void openRecentAll()}
            // Desktop (owner, Nov 29 2026): ONE Saved Orders popup
            // and ONE table picker for Classic + Cards — Classic's
            // buttons open these DesiTill-root dialogs.
            onOpenSavedOrders={() => setSavedOrdersOpen(true)}
            onOpenTablePicker={() => setTablePickerOpen(true)}`,
    1,
  ],
  // ---- DesiTill: Saved Orders dialog — wider + panel ref + marker.
  [
    desiFile,
    `          <div className="flex max-h-[88vh] w-full max-w-lg flex-col rounded-2xl bg-panel p-5 shadow-2xl">`,
    `          <div
            ref={savedOrdersPanelRef}
            className="desktop-popup-arrows flex max-h-[88vh] w-full max-w-4xl flex-col rounded-2xl bg-panel p-5 shadow-2xl"
          >`,
    1,
  ],
  // ---- DesiTill: Saved Orders header hint (arrows + F6).
  [
    desiFile,
    `                  Unpaid bills saved on this branch — pay one, print it, change it, or delete it.
                  Click a row to select it — <span className="font-semibold">F12</span> prints the
                  selected bill directly.`,
    `                  Unpaid bills saved on this branch — pay one, print it, change it, or delete it.
                  Click a row or use <span className="font-semibold">↑ ↓</span> to select —{" "}
                  <span className="font-semibold">F6</span> pays,{" "}
                  <span className="font-semibold">F12</span> prints the selected bill directly.`,
    1,
  ],
  // ---- DesiTill: Save current bill + category chips in the dialog.
  [
    desiFile,
    `              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="search"
                  className="h-11 w-full rounded-xl border border-line bg-panel px-3.5 text-base text-ink shadow-sm outline-none transition placeholder:text-faint focus:border-(--desi-accent) focus:ring-2 focus:ring-(--desi-accent-ring)"
                  value={savedSearch}`,
    `              {/* Desktop (owner, Nov 29 2026): the unified popup —
                  one Saved Orders dialog for Classic + Cards. Save
                  current bill parks the bill on the panel
                  (Classic's held-panel button, kept) — a compact
                  button at the end of the chips row, never a
                  full-width bar (owner: "save current bill ka
                  kitna bra button agya h"); the category chips
                  are Recent Orders' own. */}
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <RecentTypeTabs active={savedTab} onChange={setSavedTab} />
                <RecentStatusChips
                  active={savedStatus}
                  onChange={setSavedStatus}
                />
                {cartLines.length > 0 && (
                  <button
                    type="button"
                    className="ml-auto rounded-lg bg-(--desi-accent) px-3 py-1.5 text-xs font-bold text-(--desi-on-accent) transition hover:bg-(--desi-accent-hover) disabled:opacity-50"
                    disabled={busy}
                    onClick={() => {
                      setSavedOrdersOpen(false);
                      onSaveOrder();
                    }}
                  >
                    Save current bill
                  </button>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="search"
                  className="h-11 w-full rounded-xl border border-line bg-panel px-3.5 text-base text-ink shadow-sm outline-none transition placeholder:text-faint focus:border-(--desi-accent) focus:ring-2 focus:ring-(--desi-accent-ring)"
                  value={savedSearch}`,
    1,
  ],
  // ---- DesiTill: empty state knows about the filter.
  [
    desiFile,
    `                  {savedSearch.trim()
                    ? \`No saved bills match “\${savedSearch.trim()}” — clear the search to see everything.\`
                    : "No saved orders right now. Ring a bill and press Save Order to park it here."}`,
    `                  {savedSearch.trim()
                    ? \`No saved bills match “\${savedSearch.trim()}” — clear the search to see everything.\`
                    : savedOrders.length > 0
                      ? "No saved bills match the filter — pick All to see everything."
                      : "No saved orders right now. Ring a bill and press Save Order to park it here."}`,
    1,
  ],
  // ---- DesiTill: saved card carries its row index for scrolling.
  [
    desiFile,
    `                <div
                  key={v.order.id}
                  onClick={() => setSavedPrintIdx(i)}`,
    `                <div
                  key={v.order.id}
                  data-saved-row={i}
                  onClick={() => setSavedPrintIdx(i)}`,
    1,
  ],
  // ---- DesiTill: Recent Orders dialog — wider + marker.
  [
    desiFile,
    `            className="flex max-h-[88vh] w-full max-w-2xl flex-col rounded-2xl bg-panel p-5 shadow-2xl"`,
    `            className="desktop-popup-arrows flex max-h-[88vh] w-full max-w-4xl flex-col rounded-2xl bg-panel p-5 shadow-2xl"`,
    1,
  ],
  // ---- DesiTill: Refund on PAID popup cards (item 19).
  [
    desiFile,
    `                          onDelete={
                            order
                              ? () => {
                                  setRecentAllOpen(false);
                                  onDeleteSavedOrder(order);
                                }
                              : undefined
                          }
                        />`,
    `                          onDelete={
                            order
                              ? () => {
                                  setRecentAllOpen(false);
                                  onDeleteSavedOrder(order);
                                }
                              : undefined
                          }
                          onRefund={
                            order && order.status === "paid"
                              ? (r) => {
                                  setRecentAllOpen(false);
                                  onRefundRecentOrder(r.id);
                                }
                              : undefined
                          }
                        />`,
    1,
  ],
  // ---- WaiterOrdersModal: RecentOrderRow gains onRefund.
  [
    waiterFile,
    `  onDelete,
  onRowFocus,`,
    `  onDelete,
  onRefund,
  onRowFocus,`,
    1,
  ],
  [
    waiterFile,
    `  onDelete?: (row: RecentRow) => void;
  /** The drawer tracks the focused row for its F6 / F4 / F9`,
    `  onDelete?: (row: RecentRow) => void;
  /** Desktop (owner, Nov 29 2026): a PAID row's Refund button —
   *  TillApp's shared VoidModal (mandatory reason, own PIN,
   *  audit, CANCEL slip). Passed only where the surface offers
   *  it (the Recent Orders popup). */
  onRefund?: (row: RecentRow) => void;
  /** The drawer tracks the focused row for its F6 / F4 / F9`,
    1,
  ],
  [
    waiterFile,
    `        {paid && (onPrint || onPrintKot) && (
          <div className="mt-2 grid grid-cols-2 gap-2">`,
    `        {paid && (onPrint || onPrintKot || onRefund) && (
          <div
            className={\`mt-2 grid gap-2 \${onRefund ? "grid-cols-3" : "grid-cols-2"}\`}
          >`,
    1,
  ],
  [
    waiterFile,
    `                KOT <span className="text-[11px] font-semibold opacity-80">F9</span>
              </button>
            )}
          </div>
        )}`,
    `                KOT <span className="text-[11px] font-semibold opacity-80">F9</span>
              </button>
            )}
            {onRefund && (
              <button
                onClick={() => onRefund(row)}
                disabled={busyId !== null}
                aria-label={\`Refund order #\${row.orderNumber}\`}
                className="rounded-lg border border-(--desi-bad-ring) px-1.5 py-1 text-xs font-semibold text-(--desi-bad-text) transition hover:bg-(--desi-bad-bg) disabled:opacity-50 max-lg:min-h-9"
              >
                Refund
              </button>
            )}
          </div>
        )}`,
    1,
  ],
  // ---- WaiterOrdersModal: ONE popup design (item 37, owner
  // Nov 29 2026): the Waiter Orders popup matches the unified
  // Saved / Recent popups — same width (max-w-4xl), same
  // chrome, Up/Down selection + Enter, compact buttons (the
  // rows already are the shared detailed card).
  // Nov 30 re-pin (275d6c6d): the file then also carried
  // BillRequestedModal, built on the same shell with the same
  // focused-row keys — the ONE design covered it too (count 2).
  // Dec 1 re-pin (759675e7): Bill Req is not in this tree, so
  // both edits below apply once (count 1). If Bill Req ships
  // and the pin moves onto it, restore count 2 here.
  [
    waiterFile,
    `      <div className="flex max-h-[88vh] w-full max-w-2xl flex-col rounded-2xl bg-panel p-5 shadow-2xl">`,
    `      <div className="desktop-popup-arrows flex max-h-[88vh] w-full max-w-4xl flex-col rounded-2xl bg-panel p-5 shadow-2xl">`,
    1,
  ],
  [
    waiterFile,
    `  const onModalKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "F6" && e.key !== "F4" && e.key !== "F9") return;`,
    `  const onModalKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    // Desktop (owner, Nov 29 2026): Up/Down move the focused
    // row (the same selection F6/F4/F9 act on); Enter opens
    // the focused row, like tapping it — the unified popup
    // keys (Saved / Recent Orders). Text fields keep their
    // native arrows — the Classic grid's rule.
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const t = e.target as HTMLElement | null;
      if (
        t &&
        (t.tagName === "INPUT" ||
          t.tagName === "TEXTAREA" ||
          t.tagName === "SELECT" ||
          t.isContentEditable)
      ) {
        return;
      }
      const panel = listRef.current;
      if (!panel) return;
      const rowEls = Array.from(
        panel.querySelectorAll<HTMLElement>("[data-recent-row]"),
      );
      if (rowEls.length === 0) return;
      e.preventDefault();
      e.stopPropagation();
      const cur = rowEls.findIndex(
        (el) => el.dataset.recentRow === focusedRowIdRef.current,
      );
      const next =
        cur === -1
          ? e.key === "ArrowDown"
            ? 0
            : rowEls.length - 1
          : Math.min(
              rowEls.length - 1,
              Math.max(0, cur + (e.key === "ArrowDown" ? 1 : -1)),
            );
      const el = rowEls[next];
      el.focus();
      el.scrollIntoView({ block: "nearest" });
      return;
    }
    if (e.key === "Enter") {
      const t = e.target as HTMLElement | null;
      if (t && t.dataset && t.dataset.recentRow) {
        const row = rows.find((r) => r.id === t.dataset.recentRow);
        if (row) {
          e.preventDefault();
          onOpen(row);
        }
      }
      return;
    }
    if (e.key !== "F6" && e.key !== "F4" && e.key !== "F9") return;`,
    1,
  ],
  [
    waiterFile,
    `            <p className="mt-0.5 text-sm text-muted">
              Today · this branch — the waiters&apos; orders, unpaid first.
            </p>`,
    `            <p className="mt-0.5 text-sm text-muted">
              Today · this branch — the waiters&apos; orders, unpaid first.
              Click a row or use <span className="font-semibold">↑ ↓</span> to select —{" "}
              <span className="font-semibold">F6</span> pays,{" "}
              <span className="font-semibold">F4</span> prints the bill,{" "}
              <span className="font-semibold">F9</span> prints the kitchen copy.
            </p>`,
    1,
  ],
  // ---- ClassicTillView: new props (unified dialogs).
  [
    classicFile,
    `  onOpenRecentAll?: () => void;`,
    `  onOpenRecentAll?: () => void;
  /** Desktop (owner, Nov 29 2026): ONE Saved Orders popup and ONE
   *  table picker for Classic + Cards — Classic's buttons open
   *  DesiTill's root dialogs (the same ones Cards uses). */
  onOpenSavedOrders?: () => void;
  onOpenTablePicker?: () => void;`,
    1,
  ],
  [
    classicFile,
    `    onOpenRecentAll,`,
    `    onOpenRecentAll,
    onOpenSavedOrders,
    onOpenTablePicker,`,
    1,
  ],
  // ---- ClassicTillView: reroute the triggers.
  [
    classicFile,
    `          case "table":
            togglePanel("table");
            break;`,
    `          case "table":
            onOpenTablePicker?.();
            break;`,
    1,
  ],
  [
    classicFile,
    `          case "retrieve":
            togglePanel("held");
            break;`,
    `          case "retrieve":
            onOpenSavedOrders?.();
            break;`,
    1,
  ],
  [
    classicFile,
    `          onClick={() => togglePanel("held")}
          aria-pressed={openPanel === "held"}
          className="min-h-8 shrink-0 whitespace-nowrap rounded-lg border border-line px-2.5 py-1 text-xs font-semibold text-ink transition hover:bg-raised"`,
    `          onClick={() => onOpenSavedOrders?.()}
          className="min-h-8 shrink-0 whitespace-nowrap rounded-lg border border-line px-2.5 py-1 text-xs font-semibold text-ink transition hover:bg-raised"`,
    1,
  ],
  [
    classicFile,
    `            onClick={() => togglePanel("held")}
            aria-pressed={openPanel === "held"}
            title="Held and saved bills — resume, pay, print or delete (Alt+R)"`,
    `            onClick={() => onOpenSavedOrders?.()}
            title="Saved orders — resume, pay, print or delete (Alt+R)"`,
    1,
  ],
  [
    classicFile,
    `            onClick={() => togglePanel("table")}
            aria-pressed={openPanel === "table"}
            title="Choose a table for this dine-in order (Alt+T)"`,
    `            onClick={() => onOpenTablePicker?.()}
            title="Choose a table for this dine-in order (Alt+T)"`,
    1,
  ],
  // ---- ClassicTillView: drop the held panel's selection state.
  [
    classicFile,
    `  // Round 56 (owner, Nov 17 2026): the Held & Saved Bills panel
  // tracks a selected saved order (click a card to select;
  // defaults to the first/newest, like DesiTill's Saved Orders
  // dialog) — F6 pays it, F12 prints its bill directly.
  const [savedPrintIdx, setSavedPrintIdx] = useState(0);
  useEffect(() => {
    if (openPanel === "held") setSavedPrintIdx(0);
  }, [openPanel]);`,
    `  // Desktop (owner, Nov 29 2026): Classic's own Held & Saved
  // Bills panel is gone — Classic opens DesiTill's unified Saved
  // Orders popup (onOpenSavedOrders), one popup for both views.`,
    1,
  ],
  // ---- ClassicTillView: drop the table search state + reset.
  [
    classicFile,
    `  // Round 21: the table-picker search always opens fresh.
  useEffect(() => {
    if (openPanel !== "table") setTableQuery("");
  }, [openPanel]);
`,
    ``,
    1,
  ],
  [
    classicFile,
    `  const [tableQuery, setTableQuery] = useState("");
  const filteredTables = useMemo(() => {
    const q = tableQuery.trim().toLowerCase();
    const active = tables.filter((t) => t.is_active);
    if (q === "") return active;
    return active.filter((t) => t.name.toLowerCase().includes(q));
  }, [tableQuery, tables]);
`,
    ``,
    1,
  ],
];

// [file, startMarker, endMarker] — remove [start, end), keep end.
const REMOVALS = [
  // Classic: the saved-order F6/F12 key machinery (the unified
  // popup in DesiTill owns those keys now).
  [
    classicFile,
    `  // Round 56 (owner, Nov 17 2026, image-417): the saved-order`,
    `  // Arrow-key selection, WINDOW-level`,
  ],
  // Classic: the held panel's search filter + selection index.
  [
    classicFile,
    `  const [savedFilter, setSavedFilter] = useState("");`,
    `  // Current / Recent Orders strip (owner, Nov 14 2026 ~20:28):`,
  ],
  // Classic: the inline table-picker dialog (DesiTill's
  // TablePickerDialog serves both views now).
  [
    classicFile,
    `        {/* Round 21 (owner, Nov 15 2026): the Table picker is a`,
    `        {/* A strip order never floats: its detail is the docked`,
  ],
  // Classic: the held popup's backdrop + its Round 55 comment.
  [
    classicFile,
    `            {/* Round 55 (owner, Nov 17 2026, his screenshot image-416):`,
    `            <div
              className={
                openPanel === "held"`,
  ],
  // Classic: the Held & Saved Bills panel body.
  [
    classicFile,
    `            {openPanel === "held" && (
              <div>
                {cartLines.length > 0 && (`,
    `            {openPanel === "return" && (`,
  ],
];

let waiter;
try {
  waiter = read(waiterFile);
} catch (e) {
  console.error(`PATCH FAILED: cannot read ${waiterFile}: ${e.message}`);
  process.exit(1);
}

if (waiter.includes("desktop-popup-arrows")) {
  console.log("Order popups patch already present — skipped.");
  process.exit(0);
}

// Validate every anchor BEFORE writing anything.
const byFile = new Map();
const load = (file) => {
  if (!byFile.has(file)) byFile.set(file, read(file));
  return byFile.get(file);
};
for (const [file, find, , expected] of EDITS) {
  const src = load(file);
  const count = src.split(find).length - 1;
  if (count !== expected) {
    console.error(
      `PATCH FAILED: anchor found ${count}x (expected ${expected}x) in ${file}: ${find.slice(0, 90)}...`,
    );
    process.exit(1);
  }
}
for (const [file, start, end] of REMOVALS) {
  const src = load(file);
  const s = src.indexOf(start);
  const e = src.indexOf(end);
  if (s === -1 || e === -1 || e <= s) {
    console.error(
      `PATCH FAILED: removal markers not found in order in ${file}: ${start.slice(0, 60)}... -> ${end.slice(0, 60)}...`,
    );
    process.exit(1);
  }
  if (src.indexOf(start, s + 1) !== -1 || src.indexOf(end, e + 1) !== -1) {
    console.error(
      `PATCH FAILED: removal marker not unique in ${file}: ${start.slice(0, 60)}...`,
    );
    process.exit(1);
  }
}
for (const [file, find, replace] of EDITS) {
  byFile.set(file, byFile.get(file).split(find).join(replace));
}
for (const [file, start, end] of REMOVALS) {
  const src = byFile.get(file);
  const s = src.indexOf(start);
  const e = src.indexOf(end);
  byFile.set(file, src.slice(0, s) + src.slice(e));
}
for (const [file, src] of byFile) writeFileSync(file, src);

console.log(
  "Order popups patch applied (unified Saved Orders + table picker, arrows, chips, wide popups, refund button, Cards Alt shortcuts, Waiter Orders popup unified).",
);

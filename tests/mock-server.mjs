// Mock staging server — implements the POS sync contract with the SAME
// verdict semantics as the real routes, so the engine can be tested
// without staging credentials. NOT a substitute for the real staging test.
//   POST /api/auth/login        -> sets asantech_session=mock-session
//   POST /api/till/sync         -> per-op created / duplicate / error
//   POST /api/till/session-ops  -> same envelope, session-op kinds
//   GET  /api/menu/items        -> cloud master items (incl. a price change)
//   GET  /api/inventory/stock   -> cloud stock snapshot
import http from "node:http";

export function startMockServer(opts = {}) {
  const seenSaleRefs = new Set(opts.preseededSaleRefs || []);
  const seenSessionRefs = new Set(opts.preseededSessionRefs || []);
  let orderNumber = opts.startOrderNumber ?? 100;
  const createdOrders = []; // { clientRef, orderNumber }
  const createdSessionOps = [];
  // Cloud master data: item-1 price CHANGED on the cloud (50000 -> 55000),
  // item-2 unchanged, item-3 brand new on the cloud.
  const cloudItems = opts.cloudItems || [
    { id: "item-1", category_id: "cat-1", name: "Chicken Karahi", price_paisa: 55000, is_available: true, sort_order: 1, variants: [{ id: "var-1", name: "Half", price_paisa: 55000, price_delta_paisa: 0, sort_order: 0 }] },
    { id: "item-2", category_id: "cat-1", name: "Daal Fry", price_paisa: 30000, is_available: true, sort_order: 2, variants: [] },
    { id: "item-3", category_id: "cat-2", name: "Fresh Roti", price_paisa: 5000, is_available: true, sort_order: 3, variants: [] },
  ];
  const cloudStock = opts.cloudStock || [
    { ingredient_id: "ing-1", quantity: 42, stock_value_paisa: 126000, low_stock: false },
    { ingredient_id: "ing-2", quantity: 2, stock_value_paisa: 8000, low_stock: true },
  ];

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://mock");
    const send = (status, obj) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(obj));
    };
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      let json = null;
      try { json = body ? JSON.parse(body) : null; } catch { return send(400, { error: "Invalid JSON body" }); }
      const authed = (req.headers.cookie || "").includes("asantech_session=mock-session");

      if (req.method === "POST" && url.pathname === "/api/auth/login") {
        res.writeHead(200, { "content-type": "application/json", "set-cookie": "asantech_session=mock-session; Path=/; HttpOnly" });
        return res.end(JSON.stringify({ ok: true }));
      }
      if (!authed) return send(401, { error: "Unauthorized" });

      if (req.method === "POST" && (url.pathname === "/api/till/sync" || url.pathname === "/api/till/session-ops")) {
        const isSales = url.pathname === "/api/till/sync";
        const seen = isSales ? seenSaleRefs : seenSessionRefs;
        if (!json || !Array.isArray(json.ops) || json.ops.length === 0 || json.ops.length > 50) {
          return send(400, { error: "ops must be a non-empty array (max 50)" });
        }
        const results = [];
        for (const op of json.ops) {
          const clientRef = op?.clientRef ?? "unknown";
          if (typeof op?.clientRef !== "string") {
            results.push({ clientRef, status: "error", code: "REJECTED", error: "missing clientRef", retryable: false });
            continue;
          }
          if (op.hardReject) {
            results.push({ clientRef, status: "error", code: "TOTALS_INCONSISTENT", error: "sold totals do not recompute", retryable: false });
            continue;
          }
          if (op.softReject) {
            results.push({ clientRef, status: "error", code: "SESSION_CLOSED", error: "till session closed on server", retryable: true });
            continue;
          }
          if (seen.has(clientRef)) {
            results.push({ clientRef, status: "duplicate", orderId: `order-${clientRef.slice(0, 8)}`, orderNumber: 99, ...(op.kind === "session_open" ? { sessionId: `sess-${clientRef.slice(0, 8)}` } : {}) });
            continue;
          }
          seen.add(clientRef);
          if (isSales) {
            const n = ++orderNumber;
            createdOrders.push({ clientRef, orderNumber: n });
            results.push({ clientRef, status: "created", orderId: `order-${clientRef.slice(0, 8)}`, orderNumber: n, priceVariancePaisa: 0 });
          } else {
            createdSessionOps.push({ clientRef, kind: op.kind });
            // Real route: session_open verdicts carry the server session id.
            results.push({ clientRef, status: "created", ...(op.kind === "session_open" ? { sessionId: `sess-${clientRef.slice(0, 8)}` } : {}) });
          }
        }
        return send(200, { results });
      }
      if (req.method === "GET" && url.pathname === "/api/me") {
        return send(200, {
          tenant: { id: "tenant-1", name: "Mock KKR", slug: "kkr" },
          user: { id: "user-1", full_name: "Mock Cashier", email: "cashier@mock.test", role_name: "cashier" },
          pinSet: true,
          features: {},
          subscription: null,
        });
      }
      if (req.method === "GET" && url.pathname === "/api/branches") {
        return send(200, {
          branches: [
            { id: "branch-1", name: "Main Branch", code: "MAIN", is_active: true },
          ],
        });
      }
      if (req.method === "GET" && url.pathname === "/api/menu/items") {
        return send(200, { items: cloudItems });
      }
      if (req.method === "GET" && url.pathname === "/api/inventory/stock") {
        if (!url.searchParams.get("branchId")) return send(400, { error: "branchId is required" });
        return send(200, { stock: cloudStock, by_section: [], total_value_paisa: 134000, low_stock_count: 1 });
      }
      return send(404, { error: "not found (mock)" });
    });
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((r) => server.close(r)),
        state: { seenSaleRefs, seenSessionRefs, createdOrders, createdSessionOps, cloudItems, cloudStock },
      });
    });
  });
}

// Cloud client — talks to the staging/main POS API with node:fetch only.
// Auth: httpOnly session cookie `asantech_session` (jose HS256, 12h).
// The cookie is obtained either from env KKR_SYNC_COOKIE, or by logging in
// once via POST /api/auth/login with KKR_SYNC_EMAIL/KKR_SYNC_PASSWORD and
// capturing the Set-Cookie header. The cookie value is held in memory only.
//
// EVERY request carries a bounded timeout (owner, Nov 29 2026:
// "sync atkna ni chahye" — sync must never hang). A dead or slow
// target must fail fast with a clear error, never park the engine
// (and with it the shell's run lock) for minutes. Defaults: 20 s
// per request, 60 s for the push legs (a 50-op batch is real work
// on the server). Override with KKR_SYNC_TIMEOUT_MS (per-request)
// and KKR_SYNC_PUSH_TIMEOUT_MS (push legs).
const REQUEST_TIMEOUT_MS = Number(process.env.KKR_SYNC_TIMEOUT_MS || 20_000);
const PUSH_TIMEOUT_MS = Number(process.env.KKR_SYNC_PUSH_TIMEOUT_MS || 60_000);

async function fetchBounded(url, opts, timeoutMs, label) {
  try {
    return await fetch(url, { ...opts, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    if (e?.name === "TimeoutError" || e?.name === "AbortError") {
      throw new Error(
        `request timed out after ${Math.round(timeoutMs / 1000)}s — server not responding (${label})`,
      );
    }
    throw e;
  }
}

export async function login(baseUrl, email, password) {
  const res = await fetchBounded(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
    redirect: "manual",
  }, REQUEST_TIMEOUT_MS, "POST /api/auth/login");
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`login failed: HTTP ${res.status} ${body.slice(0, 200)}`);
  }
  const setCookie = res.headers.get("set-cookie") || "";
  const m = setCookie.match(/asantech_session=[^;]+/);
  if (!m) throw new Error("login succeeded but no asantech_session cookie was set");
  return m[0];
}

export function makeClient(baseUrl, cookie) {
  const headers = { "content-type": "application/json", cookie };
  async function req(method, p, body, timeoutMs = REQUEST_TIMEOUT_MS) {
    const res = await fetchBounded(`${baseUrl}${p}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "manual",
    }, timeoutMs, `${method} ${p}`);
    const text = await res.text().catch(() => "");
    let json = null;
    try { json = JSON.parse(text); } catch { /* non-JSON error page */ }
    if (res.status === 401) throw Object.assign(new Error("unauthorized (401) — session cookie expired or wrong user"), { status: 401 });
    if (res.status === 403) throw Object.assign(new Error(`forbidden (403) — ${json?.error || text.slice(0, 120)}`), { status: 403 });
    if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status} ${p}: ${(json?.error || text).slice(0, 200)}`), { status: res.status });
    return json;
  }
  return {
    // POST /api/till/sync — body { ops } max 50; returns { results: [{clientRef, status, ...}] }
    // Push legs get the longer bound: a 50-op batch is real work
    // on the server, but it is still BOUNDED (never a hang).
    pushSales: (ops) => req("POST", "/api/till/sync", { ops }, PUSH_TIMEOUT_MS),
    // POST /api/till/session-ops — same envelope, session-op kinds
    pushSessionOps: (ops) => req("POST", "/api/till/session-ops", { ops }, PUSH_TIMEOUT_MS),
    // GET /api/me — { tenant, user: { id, full_name, email, role_name, ... }, ... }
    // The bridge needs user.id: session_open ops must name the SYNC
    // user as opener (the server refuses sales on another cashier's
    // session — NOT_YOUR_SESSION).
    getMe: () => req("GET", "/api/me"),
    // GET /api/branches — { branches: [{ id, name, code, is_active, ... }] }
    // The bridge maps local branch ids to TARGET branch ids by name;
    // the pull leg needs the target branch id for stock.
    getBranches: () => req("GET", "/api/branches"),
    // GET /api/menu/items — { items: [{ id, category_id, name, price_paisa, is_available, variants: [{id,name,price_paisa,price_delta_paisa}], ... }] }
    getMenuItems: () => req("GET", "/api/menu/items"),
    // GET /api/inventory/stock?branchId=… — { stock: [{ingredient_id, ..., stock_value_paisa, low_stock}], by_section, total_value_paisa }
    getStock: (branchId) => req("GET", `/api/inventory/stock?branchId=${encodeURIComponent(branchId)}`),
  };
}

// Apply one batch's per-op verdicts to the queued ops.
// Returns { resolved: QueuedOp[] (leave the outbox), kept: QueuedOp[] (stay queued), failed: QueuedOp[] (marked failed), notes: string[] }
// Rules (POS lib/outbox.ts): an op leaves the queue ONLY on created/duplicate.
// ALREADY_PAID error = confirmed duplicate money (order already paid on the
// server): resolve it, but keep a cash-handling note for the cashier.
//
// Desktop-engine overrides (owner, Nov 30 2026: data must reach
// the target whether or not a session is open there):
//   - STALE_SESSION / SESSION_CLOSED on a SALE: the server marks
//     these retryable:false for the web till (whose cashier is
//     present to act), but here they only mean "the target's
//     session state is not ready for this sale YET" — the
//     engine's own open/close sequencing (or the next run)
//     heals them. Hard-failing would strand the sale forever.
//     Kept queued, with the note visible.
//   - SESSION_ALREADY_CLOSED on a session_close: the target
//     session is already closed — the close's whole purpose —
//     so the op is resolved, never re-offered forever.
export function applyVerdicts(queuedOps, results) {
  const byRef = new Map((results || []).map((r) => [r.clientRef, r]));
  const resolved = [];
  const kept = [];
  const failed = [];
  const notes = [];
  for (const q of queuedOps) {
    const r = byRef.get(q.op.clientRef);
    if (!r) {
      // Silence is never success — keep, bump attempts, retry next sync.
      q.attempts = (q.attempts || 0) + 1;
      q.lastError = "no verdict from server (transport cut?) — kept for retry";
      kept.push(q);
      continue;
    }
    if (r.status === "created" || r.status === "duplicate") {
      resolved.push(q);
    } else if (r.status === "error" && r.code === "ALREADY_PAID") {
      resolved.push(q);
      notes.push(`ALREADY PAID — order #${r.orderNumber ?? "?"} Rs ${((r.amountPaisa ?? 0) / 100).toFixed(2)} already on server; cash taken at till needs handling (see verdict).`);
    } else if (
      r.status === "error" &&
      r.code === "SESSION_ALREADY_CLOSED" &&
      q.op.kind === "session_close"
    ) {
      resolved.push(q);
      notes.push(`session close ${q.op.clientRef} resolved: target session already closed`);
    } else if (
      r.status === "error" &&
      (r.code === "STALE_SESSION" || r.code === "SESSION_CLOSED") &&
      (q.op.kind === "offline_sale" || String(q.op.kind).startsWith("saved_order"))
    ) {
      q.attempts = (q.attempts || 0) + 1;
      q.lastError = `${r.code}: ${r.error || "Sync rejected"} (waiting for the target session state — retries automatically)`;
      kept.push(q);
      notes.push(`sale ${q.op.clientRef} kept: ${r.code} — will land once the target session state settles`);
    } else if (r.status === "error") {
      q.attempts = (q.attempts || 0) + 1;
      q.lastError = `${r.code || "REJECTED"}: ${r.error || "Sync rejected"}`;
      if (r.retryable === false) {
        q.failed = true; // hard rejection: visible, out of auto-drains
        failed.push(q);
      } else {
        kept.push(q);
      }
    } else {
      q.attempts = (q.attempts || 0) + 1;
      q.lastError = `unknown verdict status ${r.status}`;
      kept.push(q);
    }
  }
  return { resolved, kept, failed, notes };
}

// KKR Desktop local proof — drives the POS standalone server on localhost
// (port 3100, local Postgres) through the real API flow:
//   login -> PIN -> open till session -> create order -> pay -> receipt
// Plus a negative check (bad login -> 401).
// No browser. No staging/live contact. Run: node tests/local-proof.mjs
// Results print as PASS/FAIL lines and are also written to tests/local-proof.md
// by the wrapper (tests/run-local-proof.sh).

const BASE = "http://127.0.0.1:3100";
const BRANCH_ID = "22222222-2222-2222-2222-222222222222";
const KARAHI_ID = "66666666-6666-6666-6666-666666666666"; // Rs 500
const NAAN_ID = "77777777-7777-7777-7777-777777777777"; // Rs 50
const CASH_ID = "99999999-9999-9999-9999-999999999999";
const CUSTOMER_ID = "cccccccc-cccc-cccc-cccc-cccccccccccc"; // Test Walk-in

let cookie = "";
let failures = 0;

function check(name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " — " + detail : ""}`);
  if (!ok) failures++;
}

async function call(method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    redirect: "manual",
    headers: {
      "Content-Type": "application/json",
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const setCookie = res.headers.get("set-cookie");
  if (setCookie) cookie = setCookie.split(";")[0];
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* non-JSON (e.g. the login HTML page) */
  }
  return { status: res.status, json, text };
}

// 1. Login page serves (static proof the server is up).
{
  const r = await call("GET", "/login");
  check("login page 200", r.status === 200, `status=${r.status}`);
}

// 2. Bad login is refused (negative check).
{
  const r = await call("POST", "/api/auth/login", {
    email: "owner@local.test",
    password: "wrong-password",
  });
  check("bad login -> 401", r.status === 401, `status=${r.status}`);
}

// 3. Good login.
{
  const r = await call("POST", "/api/auth/login", {
    email: "owner@local.test",
    password: "LocalOwner123!",
  });
  check(
    "login ok",
    r.status === 200 && r.json?.ok === true,
    `status=${r.status} body=${JSON.stringify(r.json)}`,
  );
  check("session cookie set", cookie.startsWith("asantech_session="));
}

// 4. PIN step (till unlock).
{
  const r = await call("POST", "/api/auth/pin", { pin: "1234" });
  check("PIN ok", r.status === 200, `status=${r.status} body=${JSON.stringify(r.json)}`);
}

// 5. Open a till session (Rs 500 float). A re-run reuses the still-open
//    session from the previous run (409 SESSION_ALREADY_OPEN + session id)
//    — that is the app's own behaviour, not a failure.
let sessionId = "";
{
  const r = await call("POST", "/api/till/sessions", {
    branchId: BRANCH_ID,
    openingFloat: 500,
  });
  sessionId = r.json?.session?.id ?? "";
  const ok =
    (r.status === 201 || r.status === 409) && sessionId.length > 0;
  check(
    "till session open-or-reuse",
    ok,
    `status=${r.status} session=${sessionId}`,
  );
}

// 6. Create an order: 2x Karahi (Rs 500) + 4x Naan (Rs 50) = Rs 1,200 base.
//    GST 18% applies (inclusive/exclusive per billing config); the grand
//    total is read back from the response, never assumed.
let orderId = "";
let grandTotal = 0;
{
  const r = await call("POST", "/api/till/orders", {
    branchId: BRANCH_ID,
    tillSessionId: sessionId,
    type: "takeaway",
    lines: [
      { itemId: KARAHI_ID, qty: 2 },
      { itemId: NAAN_ID, qty: 4 },
    ],
  });
  orderId = r.json?.order?.id ?? "";
  grandTotal = r.json?.order?.grand_total_paisa ?? 0;
  check(
    "order create 201",
    r.status === 201 && orderId.length > 0 && grandTotal > 0,
    `status=${r.status} order=${orderId} grand_total_paisa=${grandTotal} body=${JSON.stringify(r.json)?.slice(0, 300)}`,
  );
}

// 7. Pay it in full, cash (customer attached at pay time — the app
//    requires a customer before payment, schema 050).
{
  const r = await call("POST", `/api/till/orders/${orderId}/pay`, {
    customerId: CUSTOMER_ID,
    payments: [{ paymentMethodId: CASH_ID, amountPaisa: grandTotal }],
  });
  check(
    "pay 200",
    r.status === 200,
    `status=${r.status} body=${JSON.stringify(r.json)?.slice(0, 300)}`,
  );
}

// 8. Receipt (the bill-print path) returns the PAID slip data.
{
  const r = await call("GET", `/api/till/orders/${orderId}/receipt`);
  const receipt = r.json?.receipt ?? r.json;
  check(
    "receipt 200 + paid + total",
    r.status === 200 &&
      receipt?.grand_total_paisa === grandTotal &&
      /paid/i.test(JSON.stringify(receipt)),
    `status=${r.status} grand_total_paisa=${receipt?.grand_total_paisa} body=${JSON.stringify(receipt)?.slice(0, 200)}`,
  );
}

// 9. Paying the same order again must fail (no double-pay).
{
  const r = await call("POST", `/api/till/orders/${orderId}/pay`, {
    payments: [{ paymentMethodId: CASH_ID, amountPaisa: grandTotal }],
  });
  check("double-pay refused", r.status === 400, `status=${r.status}`);
}

console.log(`\norder=${orderId} session=${sessionId} grand_total_paisa=${grandTotal}`);
console.log(failures === 0 ? "LOCAL PROOF: ALL PASS" : `LOCAL PROOF: ${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

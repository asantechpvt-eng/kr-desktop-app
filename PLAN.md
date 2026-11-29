# KKR Desktop App — PLAN

**Goal:** KKR Desi Restaurant POS as a totally offline Windows desktop app (setup.exe, desktop icon, no browser for daily use). Everything local on the till PC hard disk; browser/API only to fetch the day's synced record so the AsanAI agent can answer and the owner can check records.

**Status:** 2026-11-25 ~05:37 PKT — MY TODAY + SESSION-CLOSE CHECK DONE, 122/122 PASS (local only).
Leg A DONE + NSIS-validated. Leg B DONE — 10/10 local proof PASS.
Leg C DONE — sync engine built, mock tests 18/18 PASS (coordinator
re-ran them: 18/18, exit 0). **Phase 3 integration DONE — Postgres
upsert path executed for real (22/22 PASS), real pg_dump + restore
proven, Tauri sync-state file contract implemented + verified.**
Real staging sync test BLOCKED on staging credentials (parent to
supply). Live untouched (hard rule).
**My Today + session-close (Nov 25 ~05:37, local):** My Today and
session-close figures verified against direct Postgres queries to the
paisa — dine-in (card) + takeaway (cash) + void, re-fetch after each
step with no reload, close with blind = expected, variance Rs 0 —
**122/122 PASS** (details `tests/my-today-session-close.md`).

## Hard rules
- NEVER touch live pos.kkrrestaurant.com — no live code, DB, deploy, or Caddy. Build/test locally + staging (kkr.asanaipos.com) only.
- Free/open-source only. No paid service.
- Staging-first, browser drive, then owner decides next step. No live ship from this project.

## Source
- POS repo: `asantechpvt-eng/asantech-pos` (private), local clone `~/workspace/asantech-pos`, HEAD `c4c292f3` (Nov 20, 2026: "Offline Owner/ENT + all orders offline + waiter dual-path hub-first").
- Worktree `~/workspace/asantech-pos-kkr-classic` also exists. This project does NOT modify the repo; it wraps/embeds the POS.
- POS stack: Next.js 16 / React 19 / TS, Postgres + RLS, Socket.IO, Docker. Already offline-first in browser (offline queue, AsanHub LAN hub, AsanPrint).

## Toolchain probe results (Nov 25, VM-verified)
- Rust 1.100.0 installed user-local (rustup, `~/.cargo`/`~/.rustup`); targets `x86_64-pc-windows-gnu` + `x86_64-pc-windows-msvc` added.
- mingw-w64 + NSIS (`makensis` 3.09) installed via apt. Smoke test PROVEN: dependency-free Rust crate → `hello-win.exe` (PE32+) + `makensis` → `hello-win-setup.exe` (Nullsoft installer). MinGW/NSIS work on this VM.
- Tauri CLI 2.12.6 obtainable prebuilt via npm in 8s (`@tauri-apps/cli`). `cargo install tauri-cli` FAILS (not the CLI — network).
- **BLOCKER: `static.crates.io` throughput ~3.3 KB/s.** A real Tauri app's crates (tauri, tao, wry, windows-*) are tens of MB → 4–12 hours of downloads before compiling starts. `cargo install` stalls on "transfer too slow". GitHub releases are fast (1.33 MB/s), npm registry is fine.
- Tauri officially supports ONLY the MSVC target; MSI installers can only be made on Windows. NSIS cross-compile from Linux is possible "with caveats" via cargo-xwin (prebuilt binary already downloaded to /tmp, v0.24.1) + lld/llvm/clang (apt-available, NOT installed).
- **Realistic .exe routes, ranked:** (1) Windows build machine / owner's Windows PC (supported path); (2) GitHub Actions `windows-latest` runner (standard Tauri CI, free minutes exist even for private repos — needs a repo for this project, owner decision); (3) this VM only if crates.io throughput is fixed or a vendored registry is brought in.
- **REVISED plan:** author the Tauri scaffold here (code + config, compilable elsewhere); build/test on Linux what CAN be built here — Node sidecar + local Postgres + sync engine + NSIS script. Do NOT burn hours on crates.io downloads. Electron (npm-based deps, likely buildable here) is an ALTERNATIVE to put to the owner — not decided unilaterally.

## Architecture probe results (Nov 25, read-only, repo-verified)
- DB layer is raw `pg` only — `packages/db/src/index.ts` (Pool + `withTenant` RLS context). **No ORM, no abstraction.** ~530 files touch `client.query` (2,169 occurrences), 420 `route.ts` files, 136 migrations (11,698 lines SQL), RLS + `SECURITY DEFINER` functions.
- Auth is portable as-is: httpOnly JWT cookie (`asantech_session`, jose HS256, 12h), bcrypt PIN, role gates in `lib/api.ts`. Only credential lookups are DB-dependent.
- Offline queue is `localStorage`-based (`lib/outbox.ts`, key `asantech.outbox.v1`), drains via `POST /api/till/sync` (max 50 ops, per-op verdict created/duplicate/error), idempotency on `orders.client_ref` unique per tenant (`lib/offline.ts`, 2,429 lines). Works unchanged in a Tauri webview.
- AsanHub is NOT in the POS repo — Go program in `~/workspace/asanprint/` (hub `:8081` LAN, print `:8080` loopback). Reusable as-is as a sidecar.
- Static export is IMPOSSIBLE (`output: "standalone"`, 420 API routes, cookie sessions). The UI needs the Node server: `.next/standalone/apps/app/server.js` on localhost.
- **SQLite port = MAJOR REWORK (weeks, not days):** Postgres-specific surface everywhere (`RETURNING` 235, `ON CONFLICT` 97, `::casts` ~700, `jsonb`, `ILIKE`, `FOR UPDATE`, RLS, triggers, functions). Single-tenancy is the only simplifier (drop RLS, fixed tenant). Hardest: `packages/db` + migrations, `lib/till.ts` (3,240 lines), `lib/offline.ts`, `lib/inventory.ts` (1,954 lines), the 420 routes as a long tail.
- **REVISED RECOMMENDATION (cheaper, honest): bundle Postgres as a Tauri sidecar** (embedded postgres binaries / local install) — near-zero code change, same SQL/RLS/migrations verbatim. Alternative: remote Postgres + local SQLite only for outbox/cache. Full SQLite port is a later, expensive option — NOT Phase 1.
- **REVISED Phase 1:** Tauri shell + Node sidecar (Next standalone server on localhost) + bundled local Postgres + AsanHub/AsanPrint sidecars. SQLite only if the outbox needs it (it doesn't — localStorage works).

## Architecture (to confirm after investigation)
- Shell: **Tauri v2** (free, first choice). Rust backend + webview frontend.
- Local DB: **bundled Postgres sidecar** (REVISED — see probe results; SQLite port is major rework, not Phase 1). SQLite only for outbox/cache if needed.
- Installer: Tauri bundler (NSIS) + Inno Setup/NSIS → `setup.exe`, desktop icon, Start menu entry.
- Auto-update: Tauri updater wiring (signed updates; key handling owner-side).
- Sync engine: pushes the day's records to the **staging API only** when net is available, or on one Sync click. Visible "last synced: <time>" stamp in the app.
- Printer: AsanPrint approach (local print service). Barcode scanner = keyboard input (works as-is).
- Backup: local auto-backup (SQLite file copy) + cloud copy on sync.

## Conflict rules (draft — to finalise after architecture probe)
- **Till wins for sales made offline:** a sale punched offline on the till is the truth; the cloud must never overwrite or duplicate it (clientRef idempotency, already in the web app's sync path — verify).
- **Cloud wins for master price/stock changes:** price lists, item master, stock adjustments made by owner/manager on the cloud are the truth; the till pulls them down on sync and never overwrites them with stale local master data.
- Justification: sales are facts that happened at the counter (money taken, food served) — they cannot be re-decided by the server. Master data is owned by the owner/manager — the till is a consumer of it, not its author. Split-brain on master data is resolved one way only (cloud → till).
- Open question for owner: if the same item's price is changed on the cloud AND a sale was punched offline at the old price — sale keeps the old price (till wins), future sales use the new price. Confirm, don't assume.

## Phases
1. **Investigate** (DONE Nov 25): POS architecture probe + toolchain probe. Findings in PLAN.md. Two decisions now sit with parent/owner: (a) bundled-Postgres sidecar vs SQLite port; (b) .exe build route — owner's Windows PC vs GitHub Actions vs Electron alternative.
   - DECIDED by owner Nov 25 (final, do not re-ask): Postgres sidecar (bundled Postgres, near-zero code change). SQLite port REJECTED (weeks of rewrite). .exe route: Tauri scaffold here + packaging on owner's Windows PC / GitHub Actions / Electron — reported when the scaffold is ready, do not wait on it now.
2. **Scaffold** (DONE Nov 25 ~08:10 PKT): Tauri project authored (`src-tauri/`: main.rs 435 lines, Cargo.toml, tauri.conf.json, build.rs, icons, `src/index.html` splash) + NSIS installer script (`installer/kkr-desktop-setup.nsi`) + docs (`docs/tauri-scaffold.md`, `docs/build-windows.md`). No crates.io downloads. NSIS script VALIDATED end-to-end with makensis 3.09 (dummy package → `kkr-desktop-pos-setup-0.1.0.exe`, 145,587 bytes; dummy cleaned). NOTE: daemon restarts killed the Leg A worker twice; the coordinator finished the remainder directly. Runtime restarts also wiped apt-installed NSIS/mingw — reinstalled nsis 3.09 via apt for the validation.
3. **Local Postgres + sidecar test** (DONE Nov 25 ~08:45 PKT): PostgreSQL 16.15 installed on the dev VM (cluster 16/main, DB `kkr_desktop_local`); all 136 migrations applied (`max(version)=148`, resume-safe + nohup runner — foreground runs were killed by runtime restarts twice); local seed (owner user, 2 items, Cash/Card, GST 18%); standalone server on localhost:3100 as `pos_app` (RLS probe tenants=1). **Local proof 10/10 PASS** (login, PIN, till session, order, pay, receipt, double-pay refused; DB: 3 orders, 2 paid, payments 283200 paisa exact). Full record: `tests/local-proof.md`. Scripts: `tests/run-migrations.sh`, `tests/seed-local.sh` (+`.sql`), `tests/run-local-server.sh`, `tests/local-proof.mjs`.
4. **Sync engine** (DONE Nov 25 ~08:55 PKT — mock-tested): engine built in
   `sync/` (push outbox ops → staging `/api/till/sync` max 50 ops with
   created/duplicate/error verdicts; pull master price/stock down;
   conflict rules per PLAN.md; `sync/state.json` last-synced stamp +
   `sync/status.mjs`; pg_dump backup before push + keep-last-7).
   **Mock tests 18/18 PASS** (`tests/run-sync-mock-test.mjs`, mock server
   `tests/mock-server.mjs`; coordinator re-ran: 18/18, exit 0). Record:
   `tests/sync-mock-test.md`. Real staging test NOT run — BLOCKED on
   staging test credentials (parent to supply; checklist:
   `sync/STAGING-TEST.md`). KNOWN GAPS for Phase 3: (a) mock used the
   JSON-mirror local store; the engine's Postgres upsert path
   (`applyToPostgresSql()`) is asserted by construction only — must be
   executed against the real local Postgres; (b) backup in the mock run
   was the JSON-snapshot fallback — the real `pg_dump` path is
   code-reviewed only (pg_dump now exists on this box).
   **CLOSED Nov 25 ~04:16 PKT (Phase 3 integration, 22/22):** (a) pull
   now executes `applyToPostgresSql()` for real via `psql`
   (`applyPostgresPull()` in `sync/lib/localStore.mjs`, `app.tenant_id`
   SET first; runs BEFORE the JSON mirror is written so a failure
   leaves both stores untouched) — cloud price change landed in local
   Postgres rows (Karahi 50000 → 55000, variant too, new item inserted,
   2 stock rows) and the pushed sale's local row kept its sold price;
   (b) real `pg_dump` path executed (779–780 KB `.dump`, `pg_restore
   -l` 1789 lines, restore into scratch DB verified, menu_items count
   matches); (c) engine now ALSO writes the Tauri-side sync-state file
   (`%APPDATA%\KKR Desktop POS\sync-state.json`, `last_synced` key;
   Linux mirror `tests/tauri-sync-state.json`; written on every run,
   `last_synced` advances only on success) — contract in
   `docs/sync-state.md`. Test: `tests/run-sync-pg-test.mjs` 22/22;
   regressions re-run same morning: local-proof 10/10, mock 18/18.
   Record: `tests/sync-pg-test.md`. Two bugs found + fixed in the run:
   config default path resolved to `sync/tests/` (fixed to project
   `tests/`), and a test edit had dropped the `pg_restore -l`
   assignment (restored).
5. **Installer + auto-update**: setup.exe (built on Windows route), desktop icon, updater wiring (keys + feed still owner-side — see docs/tauri-scaffold.md).
   **Phase 3 integration (DONE Nov 25 ~04:16 PKT):** (a) Postgres upsert
   path executed for real — 22/22; (b) real pg_dump + restore proven;
   (c) Tauri sync-state file contract done + verified. See Phase 4 note
   above and `tests/sync-pg-test.md`. Remaining Phase 3 items: (d)
   first real Tauri compile on Windows / GitHub Actions; (e)
   bundled-Postgres-on-Windows sidecar is uncompiled (same code path
   as main.rs, but never run on Windows).
6. **Test**: offline sale end-to-end, bill print path, sync to staging, staging-API readability of synced data (as the AsanAI agent would read it). Every result recorded; no pass claimed without a run.

## Blockers / open questions
- Windows .exe on a Linux VM: **BLOCKED by crates.io throughput (~3.3 KB/s)** — real Tauri crates would take 4–12h to download. Routes: owner's Windows PC (best), GitHub Actions windows-latest (needs a repo — owner decision), or fix throughput. Electron (npm deps) is a possible alternative — owner/parent decision, not mine.
- Rust toolchain: INSTALLED (1.100.0, user-local) + Windows targets; hello-world .exe + installer PROVEN in Phase 1. NOTE: apt-installed mingw + NSIS were wiped by a runtime refresh; nsis 3.09 reinstalled Nov 25 for the installer validation.
- **Dev VM runtime restarts are killing workers mid-run** (Nov 25: Leg A worker died twice, Leg B worker died twice, foreground migration/seed runs interrupted twice). Mitigation that WORKED: detached nohup + resume-safe scripts (migrations skip applied versions; seed is idempotent). The coordinator finished Legs A+B directly after the second kill. Leg C completed normally.
- Staging test credentials: needed for the real sync test (Leg C). Parent to supply — do NOT pull from memory/vault. Checklist ready: `sync/STAGING-TEST.md` (needs staging cashier email+password + staging branch UUID).
- **Phase 3 integration items — CLOSED Nov 25 ~04:16 PKT:** (a) Postgres
  upsert path executed for real (22/22); (b) real `pg_dump` + restore
  proven; (c) Tauri sync-state file contract done + verified. REMAINING:
  (d) first real Tauri compile on Windows / GitHub Actions; (e)
  bundled-Postgres-on-Windows sidecar is uncompiled (same code path as
  main.rs, but never run on Windows).
- Exact local-DB approach (static export vs sidecar Node server vs API shim) depends on the architecture probe.

## Layout
- `PLAN.md` — this file (kept current).
- `src-tauri/` — Tauri shell (Rust + config). DONE (see docs/tauri-scaffold.md).
- `src/` — desktop UI shell / embedded POS entry (loading splash only).
- `installer/` — NSIS installer script (`kkr-desktop-setup.nsi`, validated).
- `docs/` — decisions, build instructions, test logs.
- `sync/` — sync engine (records → staging API, conflict rules, last-synced).
- `local/` — LOCAL-ONLY proof env + secrets (mode 600/700 — never commit, never share).
- `tests/` — test scripts + results (`run-migrations.sh`, `seed-local.sh/.sql`, `run-local-server.sh`, `local-proof.mjs`, `local-proof.md`, `migrations.log`).
- `sqlite/` — EMPTY, leftover from the pre-decision layout. SQLite port was REJECTED (owner decision Nov 25); this dir stays empty unless the decision is revisited.

## Staging sync test — REAL, PASSED Nov 25 ~10:26 PKT
- Browser drive on kkr.asanaipos.com (staging only, live untouched): signed in as cashier@kkrrestaurant.com (manual entry, saved login NOT used — it holds the owner account now), PIN 2222.
- Stale Nov 24 session Shift #1 closed first (figures DB-verified: 10 orders, 6 paid, 4 voided, Rs 3,121.20; blind count Rs 3,121.20, variance Rs 0); fresh session opened 25 Nov 10:25 AM, Rs 500 float.
- Test order #1 (ID 1010): Single roti ×1, Rs 20, Takeaway, Cash paid in full, status Paid. Appeared at once in Recent orders + Orders History (25 Nov: 1 order, Total Rs 20, Paid). "Refresh and sync" → "Already synced." — order synced/registered with NO sync error.
- Only notice: receipt could not print in the cloud browser ("Paid ✓ — receipt could not be printed; reprint it any time from Recent orders") — expected, no printer in the cloud browser; NOT a sync/order/payment failure.
- What this proves: the staging /api/till/sync contract accepts real payloads from a real cashier session. The sync ENGINE itself has still not pushed to staging (needs a session cookie / credentials path) — mock 18/18 + Postgres 22/22 + this real-staging contract proof together cover the path.

## My Today + session-close, PART 2 — 644/644 PASS Nov 25 ~11:10 PKT
- Local-only drive (tests/my-today-session-close-part2.mjs, report tests/my-today-session-close-part2.md): covered every path part 1 left open — partial refund (Rs 63.72 nets cash bucket, order stays paid), full refund of a credit order (Rs 590.00, add-back branch, gross_paid_during 303,584), till expense Rs 200 + receipt Rs 300 via session-ops (recorded → confirmed at close), wasooli Rs 150 linked to the session, delivery + rider settle (per-session rider fee Rs 50 kept; settlement itself is DAY-scoped: 4 deliveries / Rs 20,000 fees / COD Rs 2,996.00 across runs 1–4), and all five non-cash/card buckets (credit 590.00, owner 59.00, entertainment 59.00, staff 59.00, wallet/other 118.00) with no double counting. Close variance Rs 0, session closed, instant re-fetch at every step.
- Tie algebra (lib/till.ts): buckets + partialAlloc + addBack == gross_paid_during (238,212 + 6,372 + 59,000 = 303,584). A bare buckets == gross check is WRONG once a partial refund exists — run 1's finding.
- Findings on the way (runs 1–3, all fixed, re-proven run 4): (1) credit pay needs a NORMALIZED mobile — real app rule 400 (base seed sets phone but not phone_normalized; part-2 seed fixes it); (2) order-insensitive map compares needed (ties at Rs 5,900); (3) settlement day-scoped vs session-scoped fees (app correct). Observed, not defects: delivery fee is GST-exempt (delivery grand 74,900 not 76,700); staff-self snapshot carries canonical name "Staff Self Order — Salary Deduction"; close gate correctly refused 409 while an order was open.
- Still NOT covered: browser UI rendering; discounts / held orders / pool sales / Staff Advance tender; multi-cashier sessions (wasooli link verified single-recorder only).

## Packaging — GitHub Actions workflow READY (Nov 25 ~11:00 PKT)
- `.github/workflows/build-windows.yml` written + YAML-validated (10 steps): checkout → Rust/Node 20 → Tauri CLI → clone private POS repo → `next build` standalone server → `cargo tauri build` → stage sidecars (Node 20 exe, Postgres 16 binaries, standalone server) → makensis → upload `kkr-desktop-pos-setup-0.1.0.exe`.
- Still owner-side before first run: (1) a GitHub repo for this project, (2) repo secret POS_REPO_TOKEN (fine-grained PAT, read-only on private asantechpvt-eng/asantech-pos). File header documents both.
- Honest caveat in the file: first runner build may need 1–2 small fixes (exact Postgres zip URL, env for `next build`) — draft, not a proven build. AsanPrint NOT bundled (ships separately).
- Sidecar URLs verified Nov 25 ~11:00 PKT (HEAD 200 both): nodejs.org/dist/v20.19.0/node-v20.19.0-win-x64.zip and get.enterprisedb.com/postgresql/postgresql-16.4-1-windows-x64-binaries.zip — both resolve; remaining first-run unknowns are only the runner env for `next build` and the Tauri/NSIS steps.
- Crates.io mirror test Nov 25 ~11:05 PKT (do NOT retry blindly): static.crates.io still ~0.5 KB/s (11 KB in 22s); rsproxy.cn and Tsinghua mirror download URLs both 404 (wrong path or not exposed) and equally slow to answer (~26s). No fast crate route exists from this VM — Windows build stays on the PC / GitHub Actions route.

## Packaging — owner chose GitHub Actions (Nov 25 ~16:21 PKT, via WhatsApp)
- Local git repo initialized + initial commit cc6d90b (54 files; local/ + .env ignored, secret scan clean — only env-var names + the dev-only fallback literal in main.rs).
- Deploy key generated: ~/.ssh/github_kkr_desktop, fingerprint SHA256:c10iwbr7uYb6OHE+Yubf502oVKxA+NziFTvfMYFyiSc (+ wrapper ~/.ssh/gh_ssh_kkr_desktop.sh).
- Owner-side (established pattern, he creates it himself — no repo-creation access here): create empty private repo asantechpvt-eng/kkr-desktop-app, add the deploy key (write), add Actions secret POS_REPO_TOKEN (fine-grained PAT, read-only Contents on asantechpvt-eng/asantech-pos). Then: push + trigger workflow.

## Push DONE (Nov 25 ~21:30 PKT)
- Owner created the repo as asantechpvt-eng/kr-desktop-app (single k) and added the deploy key (Read/write, SHA256:c101wbr7uYb60HE+Yubf502oVKxA+NziFTvFMYFy1Sc — screenshot-verified). First Add-key attempt 500'd (key NOT added, ls-remote permission denied); retry succeeded.
- Pushed: remote HEAD == local HEAD == cc6d90b21ff562e41efdbb2dac2b07019fefe578 (ls-remote verified).
- Still owner-side: Actions secret POS_REPO_TOKEN (fine-grained PAT, read-only Contents on asantechpvt-eng/asantech-pos). Then trigger: push tag v0.1.0 (auto) or Actions → Run workflow.

## Build triggered (Nov 25 ~21:40 PKT)
- Owner added the Actions secret POS_REPO_TOKEN (fine-grained PAT "kkr app", Contents Read-only on asantechpvt-eng/asantech-pos; expiry: advised 1 year — his chosen value unconfirmed).
- Tag v0.1.0 pushed (cc6d90b) → workflow runs on windows-latest. No API token here, so run status is owner-watched (Actions tab); artifact = kkr-desktop-pos-setup-0.1.0.exe.

## Build run #1 FAILED (Nov 25 ~22:21 PKT, owner screenshot)
- Actions page: "Build Windows installer #1", commit cc6d90b, tag v0.1.0, 41 min ago, ran 18m 3s, red X = FAILED. Failed step/error not yet seen — owner asked to open the run and screenshot the red step's log.
- Self-report step (3978015, on main) was NOT in this run's workflow (tag predates it) — next run will self-report to the build-status branch.

## Build run #1 errors + fix (Nov 25 ~22:22 PKT, owner screenshots)
- Run #1 (cc6d90b, 17m 59s): checkout/Rust/Node/Tauri CLI (12m 44s)/POS clone (PAT OK, 5s)/POS standalone build (1m 4s) all PASSED. Failed at "Build Tauri shell" — 3 Rust compile errors in src/main.rs: E0618 (line 139 data_dir fn shadowed by local binding), E0599 (line 377 app.shell() — ShellExt trait not imported), E0308 (line 418 window.navigate(String) expected Url). + unused `Path` import warning.
- Fixed all 4 in dc64987, pushed to main, moved tag v0.1.0 to dc64987 → run #2 triggered WITH the self-report step (result lands on the build-status branch; agent can check via git fetch).

## Build #2 result (Nov 25, 2026 ~23:15 PKT check)
- build-status: failure
- ref: refs/tags/v0.1.0
- run: https://github.com/asantechpvt-eng/kr-desktop-app/actions/runs/45664121724
- at: 2026-11-25 17:52:39 +00:00
- Checked via `git fetch origin build-status` + `git show origin/build-status:build-status.txt` (first fetch at 22:48 PKT: branch missing; second fetch ~23:15 PKT: branch present). Failed step needs owner's Actions screenshot to fix. Live (pos.kkrrestaurant.com) not touched; no build re-triggered.

## Pre-check before run #4 (Nov 26 ~02:05 PKT, owner order via WhatsApp)
Owner: "dehan sy achii trha check kro fail ni honi chahye build kbe b" — full local pre-check before re-triggering. Run #3 was already triggered (~02:00) before this message arrived; pre-check done anyway, findings feed run #4 if run #3 fails.
- Icons: VALID (32x32 + 128x128 PNG, 512x512 icon.png, icon.ico with 6 sizes).
- tauri.conf.json: valid JSON; identifier com.asantech.kkr-desktop; targets [nsis] (unused now — build is --no-bundle, own .nsi does the installer); NO resources/externalBin (correct — workflow stages sidecars, NSIS packages them); frontendDist ../src ✓.
- Frontend: src/index.html exists (static splash, no build step) ✓.
- Sidecars: workflow stages Node exe + Postgres bin/lib/share + POS standalone server.js/.next/public into installer/package/resources/ — matches .nsi (.\package) and main.rs resource() (now checks resources/ prefix first) ✓.
- Workflow YAML: valid; windows-latest; Node 20 pinned; tauri-cli ^2.0 --locked; no cache (acceptable); self-report pushes step outcomes + log tails, token scrubbed ✓.
- main.rs full manual review (all 435 lines): no remaining compile errors spotted after the 3 fixes + None::<String>.
- Local `cargo check`: crates.io now ~60 KB/s (was 0.5 KB/s Nov 25) but the Tauri dep tree (~400 crates) is not cached — started in background (pid 47233, log local/cargo-check.log, CARGO_BUILD_JOBS=2). Runs parallel to run #3; results feed run #4 if needed. Run #3's self-report (log tails) remains the primary evidence.

## Build run #3 check — 2026-11-26 02:40 PKT (scheduled check)
- Run: https://github.com/asantechpvt-eng/kr-desktop-app/actions/runs/45700389270 (tag v0.1.0, commit d91e149)
- Report at: 2026-11-25 21:28:17 +00:00 (02:28 PKT Nov 26) — new report, not run #2 17:52:39.
- build-status: failure
- steps: checkout=success rust=success node=success tauri_cli=success clone_pos=success pos_build=success tauri_build=failure stage=skipped nsis=skipped upload=skipped
- Failed step: tauri_build
- Key error (tauri-build.log tail):
  - error[E0308]: mismatched types at src\main.rs:388:51
  - .open(path.to_string_lossy().to_string(), None::<String>) — expected Option<Program>, found Option<String>
  - error: could not compile kkr-desktop-pos (bin "kkr-desktop-pos") due to 1 previous error
  - Error failed to build app: failed to build app
- No .exe produced (stage/nsis/upload skipped). No re-trigger, no code change by this check. Live untouched.

## Run #3 result + fix (Nov 26 ~02:45 PKT)
- Run #3 FAILED at tauri_build (self-report with log tails WORKED — no screenshot needed; owner also sent one, same error): E0308 at main.rs:388 — my `None::<String>` regression. tauri-plugin-shell 2.6.0 `Shell::open` takes `with: Option<open::Program>`; plain `None` was correct. Fixed back to `None`. Everything else in main.rs compiled (1 error total, 1 deprecation warning for Shell::open — harmless; opener migration is a later cleanup).
- Local Windows-target `cargo check` could NOT complete on the dev VM: EDQUOT (disk quota) writing windows-sys rmeta + ld bus error — environment limit (42G free on device, per-user quota hit by cargo downloads+target). Pre-check otherwise clean: icons valid, tauri.conf.json valid, frontendDist exists, workflow valid, full main.rs review clean. Fix is compiler-proven by run #3's own error message.
- Run #4 triggered with the one-line fix (tag v0.1.0 moved again).

## Run #4 result + fix (Nov 26 ~03:20 PKT)
- Run #4: tauri_build=SUCCESS (Rust fix proven), stage=SUCCESS, nsis=FAILURE — makensis not on the runner (neither PATH nor C:\Program Files (x86)\NSIS). Self-report + owner screenshot agree.
- Fix: new "Install NSIS" step (`choco install nsis -y --no-progress`) before the NSIS build step; self-report steps line now includes nsis_install. Run #5 triggered.

## Build run #5 check — 2026-11-26 04:00 PKT (scheduled check)
- Run: https://github.com/asantechpvt-eng/kr-desktop-app/actions/runs/45712412596 (tag v0.1.0, commit ac0fc53)
- Report at: 2026-11-25 22:45:25 +00:00 (03:45 PKT Nov 26) — new report, not run #4 22:13:23.
- build-status: success
- steps: checkout=success rust=success node=success tauri_cli=success clone_pos=success pos_build=success tauri_build=success stage=success nsis_install=success nsis=success upload=success
- .exe built — artifact `kkr-desktop-pos-setup-0.1.0` in Actions run Artifacts. Live untouched.

## First-run fix (Nov 26 ~05:00 PKT) — owner install showed ERR_CONNECTION_REFUSED
- Root cause (code-verified): start_node REFUSED to start without KKR_PG_PASSWORD env (nothing sets it on a clean install) → nothing listened on 127.0.0.1:3000. Also missing: DB creation, migrations, seed, AUTH_SECRET; initdb had no --pwfile (PGPASSWORD is ignored by initdb) and no UTF8 encoding.
- Fix in main.rs: app-managed secrets (pg-password.txt + auth-secret.txt in %APPDATA%, env override kept); initdb --pwfile + --encoding=UTF8 --locale=C; provision_database() after pg start (wait-for-connect, CREATE DATABASE if missing, apply db-init/*.sql in numeric order skipping _meta.schema_version, idempotent seed-first-run.sql); DATABASE_URL_APP=pos_app (RLS, production-faithful) + DATABASE_URL=postgres + AUTH_SECRET + TZ=Asia/Karachi; sidecars.log file logging (+ provision.log); wait 300s + late-retry navigate.
- Initial login (owner changes after first login): owner@kkr.local / KkrOwner123! / PIN 1234. Seed: tenant Kazim Khan Restaurant (slug kkr), Main Branch, owner role+user, GST 18%, 8% dine-in service charge, Cash+Card. No test menu items.
- Workflow: stage step now copies pos-repo/infra/db/init/*.sql + db-init/seed-first-run.sql into resources/db-init/. Version 0.1.1 everywhere; tag v0.1.1 → run #6.
- Owner must CLEAN-reinstall: uninstall 0.1.0 + delete %APPDATA%\KKR Desktop POS (broken first-run state, no real data in it) + install 0.1.1.

## Auto-update (Nov 26 ~05:00 PKT, owner: "wo b kr do")
- Signing keypair generated (npx @tauri-apps/cli signer generate). Private key + password: local/updater-private.key + local/updater-key-password.txt (mode 600, gitignored, NEVER in git). Public key baked into tauri.conf.json.
- Endpoint: https://asanaipos.com/desktop-updates/latest.json (VPS hosting to be set up before the first published update; until then the check 404s silently and the app proceeds).
- main.rs: startup update check (20s bound, before sidecars; install → exit, installer relaunches). .nsi: perUser install (LOCALAPPDATA/HKCU, no UAC) + taskkill running instance + relaunch on silent run.
- Version 0.1.2 (fix + updater). Owner installs 0.1.2 (skip 0.1.1; 0.1.1 = fallback). Run #7.
- STILL TO DO before first published update (0.1.3+): (1) owner pastes TAURI_SIGNING_PRIVATE_KEY + TAURI_SIGNING_PRIVATE_KEY_PASSWORD into repo Actions secrets (values from local/ files — give him the values + steps when fresh); (2) workflow sign step (tauri signer sign) + latest.json generation; (3) VPS hosting: /desktop-updates/ static dir + Caddy handle + upload step (or manual upload via SSH); (4) test: publish a dummy 0.1.3 and watch 0.1.2 auto-update on the till PC.

## VPS update-hosting recon (Nov 26 ~05:05 PKT, read-only)
- asanaipos.com Caddy block: handle /api/leads* → leads-api:3001; catch-all → web:80 (lb_try 30s). To serve /desktop-updates/*: add a handle block BEFORE the catch-all + `caddy reload` (zero-downtime). Preferred: tiny nginx:alpine container serving /opt/desktop-updates (no Caddy volume changes, no recreate). Do this AFTER 0.1.2 is confirmed working on the owner's PC — not tonight's critical path.

## Tablet LAN access (Nov 26 ~05:05 PKT, owner asked "tablet kasy connect krni")
- Gap found: Node sidecar bound 127.0.0.1 only → tablets could not reach the till. Fix: HOSTNAME=0.0.0.0 (LAN bind). Cookie check: lib/auth.ts secure = (COOKIE_SECURE==="true"); unset → http LAN login works. Version 0.1.3, run #8. Owner installs 0.1.3 (skip 0.1.1/0.1.2).
- Tablet flow: same Wi-Fi/router as till PC (no internet needed) → tablet browser opens http://<till-pc-ip>:3000 → waiter login. First run: Windows Firewall "Allow access" dialog for node.exe → Allow (Private). Till IP can change (router DHCP) → recommend DHCP reservation on the router (owner step, guide when ready); AsanHub discovery remains the long-term answer.

## Tablet Android app (Nov 26 ~05:10 PKT, owner: "bnao app tab k liye, usi app sy sary accounts login hon")
- Android app in tablet-app/ (Kotlin, WebView full-screen, package com.asantech.kkr.tablet, minSdk 24). NOT a browser: loads the POS from the till PC over LAN (http://<till>:3000/login); all roles log in via POS login (waiter/section/cashier/owner/rider land on their own screens). First run: enter till address once (remembered). Till unreachable → in-app retry screen (never a browser error page). domStorage ON (POS offline queue in localStorage). Cleartext HTTP allowed (LAN only).
- Build: .github/workflows/build-android.yml (ubuntu-latest, JDK17, setup-gradle, assembleDebug) on tags tablet-v*. Self-report: build-status-tablet.txt on build-status branch. Debug-signed for now (installable immediately); release signing later (keystore in local/ + owner pastes secrets).
- Follow-ups: mDNS till discovery (no re-pairing on IP change), release signing, app icon polish, keep-alive/reconnect hardening.

## Tablet build run 1 FAILED (Nov 26 ~05:10 PKT, run 45726693222)
- build_apk=failure after 1m6s; dependency-resolution stack trace; log shows Gradle 9.9.1 (setup-gradle latest) vs AGP 8.5.2 (needs Gradle 8.x). Fix: pin gradle-version 8.9 + report now includes the "What went wrong" block. Re-triggered as tablet-v0.1.0 (tag moved).

## Run #7 (0.1.2) FAILED — invalid installMode (Nov 26 ~05:21 PKT, run 45725512471)
- Owner's screenshot: "Build Tauri shell" failed in 0s — tauri.conf.json `bundle.windows.nsis.installMode: "perUser"` is NOT a valid Tauri v2 value (valid: currentUser/perMachine/both). My error in the 0.1.2 change. Run #8 (0.1.3) has the same config → will fail the same way. Run #6 (0.1.1, no such change) unaffected.
- Fix: installMode → "currentUser" (matches the per-user .nsi). Version 0.1.4, run #9. Owner installs 0.1.4.
- Note: "Install Tauri CLI" step took 19m39s in run #7 (cargo install from source) — total build time is drifting up (~22-30 min).

## Flashing black windows on owner's PC (Nov 26 ~05:28 PKT, video via WhatsApp) — FIXED in 0.1.5
- Owner installed 0.1.1 (run #6 passed; he watches Actions himself): black console windows opened/closed repeatedly. Video frame title: "...KKR Desktop POS\...\psql.exe". Root cause: NO CREATE_NO_WINDOW on any sidecar spawn — every psql.exe/initdb/pg_ctl/node spawn from the GUI app opened a console window; provisioning spawns psql ~140× on first run. My bug.
- 0.1.5 fixes: (1) no_window() (CREATE_NO_WINDOW 0x08000000) on ALL 7 spawn sites; (2) initdb/pg_ctl output → postgres.log (was piped-unread); (3) provision wait breaks immediately on "password authentication failed"; (4) provisioned.ok marker + stale-cluster self-heal (auth fail + no marker → pg_ctl stop, rename postgres-data → postgres-data.bak-<ts>, fresh initdb, retry once — never touches a once-provisioned cluster); (5) failure UX: splash stays + in-app message naming sidecars.log (no more dead-URL browser error page); late-retry navigate kept.
- Also: Windows workflow self-report (pwsh) silently never landed for runs #6/#7 (branch still showed run #5 at 05:28) — rewritten in bash with the Android workflow's proven pattern (fetch origin/build-status, checkout -B from it, push with rebase-retry). Android push got the same retry.
- Tablet build run 2 ALSO failed (45727571710): real cause was missing gradle.properties (android.useAndroidX) — run 1's failure was the same, not Gradle 9. Added tablet-app/gradle.properties; re-triggered.
- Owner told: stop the looping app from Task Manager, do NOT install 0.1.4 (has the flashing bug), wait for 0.1.5.

## Build run #10 (v0.1.5) check — 2026-11-26 06:15 PKT (scheduled check)
- Run: https://github.com/asantechpvt-eng/kr-desktop-app/actions/runs/45729291409 (tag v0.1.5)
- Report at: 2026-11-26 01:02:26 +00:00 (06:02 PKT Nov 26)
- build-status: success
- steps: checkout=success rust=success node=success tauri_cli=success clone_pos=success pos_build=success tauri_build=success stage=success nsis_install=success nsis=success upload=success
- .exe built — artifact `kkr-desktop-pos-setup-0.1.5` in Actions run Artifacts. Live untouched.

## 0.1.5 first-run failure on owner's PC — root causes from his logs (Nov 26 ~21:25 PKT)
- Owner sent sidecars.log + node-server.log (and, by mistake, pg-password.txt + auth-secret.txt — deleted from my workspace unread; told him never to send those).
- Bug A: node-server.log "Cannot find module 'next'" — the stage step copied only server.js + .next + public, NOT standalone/node_modules. Local proof used the full tree, so it never showed. Fix (0.1.6): stage the FULL standalone tree; shell runs pos-server/apps/app/server.js with cwd pos-server/apps/app.
- Bug B: initdb exit 1 — 0.1.5 created postgres.log INSIDE the data dir before initdb → "exists but is not empty". Fix: initdb output → postgres-init.log in the app data root.
- Bug C: tauri.conf.json windows[0].url = http://127.0.0.1:3000 → webview loaded the dead URL at startup (Edge refused page) instead of the splash. Fix: url removed; splash first, navigate only when ready.
- Bug D: data dir is %APPDATA%\com.asantech.kkr-desktop (Tauri identifier), NOT %APPDATA%\KKR Desktop POS — my instructions + splash message + sync-engine path all pointed at the wrong folder. All fixed.
- sidecars.log also showed two app instances running at once (double launch) — single-instance guard is a later improvement.

## Build run #13 (v0.1.8) check — 2026-11-26 22:25 PKT (scheduled check)
- Fetched `origin/build-status` at 22:25 PKT and again after 5 min (~22:31 PKT). Both reads: `ref: refs/tags/v0.1.5`, `build-status: success`, run https://github.com/asantechpvt-eng/kr-desktop-app/actions/runs/45729291409, at 2026-11-26 01:02:26 +00:00.
- Neither run #12 (v0.1.7) nor run #13 (v0.1.8, commit 6fb2065, triggered ~22:07 PKT) has reported yet — build-status.txt still holds run #10's v0.1.5 report.
- No code changed, no re-trigger. Live (pos.kkrrestaurant.com) untouched.

## 0.1.8 owner logs — initdb path bug + double instance (Nov 26 ~23:33 PKT)
- Owner's postgres-init.log: initdb fails spawning `postgres -V` because Tauri's resource_dir carries the `\\?\` verbatim prefix (printed as `//?/C:/...`) and cmd cannot run it. Fix (0.1.10): clean_path() strips `\\?\` in resource().
- sidecars.log shows TWO app instances: second Node died EADDRINUSE (node-server.log). Fix (0.1.10): tauri-plugin-single-instance — second launch focuses the running window.
- Owner again sent auth-secret file with the logs — deleted unread, reminded again.
- 0.1.9 (static fix only) is superseded by 0.1.10 — owner installs 0.1.10 only.

## Build run #15 (v0.1.10) check — 2026-11-27 00:02 PKT (scheduled check)
- Fetched `origin/build-status` at ~23:57 PKT Nov 26 and again after 5 min at 00:02 PKT Nov 27 (2026-11-26 19:02:12 UTC). Both reads: `ref: refs/tags/v0.1.5`, `build-status: success`, run https://github.com/asantechpvt-eng/kr-desktop-app/actions/runs/45729291409, at 2026-11-26 01:02:26 +00:00.
- Run #15 (v0.1.10, commit 6849e9f, triggered ~23:40 PKT Nov 26) self-report has NOT landed yet — build-status.txt still holds run #10's v0.1.5 report. Same gap as run #13 (self-report never landed).
- No code changed, no re-trigger. Live (pos.kkrrestaurant.com) untouched. Owner can see run #15's result in the Actions tab.

## Build run #20 (v0.1.14) check — 2026-11-27 00:35 PKT (scheduled check)
- Fetched `origin/build-status` at ~00:35 PKT and again after 5 min at ~00:41 PKT Nov 27. Both reads: `ref: refs/tags/v0.1.5`, `build-status: success`, run https://github.com/asantechpvt-eng/kr-desktop-app/actions/runs/45729291409, at 2026-11-26 01:02:26 +00:00.
- Run #20 (v0.1.14, tag v0.1.14 at commit 7614215, triggered ~00:12 PKT Nov 27) self-report has NOT landed yet — build-status.txt still holds run #10's v0.1.5 report. Same gap as runs #13/#15 (self-report never landed).
- No code changed, no re-trigger. Live (pos.kkrrestaurant.com) untouched. Owner can see run #20's result in the Actions tab. Owner must NOT install 0.1.10–0.1.13.

## Build #20 (v0.1.14) recheck — 2026-11-27 ~01:00 PKT
Checked build-status branch twice (00:56 PKT and again after a 5-minute wait). Both reads show only the OLD report: ref refs/tags/v0.1.5, build-status: success (run 45729291409, 2026-11-26 01:02 UTC). Run #20's self-report (refs/tags/v0.1.14) has NOT landed yet — build likely still running or the report step has not pushed. Owner can see run #20 live in the Actions tab: https://github.com/asantechpvt-eng/kr-desktop-app/actions. No code changed, nothing re-triggered, live (pos.kkrrestaurant.com) untouched.

## Build run #21 (v0.1.15) check — 2026-11-27 01:45 PKT (scheduled check)
- Fetched `origin/build-status` at ~01:40 PKT and again after 5 min at 01:45 PKT Nov 27 (2026-11-26 20:45:39 UTC). Both reads: `ref: refs/tags/v0.1.5`, `build-status: success`, run https://github.com/asantechpvt-eng/kr-desktop-app/actions/runs/45729291409, at 2026-11-26 01:02:26 +00:00, steps: checkout=success rust=success node=success tauri_cli=success clone_pos=success pos_build=success tauri_build=success stage=success nsis_install=success nsis=success upload=success.
- Run #21 (v0.1.15, tag v0.1.15 at commit 1ad1e2b, triggered ~01:20 PKT Nov 27) self-report has NOT landed yet — build-status.txt still holds run #10's v0.1.5 report. Same gap as runs #13/#15/#20 (self-report never landed).
- No code changed, no re-trigger. Live (pos.kkrrestaurant.com) untouched. Owner can see run #21's result in the Actions tab. Owner must NOT install 0.1.10–0.1.14.

## Build run #23 (v0.1.16) check — 2026-11-27 02:40 PKT (scheduled check)
- Fetched `origin/build-status` at ~02:35 PKT and again after 5 min at 02:40 PKT Nov 27 (2026-11-26 21:40 UTC). Both reads: `ref: refs/tags/v0.1.5`, `build-status: success`, run https://github.com/asantechpvt-eng/kr-desktop-app/actions/runs/45729291409, at 2026-11-26 01:02:26 +00:00, steps: checkout=success rust=success node=success tauri_cli=success clone_pos=success pos_build=success tauri_build=success stage=success nsis_install=success nsis=success upload=success.
- Run #23 (v0.1.16, tag v0.1.16 at commit aceeee9, triggered ~02:05 PKT Nov 27) self-report has NOT landed yet — build-status.txt still holds run #10's v0.1.5 report. Same gap as runs #13/#15/#20/#21 (self-report never landed).
- No code changed, no re-trigger. Live (pos.kkrrestaurant.com) untouched. Owner can see run #23's result in the Actions tab. Owner must NOT install 0.1.10–0.1.15.

## Build run #23 (v0.1.16) recheck — 2026-11-27 03:00 PKT (scheduled check, job kkr-desktop-build23-recheck)
- Fetched `origin/build-status` at ~02:55 PKT and again after 5 min at 03:00 PKT Nov 27 (2026-11-26 22:00:50 UTC). Both reads: `ref: refs/tags/v0.1.5`, `build-status: success`, run https://github.com/asantechpvt-eng/kr-desktop-app/actions/runs/45729291409, at 2026-11-26 01:02:26 +00:00, steps: checkout=success rust=success node=success tauri_cli=success clone_pos=success pos_build=success tauri_build=success stage=success nsis_install=success nsis=success upload=success.
- Run #23 (v0.1.16, tag v0.1.16 at commit aceeee9, triggered ~02:05 PKT Nov 27) self-report has STILL NOT landed — build-status.txt still holds run #10's v0.1.5 report. Same gap as runs #13/#15/#20/#21 and the 02:35/02:40 checks of this same run.
- No code changed, no re-trigger. Live (pos.kkrrestaurant.com) untouched. Owner can see run #23's result in the Actions tab. Owner must NOT install 0.1.10–0.1.15.

## Build run #24 (v0.1.17) check — 2026-11-27 03:45 PKT (scheduled check)
- Fetched `origin/build-status` at ~03:44 PKT Nov 27. Report LANDED: `ref: refs/tags/v0.1.17`, `build-status: failure`, run https://github.com/asantechpvt-eng/kr-desktop-app/actions/runs/45903526466, at 2026-11-26 22:27:37 +00:00 (03:27 PKT Nov 27).
- Steps: checkout=success rust=success node=success tauri_cli=success clone_pos=success pos_build=success tauri_build=success stage=success nsis_install=success nsis=success smoke=failure upload=skipped sign=skipped. FAIL (PASS needs build-status: success AND smoke=success).
- smoke.log tail in the report ends at initdb `Success. You can now start the database server using: pg_ctl ...` — no SMOKE PHASE markers and no pg.log tail present in build-status.txt (308 lines total, file ends right after initdb output). NSIS installer was built (`kkr-desktop-pos-setup-0.1.17.exe`, 54,772,517 bytes) but upload was skipped on smoke failure, so there is no artifact to install.
- Owner must NOT install 0.1.10–0.1.17. No code changed, no re-trigger. Live (pos.kkrrestaurant.com) untouched.

## Realtime sidecar + POS pinned to live ref — 2026-11-27 ~05:00 PKT

Owner verified v0.1.20 on his PC: app runs, login works, but Orders showed
"Reconnecting" on every tab — the shell started Postgres + Node but NOT the
realtime (Socket.IO) service, so the UI socket never connected. Fixed:

- **Realtime sidecar** (`apps/realtime` in the POS repo: plain Node +
  socket.io, `node server.js`, NO DB/Redis/AUTH_SECRET — production runs it
  with only `PORT=4000` + `REALTIME_PUBLISH_KEY`). The shell now starts it
  after Node (`start_realtime` in main.rs, `no_window()`, log =
  `realtime.log` in the data dir, killed in `shutdown_sidecars`; non-fatal
  like AsanPrint). Port 4000 (env `KKR_REALTIME_PORT`). The Next server now
  gets `REALTIME_URL=http://127.0.0.1:4000` + `REALTIME_PUBLISH_KEY`
  (app-managed secret `realtime-publish-key.txt`, mirroring production's
  per-tenant key). Staged as `resources/realtime/` (server.js + package.json
  + its own node_modules, standalone `npm install --omit=dev` mirroring its
  Dockerfile) in BOTH the GitHub workflow and build-on-pc.bat. CI smoke now
  also boots realtime (port 4400) and asserts `/health` 200
  ("SMOKE REALTIME OK").
- **UI socket URL**: `realtimeUrl()` (apps/app/lib/useRealtime.ts) — with
  `NEXT_PUBLIC_REALTIME_URL` unset (as built), localhost/IP hosts connect to
  `http://localhost:4000`, so the till webview (127.0.0.1) works with NO
  build-time env. Deliberately NOT setting NEXT_PUBLIC_REALTIME_URL: baking
  `http://127.0.0.1:4000` would gain nothing and remove runtime flexibility.
- **LAN/tablet implication (open)**: a tablet loading
  `http://<till-ip>:3000` also matches the IP branch and gets
  `http://localhost:4000` — the TABLET's localhost, not the till — so tablet
  realtime still fails (screens fall back to the 30 s poll; pill shows
  Connecting/Reconnecting). Cleanest fix = one line in the POS repo
  `realtimeUrl()`: for IP hostnames return `http://${hostname}:4000`
  (till 127.0.0.1 → 127.0.0.1:4000 ✓, tablet → till-IP:4000 ✓, live domains
  unaffected — they never hit the IP branch). Needs the POS staging-first
  pipeline; NOT done here (POS code untouched).
- **POS pinned to the live ref** (owner: "pos.kkr wala complete version idr
  land kro"): live DEPLOYED_REF (VPS /opt/kkr-pos/DEPLOYED_REF, read-only) =
  `12e19a06` → full `12e19a06fcc4b763e1fa1f7b8be80cab10f03d63` (Nov 26,
  "Stale till-session deadlock", head of branch `stale-session-deadlock`).
  GitHub default branch `main` = `3d0ce3a9` (Oct 20) — live is 1,424 commits
  AHEAD of main, so the old unpinned clone shipped an old POS. Workflow
  (`env: POS_REF`) and build-on-pc.bat (`POS_REF`) now check out the live
  SHA after cloning. Re-pin after each live ship: re-read DEPLOYED_REF on
  the VPS, update POS_REF in both files.

## Bundled menu photos (Nov 27, 2026)

- The full-copy seed (3a12c2b) copied `menu_items.image_url` values but
  the photo FILES lived only in the VPS media volume — desktop photos
  404'd. Fetched read-only from the MAIN volume (`kkr-pos_main_media_data`
  → /repo/uploads in `kkr-pos-main-app-1`): **116 JPGs, ~17 MB**, tenant
  folder only. Committed at `media/<tenant-id>/` in this repo (the GitHub
  runner cannot reach the VPS, so the files must be in git).
- POS serving: `MEDIA_DIR` env → `<MEDIA_DIR>/<tenant>/<file>`, served by
  `GET /api/media/:tenant/:file` (lib/media.ts). Uploads also WRITE to
  MEDIA_DIR, so the shell sets `MEDIA_DIR=%APPDATA%\com.asantech.kkr-desktop\media`
  (writable) and `ensure_media()` in main.rs copies bundled photos in on
  start — never overwriting, so owner-changed photos survive updates.
- Staged to `resources/media/` by BOTH the GitHub workflow (with a
  zero-files fail guard) and build-on-pc.bat.
- Verified: 116 files fetched == 116 in repo == 116 distinct
  `/api/media/...` URLs in the seed, 0 missing; all valid JPEG magic.
- Refresh path: re-fetch the tenant folder from the VPS volume the same
  way and replace `media/<tenant-id>/` (photos added on live after
  Nov 27 are NOT in the bundle until then).

## Tablet permanent auto-connect (Nov 27, 2026)

Owner: "tablet hmesha auto permanent connect rhyn chahye — tablet on off
hon, pc on off ho phr b permanent connect rhyn" (+ standing Nov 23 rule:
till IP change must self-heal, no re-scan/re-pairing). Implemented:

- **Desktop shell** (`src-tauri/src/main.rs`): UDP discovery responder
  thread on :47474 (env `KKR_DISCOVERY_PORT`), started right after the
  license check (independent of sidecars). Answers the probe
  `KKR-TILL-DISCOVER` with `KKR-TILL-HERE:<pos_port>`. Non-fatal bind
  failure; recv errors never kill it (Windows WSAECONNRESET quirk).
- **Tablet app** (`MainActivity.kt`, v0.1.1): (1) auto-retry loop —
  probes the saved host every ~3 s whenever the till is unreachable
  (error screen or mid-session main-frame failure); the moment the
  till answers, the POS loads by itself (mid-session: the page the
  user was on is reloaded; cookies persist, login survives a PC
  restart). Manual Retry/Change-address buttons kept as fallbacks.
  (2) UDP broadcast discovery on first run (no typing needed when the
  till is on the LAN) and every 3rd failed probe — a changed till IP
  is found, saved (`till_host` + new `till_port` pref) and connected
  automatically. MulticastLock held during discovery (many Android
  devices drop broadcast packets without it); manifest gains
  ACCESS_WIFI_STATE + CHANGE_WIFI_MULTICAST_STATE.
- **Known limit**: UDP broadcast does not cross NAT/router boundaries —
  discovery is same-subnet only (the normal one-router LAN). Across
  chained routers the saved address + auto-retry still apply; only
  auto-discovery is same-subnet, and manual address entry remains.
- Verified here: main.rs rustfmt-parses; the responder logic compiled
  standalone with rustc and binds/listens (probe round-trip itself is
  blocked by this VM's UDP-send sandbox — EPERM). Kotlin: no local
  compiler available (Gradle daemon TCP block) — careful review only;
  CI `build-android.yml` is the compile proof (not triggered).

## Sync default = Live + zero-config login + session-proof drain (Nov 30, 2026)

Owner order Nov 30 ~02:23-02:24 PKT: Live (pos.kkrrestaurant.com)
is the DEFAULT sync target, sync connects by itself (nobody opens
Server Sync settings), and data must reach the target whether or
not a till session is open there.

- **Defaults + one-time migration** (`src-tauri/src/main.rs`):
  fresh installs default to target=live, enabled=true. Existing
  installs migrate once (marker `liveDefaultMigrated` in
  sync-settings.json): saved "staging"/unset -> live + enabled;
  any other saved target respected; `save_sync_settings` stamps
  the marker so a later manual choice is never stomped.
- **Zero-config login** (`capture_sync_login` command +
  `scripts/patch-sync-login-capture.mjs`, patch #38): the login
  page hands each successful desktop sign-in to the shell.
  Desktop users ARE live users (Nov 27 live copy, same hashes),
  so the typed password is the live password. Stored like the
  settings save (app-data, never returned/logged). Fill-only:
  only owner/supervisor/manager/cashier; replaced only when none
  stored or last status is login_failed (identity stability —
  NOT_YOUR_SESSION).
- **Session-proof drain** (bridge + engine): bridge now emits
  `session_close` for locally-closed sessions (blind count from
  the local close); engine drains PER LOCAL SESSION, oldest
  first (open -> sales -> close), so a multi-day backlog lands
  in one run and no day is adopted into a still-open
  previous-day session. STALE_SESSION / SESSION_CLOSED sale
  verdicts stay queued (retryable) instead of hard-failing;
  SESSION_ALREADY_CLOSED resolves a close. Adopted wrong-day
  sessions are re-offered (bridge, incl. tracked sessions with
  no new orders) and queued sales normalize to the fresh
  session id (engine).
- **Proofs (Nov 30)**: unit — bridge 20/20, mock 18/18,
  defaults 13/13 (new tests/run-sync-defaults-test.mjs);
  mirror-CI 38 patches exit 0, tsc clean, build exit 0;
  rustfmt parse clean. Real staging E2E: foreign Nov 28 session
  open -> sale kept (not lost); session closed on staging ->
  order landed (#10, Rs 40 paid, fresh session); close synced
  blind=expected=Rs 540.00; backdated Nov 28 order landed in
  its own day's session + closed (#7); re-run 0 ops. Live
  reachability read-only: GET /login 200. First sync to LIVE =
  owner proof on his PC (never test data to live).

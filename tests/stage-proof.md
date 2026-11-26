# Stage proof — staged-package layout end-to-end on the Linux VM

Run: 2026-11-27 ~00:00–00:10 PKT (2026-11-26 19:00–19:10 UTC), dev VM.
Purpose: prove the GitHub workflow's staging (0.1.9/0.1.10 fixes — full standalone
tree + `.next/static`) boots and serves, before the owner installs anything.

## Environment finding (read first)

**PostgreSQL is NOT installed on this VM anymore** — no `psql`/`initdb`/
`pg_ctlcluster` binaries, no `/etc/postgresql`, no data dirs, no dpkg packages.
The local proof DB `kkr_desktop_local` is gone (runtime refresh wiped it again,
same as Nov 25). Per task instruction the stack was NOT rebuilt. Consequence:
the DB-dependent check (c) login POST could not pass; it is reported as
BLOCKED, not as a staging failure. Checks (a) and (b) — the two that validate
the actual staging bugs — ran for real against the staged server.

## What was done

1. Fresh build in `~/workspace/asantech-pos/apps/app` (`npm run build`, detached
   nohup + log). Result: success, fresh BUILD_ID `gcsH_mgdj-nyvtpwic3MG`
   (2026-11-26 19:04 UTC). `node_modules` already present, no `npm ci` needed.
2. Staged into `local/stage-proof/resources/pos-server/` exactly like the
   workflow:
   - `.next/standalone/*` → `pos-server/` (full tree, structure preserved)
   - `.next/static` → `pos-server/apps/app/.next/`
   - `public` → `pos-server/apps/app/`
   Staged size: 135M. Structural checks: `apps/app/server.js` present,
   `node_modules/next` present at staged root, CSS files present under
   `apps/app/.next/static/chunks/`, `apps/app/public` present.
3. Started the staged server exactly as the desktop app does:
   `node server.js`, cwd `pos-server/apps/app`, env sourced from
   `local/.env` (DATABASE_URL / DATABASE_URL_APP / AUTH_SECRET), plus
   `PORT=3200 HOSTNAME=127.0.0.1 TZ=Asia/Karachi`.
   Boot log: `Next.js 16.4.0 ... ✓ Ready` — the server started and stayed up.
   (0.1.8 died instantly here with "Cannot find module 'next'"; the full-tree
   staging fixes that.)
4. Checks (below), then stopped the server by PID (wrapper 5365 + next-server
   5366; port 3200 confirmed closed afterwards).

## Results

| # | Check | Result |
|---|-------|--------|
| a | `GET http://127.0.0.1:3200/login` | **PASS** — HTTP 200 |
| b | `GET /_next/static/chunks/1m41ossg8_0te.css` (asset referenced by the login page) | **PASS** — HTTP 200, 17,736 bytes |
| c | `POST /api/auth/login` (owner@local.test) | **BLOCKED** — HTTP 500, no database on this VM |

Check (c) verbatim server-side error:

```
errno: -111,
code: 'ECONNREFUSED',
syscall: 'connect',
address: '127.0.0.1',
port: 5432
```

i.e. the staged server reached the login handler and tried to connect to
Postgres at 127.0.0.1:5432 — nothing is listening there because Postgres is
uninstalled. This is an environment gap, not a staging defect: the request
path (server → route handler → DB connect) executed correctly up to the
missing database.

## What this proves / does not prove

- PROVES: the workflow's staged layout (full standalone tree incl. root
  `node_modules`, plus `.next/static`, plus `public`) boots via
  `node pos-server/apps/app/server.js` and serves the login page WITH its CSS
  — both 0.1.8/0.1.9 staging bugs (missing `next` module, missing static
  assets) are fixed by this layout.
- DOES NOT PROVE: DB-backed login on this VM (no Postgres installed), nor
  anything Windows-specific (initdb path handling, single-instance) — those
  remain covered by the owner's 0.1.10 run and the CI smoke test.

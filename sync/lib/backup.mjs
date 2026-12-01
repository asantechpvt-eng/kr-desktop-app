// Backup — before each push, pg_dump the local DB to local/backups/.
// Keeps the last N (default 7) timestamped dumps; older ones are deleted.
// If pg_dump / local Postgres is not present (dev/mock runs), falls back to
// a JSON snapshot of the outbox + local store, clearly labelled
// `.json-snapshot` so nobody mistakes it for a real pg_dump.
// The push itself IS the cloud copy: once the server acks the ops, the
// day's records exist on the cloud too.
//
// Owner (Dec 1 2026): a full dump before EVERY 5-minute cycle —
// while a stuck outbox never emptied — saturated the till PC.
// The dump now runs only when the outbox CONTENT changed since
// the last backup (marker file in the backups dir, keyed by a
// fingerprint of the op identities). New/changed ops always get
// a fresh pre-push dump; an unchanged stuck outbox does not
// re-dump every cycle.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

// Resolve a bundled Postgres tool (see bridge.mjs pgTool): the
// desktop shell passes DESKTOP_PG_BIN; the bundled bin dir is not
// on the Windows PATH, so a bare "pg_dump" spawn fails there.
function pgTool(name) {
  const dir = process.env.DESKTOP_PG_BIN;
  if (!dir) return name;
  return path.join(dir, process.platform === "win32" ? `${name}.exe` : name);
}

export function stamp(d = new Date()) {
  return d.toISOString().replace(/[:.]/g, "-").replace("T", "_").slice(0, 19);
}

// Identity fingerprint of the outbox content: the sorted op
// identities (clientRef|kind|finalStatus). Attempts/lastError
// churn does NOT change it — only ops arriving or leaving do.
export function outboxFingerprint(ops) {
  const keys = (ops ?? [])
    .map((q) => `${q?.op?.clientRef ?? ""}|${q?.op?.kind ?? ""}|${q?.op?.finalStatus ?? ""}`)
    .sort();
  return createHash("sha256").update(keys.join("\n")).digest("hex");
}

const MARKER_FILE = "backup-marker.json";

async function readMarker(dir) {
  try {
    return JSON.parse(await readFile(path.join(dir, MARKER_FILE), "utf8"));
  } catch {
    return null;
  }
}

async function writeMarker(dir, marker) {
  await writeFile(
    path.join(dir, MARKER_FILE),
    JSON.stringify(marker, null, 2) + "\n",
    "utf8",
  );
}

export async function runBackup(cfg, outboxOps) {
  const dir = cfg.paths.backups;
  await mkdir(dir, { recursive: true });
  // Skip when the outbox is identical to the last backed-up one
  // AND that backup file still exists (retention may have pruned
  // it — then dump again).
  let ops = outboxOps;
  if (!Array.isArray(ops)) {
    try {
      ops = JSON.parse(await readFile(cfg.paths.outbox, "utf8")).ops ?? [];
    } catch {
      ops = [];
    }
  }
  const fingerprint = outboxFingerprint(ops);
  const marker = await readMarker(dir);
  if (marker?.fingerprint === fingerprint && marker?.file) {
    const exists = await stat(marker.file).then(() => true).catch(() => false);
    if (exists) {
      return { file: marker.file, kind: "skipped-unchanged", skipped: true };
    }
  }
  const base = `kkr-local-${stamp()}`;
  // Try real pg_dump first (production path).
  if (cfg.localDb.password) {
    try {
      const target = path.join(dir, `${base}.dump`);
      const env = { ...process.env, PGPASSWORD: cfg.localDb.password };
      await execFileAsync(pgTool("pg_dump"), [
        "-h", cfg.localDb.host, "-p", String(cfg.localDb.port),
        "-U", cfg.localDb.user, "-d", cfg.localDb.database,
        "-F", "c", "-f", target,
      ], { env, timeout: 120_000 });
      await pruneBackups(dir, cfg.keepBackups);
      await writeMarker(dir, { fingerprint, file: target, at: new Date().toISOString() });
      return { file: target, kind: "pg_dump" };
    } catch (e) {
      // pg_dump missing/failed: fall through to the JSON snapshot, but say so.
      console.error(`[sync] pg_dump failed (${e.message?.slice(0, 120)}); taking JSON snapshot instead`);
    }
  }
  // JSON snapshot fallback.
  const snap = { takenAt: new Date().toISOString(), kind: "json-snapshot", note: "pg_dump unavailable — snapshot of outbox + local store only, NOT a full DB backup" };
  try { snap.outbox = JSON.parse(await readFile(cfg.paths.outbox, "utf8")); } catch { snap.outbox = null; }
  try { snap.store = JSON.parse(await readFile(cfg.paths.localStore, "utf8")); } catch { snap.store = null; }
  const target = path.join(dir, `${base}.json-snapshot`);
  await writeFile(target, JSON.stringify(snap, null, 2), "utf8");
  await pruneBackups(dir, cfg.keepBackups);
  await writeMarker(dir, { fingerprint, file: target, at: new Date().toISOString() });
  return { file: target, kind: "json-snapshot" };
}

export async function pruneBackups(dir, keep) {
  const files = (await readdir(dir)).filter((f) => f.startsWith("kkr-local-")).sort();
  const excess = files.slice(0, Math.max(0, files.length - keep));
  for (const f of excess) await rm(path.join(dir, f), { force: true });
  return { kept: files.length - excess.length, removed: excess };
}

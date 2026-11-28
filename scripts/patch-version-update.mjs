// Desktop-only patch for the POS sidebar footer (owner, Nov 27: the
// desktop app must SHOW its version number and have an Update button
// so the app can be updated from inside it). Owner, Nov 28: the
// Update button AND the license-key update are for EVERY role
// (cashier included) — "app update koi b kry to sb k pas ho jay":
// one app on one till PC, so an update by anyone updates it for
// everyone. The license line in the footer opens a key-entry modal
// (machine code + key + Update) reachable from every account; the
// Settings License card stays as the owner/manager surface.
//
// Injects a small DesktopVersionUpdate component into AppShell.tsx,
// right after the Log out button in the sidebar footer. It asks the
// Tauri shell for the app version (get_app_version) and wires the
// Update button to the shell's auto-update (check_update_now:
// check -> download -> install -> restart, with status text). Owner,
// Nov 28 (after the 2.27.9 update died on a locked node.exe): the
// download percentage shows under the button and the till keeps
// running during the download — the shell emits "update-progress"
// ({downloaded, total}), "update-downloaded" and "update-error"
// events, and stops the sidecars only after the download, before
// the installer launches. The button is owner/manager only so a
// cashier cannot restart the till mid-service; the version line
// shows for everyone.
//
// Inert outside the desktop app: window.__TAURI__ exists only inside
// the Tauri shell, so in a normal browser (live web POS) the
// component renders nothing. This patch is applied ONLY to desktop
// builds (the POS clone in CI / on the build PC) — live itself is
// never patched.
//
// Usage: node scripts/patch-version-update.mjs <pos-repo-dir>
// Exit 0 = patched or already present. Exit 1 = an anchor was not
// found exactly once (upstream changed — fail loudly).

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const posRepo = process.argv[2] || "pos-repo";
const file = join(posRepo, "apps", "app", "app", "components", "AppShell.tsx");

const COMPONENT = `// Desktop app only (KKR Desktop POS shell): app version + Update
// button in the sidebar footer, wired to the shell's auto-update
// (check -> download -> install -> restart). Renders nothing in a
// normal browser — window.__TAURI__ exists only inside the desktop
// app, so the live web POS is unaffected. Injected at build time
// by scripts/patch-version-update.mjs (kr-desktop-app repo). The
// Update button is owner/manager only so a cashier cannot restart
// the till mid-service; the version line shows for everyone.
function DesktopVersionUpdate({ canUpdate }: { canUpdate: boolean }) {
  const [version, setVersion] = useState<string | null>(null);
  const [license, setLicense] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [updateAvailable, setUpdateAvailable] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [machineCode, setMachineCode] = useState("");
  const [keyInput, setKeyInput] = useState("");
  const [keyMsg, setKeyMsg] = useState("");
  const [keyBusy, setKeyBusy] = useState(false);
  useEffect(() => {
    const t = (window as unknown as { __TAURI__?: any }).__TAURI__;
    if (!t?.core?.invoke) return;
    let alive = true;
    // Passive check (owner, Nov 28): if an update is waiting, the
    // Update button itself shows it — a dot + "Update available" —
    // so nobody has to click to find out. Check on mount and every
    // 30 minutes; installing still takes the explicit click below.
    const checkAvailable = () => {
      t.core
        .invoke("check_update_available")
        .then((r: string) => {
          if (!alive) return;
          if (r.startsWith("available:"))
            setUpdateAvailable(r.slice("available:".length));
          else setUpdateAvailable("");
        })
        .catch(() => {});
    };
    checkAvailable();
    const availTimer = setInterval(checkAvailable, 30 * 60 * 1000);
    t.core
      .invoke("get_app_version")
      .then((v: string) => {
        if (alive) setVersion(v);
      })
      .catch(() => {});
    t.core
      .invoke("get_license_info")
      .then((raw: string) => {
        if (!alive) return;
        const info = JSON.parse(raw) as {
          status: string;
          machine_code: string;
          expires: number;
          trial_days_left: number;
        };
        setMachineCode(info.machine_code || "");
        if (info.status === "trial") {
          setLicense("License: " + info.trial_days_left + " days left (trial)");
        } else if (info.status === "active") {
          const days = Math.max(
            0,
            Math.ceil((info.expires * 1000 - Date.now()) / 86400000),
          );
          setLicense("License: " + days + " days left");
        } else {
          setLicense("License: expired");
        }
      })
      .catch(() => {});
    const unlisteners: Array<() => void> = [];
    const listen = (name: string, cb: (e: { payload?: any }) => void) => {
      t.event
        ?.listen(name, cb)
        .then((f: () => void) => {
          unlisteners.push(f);
        })
        .catch(() => {});
    };
    listen("update-status", (e) => {
      const s = String(e?.payload ?? "");
      if (s.startsWith("found:"))
        setStatus("Update " + s.slice(6) + " found — downloading…");
    });
    // Download progress (owner, Nov 28): show the percentage under
    // the Update button while the update downloads — the till keeps
    // running during the download; only the install step closes
    // the app (the installer relaunches it).
    listen("update-progress", (e) => {
      const d = Number(e?.payload?.downloaded ?? 0);
      const total = e?.payload?.total ?? null;
      setDownloading(true);
      if (total && Number(total) > 0) {
        const pct = Math.min(100, Math.floor((d / Number(total)) * 100));
        setProgress(pct);
        setStatus("Downloading… " + pct + "%");
      } else setStatus("Downloading… " + (d / 1048576).toFixed(1) + " MB");
    });
    listen("update-downloaded", () => {
      setDownloading(false);
      setProgress(null);
      setStatus("Installing… app dobara khulegi.");
    });
    listen("update-error", () => {
      setDownloading(false);
      setProgress(null);
      setStatus("Could not check for updates. Please try again.");
    });
    return () => {
      alive = false;
      clearInterval(availTimer);
      unlisteners.forEach((f) => f());
    };
  }, []);
  if (!version) return null;
  const onActivateKey = async () => {
    const t = (window as unknown as { __TAURI__?: any }).__TAURI__;
    if (!t?.core?.invoke || keyBusy) return;
    setKeyBusy(true);
    setKeyMsg("");
    try {
      const raw: string = await t.core.invoke("activate_license", {
        key: keyInput.trim(),
      });
      const info = JSON.parse(raw) as {
        status: string;
        expires: number;
        trial_days_left: number;
      };
      const days = Math.max(
        0,
        Math.ceil((info.expires * 1000 - Date.now()) / 86400000),
      );
      setLicense("License: " + days + " days left");
      setKeyMsg("Key lag gayi hai — " + days + " din mil gaye.");
      setKeyInput("");
    } catch {
      setKeyMsg("Key ghalat hai — dobara check karein.");
    } finally {
      setKeyBusy(false);
    }
  };
  const onUpdate = async () => {
    const t = (window as unknown as { __TAURI__?: any }).__TAURI__;
    if (!t?.core?.invoke || busy) return;
    setBusy(true);
    setStatus("Checking for updates…");
    try {
      const r: string = await t.core.invoke("check_update_now");
      if (r === "latest") setStatus("You are on the latest version.");
      else if (r.startsWith("error:"))
        setStatus("Could not check for updates. Please try again.");
    } catch {
      setStatus("Could not check for updates. Please try again.");
    } finally {
      setBusy(false);
      setDownloading(false);
      setProgress(null);
    }
  };
  return (
    <>
      {canUpdate && (
        <button
          type="button"
          onClick={() => void onUpdate()}
          disabled={busy}
          title="Update"
          aria-label="Update"
          className="shell-navlink flex w-full min-h-11 items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium text-muted transition hover:bg-raised hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60 disabled:opacity-50"
        >
          <span className="relative shrink-0">
            <IconRefresh className="h-5 w-5 shrink-0" />
            {updateAvailable && (
              <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-red-500" />
            )}
          </span>
          <span className="shell-navlabel">
            {downloading
              ? "Downloading…"
              : updateAvailable
                ? "Update available (" + updateAvailable + ")"
                : "Update"}
          </span>
        </button>
      )}
      <p className="shell-navlabel px-3 text-xs text-faint">
        Version {version}
      </p>
      {license && (
        <button
          type="button"
          onClick={() => setShowKey(true)}
          title="License key update karein"
          className="shell-navlabel px-3 text-left text-xs text-faint underline-offset-2 hover:underline"
        >
          {license}
        </button>
      )}
      {status && (
        <p className="shell-navlabel px-3 text-xs text-faint">{status}</p>
      )}
      {downloading && progress !== null && (
        <div className="shell-navlabel mx-3 mt-1 h-1.5 overflow-hidden rounded-full bg-inset">
          <div
            className="h-full rounded-full bg-emerald-500 transition-[width] duration-300"
            style={{ width: progress + "%" }}
          />
        </div>
      )}
      {showKey && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="License key"
        >
          <div className="w-full max-w-md rounded-2xl border border-line bg-panel p-6 shadow-2xl">
            <h2 className="mb-2 text-lg font-bold text-ink">License Key</h2>
            <p className="mb-1 text-sm text-muted">
              Machine code (ye code bhej kar key mangwayein):
            </p>
            <p className="mb-4 select-all rounded-lg bg-inset px-3 py-2 text-center text-base font-bold tracking-wider text-ink">
              {machineCode || "—"}
            </p>
            <input
              value={keyInput}
              onChange={(e) => setKeyInput(e.target.value)}
              placeholder="Key likhein (XXXX-XXXX-XXXX-XXXX)"
              className="mb-3 w-full rounded-lg border border-line bg-inset px-3 py-2.5 text-sm font-semibold text-ink outline-none"
            />
            {keyMsg && <p className="mb-3 text-sm text-muted">{keyMsg}</p>}
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => void onActivateKey()}
                disabled={keyBusy || !keyInput.trim()}
                className="min-h-11 flex-1 rounded-lg bg-(--desi-accent) px-4 py-2.5 text-sm font-bold text-(--desi-on-accent) transition disabled:opacity-50"
              >
                Update
              </button>
              <button
                type="button"
                onClick={() => setShowKey(false)}
                className="min-h-11 flex-1 rounded-lg border border-line px-4 py-2.5 text-sm font-bold text-ink transition hover:bg-raised"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

`;

const DEF_ANCHOR = `export default function AppShell({`;

const USE_ANCHOR = `              <span className="shell-navlabel">Log out</span>
            </button>
          )}
        </div>`;

const USE_NEW = `              <span className="shell-navlabel">Log out</span>
            </button>
          )}
          <DesktopVersionUpdate canUpdate={true} />
        </div>`;

let src;
try {
  // Normalize CRLF -> LF first: the Windows CI runner (and the
  // owner's build PC) clone the POS repo with git autocrlf on, so
  // the checked-out file has CRLF line endings and the multi-line
  // LF anchors below never match (the v0.1.22 build failed at the
  // sibling realtime patch for exactly this reason). Writing back
  // LF is fine — Next.js builds either way.
  src = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
} catch (e) {
  console.error(`PATCH FAILED: cannot read ${file}: ${e.message}`);
  process.exit(1);
}

if (src.includes("DesktopVersionUpdate")) {
  console.log("DesktopVersionUpdate already present — patch skipped.");
  process.exit(0);
}

for (const [name, anchor] of [
  ["component definition anchor", DEF_ANCHOR],
  ["sidebar footer usage anchor", USE_ANCHOR],
]) {
  const count = src.split(anchor).length - 1;
  if (count !== 1) {
    console.error(
      `PATCH FAILED: expected exactly 1 match of the ${name} in ${file}, found ${count}. Upstream changed — review manually.`,
    );
    process.exit(1);
  }
}

src = src.replace(DEF_ANCHOR, COMPONENT + DEF_ANCHOR);
src = src.replace(USE_ANCHOR, USE_NEW);
writeFileSync(file, src);
console.log("DesktopVersionUpdate patched into AppShell sidebar footer.");

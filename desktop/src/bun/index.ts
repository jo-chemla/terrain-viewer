// Terrain Viewer as a desktop app: one window on the packaged Vite build.
// The main process does nothing else yet. Local COGs already open through the
// browser's own file picker inside the app (the cog-local source), so no
// native dialog bridge is needed for the offline case; online sources
// (Mapterhorn, basemaps, WMS) still need the network.
import { ApplicationMenu, BrowserWindow, Utils, Updater } from "electrobun/main";
import { dlopen, FFIType, ptr } from "bun:ffi";
import { homedir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync, appendFileSync, statSync, linkSync, copyFileSync, rmSync } from "node:fs";
import { createTileService, type TileServiceStatus } from "./tile-service";

// Windows groups and pins windows by AppUserModelID. The window belongs to
// the runtime process (cottontail.exe, the process that owns the HWND), so
// pinning the running app pinned cottontail.exe, which run on its own only
// prints its usage. The fix is the same id on the process (set before any
// window exists) and on the Start menu and Desktop shortcuts that target
// launcher.exe: the shell then pins the shortcut. The shortcuts come from
// the installer without the property, so a PowerShell script writes it once
// per install (System.AppUserModel.ID on the .lnk, through IPropertyStore),
// started with ShellExecuteW since the runtime has no child_process.
// The id is <identifier>.<channel> from the install path
// (%LOCALAPPDATA%\com.iconem.terrain-viewer-light\stable\app\bin).
const channelRoot = join(dirname(process.execPath), "..", "..");
// Electrobun only updates an app under %LOCALAPPDATA%\<identifier>\<channel>
// (~/.local/share on Linux; a macOS bundle updates wherever it is). A winget or
// portable copy lives elsewhere, where the updater refuses it and the channel
// root is just the parent folder, so it skips the check (winget upgrades it, a
// portable copy is replaced by hand) and keeps its files in its own folder,
// which the uninstaller removes.
const selfUpdating = process.platform === "darwin" || basename(dirname(channelRoot)).startsWith("com.iconem.");
const stateDir = selfUpdating ? channelRoot : join(dirname(process.execPath), "..");
const appUserModelId = selfUpdating ? `${basename(dirname(channelRoot))}.${basename(channelRoot)}` : "Iconem.TerrainViewer";
// The bundle's own version.json (written by the build from
// electrobun.config.ts): the identifier tells the light build (it ends in
// "-light", desktop/gen-config.mjs; it ships no docs and views://app/docs/
// holds only a stand-in), and displayName is the app's name per variant
// ("Terrain Viewer" or "Terrain Viewer Light"), which the window title
// repeats, as the installer and the shortcuts do.
const bundleInfo = (() => {
  try { return JSON.parse(readFileSync(join(dirname(process.execPath), "..", "Resources", "version.json"), "utf8")) as { identifier?: string; displayName?: string; hash?: string }; } catch { return {}; }
})();
const docsOnline = String(bundleInfo.identifier ?? "").endsWith("-light");
const appTitle = bundleInfo.displayName || (docsOnline ? "Terrain Viewer Light" : "Terrain Viewer");

// While an update is being installed on Windows, the app is closed for half a
// minute to a minute with nothing on screen: the updater's helper unpacks the
// new build, then renames the app folder. Someone who starts the app again in
// that time runs the old build from that very folder, which locks it, and the
// swap gives up after 30 seconds ("failed during swapping: AccessDenied", three
// times in one install's updater.log between 2026-11-26 and 2026-12-01). So a
// launch that finds an update under way says so and leaves; the helper opens
// the new build by itself.
// The helper's plan (.electrobun-update-<id>.json in the channel root) exists
// from the handoff until it is done, and its .result.json is written before it
// starts either build again, so the launch it makes itself is never taken for
// the user's. A plan older than three minutes was left by a helper that died.
function updateUnderway(): boolean {
  if (process.platform !== "win32" || !selfUpdating) return false;
  try {
    for (const name of readdirSync(channelRoot)) {
      const id = /^\.electrobun-update-([0-9a-f]{32})\.json$/.exec(name)?.[1];
      if (!id || existsSync(join(channelRoot, `.electrobun-update-${id}.result.json`))) continue;
      const path = join(channelRoot, name);
      if (Date.now() - statSync(path).mtimeMs > 3 * 60 * 1000) continue;
      const plan = JSON.parse(readFileSync(path, "utf8")) as { hash?: string };
      // The build being installed, started by the helper a moment before it
      // writes the result.
      if (!plan.hash || plan.hash === bundleInfo.hash) continue;
      return true;
    }
  } catch (e) {
    console.warn("update under way:", e);
  }
  return false;
}
if (updateUnderway()) {
  try { appendFileSync(join(stateDir, "updater.log"), `${new Date().toISOString()} started while an update is being installed: leaving, the new build opens by itself\n`); } catch {}
  try {
    // Closes by itself after 8 seconds: this process holds the app folder too,
    // and the helper retries the swap for 30.
    const user32 = dlopen("user32.dll", {
      MessageBoxTimeoutW: { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.u32, FFIType.u16, FFIType.u32], returns: FFIType.i32 },
    });
    const text = Buffer.from("An update is being installed. The app opens by itself when it is done, in about a minute.\0", "utf16le");
    const title = Buffer.from(appTitle + "\0", "utf16le");
    const MB_ICONINFORMATION = 0x40, MB_SETFOREGROUND = 0x10000;
    user32.symbols.MessageBoxTimeoutW(null, ptr(text), ptr(title), MB_ICONINFORMATION | MB_SETFOREGROUND, 0, 8000);
  } catch (e) {
    console.warn("update under way, message:", e);
  }
  process.exit(0);
}

// Version 2 of the migration (2026-11-30): SetValue returns S_FALSE when the
// id is already there, which version 1 counted as a failure, so its marker was
// never written once the shortcuts had the id and PowerShell ran at every
// launch; any non-negative HRESULT is success now, and the marker is written
// after every complete run, even one that found nothing to change. It also
// repairs pins made before the id existed: a .lnk in the taskbar's User Pinned
// folder (or the Start menu, or a desktop) whose target is this install's
// cottontail.exe or launcher.exe gets launcher.exe as its target, the bin
// folder as its working directory, no arguments, and the id. The new marker
// name makes installs that wrote the version 1 marker run it once. Each run
// appends what it did to aumid-shortcuts.log next to the marker.
const AUMID_MARKER = "aumid-shortcuts-v2.txt";
const SET_AUMID_PS1 = String.raw`param([string]$Launcher, [string]$Id, [string]$Marker, [string]$Log)
$ErrorActionPreference = "Continue"
function Write-Log([string]$m) { try { Add-Content -Path $Log -Value ("{0} {1}" -f (Get-Date -Format o), $m) } catch {} }
$code = @"
using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
[ComImport, Guid("00021401-0000-0000-C000-000000000046")]
public class ShellLinkCo {}
[StructLayout(LayoutKind.Sequential)]
public struct PROPERTYKEY { public Guid fmtid; public uint pid; }
[StructLayout(LayoutKind.Explicit, Size = 24)]
public struct PROPVARIANT { [FieldOffset(0)] public ushort vt; [FieldOffset(8)] public IntPtr p; }
[ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IPropertyStore {
  [PreserveSig] int GetCount(out uint count);
  [PreserveSig] int GetAt(uint i, out PROPERTYKEY key);
  [PreserveSig] int GetValue(ref PROPERTYKEY key, out PROPVARIANT value);
  [PreserveSig] int SetValue(ref PROPERTYKEY key, ref PROPVARIANT value);
  [PreserveSig] int Commit();
}
public static class Aumid {
  // HRESULT: S_OK (0) and S_FALSE (1, the value was already there) are both success.
  public static int Set(string lnk, string id) {
    var link = new ShellLinkCo();
    var file = (IPersistFile)link;
    file.Load(lnk, 2);
    var store = (IPropertyStore)link;
    var key = new PROPERTYKEY { fmtid = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), pid = 5 };
    var v = new PROPVARIANT { vt = 31, p = Marshal.StringToCoTaskMemUni(id) };
    int hr;
    try {
      hr = store.SetValue(ref key, ref v);
      if (hr >= 0) { int c = store.Commit(); if (c < 0) hr = c; }
    } finally { Marshal.FreeCoTaskMem(v.p); }
    if (hr >= 0) file.Save(lnk, true);
    return hr;
  }
}
"@
try { Add-Type -TypeDefinition $code -ErrorAction Stop } catch { Write-Log ("Add-Type failed: " + $_); exit 1 }
$bin = Split-Path -Parent $Launcher
$runtime = Join-Path $bin "cottontail.exe"
$sh = New-Object -ComObject WScript.Shell
$done = 0; $retargeted = 0; $failed = 0
$dirs = @(
  @{ Path = "$env:APPDATA\Microsoft\Internet Explorer\Quick Launch\User Pinned"; Recurse = $true },
  @{ Path = "$env:APPDATA\Microsoft\Windows\Start Menu\Programs"; Recurse = $true },
  @{ Path = "$env:ProgramData\Microsoft\Windows\Start Menu\Programs"; Recurse = $true },
  @{ Path = "$env:USERPROFILE\Desktop"; Recurse = $false },
  @{ Path = "$env:PUBLIC\Desktop"; Recurse = $false }
)
foreach ($d in $dirs) {
  if (-not $d.Path -or -not (Test-Path $d.Path)) { continue }
  foreach ($f in Get-ChildItem -Path $d.Path -Filter *.lnk -Recurse:$d.Recurse -ErrorAction SilentlyContinue) {
    try {
      $l = $sh.CreateShortcut($f.FullName)
      $t = $l.TargetPath
      if ($t -ieq $runtime) {
        # A pin from before the fix: cottontail.exe alone only prints its usage.
        $l.TargetPath = $Launcher; $l.Arguments = ""; $l.WorkingDirectory = $bin; $l.Save()
        $retargeted++; Write-Log ("retargeted " + $f.FullName)
      } elseif ($t -ine $Launcher) { continue }
      $hr = [Aumid]::Set($f.FullName, $Id)
      if ($hr -ge 0) { $done++; Write-Log ("id set (hr {0}) {1}" -f $hr, $f.FullName) }
      else { $failed++; Write-Log ("id failed (hr 0x{0:X8}) {1}" -f $hr, $f.FullName) }
    } catch { $failed++; Write-Log ("error " + $f.FullName + ": " + $_) }
  }
}
Write-Log ("done: {0} shortcut(s) with the id, {1} retargeted from cottontail.exe, {2} failed" -f $done, $retargeted, $failed)
# Written even after a failure (logged above), so the script never runs at every launch.
Set-Content -Path $Marker -Value ("{0} shortcut(s), {1} retargeted, {2} failed, {3}" -f $done, $retargeted, $failed, (Get-Date -Format o))
`;
function applyAppUserModelId() {
  if (process.platform !== "win32") return;
  try {
    const shell32 = dlopen("shell32.dll", {
      SetCurrentProcessExplicitAppUserModelID: { args: [FFIType.ptr], returns: FFIType.i32 },
      ShellExecuteW: { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.i32], returns: FFIType.ptr },
    });
    const kept: Buffer[] = [];
    const wide = (text: string) => { const b = Buffer.from(text + "\0", "utf16le"); kept.push(b); return ptr(b); };
    shell32.symbols.SetCurrentProcessExplicitAppUserModelID(wide(appUserModelId));
    const marker = join(stateDir, AUMID_MARKER);
    if (!existsSync(marker)) {
      const script = join(stateDir, "set-aumid.ps1");
      const log = join(stateDir, "aumid-shortcuts.log");
      writeFileSync(script, SET_AUMID_PS1);
      const launcher = join(dirname(process.execPath), "launcher.exe");
      const args = `-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "${script}" -Launcher "${launcher}" -Id "${appUserModelId}" -Marker "${marker}" -Log "${log}"`;
      const r = Number(shell32.symbols.ShellExecuteW(null, wide("open"), wide("powershell.exe"), wide(args), null, 0));
      // ShellExecuteW returns a value above 32 on success.
      if (r <= 32) console.warn("app user model id: ShellExecuteW failed", r);
      else console.log("app user model id: shortcut migration started, log in", log);
    }
  } catch (e) {
    console.warn("app user model id:", e);
  }
}
applyAppUserModelId();

// The command line the user typed goes to launcher.exe, and Electrobun 2.0.2's
// Windows launcher starts the main process (cottontail.exe main.js) without
// passing it on: process.argv here holds only the runtime and main.js. So on
// Windows the launcher's own command line is read back through ntdll
// (NtQueryInformationProcess, ProcessCommandLineInformation = 60, Windows
// 8.1+) from the pid the launcher exports as ELECTROBUN_LAUNCHER_PID, else
// from this process's parent, and only when that process is launcher.exe.
// Checked under the installed cottontail runtime on 2026-10-10
// (.cache/desktop-test/launcher-args-probe.js): quoted paths with spaces come
// back whole.
// Windows rules: quotes group, \" is a literal quote, backslashes before a quote halve.
function splitCommandLine(line: string): string[] {
  const out: string[] = []; let cur = ""; let inQ = false; let any = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === "\\") {
      let n = 0; while (line[i] === "\\") { n++; i++; }
      if (line[i] === "\"") { cur += "\\".repeat(n >> 1); if (n & 1) { cur += "\""; } else { inQ = !inQ; } any = true; }
      else { cur += "\\".repeat(n); i--; any = true; }
    } else if (c === "\"") { inQ = !inQ; any = true; }
    else if ((c === " " || c === "\t") && !inQ) { if (any) { out.push(cur); cur = ""; any = false; } }
    else { cur += c; any = true; }
  }
  if (any) out.push(cur);
  return out;
}
function launcherArgs(): string[] {
  if (process.platform !== "win32") return [];
  try {
    const kernel32 = dlopen("kernel32.dll", {
      OpenProcess: { args: [FFIType.u32, FFIType.i32, FFIType.u32], returns: FFIType.u64 },
      CloseHandle: { args: [FFIType.u64], returns: FFIType.i32 },
      GetCurrentProcess: { args: [], returns: FFIType.u64 },
    });
    const ntdll = dlopen("ntdll.dll", {
      NtQueryInformationProcess: { args: [FFIType.u64, FFIType.u32, FFIType.ptr, FFIType.u32, FFIType.ptr], returns: FFIType.i32 },
    });
    let pid = Number(process.env.ELECTROBUN_LAUNCHER_PID || 0);
    if (!pid) {
      const info = new Uint8Array(48), ret = new Uint32Array(1);
      if (ntdll.symbols.NtQueryInformationProcess(kernel32.symbols.GetCurrentProcess(), 0, ptr(info), 48, ptr(ret)) === 0)
        pid = Number(new DataView(info.buffer).getBigUint64(40, true));
    }
    if (!pid) return [];
    const handle = kernel32.symbols.OpenProcess(0x1000, 0, pid);
    if (!handle) return [];
    try {
      const buf = new Uint8Array(65536), ret = new Uint32Array(1);
      if (ntdll.symbols.NtQueryInformationProcess(handle, 60, ptr(buf), buf.length, ptr(ret)) !== 0) return [];
      const view = new DataView(buf.buffer);
      const length = view.getUint16(0, true);
      const offset = Number(view.getBigUint64(8, true) - BigInt(ptr(buf)));
      if (offset < 0 || offset + length > buf.length) return [];
      const argv = splitCommandLine(new TextDecoder("utf-16le").decode(buf.subarray(offset, offset + length)));
      if (!/launcher(\.exe)?$/i.test(argv[0] ?? "")) return [];
      return argv.slice(1);
    } finally {
      kernel32.symbols.CloseHandle(handle);
    }
  } catch (e) {
    console.warn("launcher args:", e);
    return [];
  }
}
// The arguments to read: the runtime's own after main.js (macOS, Linux, or
// cottontail run by hand), then the launcher's.
const commandArgs = [...process.argv.slice(1).filter((a) => !/main\.js$/i.test(a)), ...launcherArgs()];

// A query string on the command line opens the app on that state, the way
// a link does: launcher.exe "?lat=45.92&lng=7.03&zoom=11&viewMode=3d"
// (or the full https://terrain-viewer.iconem.com/?... link: its query is
// taken). Everything the URL API offers (docs/dev/url-api) works here:
// sources, modes, projects, drawings by URL, bookmarks.
const startQuery = (() => {
  for (const arg of commandArgs) {
    if (/^\?[^\s]+$/.test(arg)) return arg;
    if (/^https?:\/\//.test(arg)) { try { return new URL(arg).search; } catch { /* not a URL */ } }
  }
  return "";
})();
// A project file on the command line is imported the way General Settings'
// Import button does: launcher.exe "C:\path\project.json" (a project
// export, .json or .zip, or a plain sources list). Both arguments can be
// given; the project's own view state wins where they overlap. The first
// existing .json or .zip path is taken, relative to the working directory.
let openFilePath = (() => {
  for (const arg of commandArgs) {
    if (!/\.(json|zip)$/i.test(arg)) continue;
    const path = resolve(arg);
    if (existsSync(path)) return path;
  }
  return "";
})();
// macOS sends Cmd+C, Cmd+V and the rest to the menu bar, and a webview only
// gets them as copy:, paste:... from a menu item that carries the shortcut.
// Electrobun sets no menu of its own, so without this one none of them
// worked, while Copy in the context menu did. Its roles map to the standard
// selectors and go to whatever has the focus, either window's page included.
// The Edit roles come with their shortcuts; the others need an accelerator
// (nativeWrapper.mm, createMenuFromConfig, 2.0.2). The page still sees the
// keys first, so its own Cmd+Z (lib/use-url-state-history.ts) is kept.
// macOS only: on Windows and Linux the same call would draw a menu bar in the
// window, and their webviews have these shortcuts built in.
// An auto-update pushes this to every Mac, so a fault in it must not keep the
// app (and its updater) from starting. An exception here is caught; one in the
// native call, which AppKit runs later on the main thread, would end the
// process, and nothing in JavaScript can catch that. So a marker is written
// before the call and removed ten seconds later, or when the app quits: two
// launches of one build that died in between, and that build starts without the
// menu. It is called once the window exists.
function installMacMenu() {
  if (process.platform !== "darwin") return;
  try {
    const dir = join(homedir(), "Library", "Application Support", bundleInfo.identifier || "com.iconem.terrain-viewer");
    const marker = join(dir, "menu-attempt.json");
    const hash = bundleInfo.hash ?? "";
    let tries = 0;
    try { const m = JSON.parse(readFileSync(marker, "utf8")) as { hash?: string; tries?: number }; if (m.hash === hash) tries = Number(m.tries) || 0; } catch {}
    if (tries >= 2) { console.warn("menu bar: left out, the app stopped right after it at the last two launches"); return; }
    mkdirSync(dir, { recursive: true });
    writeFileSync(marker, JSON.stringify({ hash, tries: tries + 1 }));
    const done = () => { try { rmSync(marker, { force: true }); } catch {} };
    setTimeout(done, 10_000);
    process.on("exit", done);
    setMacMenu();
  } catch (e) {
    console.warn("menu bar:", e);
  }
}
function setMacMenu() {
  ApplicationMenu.setApplicationMenu([
    {
      label: appTitle, // macOS shows the app's name for the first menu, whatever the label
      submenu: [
        { role: "about", label: `About ${appTitle}` },
        { type: "divider" },
        { role: "hide", label: `Hide ${appTitle}`, accelerator: "Command+H" },
        { role: "hideOthers", accelerator: "Command+Option+H" },
        { role: "showAll" },
        { type: "divider" },
        { role: "quit", label: `Quit ${appTitle}`, accelerator: "Command+Q" },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "divider" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      label: "Window",
      submenu: [
        { role: "minimize", accelerator: "Command+M" },
        { role: "zoom" },
        { role: "close", accelerator: "Command+W" },
        { type: "divider" },
        { role: "bringAllToFront" },
      ],
    },
  ]);
}

const mainWindow = new BrowserWindow({
  title: appTitle,
  url: "views://app/index.html" + startQuery,
  frame: {
    width: 1400,
    height: 900,
    x: 100,
    y: 60,
  },
});
installMacMenu();

// Windows draws the generic icon in the title bar: Electrobun registers its
// window class without an icon and its setWindowIcon is a no-op there
// (nativeWrapper.cpp, 2026-10). The taskbar is fine, that comes from the
// exe. So the window gets WM_SETICON from here, through user32 over
// bun:ffi, with the .ico Hutch copies to Resources/app.ico. win.ptr is the
// HWND. Handles are kept for the window's lifetime on purpose.
const keptIcons: unknown[] = [];
function applyWindowIcon(win: BrowserWindow) {
  if (process.platform !== "win32") return;
  try {
    const hwnd = (win as unknown as { ptr?: unknown }).ptr;
    if (!hwnd) return;
    const ico = [join(dirname(process.execPath), "..", "Resources", "app.ico"), join(dirname(process.execPath), "..", "Resources", "app", "views", "app", "favicon.ico")].find((p) => existsSync(p));
    if (!ico) return;
    const user32 = dlopen("user32.dll", {
      LoadImageW: { args: [FFIType.ptr, FFIType.ptr, FFIType.u32, FFIType.i32, FFIType.i32, FFIType.u32], returns: FFIType.ptr },
      SendMessageW: { args: [FFIType.ptr, FFIType.u32, FFIType.u64, FFIType.ptr], returns: FFIType.i64 },
    });
    const wide = Buffer.from(ico + "\0", "utf16le");
    const IMAGE_ICON = 1, LR_LOADFROMFILE = 0x10, LR_DEFAULTSIZE = 0x40, WM_SETICON = 0x80;
    const big = user32.symbols.LoadImageW(null, ptr(wide), IMAGE_ICON, 0, 0, LR_LOADFROMFILE | LR_DEFAULTSIZE);
    const small = user32.symbols.LoadImageW(null, ptr(wide), IMAGE_ICON, 16, 16, LR_LOADFROMFILE);
    if (big) { user32.symbols.SendMessageW(hwnd as never, WM_SETICON, 1n, big); keptIcons.push(big); }
    if (small) { user32.symbols.SendMessageW(hwnd as never, WM_SETICON, 0n, small); keptIcons.push(small); }
  } catch (e) {
    console.warn("window icon:", e);
  }
}
applyWindowIcon(mainWindow);

// Updates, install-on-next-launch: the full build's config points
// release.baseUrl at the rolling GitHub Release (gen-config.mjs), where
// desktop.yml uploads stable-<platform>-update.json and the .tar.zst next
// to the installers. A launch checks the feed; a newer build is downloaded
// in the background and applied (the updater quits and relaunches) at the
// following launch, so nothing interrupts a session. The light build reads
// its own feed (desktop-latest-light); the dev channel never reports updates.
// The launcher does not forward the main process's console, so updater
// lines also go to <channel root>/updater.log, readable after a failed apply.
const updaterLogPath = join(stateDir, "updater.log");
function ulog(...parts: unknown[]) {
  const line = `${new Date().toISOString()} ${parts.map((p) => (typeof p === "string" ? p : JSON.stringify(p))).join(" ")}`;
  console.log("[updater]", line);
  try { appendFileSync(updaterLogPath, line + String.fromCharCode(10)); } catch {}
}

// Tells the page (lib/desktop-bridge.ts), which toasts the milestones and
// shows the state under the version in About. Every Electrobun status entry
// is forwarded as is (checking, update-available, download-progress,
// download-complete, applying, complete, no-update...), plus "ready" and
// "error" from the flow below. The last one is kept and replayed when the
// page asks (host-message "update-status"): the "complete" of a freshly
// applied update fires before the page has loaded.
// checkedAt (ISO) dates an "up to date" answer: it is only as fresh as the
// last check. bytes and total come with the download progress, for the
// page's time left.
type UpdateDetail = { status: string; version?: string; progress?: number; message?: string; light?: boolean; platform?: string; checkedAt?: string; bytes?: number; total?: number };
let lastUpdateDetail: UpdateDetail | null = null;
let feedVersion = "";
function announceUpdate(status: string, version?: string, extra: Partial<UpdateDetail> = {}) {
  // light and platform let the page name the right release and asset for
  // the download size (the light bundle is about 67 MB, the full one 250).
  const detail: UpdateDetail = { status, version: version || feedVersion || undefined, light: docsOnline, platform: `${process.platform === "win32" ? "win" : process.platform === "darwin" ? "macos" : "linux"}-${process.arch === "arm64" ? "arm64" : "x64"}`, ...extra };
  lastUpdateDetail = detail;
  try {
    mainWindow.webview.executeJavascript(`window.dispatchEvent(new CustomEvent("tv-desktop-update", { detail: ${JSON.stringify(detail)} }))`);
  } catch (e) {
    console.warn("announce update:", e);
  }
}
// One check at a time (launch, About, the hourly one). While the feed is
// read, Electrobun's own checking / update-available / no-update entries
// are logged but not forwarded: the outcome is announced once the check
// returns, so a check while a downloaded build waits does not flash
// "Update available" (and its toast) again before "ready".
let checking = false;
let inCheck = false;
async function readFeed() {
  inCheck = true;
  try { return await Updater.checkForUpdate(); } finally { inCheck = false; }
}
async function updateOnLaunch() {
  if (checking) return;
  checking = true;
  try {
    const local = await Updater.getLocalInfo();
    if (!local.baseUrl || local.channel === "dev") { ulog("no feed (baseUrl empty) or dev channel"); return; }
    if (!selfUpdating) { ulog("outside the managed update directory: updates come from the package manager"); return; }
    announceUpdate("checking");
    const info = await readFeed();
    ulog("check", info);
    feedVersion = info.version ?? "";
    if (info.error) { announceUpdate("error", info.error); return; }
    if (info.updateReady) {
      // Apply at most once per downloaded build. If the apply helper fails
      // (the app quits, nothing comes back), the next launch must not quit
      // again four seconds in: it shows the toast instead, and "Restart now"
      // is the user's explicit retry.
      const dir = join(dirname(process.execPath), "..", "..");
      const marker = join(dir, "update-attempted.json");
      let attempted: string | null = null;
      try { attempted = JSON.parse(readFileSync(marker, "utf8")).hash ?? null; } catch {}
      if (attempted === info.hash) {
        ulog("apply of", info.hash, "already attempted once; not retrying automatically");
        announceUpdate("ready", info.version ?? "", lastApplyError ? { message: lastApplyError } : {});
        return;
      }
      try { mkdirSync(dir, { recursive: true }); writeFileSync(marker, JSON.stringify({ hash: info.hash, at: new Date().toISOString() })); } catch (e) { ulog("marker error", String(e)); }
      await applyDownloaded("applying", info.hash);
      ulog("applyUpdate returned");
      return;
    }
    await afterCheck(info);
  } catch (e) {
    ulog("update check failed", String(e));
    announceUpdate("error", String(e));
  } finally {
    checking = false;
  }
}
// What a check found, when nothing waits to be applied: a newer bundle
// (another hash on the feed: the updater compares hashes, so two builds of
// the same day, both 2026.11.25, are told apart) is downloaded, with its
// progress forwarded, and announced "ready"; otherwise "no-update", dated.
async function afterCheck(info: { version?: string; updateAvailable?: boolean; updateReady?: boolean }) {
  if (info.updateReady) { announceUpdate("ready", info.version ?? ""); return; }
  if (info.updateAvailable) {
    announceUpdate("update-available", info.version ?? "");
    await Updater.downloadUpdate();
    if (Updater.updateInfo().updateReady) announceUpdate("ready", info.version ?? "");
    return;
  }
  announceUpdate("no-update", info.version ?? "", { checkedAt: new Date().toISOString() });
}
// About > Check for updates and Restart and install (lib/desktop-bridge.ts).
// A check asked by the user never applies by itself: a newer build is
// downloaded and announced "ready", and installing stays the user's click.
// The hourly check (quiet when there is no feed) is the same: the launch
// check used to be the only one, so an app left open said "up to date" all
// day while newer builds came out.
async function checkNow(periodic = false) {
  if (checking) return;
  checking = true;
  try {
    const local = await Updater.getLocalInfo();
    if (!local.baseUrl || local.channel === "dev") { if (!periodic) announceUpdate("error", "this build has no update feed"); return; }
    if (!selfUpdating) { if (!periodic) announceUpdate("error", "installed outside the app's update folder (winget or portable): update it the way it was installed"); return; }
    // A downloaded build waits: the hourly check leaves it be.
    if (periodic && Updater.updateInfo()?.updateReady) return;
    announceUpdate("checking");
    const info = await readFeed();
    ulog(periodic ? "periodic check" : "manual check", info);
    feedVersion = info.version ?? feedVersion;
    if (info.error) { announceUpdate("error", info.error); return; }
    await afterCheck(info);
  } catch (e) {
    ulog("update check failed", String(e));
    announceUpdate("error", String(e));
  } finally {
    checking = false;
  }
}
setInterval(() => { void checkNow(true); }, 60 * 60 * 1000);
async function applyNow() {
  try {
    // A check first, so a page that only saw an old "ready" (the toast of a
    // previous session, replayed) still applies the downloaded bundle.
    if (!Updater.updateInfo()?.updateReady) await readFeed();
    if (!Updater.updateInfo()?.updateReady) { announceUpdate("error", "no downloaded update to install; use Check for updates"); return; }
    await applyDownloaded("applying on request", Updater.updateInfo().hash);
  } catch (e) {
    ulog("apply failed", String(e));
    announceUpdate("error", undefined, { message: String(e) });
  }
}
// Both ways in (the launch, Restart and install) free the app folder first:
// the local tile service runs node.exe from inside it, and a running program
// there made the swap fail with AccessDenied on Windows, so the old build
// relaunched and offered the same update again, round after round.
async function applyDownloaded(why: string, hash?: string) {
  const freed = await tileService.stopForUpdate();
  ulog(why, hash ?? "", freed ? "" : "(the tile service did not stop; the swap may fail)");
  try {
    await Updater.applyUpdate();
  } catch (e) {
    tileService.resume();
    throw e;
  }
}
// The reason the last apply failed ("Update to 2026.11.25 failed during
// swapping: AccessDenied"), reported at the launch after it, kept for the
// "ready" that follows so the toast says why the update is offered again.
let lastApplyError = "";
Updater.onStatusChange((entry) => {
  ulog(entry.status, entry.message, entry.details ?? "");
  if (entry.status === "error" && entry.message?.includes(" failed during ")) lastApplyError = entry.message;
  if (inCheck && (entry.status === "checking" || entry.status === "update-available" || entry.status === "no-update")) return;
  const d = (entry.details ?? {}) as { progress?: number; version?: string; bytesDownloaded?: number; totalBytes?: number };
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
  announceUpdate(entry.status, d.version, { message: entry.message, progress: num(d.progress), bytes: num(d.bytesDownloaded), total: num(d.totalBytes) });
});
// A beat after the window exists, so the page is there to receive the toast.
setTimeout(() => { void updateOnLaunch(); }, 4000);

const DOCS_SITE = "https://terrain-viewer.iconem.com/docs/";

// Links the app opens in a new tab (target="_blank"): the docs, when bundled
// (views://app/docs/), get their own window; anything on the web (GitHub,
// data providers, the online docs) goes to the system browser rather than
// replacing the map. Two routes land here: Electrobun's "new-window-open"
// event (macOS, Linux), and the page's own host-message "open-external"
// (lib/desktop-bridge.ts), because on Windows the WebView2 wrapper (2.0.2)
// has no new-window handler, so window.open there used to pop WebView2's
// own bare window and the event never fired.
function urlOfNewWindowEvent(event: unknown): string | undefined {
  const detail = (event as { data?: { detail?: unknown } }).data?.detail;
  if (typeof detail === "string") {
    try { return (JSON.parse(detail) as { url?: string }).url ?? detail; } catch { return detail; }
  }
  return (detail as { url?: string } | undefined)?.url;
}
function openUrl(url: string | undefined) {
  if (!url) return;
  if (url.startsWith("views://")) {
    const docsPath = url.match(/^views:\/\/app\/docs\/?(.*)$/)?.[1];
    if (docsOnline && docsPath !== undefined) { Utils.openExternal(DOCS_SITE + docsPath); return; }
    const w = new BrowserWindow({ title: "Terrain Viewer docs", url, frame: { width: 1100, height: 800, x: 140, y: 100 } });
    applyWindowIcon(w);
    // Links inside the bundled docs (GitHub, data providers) go to the browser too.
    w.webview.on("new-window-open", (ev: unknown) => {
      const u = urlOfNewWindowEvent(ev);
      if (u && /^https?:/.test(u)) Utils.openExternal(u);
    });
    w.webview.on("host-message", (ev: unknown) => {
      const msg = (ev as { data?: { detail?: unknown } }).data?.detail as { type?: string; url?: string } | undefined;
      if (msg?.type === "open-external" && msg.url && /^https?:/.test(msg.url)) Utils.openExternal(msg.url);
    });
  } else if (/^https?:/.test(url)) {
    Utils.openExternal(url);
  }
}
mainWindow.webview.on("new-window-open", (event: unknown) => openUrl(urlOfNewWindowEvent(event)));

// The app's fullscreen button uses the HTML Fullscreen API, which in WebView2
// only fills the webview; the window stays. The page reports every change
// through __electrobunSendToHost (FullscreenControlThemed.tsx) and the
// window follows.
mainWindow.webview.on("host-message", (event: unknown) => {
  const msg = (event as { data?: { detail?: unknown } }).data?.detail as { type?: string; on?: boolean; url?: string } | undefined;
  if (msg?.type === "fullscreen") mainWindow.setFullScreen(!!msg.on);
  if (msg?.type === "open-external") openUrl(msg.url);
  if (msg?.type === "apply-update") void applyNow();
  if (msg?.type === "check-update") void checkNow();
  // The page asks at every load; a request after the file was served is the
  // reload that follows the import, so the served copy can go even when the
  // page's "open-file-done" was lost in that reload.
  if (msg?.type === "open-file-request") { if (openFileServed) removeOpenFile(); sendOpenFile(); }
  if (msg?.type === "open-file-done") removeOpenFile();
  // Settings > Tile service, Service (desktop app) (lib/desktop-bridge.ts).
  if (msg?.type === "tile-service-status") reportTileService(tileService.status());
  if (msg?.type === "tile-service-set") void tileService.update(msg as { enabled?: unknown; port?: unknown });
  // lib/landmark-sources.ts asks where the bundled landmark models are: "" in the light build.
  if (msg?.type === "landmarks-local") {
    try { mainWindow.webview.executeJavascript(`window.dispatchEvent(new CustomEvent("tv-desktop-landmarks", { detail: ${JSON.stringify({ url: landmarksUrl })} }))`); } catch (e) { console.warn("landmarks:", e); }
  }
  // The page has loaded (or wants a refresh): replay the latest state.
  if (msg?.type === "update-status" && lastUpdateDetail) {
    const { status, version, ...rest } = lastUpdateDetail;
    announceUpdate(status, version, rest);
  }
});

// OpenCities' landmark models, in the full build only (gen-config.mjs leaves
// landmarks/ out of the light one): a list (opencities.json) and one 29 MB
// file of every model (opencities.bin), of which the page reads one model at a
// time by a Range request (lib/landmark-sources.ts). views:// cannot do that:
// it loads a file whole into memory and answers 200 whatever the Range
// (measured 2026-12-27: 28.9 MB and 3.6 s for one model). So the two files are
// served from here, on a port of this computer the system picks, by Bun.serve,
// where Bun.file(path).slice(a, b) reads only those bytes from disk. 127.0.0.1
// only (no firewall prompt, nothing on the network), these two names only,
// read only. The page asks for the address (host-message "landmarks-local")
// and falls back to the website when it gets none or when a read fails, which
// is also what the light build does. Checked on Windows (cottontail 0.6 and
// 0.7, 2026-12-29); not run on macOS or Linux.
let landmarksUrl = "";
function serveLandmarks() {
  const dir = join(dirname(process.execPath), "..", "Resources", "app", "views", "app", "landmarks");
  if (!existsSync(join(dir, "opencities.bin")) || !existsSync(join(dir, "opencities.json"))) return;
  try {
    // The page is views://app, another origin: a webview may ask leave for the Range header first.
    const cors = {
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "range",
      "access-control-allow-methods": "GET, HEAD, OPTIONS",
      "access-control-allow-private-network": "true",
      "access-control-expose-headers": "content-range, accept-ranges, content-length",
      "access-control-max-age": "86400",
    };
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
        const name = /^\/landmarks\/(opencities\.(?:bin|json))$/.exec(new URL(req.url).pathname)?.[1];
        if (!name || (req.method !== "GET" && req.method !== "HEAD")) return new Response("", { status: 404, headers: cors });
        const file = Bun.file(join(dir, name));
        // no-store: WebView2's cache cannot keep a slice that comes without a validator, and two of
        // 23 slices asked together failed with ERR_CACHE_OPERATION_NOT_SUPPORTED. A read from this
        // disk needs no cache.
        const headers = { ...cors, "content-type": name.endsWith(".json") ? "application/json" : "application/octet-stream", "accept-ranges": "bytes", "cache-control": "no-store" };
        const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.get("range") ?? "");
        if (!range) return new Response(file, { headers });
        const size = file.size, from = Number(range[1]), to = Math.min(range[2] ? Number(range[2]) : size - 1, size - 1);
        if (from > to) return new Response("", { status: 416, headers: { ...cors, "content-range": `bytes */${size}` } });
        return new Response(file.slice(from, to + 1), { status: 206, headers: { ...headers, "content-range": `bytes ${from}-${to}/${size}` } });
      },
    });
    landmarksUrl = `http://127.0.0.1:${server.port}/landmarks/`;
    console.log("landmarks: the bundled models are served at", landmarksUrl);
  } catch (e) {
    console.warn("landmarks: no local server, the page reads the website:", e);
  }
}
serveLandmarks();

// The local tile service (tile-service.ts): off by default, started here at
// launch when the user left it on, its state sent to the page as a
// "tv-desktop-tile-service" event at every change and when the page asks.
function reportTileService(status: TileServiceStatus) {
  try {
    mainWindow.webview.executeJavascript(`window.dispatchEvent(new CustomEvent("tv-desktop-tile-service", { detail: ${JSON.stringify(status)} }))`);
  } catch (e) {
    console.warn("tile service status:", e);
  }
}
const tileService = createTileService({ stateDir, report: reportTileService });
tileService.init();
process.on("exit", () => tileService.shutdown());

// The file from the command line, offered once the page asks for it
// (host-message "open-file-request", lib/desktop-bridge.ts, at every load):
// answered once, so the reload that follows the import does not import it
// again. The page reads it as bytes, the way the Import button reads a File,
// so there is no size cap: the main process puts the file where the page's
// own scheme serves it and sends the address. views://app/ is
// Resources/app/views/app/, read flat from disk when there is no app.asar
// (Electrobun's loadViewsFile), so a hard link (a copy when the file is on
// another volume) in Resources/app/views/app/open/ is a same-origin URL.
// The answer is one "tv-desktop-open-file" event with { name, url, size }
// (or { name, error } when the file cannot be read or placed); the page
// fetches the URL and sends "open-file-done", which removes the link. The
// folder is also emptied at launch, in case a run stopped halfway.
const openFileDir = join(dirname(process.execPath), "..", "Resources", "app", "views", "app", "open");
try { rmSync(openFileDir, { recursive: true, force: true }); } catch {}
let openFileServed = "";
function sendOpenFile() {
  if (!openFilePath) return;
  const path = openFilePath;
  openFilePath = "";
  const name = basename(path);
  const dispatch = (detail: object) => mainWindow.webview.executeJavascript(`window.dispatchEvent(new CustomEvent("tv-desktop-open-file", { detail: ${JSON.stringify(detail)} }))`);
  try {
    const size = statSync(path).size;
    mkdirSync(openFileDir, { recursive: true });
    // A fresh name per launch, so the webview never answers from its cache.
    const served = `${Date.now().toString(36)}${extname(path).toLowerCase()}`;
    const target = join(openFileDir, served);
    try { linkSync(path, target); } catch { copyFileSync(path, target); }
    openFileServed = target;
    dispatch({ name, url: `views://app/open/${served}`, size });
  } catch (e) {
    console.warn("open file:", e);
    try { dispatch({ name, error: String(e) }); } catch {}
  }
}
function removeOpenFile() {
  if (!openFileServed) return;
  try { rmSync(openFileServed, { force: true }); } catch (e) { console.warn("open file cleanup:", e); }
  openFileServed = "";
}

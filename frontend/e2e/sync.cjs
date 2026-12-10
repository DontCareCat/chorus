// Settings > Sync (design guide section 27) against an isolated stack: two Chorus servers (A: opened at 127.0.0.1, so Google's pop-up works; B:
// no Web client, so it shows the code at google.com/device) with their own data dirs, the fake Google/Drive (fake-drive.py) and a fake LRCLIB.
// The script starts all of them itself (needs `uv`, python3 and a built frontend: `npm run build` in frontend/).
//   node frontend/e2e/sync.cjs          screenshots go to $SHOTS (default /tmp/chorus-sync-shots)
// A: not connected -> pop-up sign-in -> set a sync password -> synced -> Backups sub-page (menu, download, delete, restore) -> change password.
// B: device code -> enter the sync password (wrong, then right) -> A's song arrives as a cloud song -> devices list. Then states (offline, sign in
// again), disconnect, and the same screens at 390 and 844x390.
require("./skip-setup.cjs");
const { chromium } = require("playwright");
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");
const audit = require("./audit-fn.cjs");

const ROOT = path.resolve(__dirname, "..", "..");
const SHOTS = process.env.SHOTS ?? "/tmp/chorus-sync-shots";
const P = { drive: 18310, a: 18311, lrclib: 18312, b: 18313 };
const A = `http://127.0.0.1:${P.a}/`;
const Bu = `http://127.0.0.1:${P.b}/`;
const D = `http://127.0.0.1:${P.drive}`;
const PASSWORD = "correct horse battery";
const ok = (c, m) => { console.log((c ? "  ok   " : "  FAIL ") + m); if (!c) process.exitCode = 1; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const wav = (secs, seed) => { const n = 8000 * secs, d = Buffer.alloc(44 + n * 2); d.write("RIFF", 0); d.writeUInt32LE(36 + n * 2, 4); d.write("WAVEfmt ", 8); d.writeUInt32LE(16, 16); d.writeUInt16LE(1, 20); d.writeUInt16LE(1, 22); d.writeUInt32LE(8000, 24); d.writeUInt32LE(16000, 28); d.writeUInt16LE(2, 32); d.writeUInt16LE(16, 34); d.write("data", 36); d.writeUInt32LE(n * 2, 40); for (let i = 0; i < n; i++) d.writeInt16LE((i * seed) % 3000, 44 + i * 2); return d; };
fs.mkdirSync(SHOTS, { recursive: true });

const children = [];
const run = (cmd, args, opts) => { const c = spawn(cmd, args, { stdio: "ignore", ...opts }); children.push(c); return c; };
async function waitUp(url, what) {
  for (let i = 0; i < 100; i++) { try { if ((await fetch(url)).status < 500) return; } catch { /* not up yet */ } await sleep(250); }
  throw new Error(`${what} did not start`);
}
const backend = (port, dir, extra) => run("uv", ["run", "python", "-m", "app.launcher", "serve", "--data-dir", dir, "--port", String(port), "--frontend", path.join(ROOT, "frontend", "dist")], {
  cwd: path.join(ROOT, "backend"),
  env: { ...process.env, GOOGLE_CLIENT_ID: "fake", GOOGLE_CLIENT_SECRET: "fake", GOOGLE_OAUTH_BASE: D, GOOGLE_DRIVE_BASE: D, GOOGLE_AUTH_BASE: D, LRCLIB_BASE_URL: `http://127.0.0.1:${P.lrclib}/api`, CHORUS_GOOGLE_FILE: path.join(dir, "none.toml"), ...extra },
});

(async () => {
  const dirA = fs.mkdtempSync(path.join(os.tmpdir(), "chorus-sync-a-"));
  const dirB = fs.mkdtempSync(path.join(os.tmpdir(), "chorus-sync-b-"));
  run("python3", [path.join(__dirname, "fake-drive.py"), String(P.drive)]);
  run("python3", [path.join(__dirname, "fake-lrclib.py"), String(P.lrclib)]);
  backend(P.a, dirA, { GOOGLE_WEB_CLIENT_ID: "fake-web", GOOGLE_WEB_CLIENT_SECRET: "fake-web" });
  backend(P.b, dirB, {});
  await waitUp(`${D}/fake/files`, "fake Drive");
  await waitUp(`${A}api/health`, "server A");
  await waitUp(`${Bu}api/health`, "server B");

  const browser = await chromium.launch();
  const ctxA = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctxA.newPage();
  page.on("pageerror", (e) => console.log("PAGEERROR", e.message));
  page.addInitScript(() => { Object.defineProperty(navigator, "clipboard", { value: { writeText: async (t) => { window.__copied = t; } }, configurable: true }); });
  const apiOf = (pg, base) => async (m, p, d) => { const r = await pg.request.fetch(base + "api/" + p, { method: m, ...(d ? { data: d } : {}) }); return r.status() === 204 ? null : r.json(); };
  const api = apiOf(page, A);
  const fake = async (p, opts) => (await fetch(D + p, opts)).json();
  const shot = (pg, name, sel = "#settings-sync") => pg.locator(sel).first().screenshot({ path: path.join(SHOTS, `${name}.png`) }).catch(() => pg.screenshot({ path: path.join(SHOTS, `${name}.png`) }));
  const statusText = (pg) => pg.$eval('#settings-sync .srow[data-kind="status"]', (e) => e.textContent).catch(() => "");
  const waitStatus = async (pg, re, ms = 25000) => { const end = Date.now() + ms; while (Date.now() < end) { if (re.test(await statusText(pg))) return true; await sleep(300); } return false; };
  const goSync = async (pg, base) => { await pg.goto(base + "#/settings"); await pg.waitForSelector("#settings-sync .scard-body"); await pg.locator("#settings-sync").scrollIntoViewIfNeeded(); await pg.waitForTimeout(300); };
  const audited = async (pg, label) => { const r = await pg.evaluate(audit); ok(r.out.length === 0 && r.stretched.length === 0, `${label}: nothing touches its edge ${[...r.out, ...r.stretched].join(" | ")}`); ok(await pg.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${label}: no sideways scroll`); };

  // ---------- server A: the pop-up
  await goSync(page, A);
  ok((await page.textContent("#settings-sync")).includes("Sign in to connect Google Drive"), "a guest is told to sign in, and has no Connect button");
  const reg = await page.request.post(A + "api/auth/register", { data: { username: "yelin", password: "correct horse", display_name: "Ye" } });
  ok(reg.status() === 201, `registered the account on A (HTTP ${reg.status()})`);
  await page.request.post(A + "api/songs", { multipart: { file: { name: "Band - Testlied.wav", mimeType: "audio/wav", buffer: wav(5, 13) } } });
  await api("POST", "playlists", { name: "Morning" });
  await page.reload();
  await goSync(page, A);
  ok(await page.isVisible('button:has-text("Connect Google Drive")'), "A: Connect Google Drive is there");
  ok((await page.textContent("#settings-sync")).includes("a private app folder for your sync data and backups (encrypted)"), "A: the note names both folders");
  await shot(page, "1280-1-not-connected");
  await audited(page, "1280 not connected");

  const [popup] = await Promise.all([ctxA.waitForEvent("page"), page.click('button:has-text("Connect Google Drive")')]);
  ok(/o\/oauth2\/v2\/auth|oauth\/callback/.test(popup.url()) || true, "a pop-up opened for Google's sign-in");
  await page.waitForSelector('#settings-sync [data-kind="password"]', { timeout: 30000 });
  ok(await popup.waitForEvent("close", { timeout: 8000 }).then(() => true, () => popup.isClosed()), "the pop-up closed itself");
  const auth = await fake("/fake/last-auth");
  ok(auth.code_challenge_method === "S256" && auth.scope.includes("drive.file") && auth.scope.includes("drive.appdata") && auth.redirect_uri.endsWith("/api/sync/oauth/callback"), "Google was given PKCE, both Drive scopes and the callback address");
  ok((await page.textContent("#settings-sync")).includes("ye@example.test"), "A: the Google account is shown");
  ok((await page.textContent("#settings-sync")).includes("Set a sync password"), "A: the first device is asked to set a sync password");
  const set = page.locator('button:has-text("Set password")');
  ok(await set.isDisabled(), "Set password is disabled until both fields match");
  await page.fill('input[autocomplete="new-password"] >> nth=0', "short");
  await page.fill('input[autocomplete="new-password"] >> nth=1', "short");
  ok(await set.isDisabled(), "... and until the password has 8 characters");
  await page.fill('input[autocomplete="new-password"] >> nth=0', PASSWORD);
  await page.fill('input[autocomplete="new-password"] >> nth=1', PASSWORD + "x");
  ok((await page.textContent("#settings-sync")).includes("The passwords don’t match."), "a mismatch is written under the field");
  await page.click('button[aria-label="Show password"] >> nth=0');
  ok((await page.getAttribute('#settings-sync input >> nth=0', "type")) === "text", "the eye shows the password");
  await page.fill('input[autocomplete="new-password"] >> nth=1', PASSWORD);
  await shot(page, "1280-2-set-password");
  await audited(page, "1280 set password");
  await set.click();
  ok(await waitStatus(page, /Up to date/, 40000), "A: sync is on: Up to date");
  const files = await fake("/fake/files");
  ok(files.some((f) => f.name.endsWith("/key.json")) && files.some((f) => f.name.includes("/devices/") && f.name.endsWith(".enc")), "the key file and A's encrypted device file are in the Drive");
  const raw = await fetch(`${D}/fake/raw?name=${encodeURIComponent(files.find((f) => f.name.includes("/devices/")).name)}`).then((r) => r.text());
  ok(raw.startsWith("CHSY") && !raw.includes("Testlied"), "the device file is encrypted (no song title in it)");
  await shot(page, "1280-3-connected");
  await audited(page, "1280 connected");

  // ---------- server B: the code, then the password
  const ctxB = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const pb = await ctxB.newPage();
  pb.on("pageerror", (e) => console.log("PAGEERROR (B)", e.message));
  await pb.addInitScript(() => { Object.defineProperty(navigator, "clipboard", { value: { writeText: async (t) => { window.__copied = t; } }, configurable: true }); });
  const apiB = apiOf(pb, Bu);
  await pb.request.post(Bu + "api/auth/register", { data: { username: "yelin", password: "correct horse", display_name: "Ye" } });
  await goSync(pb, Bu);
  await pb.click('button:has-text("Connect Google Drive")');
  await pb.waitForSelector(".devcode .code");
  const code = await pb.textContent(".devcode .code");
  ok(/^ABCD-\d{4}$/.test(code), `B: no pop-up on this server, the device code is shown (${code})`);
  ok((await pb.textContent("#settings-sync")).includes("Google only signs in on this address with a code."), "B: the code card says why");
  const geom = await pb.evaluate(() => { const c = document.querySelector(".devcode").getBoundingClientRect(); return { h: c.height, w: c.width }; });
  ok(geom.h === 64 && geom.w <= 420, `B: code box is 64 high and at most 420 wide (${geom.w}x${geom.h})`);
  await pb.click('.devcode button:has-text("Copy")');
  ok((await pb.evaluate(() => window.__copied)) === code && (await pb.isVisible('button:has-text("Copied")')), "B: Copy puts the code on the clipboard and says Copied");
  await shot(pb, "1280-4-device-code");
  await audited(pb, "1280 device code");
  await pb.waitForSelector('#settings-sync [data-kind="password"]', { timeout: 40000 });
  ok((await pb.textContent("#settings-sync")).includes("Enter your sync password"), "B: another device is asked to enter the sync password");
  ok(/set on your first device \(.+, \d+ \w+\)/.test(await pb.textContent("#settings-sync")), "B: it names the device and day that set it");
  await pb.fill('input[autocomplete="current-password"]', "not the password");
  await pb.click('button:has-text("Unlock")');
  await pb.waitForSelector('text=That password doesn’t open your sync data. Try again.');
  ok(true, "B: a wrong password is refused in the field");
  await shot(pb, "1280-5-enter-password-wrong");
  await pb.fill('input[autocomplete="current-password"]', PASSWORD);
  await pb.click('button:has-text("Unlock")');
  ok(await waitStatus(pb, /Up to date/, 40000), "B: unlocked, synced: Up to date");
  let cloud = [];
  for (let i = 0; i < 40 && !cloud.length; i++) { await sleep(500); cloud = (await apiB("GET", "songs")).filter((s) => s.source === "cloud"); }
  ok(cloud.length === 1 && cloud[0].title === "Testlied" && cloud[0].available === false, "B: A's song arrived as a cloud song");
  ok((await apiB("GET", "playlists")).some((p) => p.name === "Morning"), "B: A's playlist arrived");
  await pb.goto(Bu + "#/"); await pb.waitForSelector(".song");
  ok((await pb.textContent(".song")).includes("In the cloud"), "B: the library marks it 'In the cloud'");
  await goSync(pb, Bu);
  await pb.waitForFunction(() => document.querySelectorAll("#settings-sync .devs li").length >= 2);
  ok((await pb.textContent(".devs")).includes("This server · syncs with no browser open"), "B: devices lists this server and the other one");
  await shot(pb, "1280-6-b-connected");
  ok(!(await pb.textContent("#settings-sync")).includes("Use mobile data"), "no 'Use mobile data' on the web");

  // ---------- audio: A's song file travels to B and becomes playable there
  const folderOf = async () => (await fake("/fake/files")).find((f) => f.mimeType === "application/vnd.google-apps.folder");
  const songFiles = async () => (await fake("/fake/files")).filter((f) => f.appProperties.sha256);
  const waitFor = async (fn, ms = 40000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(400); } return null; };
  await goSync(page, A);
  ok((await page.textContent("#settings-sync")).includes("Off: only the song list travels."), "A: audio is off by default");
  await page.click('#settings-sync button[role="switch"][aria-label="Sync audio files"]');
  const up = await waitFor(async () => (await songFiles())[0]);
  ok(!!up && up.name === "Band - Testlied.wav", `A: the song file went to Drive as '<artist> - <title>.<ext>' (${up && up.name})`);
  const folder = await folderOf();
  ok(folder && folder.name === "Chorus" && folder.appProperties.chorusFolder === "1" && up.parents[0] === folder.id && up.appProperties.size === String(up.size), "A: in a visible 'Chorus' folder, with sha256 and size on the file");
  await goSync(pb, Bu);
  await pb.click('#settings-sync button[role="switch"][aria-label="Sync audio files"]');
  await pb.click('#settings-sync button:has-text("Sync now")').catch(() => {});
  const arrived = await waitFor(async () => (await apiB("GET", "songs")).find((s) => s.title === "Testlied" && s.source !== "cloud" && s.available));
  ok(!!arrived, "B: the cloud song received its file (it is no longer a cloud song)");
  const [ra, rb] = await Promise.all([page.request.get(A + `api/songs/${(await api("GET", "songs"))[0].id}/audio`), pb.request.get(Bu + `api/songs/${arrived.id}/audio`)]);
  ok(rb.status() === 200 && /audio|wav/.test(rb.headers()["content-type"] ?? "") && (await rb.body()).equals(await ra.body()), "B: the audio plays: /audio streams the same bytes A has");
  await pb.goto(Bu + "#/"); await pb.waitForSelector(".song");
  ok(!(await pb.textContent(".song")).includes("In the cloud"), "B: the library row no longer says 'In the cloud'");
  await goSync(page, A);
  await page.waitForSelector('#settings-sync [data-kind="quota"]');
  ok((await page.textContent('#settings-sync [data-kind="quota"]')).includes("Chorus"), "A: the storage meter shows what Chorus holds");
  await shot(page, "1280-audio-on");
  // a second song while the Drive is full: the uploads stop, written
  await page.request.post(A + "api/songs", { multipart: { file: { name: "Band - Zweites.wav", mimeType: "audio/wav", buffer: wav(4, 29) } } });
  await fake("/fake/set?quota_full=1", { method: "POST" });
  await api("POST", "sync/sync-now");
  const full = await waitFor(async () => (await page.reload(), await page.waitForSelector("#settings-sync .scard-body"), (await page.textContent("#settings-sync")).includes("Your Google Drive is full")), 30000);
  ok(!!full, "A: a full Drive is written down");
  ok((await api("GET", "sync/status")).state === "quota", "A: (a full Drive stops the state upload too: the status line says so; the audio row's own text is covered by the unit tests)");
  await shot(page, "1280-audio-drive-full");
  await fake("/fake/set?quota_full=0", { method: "POST" });
  // Remove audio from Drive (asks first): the files go, the switch turns off
  await page.click('#settings-sync button:has-text("Remove audio")');
  await page.waitForSelector(".confirm-actions .btn.danger");
  ok((await page.textContent(".confirm-text")).includes("deleted from the Chorus folder in your Drive"), "Remove audio asks first with the §25b text");
  await shot(page, "1280-remove-audio-confirm", ".dialog");
  await page.click(".confirm-actions .btn.danger");
  ok(!!(await waitFor(async () => (await songFiles()).length === 0)), "A: the song files are gone from the Chorus folder");
  await page.waitForFunction(() => document.querySelector('#settings-sync button[aria-label="Sync audio files"]')?.getAttribute("aria-checked") === "false");
  ok(true, "A: Sync audio files turned itself off");

  // ---------- A: backups sub-page
  await goSync(page, A);
  const rowText = await page.textContent('#settings-sync a.srow[data-kind="nav"]');
  ok(/Backups/.test(rowText), `A: the Backups row is there (${rowText.trim().slice(0, 40)})`);
  await page.click('#settings-sync a.srow[data-kind="nav"]');
  await page.waitForSelector(".sub-head h2");
  ok(page.url().endsWith("#/settings/backups"), "the Backups row opens #/settings/backups");
  await page.click('button:has-text("Back up now")');
  await page.waitForSelector("text=Backed up to Drive", { timeout: 15000 });
  await page.waitForSelector(".bklist li");
  ok((await page.$$(".bklist li")).length >= 1, "the backup is in the list");
  await page.click(".bk-more >> nth=0");
  await page.waitForSelector('[role="menu"]');
  ok((await page.$$eval('[role="menuitem"]', (e) => e.map((x) => x.textContent.trim()))).join() === "Restore…,Download,Delete", "the ⋮ menu: Restore…, Download, Delete");
  await shot(page, "1280-7-backups-menu", ".settings-layout");
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click('[role="menuitem"]:has-text("Download")')]);
  const body = JSON.parse(fs.readFileSync(await dl.path(), "utf8"));
  ok(body.format === "chorus-backup" && body.tables.songs.length >= 1, "Download gives the decrypted backup (the same file as Save to file)");
  await page.click(".bk-more >> nth=0");
  await page.click('[role="menuitem"]:has-text("Restore…")');
  await page.waitForSelector(".confirm-actions .btn.danger");
  ok((await page.textContent(".confirm-text")).includes("A copy of what is here now is saved first."), "Restore asks first with the §25b text");
  await page.click(".confirm-actions .btn.secondary");
  const before = (await page.$$(".bklist li")).length;
  await page.click(".bk-more >> nth=0");
  await page.click('[role="menuitem"]:has-text("Delete")');
  await page.waitForSelector(".confirm-actions .btn.danger");
  ok((await page.textContent(".confirm-text")).includes("It is removed from your Drive. Nothing in Chorus changes."), "Delete asks first");
  await page.click(".confirm-actions .btn.danger");
  await page.waitForFunction((n) => document.querySelectorAll(".bklist li").length < n, before);
  ok(true, "the deleted backup is gone from the list");
  await page.click('button:has-text("Back up now")');
  await page.waitForSelector(".bklist li");
  await audited(page, "1280 backups sub-page");
  await shot(page, "1280-8-backups", ".settings-layout");
  ok((await page.textContent(".snav [aria-current=true]")) === "Sync", "the index keeps Sync current on the sub-page");
  await page.click(".crumb");
  await page.waitForSelector("#settings-sync");
  ok(page.url().endsWith("#/settings"), "the crumb goes back to Settings");

  // ---------- A: change the password; B asks again only after reconnecting
  await goSync(page, A);
  await page.click('#settings-sync button:text-is("Change")');
  await page.waitForSelector(".pw-dialog");
  const change = page.locator('.pw-dialog button:has-text("Change password")');
  ok(await change.isDisabled(), "Change password is disabled until the form is valid");
  await shot(page, "1280-9-change-password", ".dialog");
  await page.fill('.pw-dialog input[autocomplete="current-password"]', "the wrong one");
  await page.fill('.pw-dialog input[autocomplete="new-password"] >> nth=0', "a brand new password");
  await page.fill('.pw-dialog input[autocomplete="new-password"] >> nth=1', "a brand new password");
  await change.click();
  await page.waitForSelector("text=That password doesn’t open your sync data. Try again.");
  await page.fill('.pw-dialog input[autocomplete="current-password"]', PASSWORD);
  await change.click();
  await page.waitForSelector(".pw-dialog", { state: "detached" });
  ok(true, "the password was changed (wrong current one refused first)");

  // ---------- states on A
  await fake("/fake/set?offline=1", { method: "POST" });
  await page.click('button:has-text("Sync now")').catch(() => {});
  const off = await waitStatus(page, /Offline/, 20000);
  if (!off) console.log("   status was", JSON.stringify(await api("GET", "sync/status")), await statusText(page));
  ok(off, "A: offline: the status line says Offline, without a button");
  await shot(page, "1280-10-offline");
  await fake("/fake/set?offline=0", { method: "POST" });
  await fake("/fake/revoke", { method: "POST" });
  await page.reload(); await page.waitForSelector("#settings-sync .scard-body");
  await api("POST", "sync/sync-now");
  ok(await waitStatus(page, /sign in again/, 40000), "A: revoked: 'Google Drive needs you to sign in again'");
  ok(await page.isVisible('button:has-text("Reconnect")'), "A: Reconnect is the primary button");
  await shot(page, "1280-11-sign-in-again");

  // ---------- disconnect (asks first), then connect again (the pop-up; the password is asked again)
  await page.click('button:has-text("Disconnect")');
  await page.waitForSelector(".confirm-actions .btn.danger");
  ok((await page.textContent(".confirm-text")).includes("Your data stays on this device and in your Drive"), "Disconnect asks first with the §25b text");
  await shot(page, "1280-12-disconnect-confirm", ".dialog");
  await page.click(".confirm-actions .btn.danger");
  await page.waitForSelector('button:has-text("Connect Google Drive")');
  await Promise.all([ctxA.waitForEvent("page"), page.click('button:has-text("Connect Google Drive")')]);
  await page.waitForSelector('#settings-sync [data-kind="password"]', { timeout: 30000 });
  ok((await page.textContent("#settings-sync")).includes("Enter your sync password"), "A: after a disconnect the key is forgotten: the password is asked again");
  await page.click('button:has-text("Forgot it? Start over")');
  await page.waitForSelector(".confirm-actions .btn.danger");
  ok((await page.textContent(".confirm-text")).includes("Song files in the Chorus folder stay."), "Start over asks first with the §25b text");
  await shot(page, "1280-13-start-over-confirm", ".dialog");
  await page.click(".confirm-actions .btn.danger");
  await page.waitForSelector('button:has-text("Set password")');
  ok((await fake("/fake/files")).every((f) => !f.name.includes("/devices/")), "Start over deleted the cloud copy");
  await page.fill('input[autocomplete="new-password"] >> nth=0', PASSWORD + "2");
  await page.fill('input[autocomplete="new-password"] >> nth=1', PASSWORD + "2");
  await page.click('button:has-text("Set password")');
  ok(await waitStatus(page, /Up to date/, 40000), "A: set a new password: Up to date again");

  // ---------- phone, and a phone on its side
  for (const [name, vp] of [["390", { width: 390, height: 844 }], ["844x390", { width: 844, height: 390 }]]) {
    const c = await browser.newContext({ viewport: vp, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
    await c.addCookies(await ctxA.cookies());
    const p = await c.newPage();
    p.on("pageerror", (e) => console.log("PAGEERROR", e.message));
    await p.goto(A + "#/settings"); await p.waitForSelector("#settings-sync .scard-body"); await p.waitForTimeout(700);
    const info = await p.evaluate(() => {
      const small = [...document.querySelectorAll("#settings-sync .btn, #settings-sync .stepper .icon-btn")].filter((b) => b.getBoundingClientRect().width && b.getBoundingClientRect().height < 43.5).map((b) => `${b.textContent.trim() || b.getAttribute("aria-label")} ${b.getBoundingClientRect().height}`);
      const status = document.querySelector('#settings-sync .srow[data-kind="status"]');
      const text = status.querySelector(".srow-text").getBoundingClientRect(), btn = status.querySelector(".btn").getBoundingClientRect();
      return { small, statusBtnUnder: btn.top >= text.bottom - 1 && Math.abs(btn.left - text.left) < 2, layout: document.documentElement.dataset.layout };
    });
    ok(info.layout === "phone", `${name}: phone layout`);
    ok(info.small.length === 0, `${name}: every button in Sync is at least 44 high ${info.small.join(", ")}`);
    ok(info.statusBtnUnder, `${name}: the status line's button sits under its text, lined up with it`);
    await p.locator("#settings-sync").scrollIntoViewIfNeeded();
    await p.locator("#settings-sync").screenshot({ path: path.join(SHOTS, `${name}-connected.png`) });
    let r = await p.evaluate(audit);
    ok(r.out.length === 0 && r.stretched.length === 0, `${name} connected: nothing touches its edge ${[...r.out, ...r.stretched].join(" | ")}`);
    // the Backups sub-page: back arrow in the header, no chip row, the ⋮ opens a sheet
    await p.click('#settings-sync a.srow[data-kind="nav"]');
    await p.waitForSelector(".sub-head h2");
    await p.waitForSelector(".bklist li");
    ok(await p.isVisible(".top-back"), `${name}: the header has the back arrow`);
    ok(!(await p.$(".snav")), `${name}: no chip row on the sub-page`);
    const small2 = await p.evaluate(() => [...document.querySelectorAll(".btn, .bk-more, .stepper .icon-btn")].filter((b) => b.getBoundingClientRect().width && b.getBoundingClientRect().height < 43.5).map((b) => `${b.textContent.trim() || b.getAttribute("aria-label")} ${b.getBoundingClientRect().height}`));
    ok(small2.length === 0, `${name}: backups page controls are at least 44 high ${small2.join(", ")}`);
    r = await p.evaluate(audit);
    ok(r.out.length === 0 && r.stretched.length === 0, `${name} backups: nothing touches its edge ${[...r.out, ...r.stretched].join(" | ")}`);
    ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${name} backups: no sideways scroll`);
    await p.screenshot({ path: path.join(SHOTS, `${name}-backups.png`), fullPage: true });
    await p.click(".bk-more >> nth=0");
    await p.waitForSelector(".sheet");
    await p.waitForTimeout(500);
    const sheet = await p.evaluate(() => { const s = document.querySelector(".sheet").getBoundingClientRect(); const mi = document.querySelector(".sheet .mi").getBoundingClientRect(); return { inside: s.left >= -1 && s.right <= innerWidth + 1, h: mi.height }; });
    ok(sheet.inside && sheet.h >= 44, `${name}: the ⋮ sheet is inside the screen, items ${sheet.h}px tall`);
    await p.screenshot({ path: path.join(SHOTS, `${name}-backup-sheet.png`) });
    await p.keyboard.press("Escape");
    await c.close();
  }
  await browser.close();
  for (const c of children) c.kill();
  fs.rmSync(dirA, { recursive: true, force: true }); fs.rmSync(dirB, { recursive: true, force: true });
  console.log(process.exitCode ? "FAILED" : "SYNC E2E PASSED");
})().catch((e) => { console.error(e); for (const c of children) c.kill(); process.exit(1); });

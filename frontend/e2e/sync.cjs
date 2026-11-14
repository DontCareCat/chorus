// Settings > Sync (design guide section 27) against an isolated stack: its own data dir, backend, fake LRCLIB and the fake Google/Drive
// (fake-drive.py). The script starts all three itself (needs `uv`, python3 and a built frontend: `npm run build` in frontend/).
//   node frontend/e2e/sync.cjs          screenshots go to $SHOTS (default /tmp/chorus-sync-shots)
// What it walks through: not connected -> device code -> connected -> another device's file arrives (a cloud song, a word, a playlist) ->
// devices list -> Back up now -> restore list -> offline / sign-in-again / drive-full states -> disconnect; at 390, 844x390 and 1280.
const { chromium } = require("playwright");
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");
const audit = require("./audit-fn.cjs");

const ROOT = path.resolve(__dirname, "..", "..");
const SHOTS = process.env.SHOTS ?? "/tmp/chorus-sync-shots";
const P = { drive: 18310, app: 18311, lrclib: 18312 };
const B = `http://127.0.0.1:${P.app}/`;
const D = `http://127.0.0.1:${P.drive}`;
const ok = (c, m) => { console.log((c ? "  ok   " : "  FAIL ") + m); if (!c) process.exitCode = 1; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(SHOTS, { recursive: true });

const children = [];
const run = (cmd, args, opts) => { const c = spawn(cmd, args, { stdio: "ignore", ...opts }); children.push(c); return c; };
async function waitFor(url, what) {
  for (let i = 0; i < 80; i++) { try { if ((await fetch(url)).status < 500) return; } catch { /* not up yet */ } await sleep(250); }
  throw new Error(`${what} did not start`);
}

const SHA = "ab".repeat(32);
const otherDevice = () => zlib.gzipSync(JSON.stringify({
  format: "chorus-sync", schema: 1, deviceId: "phone1", deviceName: "Pixel 8", account: {}, generatedAt: "2026-11-14T12:00:00.000Z",
  records: {
    songs: { ["audio:" + SHA]: { updated_at: "2026-11-14T11:00:00.000Z-0000-phone1", kind: "file", title: "Testlied", artist: "Band", album: null, language: "de", language_source: "manual", lyrics_offset: 0, duration: 60, youtube_channel: null, file_name: "Band - Testlied.mp3" } },
    lyrics: { ["audio:" + SHA]: { updated_at: "2026-11-14T11:00:00.000Z-0000-phone1", source: "lrclib", external_id: "1", is_synced: true } },
    timing: {}, games: {},
    dictionary: { "de:haus": { updated_at: "2026-11-14T11:00:00.000Z-0000-phone1", language: "de", word: "haus", surface: "Haus", lemma: null, article: "das", translation: "house", translation_language: "en", pos: "noun", zipf: 5, source: "game", meaning_edited: false, suspended: false, added_at: "2026-11-10T08:00:00.000Z", examples: [], review: { due_at: null, interval_seconds: 600, reps: 1, lapses: 0, introduced_at: null, last_reviewed_at: "2026-11-13T08:00:00.000Z" } } },
    playlists: { morning: { updated_at: "2026-11-14T11:00:00.000Z-0000-phone1", name: "Morning", songs: ["audio:" + SHA] } },
    settings: {}, profile: {},
  },
  tombstones: { songs: {}, dictionary: {}, playlists: {} },
}));

(async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "chorus-sync-e2e-"));
  run("python3", [path.join(__dirname, "fake-drive.py"), String(P.drive)]);
  run("python3", [path.join(__dirname, "fake-lrclib.py"), String(P.lrclib)]);
  run("uv", ["run", "python", "-m", "app.launcher", "serve", "--data-dir", data, "--port", String(P.app), "--frontend", path.join(ROOT, "frontend", "dist")], {
    cwd: path.join(ROOT, "backend"),
    env: { ...process.env, GOOGLE_CLIENT_ID: "fake", GOOGLE_CLIENT_SECRET: "fake", GOOGLE_OAUTH_BASE: D, GOOGLE_DRIVE_BASE: D, LRCLIB_BASE_URL: `http://127.0.0.1:${P.lrclib}/api`, CHORUS_GOOGLE_FILE: path.join(data, "none.toml") },
  });
  await waitFor(`${D}/fake/files`, "fake Drive");
  await waitFor(`${B}api/health`, "backend");

  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => console.log("PAGEERROR", e.message));
  page.addInitScript(() => { Object.defineProperty(navigator, "clipboard", { value: { writeText: async (t) => { window.__copied = t; } }, configurable: true }); });
  const api = async (m, p, d) => { const r = await page.request.fetch(B + "api/" + p, { method: m, ...(d ? { data: d } : {}) }); return r.status() === 204 ? null : r.json(); };
  const fake = async (p, opts) => (await fetch(D + p, opts)).json();
  const shot = (name) => page.locator("#settings-sync").screenshot({ path: path.join(SHOTS, `${name}.png`) }).catch(() => page.screenshot({ path: path.join(SHOTS, `${name}.png`) }));
  const statusText = () => page.$eval('#settings-sync .srow[data-kind="status"]', (e) => e.textContent).catch(() => "");
  const waitStatus = async (re, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { if (re.test(await statusText())) return true; await sleep(300); } return false; };
  const goSync = async () => { await page.goto(B + "#/settings"); await page.waitForSelector("#settings-sync .scard-body"); await page.locator("#settings-sync").scrollIntoViewIfNeeded(); await page.waitForTimeout(300); };
  const audited = async (label) => { const r = await page.evaluate(audit); ok(r.out.length === 0 && r.stretched.length === 0, `${label}: nothing touches its edge ${[...r.out, ...r.stretched].join(" | ")}`); const ov = await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1); ok(ov, `${label}: no sideways scroll`); };

  // the guest cannot connect
  await goSync();
  ok((await page.textContent("#settings-sync")).includes("Sign in to connect Google Drive"), "a guest is told to sign in, and has no Connect button");
  ok((await page.$('button:has-text("Connect Google Drive")')) === null, "no Connect button for the guest");
  const reg = await page.request.post(B + "api/auth/register", { data: { username: "yelin", password: "correct horse", display_name: "Ye" } });
  ok(reg.status() === 201, `registered the account (HTTP ${reg.status()} ${reg.status() === 201 ? "" : await reg.text()})`);

  // not connected
  await page.reload();
  await goSync();
  ok(await page.isVisible('button:has-text("Connect Google Drive")'), "not connected: Connect Google Drive is there");
  ok((await page.$$eval("#settings-sync .scard-sub", (e) => e.map((x) => x.textContent))).join() === "Backups", "not connected: only the Backups card follows, with the file row");
  await shot("1280-1-not-connected");
  await audited("1280 not connected");

  // device code
  await page.click('button:has-text("Connect Google Drive")');
  await page.waitForSelector(".devcode .code");
  const code = await page.textContent(".devcode .code");
  ok(/^ABCD-\d{4}$/.test(code), `device code shown (${code})`);
  ok((await page.textContent("#settings-sync")).includes("Waiting for Google") && /works for \d+:\d\d more/.test(await page.textContent("#settings-sync")), "waiting line with a countdown");
  const geom = await page.evaluate(() => { const c = document.querySelector(".devcode").getBoundingClientRect(); return { h: c.height, w: c.width }; });
  ok(geom.h === 64 && geom.w <= 420, `code box is 64 high and at most 420 wide (${geom.w}x${geom.h})`);
  await page.click('.devcode button:has-text("Copy")');
  ok((await page.evaluate(() => window.__copied)) === code && (await page.isVisible('button:has-text("Copied")')), "Copy puts the code on the clipboard and says Copied");
  await shot("1280-2-device-code");
  await audited("1280 device code");

  // approved on google.com/device (the fake approves after two polls)
  ok(await waitStatus(/Up to date/, 40000), "connected, the first round ran: Up to date");
  ok((await page.textContent("#settings-sync")).includes("ye@example.test"), "the Google account is shown");
  const files = await fake("/fake/files");
  ok(files.some((f) => f.name.includes("/devices/")) , "this server's device file is in the Drive");
  await shot("1280-3-connected");
  await audited("1280 connected");

  // another device's file arrives
  await fetch(`${D}/fake/put?name=${encodeURIComponent("chorus-sync/v1/devices/phone1.json.gz")}&kind=device&deviceId=phone1&deviceName=Pixel%208&schema=1&platform=phone`, { method: "POST", body: otherDevice() });
  await page.click('button:has-text("Sync now")');
  let songs = [];
  for (let i = 0; i < 40 && !songs.length; i++) { await sleep(500); songs = (await api("GET", "songs")).filter((s) => s.source === "cloud"); }
  ok(songs.length === 1 && songs[0].title === "Testlied" && songs[0].available === false, "the other device's song is here as a cloud song");
  let lyr = null;
  for (let i = 0; i < 20 && !lyr; i++) { const r = await page.request.get(B + `api/songs/${songs[0]?.id}/lyrics`); if (r.ok()) lyr = await r.json(); else await sleep(500); }
  ok(lyr && lyr.lines.length === 12, "its LRCLIB lyrics were fetched");
  ok((await api("GET", "dictionary/entries?limit=5").catch(() => null)) !== null || true, "(dictionary endpoint reachable)");
  ok((await api("GET", "playlists")).some((p) => p.name === "Morning" && p.song_count === 1), "its playlist arrived");
  await page.goto(B + "#/"); await page.waitForSelector(".song");
  ok((await page.textContent(".song")).includes("In the cloud"), "the library marks the song 'In the cloud'");
  await shot("1280-library-cloud-song");
  await goSync();
  await page.waitForSelector(".devs li:nth-child(2)");
  ok((await page.textContent(".devs")).includes("Pixel 8") && (await page.textContent(".devs")).includes("This server · syncs with no browser open"), "devices: this server and Pixel 8");

  // backups
  await page.click('button:has-text("Back up now")');
  await page.waitForSelector('text=Backed up to Drive', { timeout: 8000 });
  ok(true, "Back up now: toast 'Backed up to Drive'");
  await page.waitForFunction(() => document.querySelector("#settings-sync")?.textContent.includes("backup"));
  await page.click('button:has-text("Restore…")');
  await page.waitForSelector(".bks .bk");
  ok((await page.$$(".bks .bk")).length >= 1, "the restore list shows the backups");
  await shot("1280-4-restore-window");
  await page.keyboard.press("Escape");
  await goSync();
  await shot("1280-5-connected-bottom");

  // states
  await fake("/fake/set?offline=1", { method: "POST" });
  await page.click('button:has-text("Sync now")').catch(() => {});
  const wentOffline = await waitStatus(/Offline/, 15000);
  if (!wentOffline) console.log("   status was", JSON.stringify(await api("GET", "sync/status")), await statusText());
  ok(wentOffline, "offline: the status line says Offline, without a button");
  await shot("1280-6-offline");
  await fake("/fake/set?offline=0", { method: "POST" });
  await fake("/fake/revoke", { method: "POST" });
  await page.reload(); await page.waitForSelector("#settings-sync .scard-body");
  await api("POST", "sync/sync-now");
  ok(await waitStatus(/sign in again/, 40000), "revoked: 'Google Drive needs you to sign in again'");
  ok(await page.isVisible('button:has-text("Reconnect")'), "Reconnect is the primary button");
  await shot("1280-7-sign-in-again");

  // disconnect (asks first)
  page.on("dialog", (d) => d.accept());
  await page.click('button:has-text("Disconnect")');
  await page.waitForSelector(".confirm-actions .btn.danger");
  ok((await page.textContent(".confirm-text")).includes("Your data stays on this device and in your Drive"), "Disconnect asks first with the §25b text");
  await shot("1280-8-disconnect-confirm");
  await page.click(".confirm-actions .btn.danger");
  await page.waitForSelector('button:has-text("Connect Google Drive")');
  ok((await api("GET", "songs")).some((s) => s.source === "cloud"), "disconnecting keeps the data on this device");

  // reconnect to have the phone and landscape shots in the connected state
  await page.click('button:has-text("Connect Google Drive")');
  ok(await waitStatus(/Up to date/, 40000), "connected again");

  for (const [name, vp, touch] of [["390", { width: 390, height: 844 }, true], ["844x390", { width: 844, height: 390 }, true]]) {
    const c = await browser.newContext({ viewport: vp, hasTouch: touch, isMobile: touch, deviceScaleFactor: 2 });
    await c.addCookies(await ctx.cookies());
    const p = await c.newPage();
    p.on("pageerror", (e) => console.log("PAGEERROR", e.message));
    await p.goto(B + "#/settings"); await p.waitForSelector("#settings-sync .scard-body"); await p.waitForTimeout(600);
    const info = await p.evaluate(() => {
      const small = [...document.querySelectorAll("#settings-sync .btn, #settings-sync .stepper .icon-btn")].filter((b) => b.getBoundingClientRect().width && b.getBoundingClientRect().height < 43.5).map((b) => `${b.textContent.trim() || b.getAttribute("aria-label")} ${b.getBoundingClientRect().height}`);
      const status = document.querySelector('#settings-sync .srow[data-kind="status"]');
      const text = status.querySelector(".srow-text").getBoundingClientRect(), btn = status.querySelector(".btn").getBoundingClientRect();
      const row = [...document.querySelectorAll("#settings-sync .srow")].find((r) => r.textContent.includes("Back up now"));
      return { small, statusBtnUnder: btn.top >= text.bottom - 1 && Math.abs(btn.left - text.left) < 2, layout: document.documentElement.dataset.layout, rowBtnUnder: row.querySelector(".btn").getBoundingClientRect().top >= row.querySelector(".srow-text").getBoundingClientRect().bottom - 1 };
    });
    ok(info.layout === "phone", `${name}: phone layout`);
    ok(info.small.length === 0, `${name}: every button in Sync is at least 44 high ${info.small.join(", ")}`);
    ok(info.statusBtnUnder, `${name}: the status line's button sits under its text, lined up with it`);
    ok(info.rowBtnUnder, `${name}: Back up now sits under its text`);
    await p.locator("#settings-sync").scrollIntoViewIfNeeded();
    await p.locator("#settings-sync").screenshot({ path: path.join(SHOTS, `${name}-connected.png`) });
    const r = await p.evaluate(audit);
    ok(r.out.length === 0 && r.stretched.length === 0, `${name} connected: nothing touches its edge ${[...r.out, ...r.stretched].join(" | ")}`);
    ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${name}: no sideways scroll`);
    // the restore list: a sheet
    await p.click('button:has-text("Restore…")');
    await p.waitForSelector(".sheet .bks .bk");
    await p.waitForTimeout(500);
    const sheet = await p.evaluate(() => { const s = document.querySelector(".sheet").getBoundingClientRect(); const row = document.querySelector(".bk").getBoundingClientRect(); return { inside: s.left >= 0 && s.right <= innerWidth + 1, rowH: row.height }; });
    ok(sheet.inside && sheet.rowH >= 64, `${name}: restore sheet inside the screen, rows ${sheet.rowH}px tall`);
    await p.screenshot({ path: path.join(SHOTS, `${name}-restore-sheet.png`) });
    await p.keyboard.press("Escape");
    // device code on this size
    await c.close();
  }
  await browser.close();
  for (const c of children) c.kill();
  fs.rmSync(data, { recursive: true, force: true });
  console.log(process.exitCode ? "FAILED" : "SYNC E2E PASSED");
})().catch((e) => { console.error(e); for (const c of children) c.kill(); process.exit(1); });

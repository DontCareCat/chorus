// Google Drive connected from inside the setup guide (design guide section 32): the first device chooses the sync password on the
// Music step (Google's pop-up), a second one signs in with the code and types it (the code server). Starts its own stack, as
// sync.cjs does (fake-drive.py, fake-lrclib.py, two servers); needs a built frontend.
//   SHOTS=<dir> node frontend/e2e/setup-sync.cjs
const { chromium } = require("playwright");
const { spawn } = require("child_process");
const fs = require("fs"), os = require("os"), path = require("path");
const audit = require("./audit-fn.cjs");
const ROOT = path.resolve(__dirname, "..", "..");
const SHOTS = process.env.SHOTS;
const P = { drive: 18330, a: 18331, lrclib: 18332, b: 18333 };
const A = `http://127.0.0.1:${P.a}/`, B = `http://127.0.0.1:${P.b}/`, D = `http://127.0.0.1:${P.drive}`;
const PASSWORD = "correct horse battery";
const ok = (c, m) => { console.log((c ? "  ok   " : "  FAIL ") + m); if (!c) process.exitCode = 1; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const children = [];
const run = (cmd, args, opts) => children.push(spawn(cmd, args, { stdio: "ignore", detached: true, ...opts }));
async function waitUp(url) { for (let i = 0; i < 120; i++) { try { if ((await fetch(url)).status < 500) return; } catch { /* not up yet */ } await sleep(250); } throw new Error(`${url} did not start`); }
const backend = (port, extra) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chorus-setup-sync-"));
  run("uv", ["run", "python", "-m", "app.launcher", "serve", "--data-dir", dir, "--port", String(port), "--frontend", path.join(ROOT, "frontend", "dist")], {
    cwd: path.join(ROOT, "backend"),
    env: { ...process.env, GOOGLE_CLIENT_ID: "fake", GOOGLE_CLIENT_SECRET: "fake", GOOGLE_OAUTH_BASE: D, GOOGLE_DRIVE_BASE: D, GOOGLE_AUTH_BASE: D, LRCLIB_BASE_URL: `http://127.0.0.1:${P.lrclib}/api`, CHORUS_GOOGLE_FILE: path.join(dir, "none.toml"), ...extra },
  });
};

(async () => {
  run("python3", [path.join(__dirname, "fake-drive.py"), String(P.drive)]);
  run("python3", [path.join(__dirname, "fake-lrclib.py"), String(P.lrclib)]);
  backend(P.a, { GOOGLE_WEB_CLIENT_ID: "fake-web", GOOGLE_WEB_CLIENT_SECRET: "fake-web" });
  backend(P.b, {});
  await waitUp(`${D}/fake/files`); await waitUp(`${A}api/health`); await waitUp(`${B}api/health`);
  const browser = await chromium.launch();

  for (const [label, base, first] of [["first device", A, true], ["second device", B, false]]) {
    console.log(`[${label}]`);
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: "dark" });
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.request.post(base + "api/auth/register", { data: { username: "anna", password: "correct horse" } });
    const fits = async (name) => {
      await page.waitForTimeout(400);
      const r = await page.evaluate(audit);
      ok(r.out.length === 0 && r.stretched.length === 0, `${name}: ${r.out.length + r.stretched.length ? [...r.out, ...r.stretched].join(" | ") : "no box has content touching its edge"}`);
      ok(await page.evaluate(() => [...document.querySelectorAll(".su, .su-scroll")].every((e) => e.scrollWidth <= e.clientWidth + 1)), `${name}: no sideways scroll`);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/sync-${first ? "a" : "b"}-${name}.png` });
    };
    await page.goto(base); await page.waitForSelector(".su");
    for (let i = 0; i < 5; i++) { await page.click(".su-next"); await page.waitForTimeout(350); }
    await page.waitForSelector("text=Add your music");
    await page.click('button:has-text("Set up")');
    await page.waitForSelector('button:has-text("Sign in with Google")');
    await fits("1-sign-in");
    if (first) {
      const [popup] = await Promise.all([ctx.waitForEvent("page"), page.click('button:has-text("Sign in with Google")')]);
      await page.waitForSelector('input[autocomplete="new-password"]', { timeout: 30000 });
      await popup.waitForEvent("close", { timeout: 8000 }).catch(() => undefined);
      await page.fill('input[autocomplete="new-password"] >> nth=0', PASSWORD);
      await page.fill('input[autocomplete="new-password"] >> nth=1', PASSWORD);
      await page.locator('button:has-text("Set password")').scrollIntoViewIfNeeded();
      await fits("2-set-password");
      await page.click('button:has-text("Set password")');
    } else {
      await page.click('button:has-text("Sign in with Google")');
      await page.waitForSelector(".devcode .code");
      await fits("2-code");
      await page.waitForSelector('input[autocomplete="current-password"]', { timeout: 30000 });
      await page.fill('input[autocomplete="current-password"]', "not that one");
      await page.click('button:has-text("Turn on sync")');
      await page.waitForSelector("text=That is not the sync password.");
      await page.fill('input[autocomplete="current-password"]', PASSWORD);
      await page.click('button:has-text("Turn on sync")');
    }
    await page.waitForSelector("text=Sync is on: ", { timeout: 30000 });
    ok(true, "sync is on without leaving the guide");
    await page.locator("text=Sync is on: ").scrollIntoViewIfNeeded();
    await fits("3-on");
    await page.click(".su-next"); await page.waitForSelector(".su-sum");
    ok((await page.textContent(".su-card")).includes("On, with Google Drive"), "the summary says so");
    await page.click(".su-next"); await page.waitForSelector(".su", { state: "detached" });
    const st = await (await page.request.get(base + "api/sync/status")).json();
    ok(st.connected && st.key_step === null, "the server is connected");
    ok(errors.length === 0, "no page errors " + errors.join(" | "));
    await ctx.close();
  }
  await browser.close();
})().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => { for (const c of children) { try { process.kill(-c.pid); } catch { /* gone */ } } });

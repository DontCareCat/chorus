// What's new (design guide section 31) at phone, landscape and PC size: opens once after a full release, pages and swipes, the
// setting switched in place, Earlier updates, the Settings pill. The version is faked (chorus-app-version) to a full release; the last part runs the build's own beta.
// Stack: a fresh server with the built frontend, e.g. (from backend/)  uv run python -m app.launcher serve --port 18311 --data-dir <tmp> --frontend ../frontend/dist
//   CHORUS_URL=http://localhost:18311/ SHOTS=<dir> node frontend/e2e/whats-new.cjs
const { chromium } = require("playwright");
const audit = require("./audit-fn.cjs");
const B = process.env.CHORUS_URL ?? "http://localhost:18311/";
const SHOTS = process.env.SHOTS;
const ok = (c, m) => { console.log((c ? "  ok   " : "  FAIL ") + m); if (!c) process.exitCode = 1; };
const seed = (version) => {
  if (sessionStorage.getItem("seeded")) return;
  sessionStorage.setItem("seeded", "1");
  localStorage.setItem("chorus-setup-done", "0.4.0");
  localStorage.setItem("chorus-whats-new-seen", "0.4.0");
  localStorage.setItem("chorus_lyrics_asked", "1");
  if (version) localStorage.setItem("chorus-app-version", version);
};

(async () => {
  const browser = await chromium.launch();
  for (const [label, w, h, touch] of [["phone", 390, 844, true], ["landscape", 844, 390, true], ["pc", 1280, 800, false]]) {
    console.log(`[${label} ${w}x${h}]`);
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: touch, isMobile: touch, colorScheme: "dark" });
    await ctx.addInitScript(seed, "0.6.0");
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const fits = async (name) => {
      await page.waitForTimeout(450);
      const r = await page.evaluate(audit);
      ok(r.out.length === 0 && r.stretched.length === 0, `${name}: ${r.out.length + r.stretched.length ? [...r.out, ...r.stretched].join(" | ") : "no box has content touching its edge"}`);
      ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${name}: no sideways scroll`);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/wn-${label}-${name}.png` });
    };
    await page.goto(B); await page.waitForSelector(".wn");
    ok(true, "it opens by itself after an update");
    await fits("01-sync");
    await page.keyboard.press("ArrowRight"); await page.waitForTimeout(450);
    await fits("02-wait");
    await page.click('.wn [role=radio]:has-text("On")');
    ok((await page.evaluate(() => localStorage.getItem("chorus-wait-right"))) === "1", "the setting is switched right there");
    await fits("03-wait-on");
    if (label === "phone") {
      const r = await page.locator(".wn-set").boundingBox();
      await page.mouse.move(300, r.y - 60); await page.mouse.down(); await page.mouse.move(180, r.y - 60, { steps: 6 }); await page.mouse.move(60, r.y - 60, { steps: 6 }); await page.mouse.up();
    } else await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(450);
    ok((await page.textContent(".wn")).includes("Typing keeps the keyboard"), label === "phone" ? "a swipe turns the page" : "the arrow keys turn the page");
    for (let k = 4; k <= 11; k++) { await page.keyboard.press("ArrowRight"); await fits(String(k).padStart(2, "0") + "-page"); }
    ok((await page.textContent(".wn")).includes("Smaller fixes"), "the last page lists the smaller fixes");
    ok((await page.locator('.wn button:has-text("Done")').count()) === 1, "the last page says Done");
    await page.keyboard.press("Escape"); await page.waitForSelector(".wn", { state: "detached" });
    ok(true, "Escape closes it");
    await page.reload(); await page.waitForTimeout(1800);
    ok((await page.locator(".wn").count()) === 0, "it opens only once");
    await page.goto(B + "#/settings"); await page.waitForSelector(".wn-pill");
    ok((await page.getAttribute(".wn-pill", "data-new")) === "false", "the pill stays, without the shimmer once opened");
    await fits("08-pill");
    const row = await page.evaluate(() => { const r = document.querySelector('#settings-about .srow[data-kind="nav"]'); const mid = (e) => { const b = e.getBoundingClientRect(); return (b.top + b.bottom) / 2; }; return Math.abs(mid(r.querySelector("strong")) - mid(r.querySelector(".chev"))); });
    ok(row < 2, "Settings > About: the What's new chevron is on the title's line");
    await page.click(".wn-pill"); await page.waitForSelector(".wn");
    await page.click('.wn button[aria-label="Close"]'); await page.waitForSelector(".wn", { state: "detached" });
    ok(true, "the pill opens it again, the cross closes it");
    ok(errors.length === 0, "no page errors " + errors.join(" | "));
    await ctx.close();
  }
  console.log("[beta]");
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await ctx.addInitScript(seed, null);
  const page = await ctx.newPage();
  await page.goto(B); await page.waitForTimeout(2000);
  await page.waitForSelector(".wn");
  ok(true, "a beta opens it by itself too, once");
  await page.keyboard.press("Escape"); await page.waitForSelector(".wn", { state: "detached" });
  await page.reload(); await page.waitForTimeout(1800);
  ok((await page.locator(".wn").count()) === 0, "and not again");
  await page.evaluate(() => localStorage.setItem("chorus-app-version", "0.6.0-beta.9")); await page.reload(); await page.waitForTimeout(1800);
  ok((await page.locator(".wn").count()) === 0, "nor on a later build of the same release");
  await page.goto(B + "#/settings"); await page.waitForSelector(".wn-pill");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/wn-beta-pill.png` });
  await browser.close();
})();

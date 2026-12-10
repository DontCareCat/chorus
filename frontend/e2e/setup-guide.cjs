// The first-run setup guide (design guide section 32) at phone, landscape and PC size: every step, Skip, Run again, and who sees
// the server settings. Needs a fresh server with the built frontend, e.g. (from backend/)
//   uv run python -m app.launcher serve --port 18311 --data-dir <empty tmp> --frontend ../frontend/dist
//   CHORUS_URL=http://localhost:18311/ SHOTS=<dir> node frontend/e2e/setup-guide.cjs
const { chromium } = require("playwright");
const audit = require("./audit-fn.cjs");
const B = process.env.CHORUS_URL ?? "http://localhost:18311/";
const SHOTS = process.env.SHOTS;
const ok = (c, m) => { console.log((c ? "  ok   " : "  FAIL ") + m); if (!c) process.exitCode = 1; };

(async () => {
  const browser = await chromium.launch();
  const sizes = [["phone", 390, 844, true], ["landscape", 844, 390, true], ["pc", 1280, 800, false]];
  const run = async (who, label, w, h, touch) => {
    console.log(`[${who} ${label} ${w}x${h}]`);
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: touch, isMobile: touch, colorScheme: "dark" });
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    if (who !== "guest") {
      const data = { username: `${who}${label}`, password: "correct horse battery" };
      const r = await page.request.post(B + "api/auth/register", { data });
      if (!r.ok()) await page.request.post(B + "api/auth/login", { data });
    }
    const admin = (await (await page.request.get(B + "api/auth/me")).json()).user.is_admin;
    const shot = async (name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/setup-${who}-${label}-${name}.png` }); };
    const fits = async (name) => {
      await page.waitForTimeout(350);
      const r = await page.evaluate(audit);
      ok(r.out.length === 0 && r.stretched.length === 0, `${name}: ${r.out.length + r.stretched.length ? [...r.out, ...r.stretched].join(" | ") : "no box has content touching its edge"}`);
      ok(await page.evaluate(() => [...document.querySelectorAll(".su, .su-scroll")].every((e) => e.scrollWidth <= e.clientWidth + 1)), `${name}: no sideways scroll`);
      await shot(name);
    };
    const next = () => page.click(".su-next");
    const title = () => page.textContent(".su-h");

    await page.goto(B); await page.waitForSelector(".su");
    ok(/Welcome to Chorus/.test(await title()), "a first visit opens the guide");
    await fits("01-welcome");
    await next(); await page.waitForSelector("text=I'm learning").catch(() => {});
    await fits("02-languages");
    if (admin) { await page.click('.su-chips .chip:has-text("German")'); }
    await next(); await page.waitForSelector(".su-tiles");
    await page.click('.su-tile:has(b:text-is("Light"))');
    ok(await page.evaluate(() => document.documentElement.dataset.theme === "light"), "a look applies at once");
    await fits("03-look");
    await page.click('.su-tile:has-text("Match the system")');
    await page.keyboard.press("Escape");
    ok(/language/i.test(await title()), "Escape goes one step back");
    await next(); await next(); await page.waitForSelector(".su-modes");
    await page.click('.su-mcard:has-text("Typing")');
    ok((await page.evaluate(() => localStorage.getItem("chorus-answer-by"))) === "typing", "Answer by is saved");
    await fits("04-playing");
    await next();
    if (admin) {
      await page.waitForSelector("text=What Chorus looks up online");
      await page.waitForSelector(".su-card .sw");
      await fits("05-online");
      await next();
    }
    await page.waitForSelector("text=Add your music");
    ok(true, admin ? "an administrator is asked about online lookups" : "no server settings for others");
    await fits("06-music");
    await next(); await page.waitForSelector(".su-sum");
    ok((await page.locator(".su-skip").count()) === 0, "no Skip on the last step");
    ok((await page.textContent(".su-card")).includes("Typing"), "the summary says what was chosen");
    await fits("07-done");
    await next(); await page.waitForSelector(".su", { state: "detached" });
    await page.waitForSelector("text=Setup saved");
    await shot("08-library");
    await page.reload(); await page.waitForTimeout(1500);
    ok((await page.locator(".su, .wn").count()) === 0, "a second visit shows neither the guide nor What's new");
    await page.goto(B + "#/settings"); await page.click("text=Run again"); await page.waitForSelector(".su");
    ok(true, "Settings > About > Run again opens it");
    await page.click(".su-skip"); await page.waitForSelector(".su", { state: "detached" });
    ok(errors.length === 0, "no page errors " + errors.join(" | "));
    await ctx.close();
  };
  for (const [label, w, h, touch] of sizes) await run("guest", label, w, h, touch);
  for (const [label, w, h, touch] of sizes) await run("anna", label, w, h, touch); // the first account administers
  await run("bert", "phone", 390, 844, true);

  console.log("[skip, restore]");
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  await page.goto(B); await page.waitForSelector(".su");
  await page.click('.su-choice:has-text("another device")');
  await page.click(".su-next"); await page.waitForSelector("text=Bring Chorus from your other device");
  if (SHOTS) { await page.waitForTimeout(500); await page.screenshot({ path: `${SHOTS}/setup-restore.png` }); }
  ok(true, "the restore path opens");
  await page.click(".su-skip"); await page.waitForSelector(".su", { state: "detached" });
  await page.waitForSelector("text=Setup skipped");
  ok((await page.locator(".dialog, .sheet").count()) === 0, "after Skip no other window opens in this visit");
  await ctx.close();
  await browser.close();
})();

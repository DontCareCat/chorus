// Custom themes (design guide section 29) at phone, landscape and PC size: use, undo, make, save, share, import, effects.
// Stack: any fresh server with the built frontend, e.g. (from backend/)  uv run python -m app.launcher serve --port 18400 --data-dir <tmp>
//   CHORUS_URL=http://localhost:18400/ SHOTS=<dir> node frontend/e2e/themes.cjs
require("./skip-setup.cjs");
const { chromium } = require("playwright");
const audit = require("./audit-fn.cjs");
const B = process.env.CHORUS_URL ?? "http://localhost:18400/";
const SHOTS = process.env.SHOTS;
const ok = (c, m) => { console.log((c ? "  ok   " : "  FAIL ") + m); if (!c) process.exitCode = 1; };
const wav = (secs) => { const n = 8000 * secs, d = Buffer.alloc(44 + n * 2); d.write("RIFF", 0); d.writeUInt32LE(36 + n * 2, 4); d.write("WAVEfmt ", 8); d.writeUInt32LE(16, 16); d.writeUInt16LE(1, 20); d.writeUInt16LE(1, 22); d.writeUInt32LE(8000, 24); d.writeUInt32LE(16000, 28); d.writeUInt16LE(2, 32); d.writeUInt16LE(16, 34); d.write("data", 36); d.writeUInt32LE(n * 2, 40); for (let i = 0; i < n; i++) d.writeInt16LE((i * 37) % 3000, 44 + i * 2); return d; };
const lrc = ["Ich gehe jeden Morgen zur Arbeit", "Du hast mich gefragt und ich hab nichts gesagt", "Wir fahren mit dem Zug zum Bahnhof", "Die Sonne scheint über der Stadt"].map((t, i) => `[00:${String(i * 5).padStart(2, "0")}.00] ${t}`).join("\n");

(async () => {
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
  for (const [w, h, label, touch] of [[390, 844, "phone", true], [844, 390, "landscape", true], [1280, 800, "pc", false]]) {
    console.log(`[${label} ${w}x${h}]`);
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: touch, isMobile: touch, colorScheme: "dark", acceptDownloads: true });
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const shot = async (name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${label}-${name}.png` }); };
    const bg = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--bg").trim());
    const fits = async (name) => {
      const r = await page.evaluate(audit);
      ok(r.out.length === 0 && r.stretched.length === 0, `${name}: ${r.out.length + r.stretched.length ? [...r.out, ...r.stretched].join(" | ") : "no box has content touching its edge"}`);
      ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${name}: no sideways scroll`);
    };
    for (const t of await (await page.request.get(B + "api/themes")).json()) await page.request.delete(B + `api/themes/${t.id}`);

    await page.goto(B + "#/settings"); await page.waitForSelector(".th-row");
    await shot("01-settings");
    await page.click(".th-row"); await page.waitForSelector("[data-theme-tile]");
    await page.waitForTimeout(500); await shot("02-themes"); await fits("themes page");
    ok((await page.locator("[data-theme-tile]").count()) === 11, "3 built-in themes and 8 presets");

    const before = await bg();
    await page.click('[data-theme-tile="preset:gamenight"]');
    ok((await bg()) === "#0b0712", "a tap uses the theme at once");
    ok((await page.evaluate(() => document.documentElement.dataset.fxb)) === "rgb", "its moving border is on");
    await page.waitForTimeout(500); await shot("03-gamenight");
    await page.click(".toast-act");
    ok((await bg()) === before, "Undo brings the old one back");

    await page.getByRole("button", { name: "New theme" }).first().click();
    await page.waitForSelector(".th-ed");
    ok(await page.getByRole("button", { name: "Save" }).isEnabled(), "a new theme can be saved");
    await page.waitForTimeout(300); await shot("04-editor"); await fits("editor");
    await page.click('[data-color="fill"]'); await page.waitForSelector(".th-pk");
    ok((await page.getAttribute(".th-ed-preview .th-pv", "data-spot")) === "fill", "the preview spotlights the picked colour");
    await page.fill(".th-pk-hex", "#33aaff");
    await page.waitForTimeout(300); await shot("05-picker"); await fits("picker");
    if (label === "phone") await page.getByRole("button", { name: "Done" }).click();
    else if (label === "landscape") await page.getByRole("button", { name: "Back to list" }).click();
    await page.getByRole("button", { name: "Effects" }).click();
    await page.click('.th-fxopt[data-option="rgb"]'); await page.click('.th-fxopt[data-option="stars"]');
    await page.waitForTimeout(500); await shot("06-effects"); await fits("effects");
    await page.getByRole("slider", { name: "Speed" }).fill("100");
    ok(await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector(".th-demo")).getPropertyValue("--fxd-rgb")) < 2), "the speed slider speeds the effects up");
    await page.getByLabel("Name").fill("Blue one");
    await page.getByRole("button", { name: "Save" }).click();
    await page.waitForSelector('.th-status[data-dirty="false"]');
    const saved = await (await page.request.get(B + "api/themes")).json();
    ok(saved.length === 1 && saved[0].name === "Blue one" && saved[0].colors.fill === "#33aaff" && saved[0].effects.background === "stars" && saved[0].effects.speed === 100 && saved[0].effects.player === "floating", "saved on the server");
    ok((await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--fill").trim())) === "#33aaff", "saving puts it to use");

    await page.getByLabel("Name").fill("Changed");
    await page.getByRole("button", { name: "Back to Settings" }).click();
    await page.waitForSelector(".th-leave, .tool-sheet");
    await page.waitForTimeout(400); await shot("07-leave");
    await page.getByRole("button", { name: "Discard" }).click();
    await page.waitForSelector("[data-theme-tile]");
    ok((await page.locator('[data-theme-tile^="custom:"]').count()) === 1, "Discard leaves the saved theme as it was");

    if (await page.getByRole("button", { name: "More: Blue one" }).isVisible()) await page.getByRole("button", { name: "More: Blue one" }).click();
    else { // a phone: press and hold the card
      const mine = page.locator('.th-tile:has-text("Blue one")').first(); await mine.evaluate((e) => e.scrollIntoView({ block: "center" })); await page.waitForTimeout(200);
      const box = await mine.boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + 30); await page.mouse.down(); await page.waitForTimeout(700); await page.mouse.up();
    }
    await page.getByRole("menuitem", { name: "Share or export" }).click();
    await page.waitForSelector(".th-code");
    const code = await page.textContent(".th-code");
    ok(code.startsWith("CHORUS-THEME-1:"), "a theme code is offered");
    await page.waitForTimeout(400); await shot("08-share");
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Share file" }).click()]);
    ok(download.suggestedFilename() === "Blue one.chorus-theme", "the file is named after the theme");
    await page.keyboard.press("Escape"); await page.waitForSelector(".th-code", { state: "detached" });

    await page.getByRole("button", { name: "Import a theme" }).click();
    await page.fill("textarea.th-field", "hello");
    ok((await page.textContent(".th-err")).includes("CHORUS-THEME-1:"), "something else is refused with a reason");
    await page.fill("textarea.th-field", code);
    await page.waitForTimeout(400); await shot("09-import");
    await page.getByRole("button", { name: "Just add it" }).click();
    await page.waitForSelector("textarea.th-field", { state: "detached" });
    ok((await page.locator('[data-theme-tile^="custom:"]').count()) === 2, "the imported theme is added under a free name");

    await page.reload(); await page.waitForSelector('[data-theme-tile^="custom:"]');
    ok((await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--fill").trim())) === "#33aaff", "the theme is back after a reload");

    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.reload(); await page.waitForSelector("[data-theme-tile]");
    ok(await page.evaluate(() => !document.documentElement.dataset.fxb && !document.documentElement.dataset.fxg), "reduced motion stops the effects");
    await page.emulateMedia({ reducedMotion: "no-preference" });
    ok(errors.length === 0, "no page errors " + errors.join(" | "));
    await ctx.close();
  }

  { // the main menu keeps gliding after the themes page (no tab of its own), the game's player floats, the queue window and its menu wear the ring
    const c = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const p = await c.newPage();
    const s = await (await p.request.post(B + "api/songs", { multipart: { file: { name: "Band - Zwei.wav", mimeType: "audio/wav", buffer: wav(26) } } })).json();
    await p.request.post(B + `api/songs/${s.id}/lyrics/upload`, { multipart: { file: { name: "l.lrc", mimeType: "text/plain", buffer: Buffer.from(lrc) } } });
    const g = await (await p.request.post(B + "api/games", { data: { song_id: s.id, difficulty: "easy" } })).json();
    await p.goto(B + "#/settings/themes"); await p.waitForSelector("[data-theme-tile]");
    await p.click('[data-theme-tile="preset:gamenight"]');
    await p.click('.main-nav a[data-tab="home"]'); await p.waitForTimeout(400);
    await p.click('.main-nav a[data-tab="scores"]'); await p.waitForTimeout(60);
    ok(await p.evaluate(() => document.getAnimations().some((a) => a.transitionProperty === "transform" && a.effect.target.classList.contains("main-nav"))), "the menu's pill glides after the themes page");
    await p.goto(B + `#/games/${g.public_id}`); await p.waitForSelector(".transport");
    await p.waitForTimeout(600);
    const bar = () => p.evaluate(() => { const r = document.querySelector(".transport").getBoundingClientRect(); return { left: r.left, right: innerWidth - r.right, bottom: innerHeight - r.bottom, radius: getComputedStyle(document.querySelector(".transport")).borderRadius, ring: getComputedStyle(document.querySelector(".transport"), "::after").animationName }; });
    let b = await bar();
    ok(b.left >= 8 && b.right >= 8 && b.bottom >= 6 && b.radius === "16px" && b.ring === "th-spin", `the player floats with its moving border ${JSON.stringify(b)}`);
    if (SHOTS) await p.screenshot({ path: `${SHOTS}/player-floating.png` });
    const url = p.url();
    await p.goto(B + "#/settings/themes"); await p.getByRole("button", { name: "Docked" }).click();
    ok(await p.evaluate(() => document.querySelector('[aria-label="Player bar in a game"]').dataset.thumb === "glide" && getComputedStyle(document.querySelector('[aria-label="Player bar in a game"]'), "::before").transitionDuration !== "0s"), "the player switch slides");
    await p.goto(url); await p.waitForSelector(".transport"); await p.waitForTimeout(400);
    b = await bar();
    ok(b.left === 0 && b.right === 0 && b.bottom === 0, `docked, it meets the edges ${JSON.stringify(b)}`);
    await p.goto(B + "#/settings/themes"); await p.getByRole("button", { name: "Floating" }).click();
    await p.click("text=New theme"); await p.waitForSelector(".th-ed");
    ok((await p.locator(".th-ed-preview .th-pvlab").count()) === 0 && (await p.getByText("Player bar in a game").count()) === 0, "the editor has no caption and no player switch");
    ok(await p.evaluate(() => [...document.querySelectorAll(".th-ed .segmented")].every((g) => g.classList.contains("thumbs") && g.dataset.thumb)), "its switches slide");
    await p.click('.th-ed .th-label input'); await p.waitForTimeout(500);
    ok(await p.evaluate(() => { const r = document.activeElement.getBoundingClientRect(); return getComputedStyle(document.querySelector(".th-ed-preview")).position === "static" && document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === document.activeElement; }), "the name field is in sight while typing");
    await p.evaluate(() => document.activeElement.blur());
    ok(await p.evaluate(() => getComputedStyle(document.querySelector(".th-ed h1")).userSelect === "none" && getComputedStyle(document.querySelector(".th-label")).userSelect === "none" && getComputedStyle(document.querySelector(".th-ed .th-label input")).userSelect === "text"), "on a touch screen only fields can be selected");
    await p.click('[data-color="bg"]'); await p.waitForSelector(".th-pk"); await p.keyboard.press("Escape"); await p.waitForTimeout(100);
    ok((await p.locator(".th-pk").count()) === 0, "Escape closes the colour picker");
    const note = await p.evaluate(() => { const l = document.createElement("div"); l.className = "settings-layout"; l.dataset.phone = "true"; l.innerHTML = '<div class="scard"><div class="scard-body"><div class="srow" data-kind="note"><span class="sico" data-s="off">i</span><div class="srow-text"><strong>Where song files go</strong><small>They are written next to your library, in a folder of their own.</small></div></div></div></div>'; document.body.append(l); const a = l.querySelector(".sico").getBoundingClientRect(), b = l.querySelector(".srow-text").getBoundingClientRect(); l.remove(); return { icon: a.width, left: b.left - a.left, top: b.top - a.top }; });
    ok(note.icon <= 24 && note.left > 0 && note.left < 48 && Math.abs(note.top) < 24, `a settings note keeps its icon beside the text ${JSON.stringify(note)}`);
    await p.goto(B + "#/"); await p.waitForSelector(".song");
    await p.evaluate((id) => sessionStorage.setItem("chorus_queue", JSON.stringify({ items: [{ songId: id, difficulty: "easy", mode: "choice" }], cursor: 0, run: [] })), s.id);
    await p.reload(); await p.waitForSelector(".queue-bar-face"); await p.click(".queue-bar-face");
    await p.waitForSelector('.sheet[data-state="open"]');
    ok((await p.evaluate(() => getComputedStyle(document.querySelector(".sheet")).animationName)) === "th-spin", "the queue sheet has the moving border");
    await p.evaluate(() => { document.documentElement.dataset.fxb = "glow"; });
    const glow = await p.evaluate(() => new Promise((done) => { const s = document.querySelector(".sheet"); const seen = []; const tick = () => { seen.push(getComputedStyle(s).opacity); if (seen.length < 20) setTimeout(tick, 100); else done({ name: getComputedStyle(s).animationName, opacity: [...new Set(seen)] }); }; tick(); }));
    ok(glow.name === "th-glow-edge" && glow.opacity.join() === "1", `a glowing sheet pulses only its edge ${JSON.stringify(glow)}`);
    await p.evaluate(() => { document.documentElement.dataset.fxb = "rgb"; });
    await p.click(".queue-menu-anchor > button"); await p.waitForSelector(".queue-menu");
    ok((await p.evaluate(() => getComputedStyle(document.querySelector(".queue-menu"), "::after").animationName)) === "th-spin", "and so has its menu");
    await p.waitForTimeout(500); if (SHOTS) await p.screenshot({ path: `${SHOTS}/queue-ring.png` });
    await p.keyboard.press("Escape"); await p.keyboard.press("Escape");
    await p.goto(B + "#/settings/themes"); await p.waitForSelector("[data-theme-tile]");
    const lines = await p.evaluate(() => [...document.querySelectorAll(".th-anim")].map((e) => ({ text: e.textContent, h: e.getBoundingClientRect().height, cut: e.lastElementChild.scrollWidth > e.lastElementChild.clientWidth })));
    ok(lines.length > 3 && lines.every((l) => l.h < 20 && !l.cut), `every effect line is one whole line at 390 px ${JSON.stringify(lines.filter((l) => l.h >= 20 || l.cut))}`);
    if (SHOTS) await p.screenshot({ path: `${SHOTS}/tiles.png`, fullPage: true });
    await p.goto(B + "#/"); await p.waitForSelector(".song");
    const search = p.locator('input[type="search"]').first();
    await search.fill("Zw"); await search.blur();
    ok((await search.evaluate((e) => getComputedStyle(e, "::-webkit-search-cancel-button").opacity)) === "1", "the search keeps its cross without the focus");
    await p.waitForTimeout(200); if (SHOTS) await p.screenshot({ path: `${SHOTS}/search.png` });
    await c.close();
  }

  for (const [what, o, dots] of [["phone", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }, 0], ["phone on its side", { viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true }, 0], ["tablet", { viewport: { width: 800, height: 1280 }, isMobile: true, hasTouch: true }, 1], ["PC", { viewport: { width: 1280, height: 800 } }, 1]]) {
    const c = await browser.newContext(o); const p = await c.newPage();
    await p.goto(B + "#/settings/themes"); await p.waitForSelector("[data-theme-tile]");
    ok((await p.locator(".th-more").first().isVisible()) === !!dots, `${what}: ${dots ? "keeps" : "has no"} ⋮ on the cards`);
    const tile = p.locator('[data-theme-tile="preset:paper"]'); await tile.evaluate((e) => e.scrollIntoView({ block: "center" })); await p.waitForTimeout(300);
    const was = await p.evaluate(() => document.documentElement.dataset.themeId);
    const box = await tile.boundingBox();
    await p.mouse.move(box.x + box.width / 2, box.y + 30); await p.mouse.down(); await p.waitForTimeout(700); await p.mouse.up(); await p.waitForTimeout(300);
    ok((await p.getByRole("menuitem", { name: "Edit a copy" }).count()) === 1 && (await p.evaluate(() => document.documentElement.dataset.themeId)) === was, `${what}: press and hold opens the menu and does not use the theme`);
    await c.close();
  }

  // the app in four themes
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  const song = await (await page.request.post(B + "api/songs", { multipart: { file: { name: "Band - Lied.wav", mimeType: "audio/wav", buffer: wav(25) } } })).json();
  await page.request.post(B + `api/songs/${song.id}/lyrics/upload`, { multipart: { file: { name: "l.lrc", mimeType: "text/plain", buffer: Buffer.from(lrc) } } });
  const game = await (await page.request.post(B + "api/games", { data: { song_id: song.id, difficulty: "easy" } })).json();
  for (const id of ["dark", "light", "hc", "preset:gamenight", "preset:starry", "preset:paper"]) {
    await page.goto(B);
    await page.evaluate((v) => { localStorage.setItem("chorus-theme", v); localStorage.removeItem("chorus-theme-night"); }, id);
    for (const [name, hash, sel] of [["library", "#/", ".song"], ["game", `#/games/${game.public_id}`, ".opt"], ["settings", "#/settings", ".scard"]]) {
      await page.goto(B + hash); await page.reload(); await page.waitForSelector(sel, { timeout: 8000 }).catch(() => {});
      await page.waitForTimeout(500);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/app-${id.replace(":", "-")}-${name}.png` });
    }
  }
  await browser.close();
  console.log(process.exitCode ? "FAILED" : "THEMES PASSED");
})();

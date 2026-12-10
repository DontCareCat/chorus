// Beta 0.3.1: (1) answer buttons at phone size have no number circle and keep 10-12 letter words on one line, also with a large text size
// (the word shrinks, down to 72%, never hyphenated); tablets and PC keep the circles. (2) Wait for the right answer: a wrong pick turns red and drops
// out, the question stays (no reveal, the blank stays open, the song waits), only the right word moves the game on; only the first pick is scored.
// 0.3.1-beta.2: no message after a wrong pick; typing games wait too, until a retry is at least almost right (judged on the device, never sent).
// Isolated stack: backend :18201 (own data dir).   CHORUS_URL=http://localhost:18201/ node frontend/e2e/wait-right.cjs
require("./skip-setup.cjs");
const { chromium, devices } = require("playwright");
const B = process.env.CHORUS_URL ?? "http://localhost:18201/";
const ok = (c, m) => { console.log((c ? "  ok   " : "  FAIL ") + m); if (!c) process.exitCode = 1; };
const wav = (secs) => { const n = 8000 * secs, d = Buffer.alloc(44 + n * 2); d.write("RIFF", 0); d.writeUInt32LE(36 + n * 2, 4); d.write("WAVEfmt ", 8); d.writeUInt32LE(16, 16); d.writeUInt16LE(1, 20); d.writeUInt16LE(1, 22); d.writeUInt32LE(8000, 24); d.writeUInt32LE(16000, 28); d.writeUInt16LE(2, 32); d.writeUInt16LE(16, 34); d.write("data", 36); d.writeUInt32LE(n * 2, 40); for (let i = 0; i < n; i++) d.writeInt16LE(Math.round(Math.sin(i / 20) * 6000), 44 + i * 2); return d; };
const POOL = ["eingezogen", "verbrennen", "anwesenden", "eingreifen", "angekommen", "nationalen", "angefangen", "erscheinen", "Geschwindigkeit", "Brücke", "halt", "nicht"];
// Android's text size setting scales every CSS font size (WebView textZoom); emulated on the answers
const ZOOM_CSS = (z) => `.opt { font-size: calc(18px * ${z}) !important; }`;

(async () => {
  const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
  const boot = await browser.newPage();
  const api = async (m, u, d) => (await boot.request.fetch(B + "api/" + u, { method: m, ...(d ? { data: d } : {}) })).json();
  await api("PUT", "settings", { ...(await api("GET", "settings")), translation_enabled: false, queue_fade: false });
  const lrc = Array.from({ length: 20 }, (_, i) => `[00:${String(i * 3).padStart(2, "0")}.00] ${Array.from({ length: 5 }, (_, k) => POOL[(i * 3 + k * 5) % POOL.length]).join(" ")}`).join("\n");
  const s = await (await boot.request.post(B + "api/songs", { multipart: { file: { name: `WR ${Date.now() % 100000}.wav`, mimeType: "audio/wav", buffer: wav(70) } } })).json();
  await boot.request.post(B + `api/songs/${s.id}/lyrics/upload`, { multipart: { file: { name: "l.lrc", mimeType: "text/plain", buffer: Buffer.from(lrc) } } });

  // ---- (1) fit
  for (const [label, opts, keys, zoom] of [["phone 390", devices["iPhone 13"], false, 1], ["phone 390, text x1.45", devices["iPhone 13"], false, 1.45], ["phone 360, text x1.6", { ...devices["Pixel 5"], viewport: { width: 360, height: 780 } }, false, 1.6], ["tablet portrait 800", { viewport: { width: 800, height: 1180 }, hasTouch: true, isMobile: true }, true, 1], ["PC 1280", { viewport: { width: 1280, height: 800 } }, true, 1]]) {
    console.log(`[fit, ${label}]`);
    const ctx = await browser.newContext(opts);
    const pg = await ctx.newPage();
    pg.on("pageerror", (e) => console.log("PAGEERROR", e.message));
    const g = await api("POST", "games", { song_id: s.id, difficulty: "hard", mode: "choice" });
    await pg.goto(B + `#/games/${g.public_id}`); await pg.waitForSelector(".opt"); await pg.waitForTimeout(500);
    if (zoom !== 1) { await pg.addStyleTag({ content: label.startsWith("tablet") ? "" : ZOOM_CSS(zoom) }); await pg.waitForTimeout(300); }
    let worst = 0, wrapped = 0, hyph = 0, overflow = 0, smallest = 99, n = 0;
    for (let round = 0; round < 6; round++) {
      const r = await pg.evaluate(() => [...document.querySelectorAll(".opt")].map((b) => {
        const t = b.querySelector(".opt-text"), cs = getComputedStyle(t), lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.15;
        return { text: t.textContent, lines: Math.round(t.getBoundingClientRect().height / lh), wrap: t.dataset.wrap === "true", size: parseFloat(cs.fontSize), base: parseFloat(getComputedStyle(b).fontSize), hy: cs.hyphens, over: t.scrollWidth > t.clientWidth + 1, key: getComputedStyle(b.querySelector(".opt-key")).display !== "none" };
      }));
      for (const o of r) {
        n++;
        if (o.text.length <= 12) worst = Math.max(worst, o.lines);
        if (o.wrap) wrapped++;
        if (o.hy !== "none") hyph++;
        if (o.over && !o.wrap) overflow++;
        smallest = Math.min(smallest, o.size / o.base);
        if (round === 0 && o === r[0]) ok(o.key === keys, keys ? "number circles shown" : "no number circle at phone size");
      }
      const open = pg.locator(".opt:not(:disabled)").first();
      if (!(await open.count())) break;
      await open.click(); await pg.waitForTimeout(450);
    }
    ok(worst === 1, `${n} answers: every word of up to 12 letters is on one line (most lines: ${worst})`);
    ok(hyph === 0, "no answer is hyphenated");
    ok(overflow === 0, "no answer runs out of its button");
    ok(smallest >= 0.715, `smallest size ${Math.round(smallest * 100)}% of the button's size (min 72%)`);
    if (zoom === 1 && !keys) ok(wrapped === 0, "nothing needs to wrap at the normal text size");
    await ctx.close();
  }

  // ---- (2) wait for the right answer
  for (const [label, opts] of [["phone 390", devices["iPhone 13"]], ["PC 1280", { viewport: { width: 1280, height: 800 } }]]) {
    console.log(`[wait for the right answer, ${label}]`);
    const ctx = await browser.newContext(opts);
    await ctx.addInitScript(() => { try { localStorage.setItem("chorus-wait-right", "1"); } catch {} });
    const pg = await ctx.newPage();
    pg.on("pageerror", (e) => console.log("PAGEERROR", e.message));
    let posts = 0, firstResult = null;
    pg.on("response", async (r) => { if (/\/api\/games\/[^/]+\/answers/.test(r.url()) && r.request().method() === "POST") { posts++; if (!firstResult) firstResult = await r.json().catch(() => null); } });
    const g = await api("POST", "games", { song_id: s.id, difficulty: "hard", mode: "choice" });
    const full = await api("GET", `games/${g.public_id}`);
    const q0 = full.questions.slice().sort((a, b) => a.sequence - b.sequence)[0];
    await pg.goto(B + `#/games/${g.public_id}`); await pg.waitForSelector(".opt"); await pg.waitForTimeout(500);
    const texts = await pg.$$eval(".opt .opt-text", (es) => es.map((e) => e.textContent));
    ok(JSON.stringify(texts) === JSON.stringify(q0.options.map((o) => o.text)), "the first question is up");
    // pick wrong options until the server has told us the right one
    await pg.locator(".opt").nth(0).click();
    await pg.waitForTimeout(700);
    const rightId = firstResult?.correct_option_id, rightIdx = q0.options.findIndex((o) => o.id === rightId);
    if (rightIdx === 0) { ok(true, "(the first pick happened to be right: picking again on the next question)"); }
    const states = await pg.$$eval(".opt", (bs) => bs.map((b) => ({ s: b.dataset.state ?? "", d: b.disabled })));
    if (rightIdx !== 0) {
      ok(states[0].s === "tried" && states[0].d, "the wrong pick is tried: red and out of play");
      ok(states.slice(1).every((x) => x.s === "" && !x.d), "the other options stay as they were, clickable; the right one is not shown");
      ok((await pg.$$eval(".opt .opt-text", (es) => es.map((e) => e.textContent))).join() === texts.join(), "the question stays up");
      const anim = await pg.$eval('.opt[data-state="tried"]', (b) => getComputedStyle(b).animationName);
      ok(/opt-shake/.test(anim), `the wrong pick shakes (${anim})`);
      ok(!(await pg.evaluate(() => /Not this one|Try another/.test(document.body.innerText))) && (await pg.locator(".float-toast").count()) === 0, "no message after the wrong pick");
      const blank = await pg.$$eval('.lw-blank[data-focus="true"]', (es) => es.length);
      ok(blank === 1, "the lyric blank stays open and focused");
      // a second wrong pick (if there is one) is not sent
      const other = [1, 2, 3].find((i) => i !== rightIdx);
      await pg.locator(".opt").nth(other).click(); await pg.waitForTimeout(400);
      ok(await pg.locator(".opt").nth(other).evaluate((b) => b.dataset.state === "tried"), "a second wrong pick is tried as well");
      ok(posts === 1, `only the first pick reached the server (${posts} answers sent)`);
      await pg.locator(".opt").nth(rightIdx).click(); await pg.waitForTimeout(500);
      ok(posts === 1, "the right pick after a miss is not sent either");
      const after = await pg.$$eval(".opt .opt-text", (es) => es.map((e) => e.textContent));
      ok(after.join() !== texts.join(), "the right word moves the game on to the next question");
      const word = await pg.$$eval(".lw-word", (es) => es.map((e) => e.dataset.state));
      ok(word[0] === "wrong", "the found word counts as missed (red in the lyrics)");
      const score = await api("GET", `games/${g.public_id}`);
      ok(score.progress.score === 0 && score.progress.answered === 1, `the server scored one wrong answer (${score.progress.answered} answered, ${score.progress.score} points)`);
    }
    await ctx.close();
  }

  // ---- (3) typing games wait too: until a retry is at least almost right
  for (const [label, opts] of [["phone 390", devices["iPhone 13"]], ["PC 1280", { viewport: { width: 1280, height: 800 } }]]) {
    console.log(`[wait for the right answer, typing, ${label}]`);
    const ctx = await browser.newContext(opts);
    await ctx.addInitScript(() => { try { localStorage.setItem("chorus-wait-right", "1"); } catch {} });
    const pg = await ctx.newPage();
    pg.on("pageerror", (e) => console.log("PAGEERROR", e.message));
    let posts = 0, firstResult = null;
    pg.on("response", async (r) => { if (/\/api\/games\/[^/]+\/answers/.test(r.url()) && r.request().method() === "POST") { posts++; if (!firstResult) firstResult = await r.json().catch(() => null); } });
    const g = await api("POST", "games", { song_id: s.id, difficulty: "hard", mode: "typing" });
    await pg.goto(B + `#/games/${g.public_id}`); await pg.waitForSelector(".typing textarea"); await pg.waitForTimeout(500);
    const field = pg.locator(".typing textarea");
    await pg.evaluate(() => { window.__shook = ""; const form = document.querySelector("form.typing"); new MutationObserver(() => { if (form.dataset.flash === "true") window.__shook = getComputedStyle(form.querySelector("textarea")).animationName; }).observe(form, { attributes: true }); });
    await field.fill("qqqqqq"); await field.press("Enter"); await pg.waitForTimeout(800);
    ok(firstResult?.match === "none" && posts === 1, `the first answer is sent and judged wrong (${firstResult?.match})`);
    ok(!(await field.isDisabled()), "the field unlocks again");
    const sel = await field.evaluate((t) => [t.value, t.selectionStart, t.selectionEnd, "", window.__shook]);
    ok(sel[0] === "qqqqqq" && sel[1] === 0 && sel[2] === 6, `the typed text is selected to type over (${sel.slice(0, 3).join(",")})`);
    ok(/opt-shake/.test(sel[4]), `the field shakes and flashes red (${sel[4]})`);
    ok(!(await pg.evaluate((w) => document.body.innerText.includes("The word was") || document.body.innerText.includes("Not this one"), firstResult?.word)), "no message, the word is not shown");
    ok((await pg.$$eval('.lw-blank[data-focus="true"]', (es) => es.length)) === 1, "the lyric blank stays open");
    const word = firstResult?.word ?? "";
    await field.fill("zz" + word.slice(2, 3)); await field.press("Enter"); await pg.waitForTimeout(500);
    ok(!(await field.isDisabled()) && posts === 1, "a second wrong word: still waiting, nothing sent");
    const almost = word.length > 5 ? word.slice(0, -1) : word.slice(0, 1) + word.slice(2); // cut short / one letter missing: partial
    await field.fill(almost); await field.press("Enter"); await pg.waitForTimeout(600);
    ok(posts === 1, `an almost right retry ("${almost}" for "${word}") settles it without sending anything`);
    const lw = await pg.$$eval(".lw-word", (es) => es.map((e) => e.dataset.state));
    ok(lw[0] === "wrong", "the found word counts as missed (red in the lyrics)");
    const next = await field.evaluate((t) => [t.value, t.disabled]);
    ok(next[0] === "" && !next[1], "the next question is up with an empty field");
    await ctx.close();
  }
  await browser.close();
})();

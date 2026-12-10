// 0.3.2: typing games accept the right word by themselves and keep the same field (the keyboard stays), a tap on the blank focuses it again, four
// misses reveal the word (Wait for the right answer); punctuation never starts a line; the selection bar leaves the first row free; the queue
// takes the next cover's colour and has no yellow line.
// Isolated stack: backend :18201 (own data dir).   CHORUS_URL=http://localhost:18201/ node frontend/e2e/fixes-032.cjs
require("./skip-setup.cjs");
const { chromium, devices } = require("playwright");
const B = process.env.CHORUS_URL ?? "http://localhost:18201/";
const SHOTS = process.env.SHOTS;
const ok = (c, m) => { console.log((c ? "  ok   " : "  FAIL ") + m); if (!c) process.exitCode = 1; };
const wav = (secs, seed) => { const n = 8000 * secs, d = Buffer.alloc(44 + n * 2); d.write("RIFF", 0); d.writeUInt32LE(36 + n * 2, 4); d.write("WAVEfmt ", 8); d.writeUInt32LE(16, 16); d.writeUInt16LE(1, 20); d.writeUInt16LE(1, 22); d.writeUInt32LE(8000, 24); d.writeUInt32LE(16000, 28); d.writeUInt16LE(2, 32); d.writeUInt16LE(16, 34); d.write("data", 36); d.writeUInt32LE(n * 2, 40); for (let i = 0; i < n; i++) d.writeInt16LE((i * seed) % 3000, 44 + i * 2); return d; };
const POOL = ["eingezogen", "verbrennen", "anwesenden", "eingreifen", "angekommen", "angefangen", "erscheinen", "Brücke", "halt", "nicht"];

(async () => {
  const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
  const boot = await browser.newPage();
  const api = async (m, u, d) => (await boot.request.fetch(B + "api/" + u, { method: m, ...(d ? { data: d } : {}) })).json();
  await api("PUT", "settings", { ...(await api("GET", "settings")), translation_enabled: false });
  const lrc = Array.from({ length: 20 }, (_, i) => `[00:${String(i * 3).padStart(2, "0")}.00] «${POOL[i % POOL.length]}», ${POOL[(i + 3) % POOL.length]}! ${POOL[(i + 5) % POOL.length]} ... ${POOL[(i + 7) % POOL.length]}?`).join("\n") + "\n[01:00.00]...";
  await boot.goto(B);
  // a blue picture with a black band as the cover
  const png = Buffer.from(await boot.evaluate(() => { const c = document.createElement("canvas"); c.width = c.height = 64; const x = c.getContext("2d"); x.fillStyle = "#1d4ed8"; x.fillRect(0, 0, 64, 64); x.fillStyle = "#000"; x.fillRect(0, 0, 64, 20); return c.toDataURL("image/png").split(",")[1]; }), "base64");
  const songs = [];
  for (const [i, n] of ["Alpha", "Beta"].entries()) {
    const s = await (await boot.request.post(B + "api/songs", { multipart: { file: { name: `${n} ${Date.now() % 100000}.wav`, mimeType: "audio/wav", buffer: wav(70, 7 + i * 4) } } })).json();
    await boot.request.post(B + `api/songs/${s.id}/lyrics/upload`, { multipart: { file: { name: "l.lrc", mimeType: "text/plain", buffer: Buffer.from(lrc) } } });
    const c = await boot.request.post(B + `api/songs/${s.id}/cover/upload`, { multipart: { file: { name: "c.png", mimeType: "image/png", buffer: png } } });
    ok(c.ok(), `cover uploaded (${c.status()})`);
    songs.push(s);
  }
  const lyr = await api("GET", `songs/${songs[0].id}/lyrics`);
  ok(lyr.lines.every((l) => /\p{L}/u.test(l.text)), "no line of punctuation alone");

  const phone = await browser.newContext(devices["iPhone 13"]);
  await phone.addInitScript(() => { try { localStorage.setItem("chorus-wait-right", "1"); } catch {} });
  const pg = await phone.newPage();
  pg.on("pageerror", (e) => console.log("PAGEERROR", e.message));
  const results = [];
  pg.on("response", async (r) => { if (/\/answers/.test(r.url()) && r.request().method() === "POST") results.push(await r.json().catch(() => null)); });

  console.log("[typing]");
  const g = await api("POST", "games", { song_id: songs[0].id, difficulty: "hard", mode: "typing" });
  await pg.goto(B + `#/games/${g.public_id}`); await pg.waitForSelector(".typing textarea"); await pg.waitForTimeout(600);
  await pg.evaluate(() => { window.__field = document.querySelector(".typing textarea"); });
  const field = pg.locator(".typing textarea");
  const same = () => pg.evaluate(() => document.querySelector(".typing textarea") === window.__field && document.activeElement === window.__field);
  await field.focus();
  for (let i = 1; i <= 3; i++) { await field.fill("qq" + i); await field.press("Enter"); await pg.waitForTimeout(600); }
  ok((await pg.$$(".lw-word")).length === 0, "three misses: the word is still hidden");
  ok(await same(), "the field kept the focus through the misses");
  await field.fill("qq4"); await field.press("Enter"); await pg.waitForTimeout(600);
  ok((await pg.$$eval(".lw-word", (es) => es.map((e) => e.dataset.state)))[0] === "wrong", "the fourth miss reveals the word and moves on");
  ok(results.length === 1, `only the first answer was sent (${results.length})`);
  ok((await field.inputValue()) === "" && (await same()), "the next question is in the same, focused, empty field");
  await field.fill("zzzz"); await field.press("Enter"); await pg.waitForTimeout(600);
  const word = results[1]?.word ?? "";
  await field.fill(word); await pg.waitForTimeout(600);
  ok((await pg.$$(".lw-word")).length === 2 && (await field.inputValue()) === "", `typing "${word}" is enough: no button`);
  const full = await api("GET", `games/${g.public_id}`);
  ok(full.questions.every((q) => /^[0-9a-f]{8}$/.test(q.check)), "typing questions carry the fingerprint of their word");
  await pg.evaluate(() => document.activeElement.blur());
  await pg.locator(".lw-blank").first().click(); await pg.waitForTimeout(300);
  ok(await same(), "a tap on the missing word focuses the field again");

  console.log("[punctuation]");
  for (const w of [390, 320]) {
    await pg.setViewportSize({ width: w, height: 760 }); await pg.waitForTimeout(500);
    const bad = await pg.evaluate(() => {
      const out = [];
      for (const line of document.querySelectorAll(".lw-text")) {
        const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.parentElement.closest(".slot, .sr-only, .wlock-size") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) });
        const chars = [...line.querySelectorAll(".slot")].map((s) => { const b = s.getClientRects()[0]; return { c: "_", y: b.top + b.height / 2, x: b.left }; });
        for (let n = walker.nextNode(); n; n = walker.nextNode()) for (let i = 0; i < n.length; i++) { const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 1); const b = r.getBoundingClientRect(); if (b.width && n.data[i].trim()) chars.push({ c: n.data[i], y: b.top + b.height / 2, x: b.left }); }
        chars.sort((a, b) => a.y - b.y);
        const rows = [];
        for (const c of chars) { const row = rows[rows.length - 1]; if (row && c.y - row[0].y < 10) row.push(c); else rows.push([c]); }
        for (const row of rows) if (/[,!?.»]/.test(row.sort((a, b) => a.x - b.x)[0].c)) out.push(line.textContent);
      }
      return out;
    });
    ok(bad.length === 0, `${w}px: no line starts with punctuation ${bad.slice(0, 1)}`);
  }
  await pg.setViewportSize({ width: 390, height: 760 }); await pg.waitForTimeout(400);
  if (SHOTS) await pg.screenshot({ path: SHOTS + "/typing.png" });

  console.log("[selection bar]");
  await pg.goto(B + "#/"); await pg.waitForSelector(".song"); await pg.waitForTimeout(500);
  const before = await pg.locator(".song").first().boundingBox();
  await pg.evaluate(() => { const el = document.querySelector(".song-main"); el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch", button: 0, isPrimary: true, clientX: 100, clientY: el.getBoundingClientRect().top + 20 })); });
  await pg.waitForSelector(".select-bar", { timeout: 3000 }); await pg.waitForTimeout(500);
  const bar = await pg.locator(".select-bar").boundingBox(), after = await pg.locator(".song").first().boundingBox();
  ok(bar.y + bar.height <= after.y + 0.5, `the bar ends above the first row (${Math.round(bar.y + bar.height)} <= ${Math.round(after.y)})`);
  ok(Math.abs(after.y - before.y) < 1, "the rows did not move");
  if (SHOTS) await pg.screenshot({ path: SHOTS + "/select.png" });

  console.log("[queue]");
  for (const theme of ["dark", "light"]) {
    const ctx = await browser.newContext({ ...devices["iPhone 13"], colorScheme: theme });
    const q = await ctx.newPage();
    q.on("pageerror", (e) => console.log("PAGEERROR", e.message));
    await q.goto(B + "#/"); await q.waitForSelector(".song");
    await q.click('button:has-text("Play all")'); await q.waitForSelector(".queue-bar.tinted"); await q.waitForTimeout(900);
    const look = await q.$eval(".queue-bar", (e) => ({ bg: getComputedStyle(e).backgroundColor, border: getComputedStyle(e).borderTopColor, h: e.style.getPropertyValue("--cover-h") }));
    ok(Number(look.h) > 250 && Number(look.h) < 280, `${theme}: the bar has the cover's hue (${look.h}, ${look.bg})`);
    ok(/rgba\(0, 0, 0, 0\)|transparent|\/ 0\)/.test(look.border), `${theme}: no yellow line (${look.border})`);
    if (SHOTS) await q.screenshot({ path: `${SHOTS}/queue-bar-${theme}.png` });
    await q.click(".queue-bar-face.qb-panel"); await q.waitForSelector(".sheet.tinted"); await q.waitForTimeout(900);
    if (SHOTS) await q.screenshot({ path: `${SHOTS}/queue-list-${theme}.png` });
    await ctx.close();
  }
  await browser.close();
})();

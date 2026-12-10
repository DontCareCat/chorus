// Two lyric-line glitches: (1) an answered word must show its final word and colour on the first frame it appears (never the chosen word in the plain colour first);
// (2) 0.3.1-beta.2: a line keeps its layout when it becomes the question's line and when it stops being it: the question line is full size, the
// others are the same layout scaled to 82 % (a transform), so the row boxes and every word's and slot's layout position (offsetLeft/Top/Width,
// which ignore transforms) never change, and the drawn positions are that layout times the line's scale. Latin, Cyrillic and Ye's tablet lines;
// phone 390, phone on its side, tablet portrait, PC.
// Isolated stack: backend :18201 (own data dir) and fake-lrclib.   CHORUS_URL=http://localhost:18201/ node frontend/e2e/line-stable.cjs
require("./skip-setup.cjs");
const { chromium, devices } = require("playwright");
const B = process.env.CHORUS_URL ?? "http://localhost:18201/";
const ok = (c, m) => { console.log((c ? "  ok   " : "  FAIL ") + m); if (!c) process.exitCode = 1; };
const wav = (secs) => { const n = 8000 * secs, d = Buffer.alloc(44 + n * 2); d.write("RIFF", 0); d.writeUInt32LE(36 + n * 2, 4); d.write("WAVEfmt ", 8); d.writeUInt32LE(16, 16); d.writeUInt16LE(1, 20); d.writeUInt16LE(1, 22); d.writeUInt32LE(8000, 24); d.writeUInt32LE(16000, 28); d.writeUInt16LE(2, 32); d.writeUInt16LE(16, 34); d.write("data", 36); d.writeUInt32LE(n * 2, 40); for (let i = 0; i < n; i++) d.writeInt16LE(Math.round(Math.sin(i / 20) * 6000), 44 + i * 2); return d; };
const SETS = {
  latin: ["wonderful", "remember", "night", "I", "tomorrow", "beautiful", "heart", "wide", "extraordinary", "ocean", "stay", "fire"],
  cyrillic: ["чудовий", "пам'ятаю", "ніч", "я", "завтра", "прекрасне", "серце", "широкий", "надзвичайний", "океан", "лишись", "вогонь"],
};
// the lines from Ye's tablet report, and long ones
const GERMAN = ["Nur ist das Leben halt einfach nicht wo du bist", "Du bist es die als erste gegangen ist", "Und wenn der Regen über die Dächer der schlafenden Stadt zieht",
  "Ich hab dich gesucht in allen Straßen und Bahnhöfen unserer Kindheit", "Bleib noch ein bisschen", "Wir sind die Letzten die noch wach sind heute Nacht"];
const lrcOf = (script, pool) => script === "german"
  ? Array.from({ length: 24 }, (_, i) => `[00:${String(i * 2).padStart(2, "0")}.00] ${GERMAN[i % GERMAN.length]}`).join("\n")
  : Array.from({ length: 24 }, (_, i) => `[00:${String(i * 2).padStart(2, "0")}.00] ${Array.from({ length: 6 }, (_, k) => pool[(i * 5 + k * 7) % pool.length]).join(" ")}`).join("\n");

(async () => {
  const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
  const boot = await browser.newPage();
  const api = async (m, u, d) => (await boot.request.fetch(B + "api/" + u, { method: m, ...(d ? { data: d } : {}) })).json();
  await api("PUT", "settings", { ...(await api("GET", "settings")), translation_enabled: false, queue_fade: false });
  const stamp = Date.now() % 100000;

  for (const [script, pool] of [...Object.entries(SETS), ["german", null]]) {
    const lrc = lrcOf(script, pool);
    const s = await (await boot.request.post(B + "api/songs", { multipart: { file: { name: `LS - ${script} ${stamp}.wav`, mimeType: "audio/wav", buffer: wav(60) } } })).json();
    await boot.request.post(B + `api/songs/${s.id}/lyrics/upload`, { multipart: { file: { name: "l.lrc", mimeType: "text/plain", buffer: Buffer.from(lrc) } } });

    const SIZES = [["phone 390", { ...devices["iPhone 13"] }], ["phone on its side", { ...devices["iPhone 13 landscape"] }],
      ["tablet portrait 800", { viewport: { width: 800, height: 1280 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }], ["PC 1280", { viewport: { width: 1280, height: 800 } }]];
    for (const [label, opts] of SIZES) {
      console.log(`[${script}, ${label}]`);
      const ctx = await browser.newContext(opts);
      const pg = await ctx.newPage();
      pg.on("pageerror", (e) => console.log("PAGEERROR", e.message));
      // the server answers slowly, so a not-yet-judged answer would stay on the screen for a while
      await pg.route("**/api/games/*/answers", async (route) => { await new Promise((r) => setTimeout(r, 300)); await route.continue(); });
      const g = await api("POST", "games", { song_id: s.id, difficulty: "hard", mode: "choice" });
      await pg.goto(B + `#/games/${g.public_id}`); await pg.waitForSelector(".lyric-window .lw-blank"); await pg.waitForTimeout(800);

      // ---- (1) the first frame of an answer
      await pg.evaluate(() => {
        window.__frames = [];
        const rgb = (c) => c;
        const loop = () => {
          const ws = [...document.querySelectorAll(".lw-word")];
          window.__frames.push({ t: performance.now(), words: ws.map((e) => ({ key: [...document.querySelectorAll(".lw-line")].indexOf(e.closest(".lw-line")) + ":" + [...e.parentElement.children].indexOf(e), text: e.querySelector(".slot-fill").textContent.replace(/ \((correct|wrong|almost right)\)$/, ""), color: rgb(getComputedStyle(e).color), state: e.dataset.state })) });
          window.__raf = requestAnimationFrame(loop);
        };
        loop();
      });
      const colors = await pg.evaluate(() => { const c = (v) => { const e = document.createElement("span"); e.style.color = `var(${v})`; document.body.append(e); const x = getComputedStyle(e).color; e.remove(); return x; }; return { correct: c("--correct"), wrong: c("--wrong"), accent: c("--accent"), text: c("--text") }; });
      let answered = 0;
      for (let i = 0; i < 4; i++) {
        const opt = pg.locator(".opt:not(:disabled)").nth(i % 4);
        if (!(await opt.count())) break;
        await opt.click();
        await pg.waitForTimeout(700);
        answered++;
      }
      const frames = await pg.evaluate(() => { cancelAnimationFrame(window.__raf); return window.__frames; });
      const seen = new Map(); // key -> first frame's {text,color}
      let bad = 0, flash = 0, changed = 0;
      for (const f of frames) for (const w of f.words) {
        if (!seen.has(w.key)) {
          seen.set(w.key, w);
          if (![colors.correct, colors.wrong, colors.accent].includes(w.color)) flash++;
        } else if (seen.get(w.key).text !== w.text || seen.get(w.key).color !== w.color) changed++;
      }
      ok(answered >= 3 && seen.size >= 3, `${answered} answers, ${seen.size} words seen over ${frames.length} frames`);
      ok(flash === 0, "every answered word is in its result colour on its very first frame (not the plain colour)");
      ok(changed === 0, "its text and colour never change after that first frame (no chosen word replaced by the right one)");

      // ---- (2) 0.3.1-beta.2: one layout in both states; the question line full size, the rest scaled
      const lines = await pg.$$(".lw-line[data-qid]");
      ok(lines.length > 6, `${lines.length} lines with blanks (layout ${await pg.evaluate(() => document.documentElement.dataset.layout)})`);
      const res = await pg.evaluate(async () => {
        const buttons = [...document.querySelectorAll(".lw-line[data-qid]")].filter((b) => b.querySelector(".lw-blank")); // still open: a click asks its question
        const all = () => [...document.querySelectorAll(".lw-line")];
        const r1 = (v) => Math.round(v * 10) / 10;
        // layout values (transforms ignored): the row box, the font, and every word's and slot's offset box inside the row
        const sample = () => all().map((l) => ({
          h: l.offsetHeight, w: l.offsetWidth, top: l.offsetTop, fs: getComputedStyle(l).fontSize, fw: getComputedStyle(l).fontWeight, ls: getComputedStyle(l).letterSpacing,
          parts: [...l.querySelectorAll(".lw-text > span, .slot")].map((e) => [e.offsetLeft, e.offsetTop, e.offsetWidth, e.offsetHeight]),
        }));
        // (.lw-text is the offsetParent of its words and slots in both states.) Drawn positions at rest: each slot's left/top relative to the text cell's origin, divided by the line's scale, must equal its layout offset
        const drawn = () => {
          let worst = 0, scales = new Set();
          for (const l of all()) {
            const t = l.querySelector(".lw-text"), tr = t.getBoundingClientRect(), k = tr.width / t.offsetWidth;
            scales.add(l.dataset.d === "0" ? "q:" + r1(k) : "o:" + r1(k));
            for (const e of l.querySelectorAll(".slot")) {
              const b = e.getBoundingClientRect();
              worst = Math.max(worst, Math.abs((b.left - tr.left) / k - e.offsetLeft), Math.abs((b.top - tr.top) / k - e.offsetTop), Math.abs(b.width / k - e.offsetWidth));
            }
          }
          return { worst: r1(worst), scales: [...scales] };
        };
        const frames = [sample()];
        const rests = [drawn()];
        const run = (ms) => new Promise((done) => { const t0 = performance.now(); const f = () => { frames.push(sample()); performance.now() - t0 < ms ? requestAnimationFrame(f) : done(); }; requestAnimationFrame(f); });
        let full = 0;
        for (const b of [buttons[buttons.length - 1], buttons[2], buttons[buttons.length - 3], buttons[3]]) {
          b.click(); await run(700);
          if (b.dataset.d === "0" && getComputedStyle(b.querySelector(".lw-text")).transform === "none") full++;
          rests.push(drawn());
        }
        return { frames, rests, full };
      });
      let moved = 0;
      const styles = new Set();
      for (let i = 1; i < res.frames.length; i++) res.frames[i].forEach((row, li) => {
        styles.add(row.fs + "/" + row.fw + "/" + row.ls);
        const a = res.frames[0][li];
        if (!a || a.h !== row.h || a.w !== row.w || a.top !== row.top || JSON.stringify(a.parts) !== JSON.stringify(row.parts)) moved++;
      });
      ok(styles.size === 1, `every line keeps one font size / weight / letter-spacing in every state: ${[...styles].join(", ")}`);
      ok(moved === 0, `no row moves or changes size and no word or slot moves in the layout over ${res.frames.length} frames (${moved} changes)`);
      ok(res.full === 4, "the question's line is drawn full size each time it is picked");
      const worst = Math.max(...res.rests.map((r) => r.worst));
      const scales = [...new Set(res.rests.flatMap((r) => r.scales))].sort();
      ok(worst <= 0.75, `drawn slot positions = layout x the line's scale at rest (worst ${worst} px)`);
      ok(scales.every((x) => x === "q:1" || x === "o:0.8"), `scales at rest: question line 1, the others 0.82 (${scales.join(", ")})`);
      await ctx.close();
    }
  }
  await browser.close();
})();

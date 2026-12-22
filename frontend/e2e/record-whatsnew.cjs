// Records the What's new clips (design guide section 31): H.264 without sound (540 px wide, cropped to the part that matters; the page frame follows the clip's ratio) plus a WebP poster, in the Dark theme.
// back.mp4 and name-field.webp show the phone app (the system back gesture, the keyboard): recorded on the emulator with
// `adb shell screenrecord` / `screencap`, cut to 1080x2340 and scaled to 540x1170.
// Run against a fresh isolated server with the built frontend; needs ffmpeg and sqlite3. The last still shows the pop-up itself, so
// build once more after the first run and run it again.
//   CHORUS_URL=http://localhost:18311/ DB_PATH=<data>/app.db OUT=frontend/public/whatsnew/<version> node frontend/e2e/record-whatsnew.cjs
require("./skip-setup.cjs");
const { chromium } = require("playwright");
const { execFileSync } = require("child_process");
const fs = require("fs"), os = require("os"), path = require("path");
const B = process.env.CHORUS_URL ?? "http://localhost:18311/";
const DB = process.env.DB_PATH, OUT = process.env.OUT;
const wav = (secs) => { const n = 8000 * secs, d = Buffer.alloc(44 + n * 2); d.write("RIFF", 0); d.writeUInt32LE(36 + n * 2, 4); d.write("WAVEfmt ", 8); d.writeUInt32LE(16, 16); d.writeUInt16LE(1, 20); d.writeUInt16LE(1, 22); d.writeUInt32LE(8000, 24); d.writeUInt32LE(16000, 28); d.writeUInt16LE(2, 32); d.writeUInt16LE(16, 34); d.write("data", 36); d.writeUInt32LE(n * 2, 40); return d; };
const LINES = ["Ich gehe jeden Morgen zur Arbeit", "Du hast mich gefragt und ich hab nichts gesagt", "Wir fahren mit dem Zug zum Bahnhof", "Die Sonne scheint über der Stadt", "Ich liebe meine kleine Wohnung sehr", "Der Mond steht hoch am Himmel heute", "Im Garten blühen rote Blumen", "Das Kind spielt mit dem kleinen Hund"];

/** A PNG as WebP, encoded by the browser (not every ffmpeg has libwebp). */
let encoder;
async function webp(png, out) {
  const url = await encoder.evaluate(async (data) => {
    const img = new Image();
    img.src = data;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.width; c.height = img.height;
    c.getContext("2d").drawImage(img, 0, 0);
    return c.toDataURL("image/webp", 0.82);
  }, `data:image/png;base64,${fs.readFileSync(png).toString("base64")}`);
  fs.writeFileSync(out, Buffer.from(url.split(",")[1], "base64"));
}

/** Runs `scene` while screenshots are taken one after the other, then makes the clip with each frame as long as it was on screen. */
async function film(page, name, scene, clip) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "frames-"));
  const frames = [];
  let filming = true;
  const camera = (async () => {
    while (filming) {
      const at = Date.now(), file = path.join(dir, `${frames.length}.png`);
      await page.screenshot({ path: file, ...(clip ? { clip: typeof clip === "function" ? (clip.r ??= await clip()) : clip } : {}) });
      frames.push({ file, at });
    }
  })();
  await scene();
  filming = false;
  await camera;
  const end = Date.now();
  const list = frames.map((f, i) => `file '${f.file}'\nduration ${(((frames[i + 1]?.at ?? end) - f.at) / 1000).toFixed(3)}`).join("\n") + `\nfile '${frames.at(-1).file}'\n`;
  fs.writeFileSync(path.join(dir, "list.txt"), list);
  const mp4 = path.join(OUT, `${name}.mp4`);
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", path.join(dir, "list.txt"), "-an", "-vf", clip ? "fps=30,scale=540:-2" : "fps=30,scale=540:1170", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "28", "-preset", "slow", "-movflags", "+faststart", mp4]);
  await webp(frames[0].file, path.join(OUT, `${name}.webp`));
  fs.rmSync(dir, { recursive: true });
  console.log(`${name}: ${((end - frames[0].at) / 1000).toFixed(1)} s, ${frames.length} frames, ${(fs.statSync(mp4).size / 1024).toFixed(0)} KB`);
}

/** A finger dot where the tap lands, as on the design boards. */
async function touchMark(page, locator, ms = 450) {
  const r = await locator.boundingBox();
  await page.evaluate(([x, y, ms]) => {
    const d = document.createElement("div");
    d.style.cssText = `position:fixed;left:${x - 22}px;top:${y - 22}px;width:44px;height:44px;border-radius:50%;background:rgb(255 255 255/.3);border:2px solid rgb(255 255 255/.85);z-index:999;pointer-events:none;transition:transform .2s,opacity .2s;transform:scale(1.4);opacity:0`;
    document.body.append(d);
    requestAnimationFrame(() => { d.style.transform = "scale(1)"; d.style.opacity = "1"; });
    setTimeout(() => { d.style.opacity = "0"; setTimeout(() => d.remove(), 250); }, ms);
  }, [r.x + r.width / 2, r.y + r.height / 2, ms]);
  await page.waitForTimeout(200);
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
  const boot = await browser.newPage();
  encoder = await browser.newPage();
  const api = async (m, u, d) => (await boot.request.fetch(B + "api/" + u, { method: m, ...(d ? { data: d } : {}) })).json();
  await api("PUT", "settings", { ...(await api("GET", "settings")), translation_enabled: false, queue_fade: false, auto_fetch_covers: false });
  const lrc = Array.from({ length: 20 }, (_, i) => `[00:${String(i * 3).padStart(2, "0")}.00] ${LINES[i % LINES.length]}`).join("\n");
  const song = await (await boot.request.post(B + "api/songs", { multipart: { file: { name: "Die Reisenden - Morgenlicht.wav", mimeType: "audio/wav", buffer: wav(62) } } })).json();
  await boot.request.post(B + `api/songs/${song.id}/lyrics/upload`, { multipart: { file: { name: "l.lrc", mimeType: "text/plain", buffer: Buffer.from(lrc) } } });

  const phone = { viewport: { width: 360, height: 780 }, deviceScaleFactor: 1.5, hasTouch: true, isMobile: true, colorScheme: "dark" };
  const want = (n) => !process.env.SCENES || process.env.SCENES.split(",").includes(n);
  const LYRICS = { x: 0, y: 96, width: 360, height: 606 }; // the lines and the answers, without the header and the player
  const newGame = async (mode, difficulty = "medium") => {
    const g = await api("POST", "games", { song_id: song.id, difficulty, mode });
    return { g, full: await api("GET", `games/${g.public_id}`) };
  };
  const rightAt = async (full) => {
    const q = full.questions.slice().sort((a, b) => a.sequence - b.sequence)[0];
    const right = Number(execFileSync("sqlite3", [DB, `select id from question_options where question_id=${q.id} and is_correct=1`]).toString());
    return { q, at: q.options.findIndex((o) => o.id === right) };
  };
  for (const wait of [false, true]) {
    if (!want(wait ? "wait-on" : "wait-off")) continue;
    const ctx = await browser.newContext(phone);
    await ctx.addInitScript((on) => { try { localStorage.setItem("chorus-wait-right", on ? "1" : "0"); } catch {} }, wait);
    const page = await ctx.newPage();
    const { g, full } = await newGame("choice");
    const { at } = await rightAt(full);
    await page.goto(B + `#/games/${g.public_id}`);
    await page.waitForSelector(".opt");
    await page.waitForTimeout(900);
    const wrong = page.locator(".opt").nth(at === 0 ? 1 : 0), good = page.locator(".opt").nth(at);
    await film(page, wait ? "wait-on" : "wait-off", async () => {
      await page.waitForTimeout(1200);
      await touchMark(page, wrong);
      await wrong.click();
      await page.waitForTimeout(wait ? 2400 : 3600);
      if (wait) { await touchMark(page, good); await good.click(); await page.waitForTimeout(2200); }
    }, LYRICS);
    await ctx.close();
  }
  if (want("typing")) { // the right word is taken as it is typed
    const ctx = await browser.newContext(phone);
    const page = await ctx.newPage();
    const { g, full } = await newGame("typing");
    const q = full.questions.slice().sort((a, b) => a.sequence - b.sequence)[0];
    const word = execFileSync("sqlite3", [DB, `select missing_word from questions where id=${q.id}`]).toString().trim();
    await page.goto(B + `#/games/${g.public_id}`);
    const input = page.locator("textarea[name=chorus-word-answer]").first();
    await input.waitFor();
    await page.waitForTimeout(900);
    await film(page, "typing", async () => {
      await page.waitForTimeout(1000);
      await touchMark(page, input);
      await input.focus();
      await page.waitForTimeout(500);
      for (const ch of word.slice(0, -1)) { await page.keyboard.type(ch, { delay: 0 }); await page.waitForTimeout(260); }
      await page.waitForTimeout(500);
      await page.keyboard.type(word.slice(-1));
      await page.waitForTimeout(2200);
    }, LYRICS);
    await ctx.close();
  }
  if (want("steady")) { // the line keeps its size and the playhead pulses while the song waits at the end of the line
    const ctx = await browser.newContext(phone);
    await ctx.addInitScript(() => { try { localStorage.setItem("chorus-wait-right", "1"); } catch {} });
    const page = await ctx.newPage();
    const { g } = await newGame("choice");
    await page.goto(B + `#/games/${g.public_id}`);
    await page.waitForSelector(".opt");
    await page.waitForTimeout(900);
    await film(page, "steady", async () => {
      await page.waitForTimeout(500);
      await page.getByRole("button", { name: /play/i }).first().click();
      await page.waitForTimeout(9000);
    }, { x: 0, y: 96, width: 360, height: 330 });
    await ctx.close();
  }
  if (want("themes")) {
    const ctx = await browser.newContext(phone);
    const page = await ctx.newPage();
    await page.goto(B + "#/settings/themes");
    await page.waitForSelector("[data-theme-tile]");
    const ids = await page.locator("[data-theme-tile]").evaluateAll((els) => els.map((e) => e.getAttribute("data-theme-tile")));
    console.log("themes:", ids.join(" "));
    await page.locator('[data-theme-tile="preset:gamenight"]').evaluate((e) => e.scrollIntoView({ block: "start" }));
    await page.waitForTimeout(700);
    await film(page, "themes", async () => {
      await page.waitForTimeout(700);
      for (const id of (process.env.THEMES ?? "preset:gamenight,preset:sunset,preset:sakura").split(",")) {
        const tile = page.locator(`[data-theme-tile="${id}"]`);
        await tile.scrollIntoViewIfNeeded();
        await touchMark(page, tile);
        await tile.click();
        await page.waitForTimeout(1700);
      }
    }, { x: 0, y: 56, width: 360, height: 636 });
    await ctx.close();
  }
  if (want("queue")) { // the queue takes the colour of the next cover
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "covers-"));
    const made = [];
    for (const [n, hex] of [["Rot", "d9452b"], ["Blau", "2b7bd9"], ["Gruen", "2fa86a"]]) {
      const png = path.join(dir, `${n}.png`), flac = path.join(dir, `Die Reisenden - Lied ${n}.flac`);
      execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `color=c=0x${hex}:s=400x400`, "-frames:v", "1", png]);
      execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `sine=frequency=${300 + made.length * 90}:duration=30`, "-i", png, "-map", "0", "-map", "1", "-c:a", "flac", "-c:v", "mjpeg", "-disposition:v", "attached_pic", "-metadata", `title=Lied ${n}`, "-metadata", "artist=Die Reisenden", flac]);
      await boot.request.post(B + "api/songs", { multipart: { file: { name: path.basename(flac), mimeType: "audio/flac", buffer: fs.readFileSync(flac) } } });
      made.push(n);
    }
    const ctx = await browser.newContext(phone);
    const page = await ctx.newPage();
    await page.goto(B);
    await page.waitForSelector(".song");
    await page.fill('input[type="search"]', "Lied");
    await page.waitForTimeout(900);
    const add = async (title) => {
      await page.locator(".song", { hasText: title }).locator(".kebab").evaluate((el) => el.click());
      await page.locator('[role=menuitem]:has-text("Add to queue")').click();
    };
    await film(page, "queue", async () => {
      await page.waitForTimeout(900);
      await add("Lied Rot");
      await page.waitForTimeout(1500);
      await add("Lied Blau");
      await page.waitForTimeout(1500);
      await page.click('.queue-bar button[aria-label="Open queue"]');
      await page.waitForTimeout(2500);
    }, { x: 0, y: 140, width: 360, height: 640 });
    await ctx.close();
  }
  if (want("lookup")) { // select words, ⋮ › Look up again
    const WORDS = [["wohnung", "Wohnung", "flat"], ["stadt", "Stadt", "town"], ["arbeit", "Arbeit", "job"], ["sonne", "Sonne", "sun"], ["mond", "Mond", "moon"], ["himmel", "Himmel", "heaven"], ["zug", "Zug", "draught"], ["bahnhof", "Bahnhof", "station"]];
    execFileSync("sqlite3", [DB, "delete from dictionary_entries"]);
    const rows = WORDS.map(([w, surface, tr], i) => `(1,'de','${w}','${surface}','${tr}','en','done',0,'2026-12-0${i + 1} 10:00:00.000000',0,0,0,0,'game')`).join(",");
    execFileSync("sqlite3", [DB, `insert into dictionary_entries (user_id,language,word,surface,translation,translation_language,enrich_status,suspended,added_at,interval_seconds,reps,lapses,lookup_version,source) values ${rows}`]);
    const ctx = await browser.newContext({ ...phone, hasTouch: true });
    const page = await ctx.newPage();
    await page.goto(B + "#/dictionary");
    await page.waitForSelector(".words > li");
    await page.waitForTimeout(900);
    const longPress = (i) => page.locator(".word-main").nth(i).evaluate(async (el) => {
      const r = el.getBoundingClientRect(), at = { bubbles: true, pointerType: "touch", isPrimary: true, clientX: r.left + 40, clientY: r.top + r.height / 2 };
      el.dispatchEvent(new PointerEvent("pointerdown", at));
      await new Promise((res) => setTimeout(res, 650));
      el.dispatchEvent(new PointerEvent("pointerup", at));
      el.click();
    });
    await film(page, "lookup", async () => {
      await page.waitForTimeout(900);
      await touchMark(page, page.locator(".word-main").nth(0), 800);
      await longPress(0);
      await page.waitForTimeout(700);
      for (const i of [1, 4]) { const box = page.locator(".words > li .pick").nth(i); await touchMark(page, box); await box.click(); await page.waitForTimeout(550); }
      await page.waitForTimeout(500);
      await touchMark(page, page.locator('.select-bar button[aria-haspopup="menu"]'));
      await page.locator('.select-bar button[aria-haspopup="menu"]').click();
      await page.waitForTimeout(900);
      await page.locator('[role=menuitem]:has-text("Look up again")').click();
      await page.waitForTimeout(3000);
    }, { x: 0, y: 40, width: 360, height: 660 });
    await ctx.close();
  }
  if (want("guide")) { // the setup guide of a new install
    const ctx = await browser.newContext(phone);
    await ctx.addInitScript(() => { try { localStorage.removeItem("chorus-setup-off"); } catch {} });
    const page = await ctx.newPage();
    await page.goto(B);
    await page.waitForSelector("text=Welcome to Chorus");
    await page.waitForTimeout(900);
    const tap = async (loc) => { await touchMark(page, loc); await loc.click(); await page.waitForTimeout(900); };
    await film(page, "guide", async () => {
      await page.waitForTimeout(1100);
      await tap(page.getByRole("button", { name: "Start", exact: true }));
      await page.waitForTimeout(700);
      await tap(page.getByRole("button", { name: "Next", exact: true }));
      await page.waitForTimeout(500);
      await tap(page.getByText("Dark", { exact: true }).first());
      await tap(page.getByRole("button", { name: "Next", exact: true }));
      await tap(page.getByText("Typing", { exact: true }).first());
      await tap(page.getByRole("button", { name: "Next", exact: true }));
      await page.waitForTimeout(1200);
      await tap(page.getByRole("button", { name: "Next", exact: true }));
      await page.waitForTimeout(1800);
    }, { x: 0, y: 16, width: 360, height: 716 });
    await ctx.close();
  }
  if (want("hold")) { // holding a theme card opens its menu
    const ctx = await browser.newContext(phone);
    const page = await ctx.newPage();
    await page.goto(B + "#/settings/themes");
    const tile = page.locator("[data-theme-tile]").nth(4);
    await tile.waitFor();
    await tile.evaluate((e) => e.scrollIntoView({ block: "center" }));
    await page.waitForTimeout(700);
    await film(page, "hold", async () => {
      await page.waitForTimeout(900);
      await touchMark(page, tile, 900);
      const r = await tile.boundingBox();
      await page.mouse.move(r.x + r.width / 2, r.y + r.height / 3);
      await page.mouse.down();
      await page.waitForTimeout(750);
      await page.mouse.up();
      await page.waitForTimeout(2600);
    }, { x: 0, y: 140, width: 360, height: 560 });
    await ctx.close();
  }
  if (want("sync")) { // Settings › Sync: connect Google Drive and set the sync password
    const ctx = await browser.newContext(phone);
    const page = await ctx.newPage();
    await page.request.post(B + "api/auth/register", { data: { username: "yelin", password: "correct horse", display_name: "Ye" } });
    await page.request.post(B + "api/songs", { multipart: { file: { name: "Die Reisenden - Morgenlicht.wav", mimeType: "audio/wav", buffer: wav(20) } } });
    await page.goto(B + "#/settings");
    await page.waitForSelector("#settings-sync .scard-body");
    await page.locator("#settings-sync").evaluate((e) => e.scrollIntoView({ block: "start" }));
    await page.waitForTimeout(700);
    const card = page.locator("#settings-sync");
    const area = async () => { const r = await card.boundingBox(); return { x: 0, y: Math.max(0, Math.floor(r.y) - 24), width: 360, height: Math.min(700, Math.ceil(r.height) + 48) }; };
    await film(page, "sync", async () => {
      await page.waitForTimeout(1000);
      const connect = page.locator('button:has-text("Connect Google Drive")');
      await touchMark(page, connect);
      await Promise.all([ctx.waitForEvent("page").catch(() => {}), connect.click()]);
      await page.waitForSelector('#settings-sync [data-kind="password"]', { timeout: 30000 });
      await page.waitForTimeout(900);
      const pw = page.locator('input[autocomplete="new-password"]'); await pw.first().waitFor({ timeout: 30000 });
      await pw.nth(0).fill("correct horse battery");
      await page.waitForTimeout(500);
      await pw.nth(1).fill("correct horse battery");
      await page.waitForTimeout(500);
      const set = page.locator('button:has-text("Set password")');
      await touchMark(page, set);
      await set.click();
      await page.waitForSelector("text=Sync is on", { timeout: 40000 });
      await page.waitForTimeout(1200);
      await card.evaluate((e) => { e.scrollIntoView({ behavior: "smooth", block: "start" }); });
      await page.waitForTimeout(3400);
    }, { x: 0, y: 44, width: 360, height: 656 });
    await ctx.close();
  }
  await browser.close();
})();

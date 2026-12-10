// Records the What's new clips (design guide section 31): 540x1170 H.264 without sound plus a WebP poster, in the Dark theme.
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
async function film(page, name, scene) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "frames-"));
  const frames = [];
  let filming = true;
  const camera = (async () => {
    while (filming) {
      const at = Date.now(), file = path.join(dir, `${frames.length}.png`);
      await page.screenshot({ path: file });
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
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", path.join(dir, "list.txt"), "-an", "-vf", "fps=30,scale=540:1170", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "28", "-preset", "slow", "-movflags", "+faststart", mp4]);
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
  for (const wait of [false, true]) {
    const ctx = await browser.newContext(phone);
    await ctx.addInitScript((on) => { try { localStorage.setItem("chorus-wait-right", on ? "1" : "0"); } catch {} }, wait);
    const page = await ctx.newPage();
    const g = await api("POST", "games", { song_id: song.id, difficulty: "medium", mode: "choice" });
    const full = await api("GET", `games/${g.public_id}`);
    const q = full.questions.slice().sort((a, b) => a.sequence - b.sequence)[0];
    const right = Number(execFileSync("sqlite3", [DB, `select id from question_options where question_id=${q.id} and is_correct=1`]).toString());
    const at = q.options.findIndex((o) => o.id === right);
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
    });
    await ctx.close();
  }

  { // holding a theme card opens its menu
    const ctx = await browser.newContext(phone);
    const page = await ctx.newPage();
    await page.goto(B + "#/settings/themes");
    const tile = page.locator(".th-tile").nth(3);
    await tile.waitFor();
    await tile.scrollIntoViewIfNeeded();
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
    });
    await ctx.close();
  }
  { // the pop-up itself, for its own page
    const ctx = await browser.newContext(phone);
    await ctx.addInitScript(() => { try { localStorage.removeItem("chorus-setup-off"); localStorage.setItem("chorus-setup-done", "0.4.0"); localStorage.setItem("chorus-whats-new-seen", "0.4.0"); localStorage.setItem("chorus-app-version", "0.5.0"); } catch {} });
    const page = await ctx.newPage();
    await page.goto(B + "#/settings");
    await page.waitForSelector(".wn");
    await page.waitForTimeout(1500);
    await page.evaluate(() => document.activeElement?.blur());
    const png = path.join(os.tmpdir(), "whats-new.png");
    await page.screenshot({ path: png });
    await webp(png, path.join(OUT, "whats-new.webp"));
    await ctx.close();
  }
  await browser.close();
})();

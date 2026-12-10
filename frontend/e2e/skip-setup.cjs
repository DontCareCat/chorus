// Required by the older suites: turns the setup guide and the What's new pop-up off (lib/seen.ts, `chorus-setup-off`),
// so a fresh browser lands on the library as it used to. setup-guide.cjs and whats-new.cjs do not require it.
const playwright = require(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const off = () => { try { localStorage.setItem("chorus-setup-off", "1"); } catch { /* no storage: nothing to switch off */ } };
const patched = new WeakSet();
for (const type of [playwright.chromium, playwright.webkit, playwright.firefox]) {
  if (patched.has(type)) continue;
  patched.add(type);
  const launch = type.launch.bind(type);
  type.launch = async (...args) => {
    const browser = await launch(...args);
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async (...a) => { const c = await newContext(...a); await c.addInitScript(off); return c; };
    browser.newPage = async (...a) => (await browser.newContext(...a)).newPage();
    return browser;
  };
  const persistent = type.launchPersistentContext.bind(type);
  type.launchPersistentContext = async (...args) => { const c = await persistent(...args); await c.addInitScript(off); return c; };
}

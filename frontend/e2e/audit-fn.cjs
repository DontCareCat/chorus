// The layout audit's in-page check (design guide section 14), shared by layout-audit.cjs and sync.cjs.
// Runs inside the page. Returns the boxes whose content touches their edge.
const audit = () => {
  const MIN = 10;
  const visible = (cs) => cs.display !== "none" && cs.visibility !== "hidden";
  const filled = (cs) => { const c = cs.backgroundColor; return c && c !== "rgba(0, 0, 0, 0)" && c !== "transparent"; };
  const bordered = (cs) => ["Left", "Right"].some((s) => parseFloat(cs[`border${s}Width`]) > 0 && cs[`border${s}Style`] !== "none");
  const out = [];
  for (const el of document.querySelectorAll("body *")) {
    const cs = getComputedStyle(el);
    if (!visible(cs) || !(filled(cs) || bordered(cs))) continue;
    if (el.matches("html, body, .shell, main, svg, svg *, input[type=range], option, mark, i, kbd, .bars, .dot, .pwbox, .cover, .cover *, img, textarea, input, select, progress, .lw-track *, .th-pv, .th-pv *, .th-sw, .th-sw *, .wn, .wn-frame, .wn-frame *, .wn-seg")) continue; // (the theme pictures are miniatures, not boxes of the app; What's new is a window of side-by-side pages, with a clip that has its own button in the corner)
    const r = el.getBoundingClientRect();
    if (r.width < 60 || r.height < 24 || r.width > innerWidth - 2) continue; // tiny tags / full-page backgrounds
    if (cs.borderRadius === "0px" && !bordered(cs)) continue;
    if (parseFloat(cs.borderRadius) >= Math.min(r.height / 2, 100)) continue; // pills (chips, segmented controls, tags): their padding is part of the shape
    let left = Infinity, right = Infinity;
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!n.textContent.trim()) continue;
      const p = n.parentElement, pcs = getComputedStyle(p);
      if (!visible(pcs) || p.closest(".sr-only")) continue; // text for screen readers is not on screen
      const range = document.createRange(); range.selectNodeContents(n);
      for (const q of range.getClientRects()) { if (!q.width) continue; left = Math.min(left, q.left - r.left); right = Math.min(right, r.right - q.right); }
    }
    for (const c of el.querySelectorAll("button, a.btn, svg")) {
      if (el.matches(".segmented, .theme-switch, .stepper")) break; // controls inside the box
      if (c.matches(".lookup-retry, .su-act, button.srow")) continue; // a bare icon button, or a row as wide as its card: no look of its own, what is inside it is measured
      const cr = c.getBoundingClientRect(); if (!cr.width || !visible(getComputedStyle(c))) continue;
      left = Math.min(left, cr.left - r.left); right = Math.min(right, r.right - cr.right);
    }
    if (left === Infinity) continue;
    if (left < MIN || right < MIN) out.push(`${el.tagName.toLowerCase()}.${[...el.classList].join(".")} "${(el.textContent || "").trim().slice(0, 24)}" left ${left.toFixed(1)} right ${right.toFixed(1)}`);
  }
  // segmented controls and chip groups: as wide as their options (no empty stretch)
  const stretched = [];
  for (const el of document.querySelectorAll(".theme-switch")) {
    const r = el.getBoundingClientRect(); if (!r.width) continue;
    const kids = [...el.children].map((c) => c.getBoundingClientRect());
    const inner = Math.max(...kids.map((k) => k.right)) - Math.min(...kids.map((k) => k.left));
    if (r.width - inner > 14) stretched.push(`${el.className} is ${r.width.toFixed(0)}px for ${inner.toFixed(0)}px of options`);
    const parent = el.parentElement.getBoundingClientRect();
    if (el.closest(".menu-panel") && Math.abs((r.left + r.right) / 2 - (parent.left + parent.right) / 2) > 2) stretched.push("theme switch is not centred in the menu");
  }
  // dropdowns: never the browser's select; our button keeps room for its arrow (same distance from the right edge as the text from the left)
  if (document.querySelector("select")) stretched.push("a native select is on the page (use components/Select.tsx)");
  for (const el of document.querySelectorAll(".select-btn:not(.icon-select)")) { // an icon-only dropdown (the sort button on phones) has no arrow
    const cs = getComputedStyle(el); if (!el.getBoundingClientRect().width) continue;
    if (parseFloat(cs.paddingRight) < parseFloat(cs.paddingLeft) + 20 || cs.backgroundImage === "none") stretched.push("dropdown arrow has no room beside its text");
  }
  return { out, stretched };
};

module.exports = audit;

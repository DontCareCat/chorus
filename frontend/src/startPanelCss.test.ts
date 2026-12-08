import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("./styles.css", import.meta.url), "utf8");

describe("the song's play options panel on a phone", () => {
  it("stacks its groups without wrapping, so they do not fly in from the side while the panel opens", () => {
    // the panel's height grows from 0 when it opens; a wrapping column flex box would push the groups into extra columns until it is tall enough
    const rule = css.split("\n").find((l) => l.startsWith('[data-layout="phone"] .start-panel {') && l.includes("flex-direction: column"));
    expect(rule).toBeDefined();
    expect(rule).toMatch(/flex-wrap:\s*nowrap/);
  });
});

describe("beta.25 regressions (CSS guards)", () => {
  const rule = (start: string) => css.split("\n").find((l) => l.startsWith(start));
  it("the lyric lines never change their layout (0.3.1-beta.2): no state sets a size, weight, spacing or padding; only the text cell's transform and paint change", () => {
    expect(rule(".lw-line {")).not.toMatch(/transition:[^;]*(font-size|font-weight|letter-spacing|padding)/);
    for (const l of css.split("\n").filter((x) => /\.lw-line\[data-(d|playing)=/.test(x))) expect(l).not.toMatch(/font-size|font-weight|letter-spacing|padding|transform: scale\(\d/);
    expect(rule(".lw-text {")).toMatch(/transform: scale\(0\.82\)/); // the same layout, smaller: never a font-size change
    expect(rule(".lw-text {")).toMatch(/transform-origin: 0 1em/);
    expect(rule('.lw-line[data-d="0"] .lw-text {')).toMatch(/transform: none/);
    expect(css).toMatch(/prefers-reduced-motion: reduce\) \{ \.lw-line, \.lw-line time, \.lw-line::before, \.lw-text \{ transition: none/);
  });
  it("phone-size answers have no number circle and their words never hyphenate (beta 0.3.1)", () => {
    expect(css).toMatch(/@media \(max-width: 599px\) \{ \[data-layout="phone"\] \.opt \{[^}]*\} \[data-layout="phone"\] \.opt-key \{ display: none; \} \}/);
    expect(rule(".opt-text {")).toMatch(/hyphens: none/);
    expect(rule(".opt-text {")).toMatch(/white-space: nowrap/);
    expect(css).not.toMatch(/data-long/);
  });
  it("the dictionary badge hangs on the icon's corner, not on the far edge of the tab", () => {
    expect(rule(".main-nav .nav-badge {")).toMatch(/left:\s*calc\(50% \+ 2px\)/);
    expect(rule(".main-nav .nav-badge {")).not.toMatch(/right:\s*0/);
  });
  it("answer numbers carry no bottom-padding hack", () => {
    expect(rule(".opt-key {")).not.toMatch(/padding-bottom/);
  });
  it("the old hamburger menu styles are gone", () => {
    expect(css).not.toMatch(/\.menu-btn|\.menu-panel|\.burger/);
  });
});

// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { scrollBox } from "./useReorder";

const sized = (el: HTMLElement, scrollHeight: number, clientHeight: number) => {
  Object.defineProperty(el, "scrollHeight", { configurable: true, value: scrollHeight });
  Object.defineProperty(el, "clientHeight", { configurable: true, value: clientHeight });
  return el;
};

describe("scrollBox: what an edge-scroll during a drag scrolls", () => {
  it("is the sheet or dialog body the list is in when that box scrolls", () => {
    const sheet = sized(document.createElement("div"), 2000, 800);
    sheet.style.overflowY = "auto";
    const body = document.createElement("div");
    const list = document.createElement("ul");
    body.append(list);
    sheet.append(body);
    document.body.append(sheet);
    expect(scrollBox(list)).toBe(sheet);
    sheet.remove();
  });
  it("skips a box that could scroll but has nothing to scroll, and falls back to the page", () => {
    const box = sized(document.createElement("div"), 500, 500);
    box.style.overflowY = "auto";
    const list = document.createElement("ul");
    box.append(list);
    document.body.append(box);
    expect(scrollBox(list)).toBeNull();
    box.remove();
  });
});

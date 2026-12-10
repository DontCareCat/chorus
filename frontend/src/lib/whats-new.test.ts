import { describe, expect, it } from "vitest";
import { earlierReleases, neverSince, nextSince, pillShown, releaseFor, shouldAutoOpen } from "./whats-new";
import { APP_VERSION, RELEASES } from "../whatsnew/releases";
import type { Release } from "../whatsnew/releases";

const releases: Release[] = [
  { version: "0.7.0", date: "x", items: [{ id: "a", title: "A", body: "a" }, { id: "b", title: "B", body: "b", platforms: ["android"] }] },
  { version: "0.6.0", date: "x", items: [{ id: "c", title: "C", body: "c" }] },
  { version: "0.5.1", date: "x", items: [{ id: "d", title: "D", body: "d", platforms: ["android"] }] },
];
const now = new Date("2026-12-20T12:00:00Z");

describe("when What's new opens by itself", () => {
  it("opens for a full release that has items and was not opened", () => {
    expect(shouldAutoOpen("0.7.0", "web", "0.4.0", releases)).toBe(true);
    expect(shouldAutoOpen("0.7.0", "web", null, releases)).toBe(true);
    expect(shouldAutoOpen("0.7.0", "web", "0.7.0", releases)).toBe(false);
  });
  it("opens once on each beta too, so an update can be tried", () => {
    expect(shouldAutoOpen("0.7.0-beta.1", "web", null, releases)).toBe(true);
    expect(shouldAutoOpen("0.7.0-beta.1", "web", "0.7.0-beta.1", releases)).toBe(false);
    expect(shouldAutoOpen("0.7.0-beta.2", "web", "0.7.0-beta.1", releases)).toBe(true);
  });
  it("opens again at the full release after it was previewed in the beta", () => {
    expect(shouldAutoOpen("0.7.0", "web", "0.7.0-beta.1", releases)).toBe(true);
  });
  it("shows only the newest release's items after skipped releases; the others are under Earlier updates", () => {
    expect(releaseFor("0.7.0", "web", releases)!.items.map((i) => i.id)).toEqual(["a"]);
    expect(earlierReleases("0.7.0", "web", releases).map((r) => r.version)).toEqual(["0.6.0"]);
    expect(earlierReleases("0.7.0", "android", releases).map((r) => r.version)).toEqual(["0.6.0", "0.5.1"]);
  });
  it("filters by platform and says nothing when none is left", () => {
    expect(releaseFor("0.7.0", "android", releases)!.items.map((i) => i.id)).toEqual(["a", "b"]);
    expect(releaseFor("0.5.1", "web", releases)).toBeNull();
    expect(shouldAutoOpen("0.5.1", "web", null, releases)).toBe(false);
    expect(releaseFor("0.9.0", "web", releases)).toBeNull();
  });
});

describe("the Settings pill's 14 days", () => {
  it("starts at the first start on a version and is not moved by later ones", () => {
    expect(nextSince("0.7.0", null, now)).toBe(`0.7.0@${now.toISOString()}`);
    expect(nextSince("0.7.0", "0.6.0@2026-11-01T00:00:00.000Z", now)).toBe(`0.7.0@${now.toISOString()}`);
    expect(nextSince("0.7.0", "0.7.0@2026-12-01T00:00:00.000Z", now)).toBeNull();
    expect(nextSince("0.7.0", "0.7.0-beta.1@2026-12-01T00:00:00.000Z", now)).not.toBeNull();
  });
  it("shows for 14 days", () => {
    expect(pillShown("0.7.0", "web", "0.7.0@2026-12-06T13:00:00.000Z", now, releases)).toBe(true);
    expect(pillShown("0.7.0", "web", "0.7.0@2026-12-06T11:00:00.000Z", now, releases)).toBe(false);
    expect(pillShown("0.7.0", "web", neverSince("0.7.0"), now, releases)).toBe(false);
    expect(pillShown("0.7.0", "web", "0.6.0@2026-12-19T00:00:00.000Z", now, releases)).toBe(false);
  });
});

describe("the release file", () => {
  it("has the running version on top and media on the newest release only", () => {
    expect(RELEASES[0]!.version).toBe(APP_VERSION.split("-")[0]);
    for (const r of RELEASES.slice(1)) for (const i of r.items) expect(i.media ?? i.setting).toBeUndefined();
  });
});

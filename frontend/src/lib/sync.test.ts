import { describe, expect, it } from "vitest";
import { ago, backupTitle, backupWhen, bytes, countdown, deviceMeta, deviceSeen, statusLine, storageShares } from "./sync";

const now = new Date(2026, 10, 14, 10, 0, 0); // 14 Nov 2026, 10:00 local
const at = (h: number, m: number, dayOffset = 0) => new Date(2026, 10, 14 + dayOffset, h, m).toISOString();

describe("relative times", () => {
  it("say 'just now', minutes under an hour, a clock time today and a date after that", () => {
    expect(ago(new Date(now.getTime() - 20_000).toISOString(), now)).toBe("just now");
    expect(ago(new Date(now.getTime() - 2 * 60_000).toISOString(), now)).toBe("2 min ago");
    expect(ago(at(8, 41), now)).toBe("08:41");
    expect(ago(at(18, 30, -2), now)).toBe("12 Nov");
  });
  it("write backup times with the day first", () => {
    expect(backupTitle(at(9, 41), now)).toBe("Today, 09:41");
    expect(backupTitle(at(21, 5, -1), now)).toBe("Yesterday, 21:05");
    expect(backupTitle(at(18, 30, -2), now)).toBe("12 Nov, 18:30");
    expect(backupWhen(at(9, 41), now)).toBe("today at 09:41");
    expect(backupWhen(at(21, 5, -1), now)).toBe("yesterday at 21:05");
    expect(backupWhen(at(18, 30, -5), now)).toBe("9 Nov");
  });
  it("say how long ago a device was seen", () => {
    expect(deviceSeen(new Date(now.getTime() - 5 * 60_000).toISOString(), now)).toBe("5 min ago");
    expect(deviceSeen(at(7, 0), now)).toBe("Last seen 07:00");
    expect(deviceSeen(at(10, 0, -3), now)).toBe("Last seen 3 days ago");
  });
});

describe("sizes and countdown", () => {
  it("print sizes the way the boards do", () => {
    expect(bytes(512)).toBe("512 B");
    expect(bytes(1.8 * 1024 * 1024)).toBe("1.8 MB");
    expect(bytes(64 * 1024 * 1024)).toBe("64 MB");
    expect(bytes(3.4 * 1024 ** 3)).toBe("3.4 GB");
    expect(bytes(15 * 1024 ** 3)).toBe("15 GB");
    expect(bytes(0)).toBe("0 B");
  });
  it("counts down in minutes and seconds", () => {
    expect(countdown(872)).toBe("14:32");
    expect(countdown(5)).toBe("0:05");
    expect(countdown(-3)).toBe("0:00");
  });
});

describe("status line", () => {
  const base = { error_message: null, last_sync_at: new Date(now.getTime() - 2 * 60_000).toISOString() };
  it("is green and says when it last synced", () => {
    expect(statusLine({ ...base, state: "synced" }, now)).toEqual({ tone: "ok", title: "Up to date", help: "Last synced 2 min ago", button: "sync" });
  });
  it("shows busy with the button off", () => {
    expect(statusLine({ ...base, state: "syncing" }, now)).toMatchObject({ tone: "busy", title: "Syncing", button: "sync-disabled" });
  });
  it("is grey and buttonless when offline, with the clock time of the last sync", () => {
    const s = statusLine({ ...base, state: "offline" }, now);
    expect(s).toMatchObject({ tone: "off", title: "Offline", button: null });
    expect(s.help).toMatch(/go up when you are back online\. Last synced \d\d:\d\d\.$/);
  });
  it("asks for a sign-in again with Reconnect", () => {
    expect(statusLine({ ...base, state: "auth" }, now)).toMatchObject({ tone: "warn", button: "reconnect", help: "Nothing on this device has changed." });
  });
  it("names the device that needs a newer app", () => {
    expect(statusLine({ ...base, state: "newer_schema", error_message: "Tablet uses a newer version of Chorus." }, now)).toMatchObject({ tone: "warn", help: "Tablet uses a newer version of Chorus.", button: null });
  });
  it("marks a full Drive as stopped (red) and an unreachable one as needs-you", () => {
    expect(statusLine({ ...base, state: "quota" }, now).tone).toBe("error");
    expect(statusLine({ ...base, state: "unreachable" }, now)).toMatchObject({ tone: "warn", title: "Can’t reach Google Drive", button: "sync" });
  });
  it("always writes a state down (never colour alone)", () => {
    for (const state of ["synced", "syncing", "never", "paused", "offline", "auth", "newer_schema", "quota", "unreachable"] as const) {
      expect(statusLine({ ...base, state, error_message: "x" }, now).title.length).toBeGreaterThan(0);
    }
  });
});

describe("devices and storage", () => {
  it("describes this server and the others", () => {
    expect(deviceMeta({ kind: "server", last_seen: at(9, 0), this_device: true }, now)).toBe("This server · syncs with no browser open");
    expect(deviceMeta({ kind: "phone", last_seen: new Date(now.getTime() - 2 * 60_000).toISOString(), this_device: false }, now)).toBe("Phone · 2 min ago");
    expect(deviceMeta({ kind: "tablet", last_seen: at(10, 0, -3), this_device: false }, now)).toBe("Last seen 3 days ago");
  });
  it("splits the storage bar into Chorus, other files and free", () => {
    const s = storageShares({ limit: 15, usage: 9, chorus: 3 });
    expect(s.chorus).toBeCloseTo(0.2);
    expect(s.other).toBeCloseTo(0.4);
    expect(s.free).toBeCloseTo(0.4);
    expect(storageShares({ limit: null, usage: 10, chorus: 2 }).free).toBe(0);
  });
});

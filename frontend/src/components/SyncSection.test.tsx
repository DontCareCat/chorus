// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SyncBackupDto, SyncStatusDto } from "../services/api";

const api = vi.hoisted(() => ({
  syncStatus: vi.fn(), syncConnect: vi.fn(), syncPoll: vi.fn(), syncCancel: vi.fn(), syncDisconnect: vi.fn(), syncSettings: vi.fn(), syncNow: vi.fn(), syncDevices: vi.fn(),
  syncForget: vi.fn(), syncBackups: vi.fn(), syncBackUp: vi.fn(), syncRestore: vi.fn(), syncStorage: vi.fn(), syncRemoveAudio: vi.fn(), backupFile: vi.fn(), restoreFile: vi.fn(),
}));
vi.mock("../services/api", async (orig) => ({ ...(await orig<typeof import("../services/api")>()), api }));
const answer = vi.hoisted(() => ({ confirm: vi.fn(async (_o: unknown) => true) }));
vi.mock("./Confirm", () => ({ useConfirm: () => answer.confirm }));
const saved = vi.hoisted(() => vi.fn());
vi.mock("../lib/save-file", () => ({ saveFile: saved }));

import { ProgressRow, StatusRow, StorageRow, SyncSection } from "./SyncSection";

const base: SyncStatusDto = {
  available: true, guest: false, connected: false, state: "disconnected", error_message: null, google_email: null, enabled: false, audio_enabled: false, backups_enabled: false,
  backups_keep: 10, device_id: "d1", device_name: "jelly", last_sync_at: null, last_backup_at: null, flow: null,
};
const connected = (p: Partial<SyncStatusDto> = {}): SyncStatusDto => ({
  ...base, connected: true, state: "synced", google_email: "ye@example.test", enabled: true, backups_enabled: true, last_sync_at: new Date(Date.now() - 2 * 60_000).toISOString(),
  last_backup_at: new Date().toISOString(), ...p,
});
const backups: SyncBackupDto[] = [
  { id: "b1", created: new Date().toISOString(), device: "jelly", size: Math.round(1.8 * 1024 * 1024), auto: true, kind: "auto" },
  { id: "b2", created: new Date(Date.now() - 86_400_000).toISOString(), device: "Pixel 8", size: Math.round(1.7 * 1024 * 1024), auto: false, kind: "manual" },
  { id: "b3", created: new Date(Date.now() - 3 * 86_400_000).toISOString(), device: "jelly", size: Math.round(1.7 * 1024 * 1024), auto: false, kind: "restore" },
];
const devices = [
  { device_id: "d1", name: "jelly", last_seen: new Date().toISOString(), kind: "server", this_device: true },
  { device_id: "d2", name: "Pixel 8", last_seen: new Date(Date.now() - 120_000).toISOString(), kind: "phone", this_device: false },
];
const say = vi.fn();
const show = async (status: SyncStatusDto, admin = false) => {
  api.syncStatus.mockResolvedValue(status);
  render(<SyncSection admin={admin} say={say} />);
  await screen.findByRole("heading", { name: "Sync", level: 2 });
  await waitFor(() => expect(document.querySelector(".sk-card")).toBeNull());
};

beforeEach(() => {
  document.documentElement.dataset.layout = "wide";
  api.syncBackups.mockResolvedValue(backups);
  api.syncDevices.mockResolvedValue(devices);
  api.syncStorage.mockResolvedValue({ limit: 15 * 1024 ** 3, usage: 9 * 1024 ** 3, chorus: 3 * 1024 ** 3, audio_files: 0, audio_bytes: 0 });
  api.syncSettings.mockImplementation(async (p: { enabled?: boolean }) => ({ ...connected(), ...p, ...(p.enabled === false ? { state: "paused" as const } : {}) }));
  api.syncCancel.mockResolvedValue({ ok: true });
  answer.confirm.mockResolvedValue(true);
});
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.useRealTimers(); });

describe("not connected", () => {
  it("offers Connect Google Drive as the one primary button, with the note", async () => {
    await show(base);
    expect(screen.getByText("Google Drive")).not.toBeNull();
    const btn = screen.getByRole("button", { name: "Connect Google Drive" });
    expect(btn.className).toBe("btn");
    expect(screen.getByText(/private app folder in your Drive/)).not.toBeNull();
    expect(screen.queryByText("Audio files")).toBeNull(); // not drawn until Drive is connected
    expect(screen.getByText("Backup file")).not.toBeNull(); // the Backups card holds only the file row
    expect(screen.queryByText("Automatic backups")).toBeNull();
  });
  it("says so when the server has no Google client, and tells only the administrator what to add", async () => {
    await show({ ...base, available: false });
    expect(screen.getByText("Cloud sync is not set up")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Connect Google Drive" })).toBeNull();
    expect(screen.queryByText(/GOOGLE_CLIENT_ID/)).toBeNull();
    cleanup();
    await show({ ...base, available: false }, true);
    expect(screen.getByText(/GOOGLE_CLIENT_ID/)).not.toBeNull();
  });
  it("sends a guest to sign in", async () => {
    await show({ ...base, guest: true });
    expect(screen.getByText("Sign in to connect Google Drive. Each Chorus account links its own Drive.")).not.toBeNull();
    expect(screen.getByRole("link", { name: "Sign in" }).getAttribute("href")).toBe("#/login");
    expect(screen.queryByRole("button", { name: "Connect Google Drive" })).toBeNull();
  });
  it("starts the device flow and shows the steps, the code and the waiting line", async () => {
    await show(base);
    const flow = { user_code: "ABCD-EFGH", verification_url: "https://www.google.com/device", expires_in: 872 };
    api.syncConnect.mockResolvedValue(flow);
    api.syncStatus.mockResolvedValue({ ...base, flow });
    fireEvent.click(screen.getByRole("button", { name: "Connect Google Drive" }));
    expect(await screen.findByText("ABCD-EFGH")).not.toBeNull();
    const link = screen.getByRole("link", { name: "google.com/device" });
    expect(link.getAttribute("href")).toBe("https://www.google.com/device");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(screen.getByText("Enter this code")).not.toBeNull();
    expect(screen.getByRole("status").textContent).toMatch(/Waiting for Google.*The code works for 14:\d\d more\./);
    expect(document.querySelector(".code")!.getAttribute("aria-label")).toBe("Code A B C D - E F G H");
    expect(screen.queryByText("Connect Google Drive", { selector: "button" })).toBeNull();
  });
  it("copies the code and says so for a moment", async () => {
    const write = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText: write } });
    await show({ ...base, flow: { user_code: "ABCD-EFGH", verification_url: "https://www.google.com/device", expires_in: 900 } });
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    await screen.findByRole("button", { name: "Copied" });
    expect(write).toHaveBeenCalledWith("ABCD-EFGH");
    expect(say).toHaveBeenCalledWith("ok", "Code copied");
  });
  it("cancels the sign-in", async () => {
    await show({ ...base, flow: { user_code: "ABCD-EFGH", verification_url: "https://www.google.com/device", expires_in: 900 } });
    api.syncStatus.mockResolvedValue(base);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(api.syncCancel).toHaveBeenCalled());
    await screen.findByRole("button", { name: "Connect Google Drive" });
  });
  it("polls for the approval, then shows the connected card and says so", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await show({ ...base, flow: { user_code: "ABCD-EFGH", verification_url: "https://www.google.com/device", expires_in: 900 } });
    api.syncPoll.mockResolvedValueOnce({ status: "pending" }).mockResolvedValueOnce({ status: "connected", google_email: "ye@example.test" });
    api.syncStatus.mockResolvedValue(connected());
    await act(async () => { await vi.advanceTimersByTimeAsync(6500); });
    await screen.findByText("ye@example.test");
    expect(say).toHaveBeenCalledWith("ok", "Google Drive connected");
    expect(screen.getByText("Up to date")).not.toBeNull();
  });
  it("shows an expired code with a primary Get a new code, and a refusal with Try again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await show({ ...base, flow: { user_code: "ABCD-EFGH", verification_url: "https://www.google.com/device", expires_in: 900 } });
    api.syncPoll.mockResolvedValue({ status: "expired" });
    api.syncStatus.mockResolvedValue(base);
    await act(async () => { await vi.advanceTimersByTimeAsync(3500); });
    expect(await screen.findByText("The code has expired")).not.toBeNull();
    expect(screen.getByText("Codes work for 30 minutes.")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Get a new code" }).className).toBe("btn small");
  });
  it("says Google Drive was not connected when the person refused", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await show({ ...base, flow: { user_code: "ABCD-EFGH", verification_url: "https://www.google.com/device", expires_in: 900 } });
    api.syncPoll.mockResolvedValue({ status: "denied" });
    api.syncStatus.mockResolvedValue(base);
    await act(async () => { await vi.advanceTimersByTimeAsync(3500); });
    expect(await screen.findByText("Google Drive was not connected")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Try again" })).not.toBeNull();
  });
});

describe("connected", () => {
  it("shows the account, the status line, the switch, the devices and Disconnect, then the Audio files and Backups cards", async () => {
    await show(connected());
    expect(screen.getByText("ye@example.test")).not.toBeNull();
    expect(document.querySelector(".g-avatar")!.textContent).toBe("Y");
    const row = document.querySelector('.srow[data-kind="status"]')!;
    expect(row.getAttribute("role")).toBe("status");
    expect(row.textContent).toContain("Up to date");
    expect(row.textContent).toContain("Last synced 2 min ago");
    expect(screen.getByRole("switch", { name: "Sync this device" }).getAttribute("aria-checked")).toBe("true");
    await screen.findByText("Pixel 8");
    expect(screen.getByText("This server · syncs with no browser open")).not.toBeNull();
    expect(screen.getByText("Phone · 2 min ago")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Forget jelly" })).toBeNull(); // this device has no button
    expect(screen.getByRole("button", { name: "Forget Pixel 8" })).not.toBeNull();
    expect(screen.getByRole("button", { name: "Disconnect" }).className).toContain("danger");
    expect([...document.querySelectorAll(".scard-sub")].map((e) => e.textContent)).toEqual(["Audio files", "Backups"]);
  });
  it("Sync now asks the server and shows its answer", async () => {
    await show(connected());
    api.syncNow.mockResolvedValue(connected({ state: "syncing" }));
    fireEvent.click(screen.getByRole("button", { name: "Sync now" }));
    await screen.findByText("Syncing");
    expect((screen.getByRole("button", { name: "Sync now" }) as HTMLButtonElement).disabled).toBe(true);
  });
  it("turns Sync this device off at once", async () => {
    await show(connected());
    fireEvent.click(screen.getByRole("switch", { name: "Sync this device" }));
    await waitFor(() => expect(api.syncSettings).toHaveBeenCalledWith({ enabled: false }));
    await screen.findByText("Sync is off on this device");
  });
  it("shows each state with its words and the right button", async () => {
    await show(connected({ state: "auth" }));
    expect(screen.getByText("Google Drive needs you to sign in again")).not.toBeNull();
    api.syncConnect.mockResolvedValue({ user_code: "WXYZ-1234", verification_url: "https://www.google.com/device", expires_in: 900 });
    api.syncStatus.mockResolvedValue(connected({ state: "auth", flow: { user_code: "WXYZ-1234", verification_url: "https://www.google.com/device", expires_in: 900 } }));
    fireEvent.click(screen.getByRole("button", { name: "Reconnect" }));
    await screen.findByText("WXYZ-1234");
  });
  it("offline has no button; a newer device file names the device", async () => {
    await show(connected({ state: "offline" }));
    expect(screen.getByText("Offline")).not.toBeNull();
    expect(within(document.querySelector('.srow[data-kind="status"]') as HTMLElement).queryByRole("button")).toBeNull();
    cleanup();
    await show(connected({ state: "newer_schema", error_message: "Galaxy Tab S9 uses a newer version of Chorus. Nothing is lost: syncing goes on after the update." }));
    expect(screen.getByText("Update Chorus on this device to keep syncing")).not.toBeNull();
    expect(screen.getByText(/Galaxy Tab S9 uses a newer version/)).not.toBeNull();
  });
  it("asks before it forgets a device, then lists the rest", async () => {
    await show(connected());
    await screen.findByText("Pixel 8");
    api.syncForget.mockResolvedValue([devices[0]]);
    fireEvent.click(screen.getByRole("button", { name: "Forget Pixel 8" }));
    await waitFor(() => expect(api.syncForget).toHaveBeenCalledWith("d2"));
    expect(answer.confirm).toHaveBeenCalledWith({ title: "Forget Pixel 8?", body: "Its copy in Drive is deleted. Everything it synced stays on your other devices.", action: "Forget" });
    await waitFor(() => expect(screen.queryByText("Pixel 8")).toBeNull());
  });
  it("does not forget when the person says no", async () => {
    await show(connected());
    await screen.findByText("Pixel 8");
    answer.confirm.mockResolvedValue(false);
    fireEvent.click(screen.getByRole("button", { name: "Forget Pixel 8" }));
    await waitFor(() => expect(answer.confirm).toHaveBeenCalled());
    expect(api.syncForget).not.toHaveBeenCalled();
  });
  it("disconnects after asking, with the §25b text", async () => {
    await show(connected());
    api.syncDisconnect.mockResolvedValue(base);
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    await screen.findByRole("button", { name: "Connect Google Drive" });
    expect(answer.confirm.mock.calls[0]![0]).toMatchObject({ title: "Disconnect Google Drive?", action: "Disconnect" });
    expect(say).toHaveBeenCalledWith("ok", "Google Drive disconnected");
  });
});

describe("audio files", () => {
  it("holds the switch (off: only the song list travels) and no meter while it is off", async () => {
    await show(connected());
    expect(screen.getByText("Off: only the song list travels. Each device plays its own files.")).not.toBeNull();
    expect(screen.queryByText("Google Drive storage")).toBeNull();
    fireEvent.click(screen.getByRole("switch", { name: "Sync audio files" }));
    await waitFor(() => expect(api.syncSettings).toHaveBeenCalledWith({ audio_enabled: true }));
  });
  it("shows the storage meter while on, and Remove audio only when audio is in Drive", async () => {
    api.syncStorage.mockResolvedValue({ limit: 15 * 1024 ** 3, usage: 9.1 * 1024 ** 3, chorus: 3.4 * 1024 ** 3, audio_files: 48, audio_bytes: 3.4 * 1024 ** 3 });
    await show(connected({ audio_enabled: true }));
    await screen.findByText("Google Drive storage");
    expect(screen.getByText("9.1 GB of 15 GB used")).not.toBeNull();
    expect(screen.getByText("Chorus 3.4 GB")).not.toBeNull();
    expect(screen.getByText("Other files 5.7 GB")).not.toBeNull();
    expect(screen.getByText("Free 5.9 GB")).not.toBeNull();
    api.syncRemoveAudio.mockResolvedValue({ limit: null, usage: 0, chorus: 0, audio_files: 0, audio_bytes: 0 });
    fireEvent.click(screen.getByRole("button", { name: "Remove audio" }));
    await waitFor(() => expect(api.syncRemoveAudio).toHaveBeenCalled());
    expect(answer.confirm.mock.calls[0]![0]).toMatchObject({ title: "Remove audio from Google Drive?", body: expect.stringContaining("48 song files (3.4 GB) are deleted") });
  });
  it("renders a progress row, a storage row and a status row from their props", () => {
    render(<><ProgressRow title="Uploading audio" now="Paper Lanterns · 23 MB" done={12} total={48} amount="1.2 GB of 3.4 GB" fraction={0.25} />
      <StorageRow s={{ limit: null, usage: 1000, chorus: 400, audio_files: 0, audio_bytes: 0 }} />
      <StatusRow tone="error" title="Your Google Drive is full" help="Audio uploads have stopped." /></>);
    const bar = screen.getByRole("progressbar");
    expect(bar.getAttribute("aria-valuetext")).toBe("12 of 48 songs, 1.2 GB of 3.4 GB");
    expect(screen.getByText("12 of 48")).not.toBeNull();
    expect(screen.getByText("Now: Paper Lanterns · 23 MB")).not.toBeNull();
    expect(screen.queryByText(/^Free/)).toBeNull(); // unlimited plans have no "free"
    expect(screen.getByRole("status").querySelector('.sico[data-s="error"]')).not.toBeNull();
  });
});

describe("backups", () => {
  it("shows the switch, the stepper, Back up now with the last backup and Restore with the count", async () => {
    await show(connected());
    expect(screen.getByRole("switch", { name: "Automatic backups" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText("10")).not.toBeNull();
    await screen.findByText("3 backups in your Drive");
    expect(screen.getByText(/Last backup today at \d\d:\d\d · 1\.8 MB/)).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Automatic backups to keep: More" }));
    await waitFor(() => expect(api.syncSettings).toHaveBeenCalledWith({ backups_keep: 11 }));
  });
  it("backs up now: the button says so while it works", async () => {
    await show(connected());
    let done!: () => void;
    api.syncBackUp.mockReturnValue(new Promise((r) => { done = () => r(backups[0]); }));
    fireEvent.click(screen.getByRole("button", { name: "Back up now" }));
    expect((await screen.findByRole("button", { name: "Backing up…" }) as HTMLButtonElement).disabled).toBe(true);
    done();
    await waitFor(() => expect(say).toHaveBeenCalledWith("ok", "Backed up to Drive"));
  });
  it("lists the backups newest first with the kind written, and a row asks before it restores", async () => {
    await show(connected());
    await screen.findByText("3 backups in your Drive");
    fireEvent.click(screen.getByRole("button", { name: "Restore…" }));
    const dlg = await screen.findByRole("dialog", { name: "Restore from Drive" });
    const rows = within(dlg).getAllByRole("button").filter((b) => b.classList.contains("bk"));
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringMatching(/^Today, \d\d:\d\djelly · 1\.8 MB · automatic$/),
      expect.stringMatching(/^(Yesterday|\d+ \w+), \d\d:\d\dPixel 8 · 1\.7 MB · made by you$/),
      expect.stringMatching(/jelly · 1\.7 MB · before a restore$/),
    ]);
    expect(within(dlg).getByText("Pick a backup. Chorus asks before anything changes.")).not.toBeNull();
    expect(within(dlg).getByText("3 backups · the last 10 automatic ones and every backup you made yourself")).not.toBeNull();
    api.syncRestore.mockResolvedValue({ songs: 1, games: 0, words: 0, playlists: 0, saved_as: "x" });
    fireEvent.click(rows[1]!);
    await waitFor(() => expect(api.syncRestore).toHaveBeenCalledWith("b2"));
    expect(answer.confirm.mock.calls[0]![0]).toMatchObject({ action: "Restore", body: expect.stringContaining("A copy of what is here now is saved first.") });
    expect(say).toHaveBeenCalledWith("ok", "Backup restored");
  });
  it("brings the list back when the restore is not confirmed", async () => {
    await show(connected());
    await screen.findByText("3 backups in your Drive");
    fireEvent.click(screen.getByRole("button", { name: "Restore…" }));
    const dlg = await screen.findByRole("dialog", { name: "Restore from Drive" });
    answer.confirm.mockResolvedValue(false);
    fireEvent.click(within(dlg).getAllByRole("button").find((b) => b.classList.contains("bk"))!);
    await waitFor(() => expect(answer.confirm).toHaveBeenCalled());
    await screen.findByRole("dialog", { name: "Restore from Drive" });
    expect(api.syncRestore).not.toHaveBeenCalled();
  });
  it("saves the backup file and restores from a chosen file after asking", async () => {
    await show(base);
    api.backupFile.mockResolvedValue(new Blob(["{}"]));
    fireEvent.click(screen.getByRole("button", { name: "Save to file" }));
    await waitFor(() => expect(saved).toHaveBeenCalled());
    expect(saved.mock.calls[0]![0]).toMatch(/^chorus-backup-\d{4}-\d\d-\d\d\.json$/);
    api.restoreFile.mockResolvedValue({ songs: 0, games: 0, words: 0, playlists: 0, saved_as: "x" });
    const input = screen.getByLabelText("Restore from file", { selector: "input" }) as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(["{}"], "b.json")] } });
    await waitFor(() => expect(api.restoreFile).toHaveBeenCalled());
    expect(answer.confirm.mock.calls[0]![0]).toMatchObject({ title: "Restore this backup?" });
  });
});

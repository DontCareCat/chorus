// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SyncBackupDto, SyncStatusDto } from "../services/api";

const api = vi.hoisted(() => ({
  syncStatus: vi.fn(), syncConnect: vi.fn(), syncPoll: vi.fn(), syncCancel: vi.fn(), syncDisconnect: vi.fn(), syncSettings: vi.fn(), syncNow: vi.fn(), syncDevices: vi.fn(),
  syncForget: vi.fn(), syncBackups: vi.fn(), syncStorage: vi.fn(), syncRemoveAudio: vi.fn(), syncOauthStart: vi.fn(), syncKeySet: vi.fn(), syncKeyEnter: vi.fn(), syncKeyChange: vi.fn(), syncKeyReset: vi.fn(),
}));
vi.mock("../services/api", async (orig) => ({ ...(await orig<typeof import("../services/api")>()), api }));
const answer = vi.hoisted(() => ({ confirm: vi.fn(async (_o: unknown) => true) }));
vi.mock("./Confirm", () => ({ useConfirm: () => answer.confirm }));

import { ProgressRow, StatusRow, StorageRow, SyncSection } from "./SyncSection";

const base: SyncStatusDto = {
  available: true, guest: false, connected: false, state: "disconnected", error_message: null, google_email: null, enabled: false, audio_enabled: false, backups_enabled: false,
  audio: null, audio_error: null, audio_cellular: false, key_step: null, key_created_by: null, connect_mode: "code", oauth_pending: false, backups_keep: 10, device_id: "d1", device_name: "jelly", last_sync_at: null, last_backup_at: null, flow: null,
};
const connected = (p: Partial<SyncStatusDto> = {}): SyncStatusDto => ({
  ...base, connected: true, state: "synced", google_email: "ye@example.test", enabled: true, backups_enabled: true, last_sync_at: new Date(Date.now() - 2 * 60_000).toISOString(),
  last_backup_at: new Date().toISOString(), ...p,
});
const backups: SyncBackupDto[] = [
  { id: "b1", name: "n1", created: new Date().toISOString(), device: "jelly", size: Math.round(1.8 * 1024 * 1024), auto: true, kind: "auto" },
  { id: "b2", name: "n2", created: new Date(Date.now() - 86_400_000).toISOString(), device: "Pixel 8", size: Math.round(1.7 * 1024 * 1024), auto: false, kind: "manual" },
  { id: "b3", name: "n3", created: new Date(Date.now() - 3 * 86_400_000).toISOString(), device: "jelly", size: Math.round(1.7 * 1024 * 1024), auto: false, kind: "restore" },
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
    expect(screen.getByText(/a private app folder for your sync data and backups \(encrypted\)/)).not.toBeNull();
    expect(screen.queryByText("Audio files")).toBeNull(); // not drawn until Drive is connected
    expect(screen.getByRole("link", { name: /Backups/ }).getAttribute("href")).toBe("#/settings/backups"); // the Backups card is one row that opens the sub-page
    expect(screen.getByText("Save to a file or restore from one")).not.toBeNull();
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
    expect([...document.querySelectorAll(".scard-sub")].map((e) => e.textContent)).toEqual(["Audio files"]);
    expect(screen.getByText("Sync password")).not.toBeNull();
    await waitFor(() => expect(screen.getByRole("link", { name: /Backups/ }).textContent).toContain("3 on Drive · last today at"));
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


describe("sign-in", () => {
  it("opens a Google pop-up when the address allows it, and waits with Cancel", async () => {
    await show({ ...base, connect_mode: "popup" });
    const popup = { closed: false, close: vi.fn() } as unknown as Window;
    const open = vi.spyOn(window, "open").mockReturnValue(popup);
    api.syncOauthStart.mockResolvedValue({ url: "https://accounts.google.com/o/oauth2/v2/auth?x=1" });
    api.syncStatus.mockResolvedValue({ ...base, connect_mode: "popup", oauth_pending: true });
    fireEvent.click(screen.getByRole("button", { name: "Connect Google Drive" }));
    await screen.findByText("Finish signing in in the Google window.");
    expect(open).toHaveBeenCalledWith("https://accounts.google.com/o/oauth2/v2/auth?x=1", "chorus-google", expect.stringContaining("popup=yes"));
    expect(screen.queryByText("ABCD-EFGH")).toBeNull(); // no code in this mode
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(api.syncCancel).toHaveBeenCalled());
    expect(popup.close).toHaveBeenCalled();
    open.mockRestore();
  });
  it("says so when the browser blocked the pop-up, and offers Try again", async () => {
    await show({ ...base, connect_mode: "popup" });
    vi.spyOn(window, "open").mockReturnValue(null);
    api.syncOauthStart.mockResolvedValue({ url: "https://accounts.google.com/x" });
    fireEvent.click(screen.getByRole("button", { name: "Connect Google Drive" }));
    expect(await screen.findByText("The Google window was blocked")).not.toBeNull();
    expect(screen.getByText("Allow pop-ups for this address in your browser, then try again.")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Try again" }).className).toBe("btn small");
    expect(api.syncCancel).toHaveBeenCalled();
  });
  it("does not cancel just because the window reads as closed (Google's pages can make it so at once): the server decides", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await show({ ...base, connect_mode: "popup" });
    const popup = { closed: true, close: vi.fn() }; // as with a Cross-Origin-Opener-Policy
    vi.spyOn(window, "open").mockReturnValue(popup as unknown as Window);
    api.syncOauthStart.mockResolvedValue({ url: "https://accounts.google.com/x" });
    api.syncStatus.mockResolvedValue({ ...base, connect_mode: "popup", oauth_pending: true });
    fireEvent.click(screen.getByRole("button", { name: "Connect Google Drive" }));
    await screen.findByText("Finish signing in in the Google window.");
    await act(async () => { await vi.advanceTimersByTimeAsync(8000); });
    expect(screen.getByText("Finish signing in in the Google window.")).not.toBeNull(); // still waiting
    expect(api.syncCancel).not.toHaveBeenCalled();
    api.syncStatus.mockResolvedValue(connected()); // Google sent the person back: the server has the token
    await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
    await screen.findByText("ye@example.test");
    expect(say).toHaveBeenCalledWith("ok", "Google Drive connected");
  });
  it("tells the person when the server stopped waiting (the sign-in expired or was refused)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await show({ ...base, connect_mode: "popup" });
    vi.spyOn(window, "open").mockReturnValue({ closed: false, close: vi.fn() } as unknown as Window);
    api.syncOauthStart.mockResolvedValue({ url: "https://accounts.google.com/x" });
    api.syncStatus.mockResolvedValue({ ...base, connect_mode: "popup", oauth_pending: true });
    fireEvent.click(screen.getByRole("button", { name: "Connect Google Drive" }));
    await screen.findByText("Finish signing in in the Google window.");
    api.syncStatus.mockResolvedValue({ ...base, connect_mode: "popup", oauth_pending: false });
    await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
    await waitFor(() => expect(say).toHaveBeenCalledWith("error", "Google Drive was not connected."));
    expect(screen.getByRole("button", { name: "Connect Google Drive" })).not.toBeNull();
  });
  it("shows the code (not a pop-up) on a LAN address, with the reason", async () => {
    await show({ ...base, connect_mode: "code", flow: { user_code: "ABCD-EFGH", verification_url: "https://www.google.com/device", expires_in: 900 } });
    expect(screen.getByText("ABCD-EFGH")).not.toBeNull();
    expect(screen.getByText("Google only signs in on this address with a code.").tagName).toBe("B");
  });
});

describe("sync password", () => {
  const setStep = () => ({ ...connected(), state: "password" as const, key_step: "set" as const });
  it("asks the first device for a password, twice, and says Chorus cannot recover it", async () => {
    await show(setStep());
    expect(screen.getByText("Set a sync password")).not.toBeNull();
    expect(screen.getByText(/Song files in the Chorus folder are not encrypted\./)).not.toBeNull();
    expect(screen.getByText("Chorus can’t recover this password.")).not.toBeNull();
    const set = screen.getByRole("button", { name: "Set password" }) as HTMLButtonElement;
    expect(set.disabled).toBe(true);
    const [first, second] = [screen.getByLabelText("Sync password"), screen.getByLabelText("Repeat it")] as HTMLInputElement[];
    expect([first!.type, first!.autocomplete]).toEqual(["password", "new-password"]);
    fireEvent.change(first!, { target: { value: "short" } });
    fireEvent.change(second!, { target: { value: "short" } });
    expect(set.disabled).toBe(true); // under 8 characters
    fireEvent.change(first!, { target: { value: "long enough pw" } });
    expect(screen.getByText("The passwords don’t match.")).not.toBeNull();
    fireEvent.change(second!, { target: { value: "long enough pw" } });
    expect(set.disabled).toBe(false);
    api.syncKeySet.mockResolvedValue(connected());
    fireEvent.click(set);
    await waitFor(() => expect(api.syncKeySet).toHaveBeenCalledWith("long enough pw"));
    await screen.findByText("Up to date");
    expect(say).toHaveBeenCalledWith("ok", "Sync is on");
  });
  it("shows and hides the password", async () => {
    await show(setStep());
    const field = screen.getByLabelText("Sync password") as HTMLInputElement;
    fireEvent.click(screen.getAllByRole("button", { name: "Show password" })[0]!);
    expect(field.type).toBe("text");
    fireEvent.click(screen.getAllByRole("button", { name: "Hide password" })[0]!);
    expect(field.type).toBe("password");
  });
  it("Cancel in the set step disconnects", async () => {
    await show(setStep());
    api.syncDisconnect.mockResolvedValue(base);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await screen.findByRole("button", { name: "Connect Google Drive" });
  });
  it("asks another device for it, naming where it was set, and refuses a wrong one in the field", async () => {
    await show({ ...connected(), state: "password", key_step: "enter", key_created_by: { device: "Pixel 8", at: "2026-11-12T08:00:00Z" } });
    expect(screen.getByText(/set on your first device \(Pixel 8, 12 Nov\)\./)).not.toBeNull();
    const field = screen.getByLabelText("Sync password") as HTMLInputElement;
    expect(field.autocomplete).toBe("current-password");
    const unlock = screen.getByRole("button", { name: "Unlock" }) as HTMLButtonElement;
    expect(unlock.disabled).toBe(true);
    const { ApiError } = await import("../services/api");
    api.syncKeyEnter.mockRejectedValueOnce(new ApiError("wrong_sync_password", "no", 422));
    fireEvent.change(field, { target: { value: "wrong one" } });
    fireEvent.click(unlock);
    const err = await screen.findByText("That password doesn’t open your sync data. Try again.");
    expect(err.getAttribute("role")).toBe("alert");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    api.syncKeyEnter.mockResolvedValueOnce(connected());
    fireEvent.change(field, { target: { value: "right one" } });
    expect(screen.queryByText("That password doesn’t open your sync data. Try again.")).toBeNull(); // typing clears the error
    fireEvent.click(unlock);
    await screen.findByText("Up to date");
  });
  it("Forgot it? Start over asks first, then shows the set step", async () => {
    await show({ ...connected(), state: "password", key_step: "enter" });
    api.syncKeyReset.mockResolvedValue({ ...connected(), state: "password", key_step: "set" });
    fireEvent.click(screen.getByRole("button", { name: "Forgot it? Start over" }));
    await screen.findByText("Set a sync password");
    expect(answer.confirm.mock.calls[0]![0]).toMatchObject({ title: "Start over with a new sync password?", action: "Start over" });
  });
  it("changes the password in a window with three fields", async () => {
    await show(connected());
    fireEvent.click(screen.getByRole("button", { name: "Change" }));
    const dlg = await screen.findByRole("dialog", { name: "Change sync password" });
    const change = within(dlg).getByRole("button", { name: "Change password" }) as HTMLButtonElement;
    expect(change.disabled).toBe(true);
    fireEvent.change(within(dlg).getByLabelText("Current password"), { target: { value: "old password" } });
    fireEvent.change(within(dlg).getByLabelText("New password"), { target: { value: "new password 1" } });
    fireEvent.change(within(dlg).getByLabelText("Repeat the new password"), { target: { value: "new password 1" } });
    expect(change.disabled).toBe(false);
    api.syncKeyChange.mockResolvedValue(connected());
    fireEvent.click(change);
    await waitFor(() => expect(api.syncKeyChange).toHaveBeenCalledWith("old password", "new password 1"));
    expect(say).toHaveBeenCalledWith("ok", "Sync password changed");
  });
});

describe("audio files on the web", () => {
  it("says where song files go and has no mobile-data switch (that is Android's)", async () => {
    await show(connected());
    expect(screen.getByText("Where song files go")).not.toBeNull();
    expect(screen.getByText("To a “Chorus” folder you can see in your Drive, and into this server’s library.")).not.toBeNull();
    expect(screen.queryByText("Use mobile data")).toBeNull();
  });
});

describe("audio transfer", () => {
  it("shows the progress row while files move and the amount under the bar", async () => {
    await show(connected({ audio_enabled: true, audio: { direction: "up", done: 12, total: 48, bytes_done: 1.2 * 1024 ** 3, bytes_total: 3.4 * 1024 ** 3, current: "Paper Lanterns · 23 MB" } }));
    const bar = await screen.findByRole("progressbar");
    expect(bar.getAttribute("aria-valuetext")).toBe("12 of 48 songs, 1.2 GB of 3.4 GB");
    expect(screen.getByText("Uploading audio")).not.toBeNull();
    expect(screen.getByText("Now: Paper Lanterns · 23 MB")).not.toBeNull();
    expect(bar.getAttribute("aria-valuenow")).toBe("35");
  });
  it("says Downloading when files come in, and shows nothing when idle", async () => {
    await show(connected({ audio_enabled: true, audio: { direction: "down", done: 3, total: 9, bytes_done: 64e6, bytes_total: 210e6, current: "Río de papel · 9 MB" } }));
    expect(screen.getByText("Downloading audio")).not.toBeNull();
    cleanup();
    await show(connected({ audio_enabled: true }));
    expect(screen.queryByRole("progressbar")).toBeNull();
  });
  it("stops with a written reason when the Drive is full, above the meter", async () => {
    await show(connected({ audio_enabled: true, audio_error: "quota" }));
    expect(screen.getByText("Your Google Drive is full")).not.toBeNull();
    expect(screen.getByText("Audio uploads have stopped. Everything else keeps syncing.")).not.toBeNull();
  });
});

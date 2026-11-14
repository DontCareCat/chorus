// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SyncBackupDto, SyncStatusDto } from "../services/api";

const api = vi.hoisted(() => ({ syncStatus: vi.fn(), syncBackups: vi.fn(), syncBackUp: vi.fn(), syncRestore: vi.fn(), syncBackupDelete: vi.fn(), syncBackupFile: vi.fn(), syncSettings: vi.fn(), backupFile: vi.fn(), restoreFile: vi.fn() }));
vi.mock("../services/api", async (orig) => ({ ...(await orig<typeof import("../services/api")>()), api }));
vi.mock("../hooks/useAuth", () => ({ useAuth: () => ({ user: { id: 1, is_admin: true, is_guest: false, display_name: "Ye" } }) }));
const answer = vi.hoisted(() => ({ confirm: vi.fn(async (_o: unknown) => true) }));
vi.mock("../components/Confirm", () => ({ useConfirm: () => answer.confirm }));
const saved = vi.hoisted(() => vi.fn());
vi.mock("../lib/save-file", () => ({ saveFile: saved }));
const layout = vi.hoisted(() => ({ value: "desktop" }));
vi.mock("../hooks/useLayout", () => ({ useLayout: () => layout.value }));

import { BackupsPage } from "./BackupsPage";

const status = (p: Partial<SyncStatusDto> = {}): SyncStatusDto => ({
  available: true, guest: false, connected: true, state: "synced", error_message: null, google_email: "ye@example.test", enabled: true, audio_enabled: false, audio: null, audio_error: null, audio_cellular: false, key_step: null,
  key_created_by: null, connect_mode: "code", oauth_pending: false, backups_enabled: true, backups_keep: 10, device_id: "d1", device_name: "jelly", last_sync_at: null, last_backup_at: new Date().toISOString(), flow: null, ...p,
});
const mk = (id: string, ago: number, kind: SyncBackupDto["kind"], device = "Pixel 8"): SyncBackupDto => ({ id, name: id, created: new Date(Date.now() - ago).toISOString(), device, size: Math.round(1.8 * 1024 * 1024), auto: kind === "auto", kind });
const rows = [mk("b1", 60_000, "auto"), mk("b2", 86_400_000, "manual", "jelly"), mk("b3", 3 * 86_400_000, "restore")];

beforeEach(() => {
  layout.value = "desktop";
  api.syncStatus.mockResolvedValue(status());
  api.syncBackups.mockResolvedValue(rows);
  api.syncSettings.mockImplementation(async (p: object) => ({ ...status(), ...p }));
  window.scrollTo = vi.fn() as never;
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => undefined, removeEventListener: () => undefined })) as never;
  answer.confirm.mockResolvedValue(true);
});
afterEach(() => { cleanup(); vi.clearAllMocks(); sessionStorage.clear(); });

describe("BackupsPage", () => {
  it("has a crumb back to Sync, the title and help, and the Drive and File cards", async () => {
    render(<BackupsPage />);
    await screen.findByText("On Drive · 3");
    expect(screen.getByRole("heading", { name: "Backups" })).not.toBeNull();
    expect(screen.getByText("Copies of everything in Chorus. Song files are not included.")).not.toBeNull();
    expect(screen.getByRole("link", { name: /Sync/, description: "" } as never)).not.toBeNull();
    expect(screen.getByRole("switch", { name: "Automatic backups" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("button", { name: "Save to file" })).not.toBeNull();
    expect(document.querySelector('.snav [aria-current="true"]')!.textContent).toBe("Sync"); // the index keeps the parent section current
  });
  it("lists the backups newest first with the kind written", async () => {
    render(<BackupsPage />);
    await screen.findByText("On Drive · 3");
    const items = [...document.querySelectorAll(".bklist li")].map((li) => li.textContent);
    expect(items[0]).toMatch(/^Today, \d\d:\d\dPixel 8 · 1\.8 MB · automatic$/);
    expect(items[1]).toMatch(/jelly · 1\.8 MB · made by you$/);
    expect(items[2]).toMatch(/Pixel 8 · 1\.8 MB · before a restore$/);
  });
  it("opens the ⋮ menu (inverse button), with Restore, Download and a Delete in red after a divider", async () => {
    render(<BackupsPage />);
    await screen.findByText("On Drive · 3");
    const more = screen.getAllByRole("button", { name: /^More for the backup from/ })[0]!;
    fireEvent.click(more);
    expect(more.getAttribute("aria-expanded")).toBe("true");
    const menu = screen.getByRole("menu");
    expect(within(menu).getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Restore…", "Download", "Delete"]);
    expect(menu.querySelector("hr")).not.toBeNull();
    expect(within(menu).getByRole("menuitem", { name: "Delete" }).className).toContain("danger");
  });
  it("restores after asking, with the date in the question", async () => {
    render(<BackupsPage />);
    await screen.findByText("On Drive · 3");
    fireEvent.click(screen.getAllByRole("button", { name: /^More for the backup from/ })[1]!);
    api.syncRestore.mockResolvedValue({ songs: 0, games: 0, words: 0, playlists: 0, saved_as: "x" });
    fireEvent.click(screen.getByRole("menuitem", { name: "Restore…" }));
    await waitFor(() => expect(api.syncRestore).toHaveBeenCalledWith("b2"));
    expect(answer.confirm.mock.calls[0]![0]).toMatchObject({ title: expect.stringMatching(/^Restore the backup from yesterday, \d\d:\d\d\?$/), action: "Restore" });
  });
  it("downloads the decrypted file", async () => {
    render(<BackupsPage />);
    await screen.findByText("On Drive · 3");
    fireEvent.click(screen.getAllByRole("button", { name: /^More for the backup from/ })[0]!);
    api.syncBackupFile.mockResolvedValue(new Blob(["{}"]));
    fireEvent.click(screen.getByRole("menuitem", { name: "Download" }));
    await waitFor(() => expect(saved).toHaveBeenCalled());
    expect(api.syncBackupFile).toHaveBeenCalledWith("b1");
    expect(saved.mock.calls[0]![0]).toMatch(/^chorus-backup-\d{4}-\d\d-\d\d\.json$/);
  });
  it("deletes after asking and shows the shorter list", async () => {
    render(<BackupsPage />);
    await screen.findByText("On Drive · 3");
    fireEvent.click(screen.getAllByRole("button", { name: /^More for the backup from/ })[2]!);
    api.syncBackupDelete.mockResolvedValue(rows.slice(0, 2));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    await screen.findByText("On Drive · 2");
    expect(answer.confirm.mock.calls[0]![0]).toMatchObject({ body: "It is removed from your Drive. Nothing in Chorus changes.", action: "Delete backup" });
  });
  it("does not delete when the person says no", async () => {
    render(<BackupsPage />);
    await screen.findByText("On Drive · 3");
    fireEvent.click(screen.getAllByRole("button", { name: /^More for the backup from/ })[0]!);
    answer.confirm.mockResolvedValue(false);
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    await waitFor(() => expect(answer.confirm).toHaveBeenCalled());
    expect(api.syncBackupDelete).not.toHaveBeenCalled();
  });
  it("backs up now, and changes the automatic switch and the number to keep", async () => {
    render(<BackupsPage />);
    await screen.findByText("On Drive · 3");
    api.syncBackUp.mockResolvedValue(rows[0]);
    fireEvent.click(screen.getByRole("button", { name: "Back up now" }));
    await waitFor(() => expect(api.syncBackUp).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("switch", { name: "Automatic backups" }));
    await waitFor(() => expect(api.syncSettings).toHaveBeenCalledWith({ backups_enabled: false }));
    fireEvent.click(screen.getByRole("button", { name: "Automatic backups to keep: Less" }));
    await waitFor(() => expect(api.syncSettings).toHaveBeenCalledWith({ backups_keep: 9 }));
  });
  it("without Drive shows only the file card", async () => {
    api.syncStatus.mockResolvedValue(status({ connected: false, state: "disconnected" }));
    render(<BackupsPage />);
    await screen.findByText("Connect Google Drive in Settings to keep copies there too.");
    expect(screen.queryByText("Automatic backups")).toBeNull();
    expect(screen.getByRole("button", { name: "Restore from file" })).not.toBeNull();
  });
  it("on a phone has no crumb and no section index (the header has the back arrow) and the menu is a sheet", async () => {
    layout.value = "phone";
    document.documentElement.dataset.layout = "phone";
    render(<BackupsPage />);
    await screen.findByText("On Drive · 3");
    expect(document.querySelector(".crumb")).toBeNull();
    expect(document.querySelector(".snav")).toBeNull();
    fireEvent.click(screen.getAllByRole("button", { name: /^More for the backup from/ })[0]!);
    expect(document.querySelector(".sheet")).not.toBeNull();
    document.documentElement.dataset.layout = "wide";
  });
  it("the section index goes back to Settings and to the chosen section", async () => {
    render(<BackupsPage />);
    await screen.findByText("On Drive · 3");
    fireEvent.click(screen.getByRole("button", { name: "Lyrics" }));
    expect(sessionStorage.getItem("chorus-settings-jump")).toBe("lyrics");
    expect(location.hash).toBe("#/settings");
  });
});

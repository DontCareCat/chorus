// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useQueue } from "../hooks/useQueue";
import { en } from "../i18n/en";
import type { SongDto } from "../services/api";
import { QueuePanel } from "./QueuePanel";

const songs = [1, 2, 3].map((id) => ({ id, title: `Song ${id}`, artist: "A", has_cover: false } as SongDto));
let setQueue: ReturnType<typeof useQueue>["set"] | null = null;
function Seed() { setQueue = useQueue().set; return null; }

beforeEach(() => { document.documentElement.dataset.layout = "phone"; });
afterEach(() => { cleanup(); vi.useRealTimers(); delete document.documentElement.dataset.layout; });

describe("QueuePanel on a phone", () => {
  it("opens a row's menu as its own sheet on the page, not inside the row (so it is not placed, clipped or dragged with the row)", () => {
    render(<Seed />);
    act(() => setQueue!({ items: songs.map((s) => ({ songId: s.id, difficulty: "medium", mode: "choice" })), cursor: 0 }));
    render(<QueuePanel songs={songs} games={[]} phone onClose={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: en.songMenu.open("Song 2") }));
    const sheet = screen.getByRole("dialog", { name: "Song 2" });
    expect(sheet.closest("li")).toBeNull();
    expect(sheet.closest(".queue-list")).toBeNull();
    expect(sheet.parentElement!.parentElement).toBe(document.body); // .sheet-scrim sits on the body
  });
});

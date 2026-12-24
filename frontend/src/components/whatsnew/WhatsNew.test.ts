import { describe, expect, it } from "vitest";
import { RELEASES } from "../../whatsnew/releases";
import { hasMedia } from "./WhatsNew";

describe("What's new pages without a clip", () => {
  it("show no empty clip stage: only pages with a clip or still get one", () => {
    const latest = RELEASES[0]!;
    const bare = latest.items.filter((i) => !hasMedia(i, "phone")).map((i) => i.id);
    expect(bare).toEqual(["restore-lyrics", "faster-answers"]);
    expect(hasMedia({ id: "s", title: "S", body: "s", setting: { key: "waitRight", note: "", options: [{ value: true, label: "On", help: "" }] } } as never, "phone")).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { editorCommand } from "../src/commands/editor.js";

describe("godotwright editor play --user-dir", () => {
  it("play takes --user-dir, so its log cursor is taken where `godotwright logs --user-dir` reads; other ops do not", () => {
    const editor = editorCommand();
    const options = (name: string) => editor.commands.find((c) => c.name() === name)!.options.map((o) => o.long);
    expect(options("play")).toContain("--user-dir");
    expect(options("stop")).not.toContain("--user-dir");
    expect(options("status")).not.toContain("--user-dir");
  });
});

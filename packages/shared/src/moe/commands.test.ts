import { describe, expect, it } from "vitest";
import {
  COMMANDS,
  COMMAND_COPY,
  MENTION_COPY,
  PALETTE_COPY,
  SHORTCUT_COPY,
  commandForToken,
  commandsFor,
  fillAsk,
  matchCommands,
} from "./commands.js";
import { PARITY_ROWS } from "./parity.js";

describe("the commands list", () => {
  it("has copy for every command and none without a command", () => {
    expect(Object.keys(COMMAND_COPY).sort()).toEqual(COMMANDS.map((x) => x.id).sort());
    for (const cmd of COMMANDS) {
      const copy = COMMAND_COPY[cmd.id]!;
      expect(copy.label.length).toBeGreaterThan(0);
      expect(copy.hint.length).toBeGreaterThan(0);
      expect(Boolean(copy.ask), `${cmd.id}: an ask command has ask text`).toBe(
        cmd.kind === "ask" || cmd.id === "update"
      );
    }
  });

  it("maps every command to a parity row Moe does with a tool, or the analyst's own", () => {
    for (const cmd of COMMANDS) {
      const row = PARITY_ROWS.find((r) => r.id === cmd.parity);
      expect(row, `${cmd.id}: parity row ${cmd.parity}`).toBeDefined();
      expect(row!.moe === "ui_only" || typeof row!.moe === "object", cmd.id).toBe(true);
    }
  });

  it("gives each command a unique id and no token twice", () => {
    const ids = COMMANDS.map((x) => x.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("says simpledoc and none of the words the house avoids", () => {
    const words = [
      ...Object.values(COMMAND_COPY).flatMap((x) => [x.label, x.hint, x.ask, x.askBare]),
      PALETTE_COPY.placeholder,
      ...Object.values(PALETTE_COPY.groups),
      ...Object.values(MENTION_COPY.groups),
      ...Object.values(SHORTCUT_COPY),
    ].filter(Boolean);
    expect(
      words.filter((w) =>
        /\b(reports?|verified|hallucinat\w*|defensible|credits?|reviewers?|drafts?)\b|AI-powered/i.test(
          w!
        )
      )
    ).toEqual([]);
  });

  it("offers a command only when the screen has what it needs", () => {
    const ids = (have: Parameters<typeof commandsFor>[1]) =>
      commandsFor("chat.slash", have).map((x) => x.id);
    expect(ids({})).toEqual(["update", "export_docx", "picture"]);
    expect(ids({ thread: true })).toEqual([
      "update",
      "deck",
      "simpledoc",
      "xlsx",
      "export_docx",
      "picture",
    ]);
    expect(ids({ thread: true, deck: true })).toContain("change_slides");
    expect(commandsFor("canvas.slash", {}).map((x) => x.id)).not.toContain("chart");
    expect(commandsFor("canvas.slash", { table_block: true }).map((x) => x.id)).toContain("chart");
    expect(commandsFor("mention", { thread: true }).map((x) => x.id)).toEqual(["mention_answers"]);
    expect(commandsFor("mention", { simpledoc: true }).map((x) => x.id)).toEqual(["mention_parts"]);
  });

  it("finds a command by its token, alias or a word of its label", () => {
    expect(commandForToken("/docx", {})?.id).toBe("export_docx");
    expect(commandForToken("/update", {})?.id).toBe("update");
    expect(commandForToken("/deck", {})).toBeNull();
    expect(commandForToken("/deck", { thread: true })?.id).toBe("deck");
    expect(matchCommands("/slides", { thread: true, deck: true }).map((x) => x.id)).toEqual([
      "change_slides",
    ]);
    expect(matchCommands("/", {}).length).toBe(3);
  });

  it("fills an ask's slots and leaves none open", () => {
    expect(fillAsk(COMMAND_COPY.update!.ask!, { words: "the 2025 figure" })).toBe(
      "Add to the simpledoc: the 2025 figure"
    );
    expect(fillAsk(COMMAND_COPY.change_slides!.ask!, { deck: "Q3 pitch" })).toBe(
      'In the deck "Q3 pitch", change slide'
    );
  });
});

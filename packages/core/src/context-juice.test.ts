import { describe, expect, it } from "vitest";
import { compressTurnText, extractAnchors, squeezeHistory } from "./context-juice.js";

describe("squeezeHistory", () => {
  const long = (word: string) =>
    `${word} decided to use /srv/app/config.json and token=abc12345. ` +
    "This is one long paragraph that keeps going so it is worth compressing. ".repeat(4);

  it("keeps recent turns verbatim and compresses old prose", () => {
    const history = Array.from({ length: 12 }, (_, index) => ({
      role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
      text: long(`turn${index}`),
    }));
    const { projected, stats } = squeezeHistory(history, {
      keepRecentTurns: 4,
      compressionRatio: 0.3,
      minTurnsBeforeCompression: 10,
      minMessageChars: 100,
    });
    expect(stats.turnsCompressed).toBeGreaterThan(0);
    expect(stats.charsAfter).toBeLessThan(stats.charsBefore);
    // The newest four messages are untouched.
    expect(projected.slice(-4).every((turn) => !turn.compressed)).toBe(true);
    expect(projected.some((turn) => turn.text.includes("/srv/app/config.json"))).toBe(true);
  });

  it("leaves a short history untouched", () => {
    const history = [
      { role: "user" as const, text: "short" },
      { role: "assistant" as const, text: "reply" },
    ];
    const { projected, stats } = squeezeHistory(history, { keepRecentTurns: 6 });
    expect(stats.turnsCompressed).toBe(0);
    expect(projected.map((turn) => turn.text)).toEqual(["short", "reply"]);
  });

  it("drops the oldest messages when a hard budget cannot fit", () => {
    const history = Array.from({ length: 20 }, (_, index) => ({
      role: "user" as const,
      text: long(`turn${index}`),
    }));
    const { stats } = squeezeHistory(history, {
      keepRecentTurns: 2,
      minTurnsBeforeCompression: 2,
      minMessageChars: 100,
      targetTokenBudget: 100,
    });
    expect(stats.turnsDropped).toBeGreaterThan(0);
  });

  it("preserves paths and ids as anchors", () => {
    expect(extractAnchors("see /srv/app/config.json and ABC-123")).toEqual(
      expect.arrayContaining(["/srv/app/config.json", "ABC-123"]),
    );
    const compressed = compressTurnText(
      `We decided to use /srv/app/config.json. ${"x ".repeat(400)}`,
      120,
      true,
    );
    expect(compressed.compressed).toContain("[anchors:");
    expect(compressed.compressed).toContain("/srv/app/config.json");
  });
});

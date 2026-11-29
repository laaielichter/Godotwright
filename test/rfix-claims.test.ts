import { describe, expect, it } from "vitest";
import { judgeClaims, parseExpectation } from "../src/ci/scenario.js";
import type { PlayReport } from "../src/play/play.js";

// Claims (expect) on a String the game printed with quotes or backslashes: var_to_str writes "say \"hi\"" and
// "C:\\Games", so a claim written that way, or with the plain text, must hold.
function report(value: string): PlayReport {
  return { scene: "res://main.tscn", frames: 2, fps: 60, samples: [{ frame: 1, values: { "L.text": value } }], output: "" } as unknown as PlayReport;
}

describe("scenario claims on strings with quotes or backslashes", () => {
  const cases: Array<[claim: string, printed: string, ok: boolean]> = [
    [String.raw`L.text == "say \"hi\""`, String.raw`"say \"hi\""`, true],
    [String.raw`L.text == "C:\\Games"`, String.raw`"C:\\Games"`, true],
    [String.raw`L.text == C:\Games`, String.raw`"C:\\Games"`, true],
    [String.raw`L.text != "say \"hi\""`, String.raw`"say \"hi\""`, false],
    [String.raw`L.text == "say \"bye\""`, String.raw`"say \"hi\""`, false],
    [`L.text == "plain"`, `"plain"`, true],
  ];
  for (const [claim, printed, ok] of cases) {
    it(`${claim} against ${printed} is ${ok}`, () => {
      const [result] = judgeClaims([parseExpectation(`${claim} @ 1`)], report(printed), 2);
      expect(result!.ok, JSON.stringify(result)).toBe(ok);
    });
  }
});

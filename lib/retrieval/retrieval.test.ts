import { describe, it, expect } from "node:test";
import { buildChunks } from "./chunks";
import { sha256 } from "node:crypto";

describe("chunks", () => {
  it("merges overlapping ranges", () => {
    const symbols = [
      { name: "a", kind: "function", location: { line: 1, endLine: 5 } },
      { name: "b", kind: "function", location: { line: 3, endLine: 7 } },
    ];
    const total = 10;
    const ranges = (require("./chunks") as any).rangesOf(symbols, total);
    expect(ranges).toEqual([
      { start: 1, end: 7, symbol_name: "a", symbol_kind: "function" },
      { start: 8, end: 10, symbol_name: "b", symbol_kind: "function" },
    ]);
  });

  it("deduplicates duplicate start lines", () => {
    const symbols = [
      { name: "a", kind: "function", location: { line: 1, endLine: 5 } },
      { name: "b", kind: "function", location: { line: 1, endLine: 3 } },
    ];
    const total = 10;
    const ranges = (require("./chunks") as any).rangesOf(symbols, total);
    expect(ranges).toEqual([
      { start: 1, end: 5, symbol_name: "a", symbol_kind: "function" },
      { start: 6, end: 10, symbol_name: "b", symbol_kind: "function" },
    ]);
  });

  it("handles symbol with endLine null", () => {
    const symbols = [
      { name: "a", kind: "function", location: { line: 1, endLine: 5 } },
      { name: "b", kind: "function", location: { line: 6, endLine: null } },
    ];
    const total = 10;
    const ranges = (require("./chunks") as any).rangesOf(symbols, total);
    expect(ranges).toEqual([
      { start: 1, end: 5, symbol_name: "a", symbol_kind: "function" },
      { start: 6, end: 10, symbol_name: "b", symbol_kind: "function" },
    ]);
  });

  it("calculates token estimate correctly", () => {
    const body = "line1\nline2\nline3";
    const text = body.split("\n");
    const chunk = (require("./chunks") as any).chunk(
      "test.ts",
      "ts",
      "symbol",
      "a",
      "function",
      1,
      3,
      text
    );
    expect(chunk.token_estimate).toBe(1); // 3 / 4 = 0.75 -> ceil = 1
  });
});
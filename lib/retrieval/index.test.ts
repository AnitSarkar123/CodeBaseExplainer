import { describe, it, expect } from "node:test";
import { indexAnalysis } from "./index";
import { createServerSupabase } from "../supabase/server";
import { sha256 } from "node:crypto";

describe("indexAnalysis", () => {
  it("calls replace_retrieval_chunks with correct payload", async () => {
    const mockDb = {
      from: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      eq: jest.fn().mockReturnThis(),
      in: jest.fn().mockReturnThis(),
      single: jest.fn().mockReturnThis(),
    };
    const mockFiles = [{ path: "a.ts" }];
    mockDb.select.mockImplementationOnce(() => ({
      eq: jest.fn().mockReturnThis(),
      in: jest.fn().mockReturnThis(),
      single: jest.fn().mockReturnThis(),
    }));
    const mockReplace = jest.fn().mockResolvedValue(5);
    const mockSupabase = {
      from: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      eq: jest.fn().mockReturnThis(),
      in: jest.fn().mockReturnThis(),
      single: jest.fn().mockReturnThis(),
    };
    // Mock replace_retrieval_chunks
    jest.mock("../supabase/database", () => ({
      replace_retrieval_chunks: mockReplace,
    }));
    // Mock createServerSupabase
    jest.mock("../supabase/server", () => ({
      createServerSupabase: jest.fn().mockReturnThis(),
    }));

    const { indexAnalysis } = await import("./index");
    await indexAnalysis(
      mockDb as any,
      "analysis-id",
      "org-id",
      [
        {
          path: "a.ts",
          language: "ts",
          chunk_kind: "module",
          symbol_name: null,
          symbol_kind: null,
          start_line: 1,
          end_line: 5,
          content_hash: "hash1",
          token_estimate: 10,
          body: "body",
        },
      ],
      { owner: "owner", name: "repo" },
      "commit-sha"
    );

    expect(mockReplace).toHaveBeenCalledWith("analysis-id", JSON.stringify([
      { path: "a.ts", language: "ts", chunk_kind: "module", symbol_name: null, symbol_kind: null, start_line: 1, end_line: 5, content_hash: "hash1", token_estimate: 10, body: "body" },
    ]));
  });
});
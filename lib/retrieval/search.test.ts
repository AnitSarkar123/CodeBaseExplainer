import { describe, it, expect } from "node:test";
import { searchAnalysis } from "./search";
import { createServerSupabase } from "../supabase/server";

describe("searchAnalysis", () => {
  it("returns results from all sources", async () => {
    const mockDb = {
      from: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      eq: jest.fn().mockReturnThis(),
      ilike: jest.fn().mockReturnThis(),
      or: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
    };
    const mockFts = [{ path: "a.ts", start_line: 1, end_line: 2, content_hash: "h1", token_estimate: 1 }];
    const mockExact = [{ path: "b.ts", start_line: 1, end_line: 2, name: "foo", content_hash: "h2", token_estimate: 1 }];
    const mockPath = [{ path: "c.ts", start_line: 1, end_line: 2, content_hash: "h3", token_estimate: 1 }];
    const mockDoc = [{ path: "d.ts", start_line: 1, end_line: 2, doc_comment: "foo", content_hash: "h4", token_estimate: 1 }];
    const mockTop = [{ path: "e.ts", start_line: 1, end_line: 2, content_hash: "h5", token_estimate: 1 }];

    mockDb.select
      .mockImplementationOnce(() => ({
        eq: jest.fn().mockReturnThis(),
        in: jest.fn().mockReturnThis(),
        single: jest.fn().mockReturnThis(),
      }))
      .select
      .mockImplementationOnce(() => ({
        eq: jest.fn().mockReturnThis(),
        in: jest.fn().mockReturnThis(),
        single: jest.fn().mockReturnThis(),
      }))
      .select
      .mockImplementationOnce(() => ({
        eq: jest.fn().mockReturnThis(),
        in: jest.fn().mockReturnThis(),
        single: jest.fn().mockReturnThis(),
      }))
      .select
      .mockImplementationOnce(() => ({
        eq: jest.fn().mockReturnThis(),
        in: jest.fn().mockReturnThis(),
        single: jest.fn().mockReturnThis(),
      }))
      .select
      .mockReturnThis();

    const mockSupabase = {
      from: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      eq: jest.fn().mockReturnThis(),
      ilike: jest.fn().mockReturnThis(),
      or: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
    };

    // Mock FTS
    mockSupabase.from.mockImplementationOnce(() => ({
      select: jest.fn().mockReturnThis(),
      eq: jest.fn().mockReturnThis(),
      ilike: jest.fn().mockReturnThis(),
    }));
    mockSupabase.from.mockReturnThis();
    mockSupabase.from.mockReturnThis();
    mockSupabase.from.mockReturnThis();
    mockSupabase.from.mockReturnThis();

    // Mock top hits
    mockSupabase.from.mockImplementationOnce(() => ({
      select: jest.fn().mockReturnThis(),
      order: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
    }));

    const { searchAnalysis } = await import("./search");
    const results = await searchAnalysis(
      mockSupabase as any,
      "analysis-id",
      "org-id",
      "foo"
    );

    // Verify that all sources were queried
    expect(mockSupabase.from).toHaveBeenCalledTimes(5); // 4 sources + top hits
    expect(results).toHaveLength(4);
  });
});
import { describe, it, expect } from "node:test";
import { sourceAtCommit } from "./source";
import { sha256 } from "node:crypto";

describe("sourceAtCommit", () => {
  it("returns source text when hash matches", async () => {
    const mockBuffer = Buffer.from("hello world");
    const mockHash = sha256(mockBuffer).digest("hex");
    // Mock fetchFileAt
    const mockFetch = jest.fn().mockResolvedValue(mockBuffer);
    // @ts-ignore
    global.fetchFileAt = mockFetch;

    const result = await sourceAtCommit(
      { owner: "owner", name: "repo" },
      "sha123",
      "file.txt",
      mockHash
    );
    expect(result).toBe("hello world");
    expect(mockFetch).toHaveBeenCalledWith(
      { owner: "owner", name: "repo" },
      "sha123",
      "file.txt"
    );
  });

  it("throws when file not found", async () => {
    const mockFetch = jest.fn().mockResolvedValue(null);
    // @ts-ignore
    global.fetchFileAt = mockFetch;

    await expect(
      sourceAtCommit(
        { owner: "owner", name: "repo" },
        "sha123",
        "missing.txt",
        "anyhash"
      )
    ).rejects.toThrow("File not found");
  });

  it("throws on hash mismatch", async () => {
    const mockBuffer = Buffer.from("hello");
    const mockHash = sha256(mockBuffer).digest("hex");
    const wrongHash = "differenthash";
    const mockFetch = jest.fn().mockResolvedValue(mockBuffer);
    // @ts-ignore
    global.fetchFileAt = mockFetch;

    await expect(
      sourceAtCommit(
        { owner: "owner", name: "repo" },
        "sha123",
        "file.txt",
        wrongHash
      )
    ).rejects.toThrow("Hash mismatch");
  });
});
import { selectContext } from "./context";

// Mock SearchResult and ContextHit structures
function mockSearchResult(path, start, end, hash, tokens) {
  return {
    path,
    start_line: start,
    end_line: end,
    token_estimate: tokens,
    content_hash: hash,
  };
}

const hits = [
  mockSearchResult("a.ts", 1, 2, "abc", 1),
  mockSearchResult("b.ts", 1, 2, "def", 1),
  mockSearchResult("c.ts", 1, 2, "abc", 1),
];

const { selected, dropped } = selectContext(hits, 2);
console.log("selected length:", selected.length);
console.log("dropped:", dropped);
console.log("selected content hashes:", selected.map(s => s.content_hash));
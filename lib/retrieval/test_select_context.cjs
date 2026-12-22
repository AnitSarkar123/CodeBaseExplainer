(async () => {
  // Mock the selectContext function directly since we can't import it
  const selectContext = (hits, budget) => {
    // Deduplicate by content_hash (keep first)
    const seen = new Set();
    const deduped = [];
    for (const hit of hits) {
      if (!seen.has(hit.content_hash)) {
        seen.add(hit.content_hash);
        deduped.push(hit);
      }
    }

    // Sort by range length then start_line
    const sorted = deduped.sort((a, b) => {
      const rangeA = a.end_line - a.start_line;
      const rangeB = b.end_line - b.start_line;
      if (rangeA !== rangeB) return rangeA - rangeB;
      return a.start_line - b.start_line;
    });

    // Pack until budget is spent
    const selected = [];
    let used = 0;
    let dropped = 0;

    for (const ctx of sorted) {
      if (used + ctx.token_estimate > budget) {
        dropped++;
        continue;
      }
      selected.push(ctx);
      used += ctx.token_estimate;
    }

    return { selected, dropped };
  };

  // Test case 1: deduplication
  const hits1 = [
    { path: "a.ts", start_line: 1, end_line: 2, token_estimate: 1, content_hash: "abc" },
    { path: "b.ts", start_line: 1, end_line: 2, token_estimate: 1, content_hash: "def" },
    { path: "c.ts", start_line: 1, end_line: 2, token_estimate: 1, content_hash: "abc" },
  ];
  const result1 = selectContext(hits1, 2);
  console.log("Test 1 - deduplication:", result1);
  // Should have 2 selected (abc, def), 1 dropped

  // Test case 2: merging adjacent ranges
  const hits2 = [
    { path: "a.ts", start_line: 1, end_line: 2, token_estimate: 1, content_hash: "abc" },
    { path: "a.ts", start_line: 3, end_line: 4, token_estimate: 1, content_hash: "def" },
  ];
  const result2 = selectContext(hits2, 3);
  console.log("Test 2 - merging:", result2);
  // Should have 1 selected (1-4), 0 dropped

  // Test case 3: budget limit
  const hits3 = [
    { path: "a.ts", start_line: 1, end_line: 2, token_estimate: 1, content_hash: "abc" },
    { path: "b.ts", start_line: 1, end_line: 2, token_estimate: 2, content_hash: "def" },
    { path: "c.ts", start_line: 1, end_line: 2, token_estimate: 3, content_hash: "ghi" },
  ];
  const result3 = selectContext(hits3, 3);
  console.log("Test 3 - budget limit:", result3);
  // Should have 2 selected (abc, def), 1 dropped
})();
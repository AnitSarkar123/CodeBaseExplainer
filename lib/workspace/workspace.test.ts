import assert from "node:assert/strict";
import test from "node:test";

import type { CourseOutline } from "../course/schema.ts";
import { forAnalysis, isBookmarked, pushRecent, toggleBookmark, type HistoryEntry } from "./history.ts";
import {
  ACTION_LABELS,
  actionLinks,
  chatAttachFor,
  learnUrl,
  lessonForFile,
  mapUrl,
  sourceUrl,
  wikiUrl,
} from "./links.ts";

const ID = "11111111-1111-1111-1111-111111111111";

function entry(overrides: Partial<HistoryEntry> = {}): HistoryEntry {
  return {
    analysisId: ID,
    kind: "file",
    id: "src/a.ts",
    label: "a.ts",
    href: "/analyses/x/source?path=src%2Fa.ts",
    at: 1,
    ...overrides,
  };
}

function outline(): CourseOutline {
  return {
    version: 1,
    title: "Course",
    summary: "s",
    technologies: ["TS"],
    modules: [
      {
        id: "m1",
        title: "M",
        summary: "s",
        lessons: [
          {
            id: "core",
            title: "Core",
            subject: "architecture",
            summary: "s",
            difficulty: "introductory",
            scope: { dirs: ["src"], files: [], symbols: [] },
            prerequisites: [],
          },
          {
            id: "specific",
            title: "Specific file",
            subject: "execution-flows",
            summary: "s",
            difficulty: "intermediate",
            scope: { dirs: ["src"], files: ["src/a.ts"], symbols: [] },
            prerequisites: [],
          },
        ],
      },
    ],
  };
}

test("link builders keep the analysis id and query shape consistent", () => {
  const url = sourceUrl({ analysisId: ID, path: "src/a.ts", start: 10, end: 20 });
  assert.equal(url, `/analyses/${ID}/source?path=src%2Fa.ts&start=10&end=20`);

  const noRange = sourceUrl({ analysisId: ID, path: "src/a.ts", start: 0, end: 0 });
  assert.equal(noRange, `/analyses/${ID}/source?path=src%2Fa.ts`);

  const withSymbol = sourceUrl({ analysisId: ID, path: "src/a.ts", symbol: "query" });
  assert.equal(withSymbol, `/analyses/${ID}/source?path=src%2Fa.ts&symbol=query`);

  assert.equal(mapUrl({ analysisId: ID, path: "src/a.ts" }, "dependents"), `/analyses/${ID}?file=src%2Fa.ts&walk=dependents`);
  assert.equal(wikiUrl({ analysisId: ID, wikiSection: "root:overview" }), `/analyses/${ID}/wiki?section=root%3Aoverview`);
  assert.equal(learnUrl({ analysisId: ID, lessonId: "core" }), `/analyses/${ID}/learn?lesson=core`);
});

test("chat attachments prefer the symbol over the file", () => {
  assert.equal(chatAttachFor({ analysisId: ID, path: "src/a.ts", symbol: "query" }), "symbol:query");
  assert.equal(chatAttachFor({ analysisId: ID, path: "src/a.ts" }), "file:src/a.ts");
  assert.equal(chatAttachFor({ analysisId: ID }), undefined);
});

test("lessonForFile picks the most specific scoped lesson", () => {
  const found = lessonForFile(outline(), "src/a.ts");
  assert.equal(found?.id, "specific");
  assert.equal(lessonForFile(outline(), "src/other.ts")?.id, "core");
  assert.equal(lessonForFile(outline(), "unrelated/x.ts"), null);
  assert.equal(lessonForFile(null, "src/a.ts"), null);
});

test("actionLinks exposes all eight actions as consistent URLs", () => {
  const links = actionLinks({ analysisId: ID, path: "src/a.ts" }, outline());
  assert.deepEqual(
    links.map((link) => link.id),
    ["ask-ai", "explore-source", "visualize", "learn", "trace", "dependencies", "callers", "impact"],
  );
  const byId = new Map(links.map((link) => [link.id, link]));
  for (const link of links) assert.equal(link.label, ACTION_LABELS[link.id]);

  assert.match(byId.get("ask-ai")?.href ?? "", /chat=1&attach=file%3Asrc%2Fa\.ts/);
  assert.equal(byId.get("explore-source")?.href, `/analyses/${ID}/source?path=src%2Fa.ts`);
  assert.equal(byId.get("learn")?.href, `/analyses/${ID}/learn?lesson=specific&file=src%2Fa.ts`);
  assert.equal(byId.get("dependencies")?.href, `/analyses/${ID}?file=src%2Fa.ts&walk=dependencies`);
  assert.equal(byId.get("callers")?.href, `/analyses/${ID}?file=src%2Fa.ts&walk=dependents`);
  assert.equal(byId.get("impact")?.href, `/analyses/${ID}?file=src%2Fa.ts&walk=dependents`);
});

test("recent list deduplicates, moves to front and is capped", () => {
  let list: HistoryEntry[] = [];
  list = pushRecent(list, entry({ id: "a", at: 1 }));
  list = pushRecent(list, entry({ id: "b", at: 2 }));
  list = pushRecent(list, entry({ id: "a", at: 3 }));
  assert.deepEqual(list.map((item) => item.id), ["a", "b"]);
  assert.equal(list[0].at, 3);

  let many: HistoryEntry[] = [];
  for (let index = 0; index < 25; index += 1) many = pushRecent(many, entry({ id: `f${index}` }), 15);
  assert.equal(many.length, 15);
  assert.equal(many[0].id, "f24");
});

test("bookmarks toggle and filter per analysis", () => {
  const item = entry({ id: "a" });
  let list = toggleBookmark([], item);
  assert.equal(isBookmarked(list, item), true);
  list = toggleBookmark(list, item);
  assert.equal(isBookmarked(list, item), false);
  list = toggleBookmark(list, item);
  assert.equal(forAnalysis(list, ID).length, 1);
  assert.equal(forAnalysis(list, "other").length, 0);
});

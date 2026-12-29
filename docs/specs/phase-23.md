# Phase 23 — Unified repository intelligence workspace

**Goal.** One workspace across Map (Explore), Source Explorer, Wiki, Visual
Learn and AI Chat: shared repository identity/commit/freshness, consistent
cross-links between sections, one action bar, global search, bookmarks and
recently viewed content.

## Build

- **`lib/workspace/links.ts`** — single place building URLs for every section
  (source path + range + symbol, map `file`+`walk`, wiki section, learn
  lesson, chat attach) and `lessonForFile` scope matching; `actionLinks`
  produces the eight context actions (Ask AI, Explore Source, Visualize This,
  Learn Interactively, Trace Possible Execution, Find Dependencies, Find
  Callers, Analyze Impact).
- **`lib/workspace/history.ts`** — bookmarks + recently viewed per analysis
  (pure list functions + guarded localStorage).
- **APIs** — `/api/workspace/context` (repository, commit, stale analysis,
  lesson/wiki indexes) and `/api/workspace/search` (files + symbols from the
  stored index).
- **`components/workspace-bar.tsx`** in the workspace header: repo
  `owner/name`, commit chip, "newer analysis" badge, global search dropdown,
  bookmarks/recently-viewed panel.
- **`components/workspace-actions.tsx`** — shared action bar wired into the map
  detail pane for a selected file, the Source Explorer per file/symbol, and
  the lesson player aside (lesson + selected node paths); records recents and
  toggles bookmarks.
- **Deep links** — map accepts `?file=&walk=`, Learn accepts `?lesson=` and
  `?file=` (resolved via `lessonForFile`), wiki section links include a
  **Learn Interactively** action; citations in wiki/chat open the source
  explorer at path + range.
- **Chat ↔ content** — agent tool `search_lessons` added; `search_wiki`
  fixed to read `wiki_sections` so the chatbot can cite existing wiki sections
  and visual lessons through the same tool loop.

## Constraints

- No second source index: search, action links and context read the existing
  file/symbol/import tables.
- No duplicate generation paths: each section keeps its own generator; the
  workspace only routes links.
- Repository identity, commit and freshness come from this one bar for every
  section.

## Acceptance check

- The workspace header shows repository name, short commit and (when
  applicable) "newer analysis" on Map, Source, Wiki and Learn.
- Typing in the global search finds files and symbols; clicking a result opens
  the Source Explorer at that path/symbol.
- Selecting a file on the map shows the eight actions; **Learn Interactively**
  opens the matching lesson (or the course), **Ask AI** opens the chat dock
  with the file attached.
- Bookmarking a file shows it in **History**; recently viewed files/lessons
  accumulate there.

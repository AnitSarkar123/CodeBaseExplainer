# Cartograph — Implementation Plan (Revised)

**Generated from comprehensive architectural audit (2026-12-07) and revised per finalized project requirements.**

---

## 0. Executive Summary

### Ingestion implementation status (2026-12-10)

- Repository refs are commit-pinned after branch, tag or commit selection.
- Archive ingestion is bounded by 100 MB compressed size, 250 MB extracted
  size, 20,000 entries and a 100x decompression ratio.
- Tar traversal is protected and symlinks are not followed.
- Generated, binary, oversized and declaration files are reported by coverage.
- Language distribution and monorepo detection are reported from the local walk.
- Reanalysis diffs changed, unchanged and deleted parsed file hashes.
- GitHub metadata is checked before download; GitHub API and codeload failures
  surface a rate-limit or network reason instead of silently guessing.
- The standalone worker is the supported route beyond bounded limits.
- Current benchmark: synthetic 10/100/500-file parses measured 300/1006/3758 ms
  and 4/6/21 MB additional heap in this environment.

Transform Cartograph from a **TypeScript/JavaScript dependency mapper** into a **multilanguage, AI-powered repository intelligence and interactive learning platform** combining capabilities of:

| Reference Tool | Capability Adopted |
|----------------|-------------------|
| **Cartograph** (current) | AST-based dependency graphs, blast radius, grounded explanations |
| **DeepWiki** | Repository-wide documentation generation, architectural overviews |
| **Cursor** | Agentic code navigation, symbol references, multi-file context |
| **NotebookLM** | Grounded Q&A with citations, source-grounded learning |
| **Python Tutor** | Step-by-step execution visualization, frame-by-frame state |
| **VisuAlgo** | Algorithm/data structure animations, interactive simulations |
| **Designed to Scale** | System design diagrams, scalability patterns, trade-off analysis |

**Five integrated workspace sections:**

1. **Explore** — Interactive dependency graphs, impact analysis, architecture maps
2. **Wiki** — Auto-generated + curated documentation, architectural decision records
3. **Visual Learn** — Animated lessons, execution traces, algorithm visualizations
4. **AI Chat** — Agentic repository-wide conversational assistance with citations
5. **Source Explorer** — Symbol index, cross-references, semantic navigation

---

## 1. Verified Infrastructure Limits (as of 2026-12-07)

### 1.1 Vercel Hobby

| Resource | Limit | Implication |
|----------|-------|-------------|
| Function duration | 60s (Pro: 300s) | Bounded parsing only; heavy work → Supabase Edge Functions / Queues |
| Function memory | 1024 MB | Sufficient for ts-morph on ≤500 files |
| Concurrent executions | 1000 | Adequate for hobby traffic |
| Edge Functions | Unlimited (CPU time 50ms) | AI streaming, verification, light transforms |
| Bandwidth | 1 TB/month | Sufficient for repo archives + artifacts |
| Build time | 45 min | CI/CD within limits |
| Serverless Functions | 12.5M invocations/month | More than enough |

### 1.2 Supabase Free

| Resource | Limit | Implication |
|----------|-------|-------------|
| Database size | 500 MB | ~10K analyses at 50KB each; implement retention/archival |
| Bandwidth | 2 GB/month | Monitor Realtime + Storage egress |
| Realtime | 50 MB/month, 2M messages | Per-analysis channels; batch updates |
| Storage | 1 GB | Generated artifacts (diagrams, lessons, wiki markdown) |
| Edge Functions | 500K invocations/month | AI generation, verification tasks |
| Queues | 1M messages/month | Async parsing, AI tasks, recovery |
| Cron | Unlimited | Cleanup, recovery, scheduled generation |
| Postgres connections | 100 (pooled via PgBouncer) | Use transaction pooling; avoid long-held connections |
| `pg_cron` | Included | TTL cleanup, scheduled jobs |

### 1.3 DeepSeek V4 (OpenAI-compatible)

| Resource | Limit | Implication |
|----------|-------|-------------|
| Daily quota | 100M tokens | ~333K requests @ 300 tokens avg; budget for retries, verification |
| Concurrency | Not unlimited | Implement client-side semaphore (max 10 concurrent) |
| Context window | 128K tokens | Full repo context fits for most repos; chunk for large |
| Request timeout | ~60s | Stream responses; use Edge Functions for long generations |

---

## 2. Current Architecture (Preserved & Extended)

### 2.1 Stack (Locked)

| Layer | Technology | Version | Notes |
|-------|------------|---------|-------|
| Framework | Next.js | 16.3.6 | App Router, Server Actions, `after()` |
| Language | TypeScript | 5 | Strict, `erasableSyntaxOnly` |
| Parser | ts-morph | 28.0.0 | TypeScript Compiler API wrapper |
| Graph viz | React Flow + dagre | 12.12.0 / 3.1.1 | Deterministic layout |
| Auth | Clerk | 7.9.7 | Orgs, custom session claims (`org_name`) |
| Database | Supabase (Postgres) | 2.117.2 | RLS, Realtime, Queues, Cron, Storage, Edge Functions |
| AI SDK | OpenAI-compatible | 7.23.0 | **DeepSeek V4** via `baseURL` override |
| Observability | LangSmith | 0.10.5 | Tracing, eval datasets |
| Styling | Tailwind CSS | v4 | CSS variables, no config file |
| Package manager | pnpm | 10.32.1 | Workspace support |

### 2.2 Repository Structure (Behavioural Boundaries)

```
lib/
  parser/                    # STANDALONE — no Next, React, DB imports
    index.ts                 # parseRepository(dir) → ParseResult
    walk.ts                  # file discovery, project detection, adapter selection
    extract.ts               # imports (ESM, re-export, dynamic, require) + exports
    resolve.ts               # import resolution with tsconfig paths, aliases, workspaces
    graph.ts                 # pure: dedupeEdges, fanCounts
    types.ts                 # ParseResult contract (schemaVersion = 4)
    contract.ts              # validateParseResult — round-trip guard
    adapters/                # framework knowledge ONLY here
      index.ts               # selectAdapter (fixed priority order)
      nextjs.ts              # app/pages router, route handlers, server actions
      nestjs.ts              # @Controller, @Get/Post, global prefix
      express.ts             # folder conventions, no route extraction
      react.ts               # hooks (use*), components (JSX)
      docusaurus.ts          # src/pages, src/theme
      python.ts              # NEW: Python imports, classes, functions
      go.ts                  # NEW: Go imports, packages
      rust.ts                # NEW: Rust modules, crates
      java.ts                # NEW: Java packages, imports
      fallback.ts            # no framework, only tool/test conventions
      conventions.ts         # config files, test files
      types.ts               # FrameworkAdapter interface
  graph/                     # PURE FUNCTIONS over files + edges
    fold.ts                  # deepest-first directory folding → ≤24 groups
    reach.ts                 # blast radius / dependency chain (BFS, depth=2)
    insights.ts              # cycles (Tarjan), unimported, heavy fan-in, long files
    view.ts                  # canvas objects (folded/panel) + edges projected to handles
    highlight.ts             # selection + hover + category focus
    labels.ts                # shortest unique path suffix
    categories.ts            # file extension → colour swatch
    detail.ts                # neighbours, repository rankings
    symbols.ts               # NEW: symbol index, cross-references, call graph
  ai/                        # ONE client construction, traced, cached
    config.ts                # provider + model config, capability flags, env overrides
    env.ts                   # Deno/Node-safe env reads
    client.ts                # complete(), stream(), rate limits, quota, metrics, tracing
    prompts.ts               # EXPLAIN_FILE, EXPLAIN_FOLDER, CLASSIFY, WIKI, LESSON, CHAT, VERIFY
    tasks.ts                 # explainFile, explainFolder, classifyFile (+ wiki/lesson/chat later)
    client.test.ts           # node:test suite with a stubbed fetch
    verification.ts          # NEW: fact-checking, citation validation, hallucination detection
  pipeline/                  # GitHub → parse → store (server-only)
    github.ts                # fetch archive, resolve HEAD, stream tar.gz
    submit.ts                # one analysis per repo per org (upsert)
    run.ts                   # claim → fetch → select → parse → store (stages, stale detection)
    stages.ts                # Status/Stage enums, Progress type, realtime channel pattern
    store.ts                 # chunked inserts via RPC (insert_edges, insert_routes, insert_file_roles)
    queue.ts                 # NEW: Supabase Queues integration for async tasks
  supabase/                  # clients + generated types
    server.ts                # createServerSupabase (Clerk token → accessToken)
    browser.ts               # useBrowserSupabase (Clerk session → accessToken)
    admin.ts                 # createAdminSupabase (service_role, pipeline writer)
    edge.ts                  # NEW: createEdgeSupabase (Edge Functions, no auth persistence)
    database.types.ts        # generated from migrations
  roles.ts                   # ROLES taxonomy (28+ roles), FRAMEWORK_ROLES, MODEL_ROLES, railCategories
  env.ts                     # assertEnv() at boot, required keys
  theme.ts                   # system/light/dark cookie → data-theme on <html>
  time.ts                    # relative ago()
  storage.ts                 # NEW: Supabase Storage helpers for artifacts
  queue.ts                   # NEW: Queue client helpers
app/
  (workspace)/               # protected by Clerk middleware
    layout.tsx               # shell header (org switcher, theme, user, workspace tabs)
    page.tsx                 # dashboard (analyses list, submit form)
    actions.ts               # submitAnalysis, rerunAnalysis (server actions)
    analyses/[id]/
      page.tsx               # workspace shell with 5 tabs
      explore/page.tsx       # Explore tab — dependency map + impact analysis
      wiki/page.tsx          # Wiki tab — documentation viewer/editor
      visual-learn/page.tsx  # Visual Learn tab — lesson player + simulator
      chat/page.tsx          # AI Chat tab — agentic conversation
      source/page.tsx        # Source Explorer tab — symbol index + navigation
      actions.ts             # explainFile, explainFolder, repositoryHead, fileAtHead, chat, wiki, lesson
  start/                     # first sign-in → resolve/create org → set active
  sign-in/[[...sign-in]]/page.tsx
  sign-up/[[...sign-up]]/page.tsx
  api/
    edge/                    # NEW: Supabase Edge Functions (AI generation, verification)
      chat/route.ts
      wiki/route.ts
      lesson/route.ts
      verify/route.ts
components/
  shell.tsx                  # 5-tab workspace layout (rail | main | detail)
  workspace-tabs.tsx         # NEW: Explore | Wiki | Visual Learn | Chat | Source
  explore/
    dependency-map.tsx       # React Flow canvas, dagre layout, node types
    impact-analysis.tsx      # NEW: blast radius visualization, what-if scenarios
    architecture-map.tsx     # NEW: system-level diagram, service boundaries
  wiki/
    wiki-viewer.tsx          # NEW: markdown renderer with citations, cross-refs
    wiki-editor.tsx          # NEW: curated edits, ADR support, version history
    wiki-generator.tsx       # NEW: AI-powered doc generation from graph
  visual-learn/
    lesson-player.tsx        # NEW: step-by-step animated lessons
    execution-simulator.tsx  # NEW: Python Tutor-style frame-by-frame execution
    algorithm-viz.tsx        # NEW: VisuAlgo-style interactive visualizations
    lesson-generator.tsx     # NEW: AI-powered lesson creation from code
  chat/
    chat-panel.tsx           # NEW: streaming chat with citations, tool calls
    message.tsx              # NEW: message with citations, expandable evidence
    tool-call.tsx            # NEW: graph walk, symbol lookup, code fetch
  source/
    symbol-index.tsx         # NEW: searchable symbol table, definitions/references
    code-viewer.tsx          # NEW: syntax-highlighted source with navigation
    cross-references.tsx     # NEW: call graph, type hierarchy, import chain
  map/                       # (legacy — refactored into explore/)
    nodes.tsx
    layout.ts
  detail-pane.tsx            # REFACTORED: context-aware detail for each tab
  explanation-panel.tsx      # cached render, freshness check, re-analyse button
  explanation-text.tsx       # permitted markup only (inline code, bullets, bold)
  category-rail.tsx          # taxonomy order, click → dim non-matching
  route-table.tsx            # exact routes only, omitted/withheld listed below
  progress/                  # live via Supabase Realtime broadcast
  theme-control.tsx
  state-mark.tsx
  submit-form.tsx
  analysis-header.tsx
supabase/
  migrations/                # additive, reversible migrations
    20260928085353_schema.sql
    20260928085423_revoke_rls_trigger_execute.sql
    20260928173315_pipeline.sql
    20260928174534_progress_channel.sql
    20260928175808_rename_detected_projects.sql
    20260928182115_roles_and_routes.sql
    20260929065834_file_exports.sql
    20260929135235_ai_cache.sql
    20261207000000_multilang_parser.sql        # NEW: language, symbols, symbol_refs
    20261207000001_wiki.sql                    # NEW: wiki_pages, wiki_versions
    20261207000002_visual_learn.sql            # NEW: lessons, lesson_steps, simulations
    20261207000003_chat.sql                    # NEW: chat_sessions, chat_messages, citations
    20261207000004_source_explorer.sql         # NEW: symbols, symbol_refs, call_graph
    20261207000005_queues.sql                  # NEW: queue tables, job tracking
    20261207000006_storage.sql                 # NEW: storage buckets, artifact metadata
    20261207000007_ai_cache_ttl.sql            # NEW: TTL cleanup via pg_cron
  functions/                 # NEW: Edge Function entry points
    chat/index.ts
    wiki/index.ts
    lesson/index.ts
    verify/index.ts
scripts/
  parse.ts                   # CLI: parse dir → summary + optional JSON output
  analyze.ts                 # CLI: submit + run pipeline for org
  insights.ts                # CLI: insights + reach from JSON
  map-counts.ts              # CLI: folding stats from JSON
  generate-wiki.ts           # NEW: CLI wiki generation
  generate-lesson.ts         # NEW: CLI lesson generation
  eval.ts                    # NEW: AI quality evaluation harness
```

### 2.3 Extended Data Model (New Tables)

| Table | Purpose | Key Constraints |
|-------|---------|-----------------|
| `symbols` | Language-agnostic symbol index | unique(analysis, file, name, kind), FK to files |
| `symbol_refs` | Cross-references (def/ref/call) | FK to symbols (source + target) |
| `call_graph` | Function call edges | FK to symbols, kind ∈ {call, async_call, dynamic} |
| `wiki_pages` | Generated + curated documentation | unique(analysis, path), versioning |
| `wiki_versions` | Edit history for wiki pages | FK to wiki_pages |
| `lessons` | Animated lessons metadata | unique(analysis, slug), status enum |
| `lesson_steps` | Ordered lesson steps with code/state | FK to lessons, step_order |
| `simulations` | Interactive algorithm visualizations | FK to lessons, config JSON |
| `chat_sessions` | Conversation threads per analysis | unique(analysis, user), RLS |
| `chat_messages` | Messages with citations + tool calls | FK to chat_sessions, role enum |
| `citations` | Evidence linking messages to files/symbols | FK to chat_messages, files, symbols |
| `queue_jobs` | Durable async task tracking | status enum, payload JSON, idempotency key |
| `artifacts` | Generated files in Storage | bucket, path, metadata JSON, RLS |
| `parser_config` | Per-language parser settings | language, config JSON |

**All tables: RLS enabled via `ensure_rls` trigger, org-scoped policies.**

### 2.4 Parser Contract Evolution (schemaVersion → 5)

**New fields in `ParseResult`:**
```typescript
interface ParseResult {
  schemaVersion: 5;
  // ... existing fields ...
  languages: LanguageStats[];           // per-language file counts, lines
  symbols: Symbol[];                    // language-agnostic symbol index
  symbolRefs: SymbolRef[];              // cross-references
  callGraph: CallEdge[];                // function call edges
  configs: ConfigReport[];              // per-language config issues
}
```

**Symbol kinds:** `function`, `class`, `interface`, `type`, `variable`, `constant`, `method`, `property`, `module`, `package`, `namespace`, `enum`, `struct`, `trait`, `protocol`, `macro`, `decorator`, `annotation`.

**SymbolRef kinds:** `definition`, `reference`, `call`, `import`, `extends`, `implements`, `override`, `type_annotation`.

---

## 3. Reusable Components (Preserved & Extended)

| Component | Location | Status | Extension |
|-----------|----------|--------|-----------|
| **Parser core** | `lib/parser/` | ✅ Solid | Add multilanguage adapters (Python, Go, Rust, Java) |
| **Framework adapters** | `lib/parser/adapters/` | ✅ Solid | New language adapters follow same interface |
| **Graph algorithms** | `lib/graph/` | ✅ Solid | Add `symbols.ts`, `callGraph.ts`, `typeHierarchy.ts` |
| **Canvas** | `components/map/` | ✅ Solid | Refactor into `explore/`; add architecture map view |
| **Detail pane** | `components/detail-pane.tsx` | ✅ Solid | Make tab-aware; context switches per workspace |
| **Explanation system** | `lib/ai/tasks.ts` | ✅ Solid | Add `generateWiki`, `generateLesson`, `chat` tasks |
| **Pipeline** | `lib/pipeline/` | ✅ Solid | Add Queue integration; Edge Function offload |
| **Supabase clients** | `lib/supabase/` | ✅ Solid | Add `edge.ts`, `storage.ts`, `queue.ts` |
| **RLS + migrations** | `supabase/migrations/` | ✅ Solid | Additive migrations for new tables |
| **Theme** | `lib/theme.ts` | ✅ Solid | No changes needed |
| **CLI scripts** | `scripts/` | ✅ Solid | Add `generate-wiki`, `generate-lesson`, `eval` |

---

## 4. Gaps to Address (Prioritized)

### 4.1 Critical (Blockers for New Workspaces)

| Gap | Workspace Affected | Solution |
|-----|-------------------|----------|
| **Multilanguage parsing** | All | Implement adapters for Python, Go, Rust, Java using tree-sitter or language-specific parsers |
| **Symbol index & cross-refs** | Source Explorer, Wiki, Chat | Extend parser to emit symbols + refs; store in new tables |
| **Call graph extraction** | Visual Learn, Explore, Chat | Add call graph pass in parser; language-specific |
| **Supabase Queues integration** | Pipeline, AI generation | Add `queue.ts`, Edge Function workers, job tracking |
| **Supabase Edge Functions** | AI Chat, Wiki, Visual Learn | Deploy generation/verification to Edge; streaming responses |
| **Supabase Storage** | Wiki artifacts, lessons, diagrams | Buckets: `wiki`, `lessons`, `diagrams`, `exports` |
| **Provider-independent AI client** | All AI tasks | Done in phase 0: `lib/ai/client.ts` + `lib/ai/config.ts`, capability flags, rate limits, quota |
| **Citation/verification system** | Chat, Wiki, Lessons | `lib/ai/verification.ts` — fact-check against graph/symbols |

### 4.2 High Priority (Core Workspace Features)

| Feature | Workspace | Implementation |
|---------|-----------|----------------|
| **5-tab workspace shell** | All | `components/workspace-tabs.tsx`, updated `shell.tsx` |
| **Explore: Architecture map** | Explore | Service boundary detection, cluster layout |
| **Explore: What-if analysis** | Explore | Interactive blast radius with hypothetical changes |
| **Wiki: Generator** | Wiki | Edge Function: graph → structured markdown with citations |
| **Wiki: Viewer/Editor** | Wiki | Markdown renderer with cross-refs, version history |
| **Visual Learn: Lesson player** | Visual Learn | Step-by-step animator with code + state panels |
| **Visual Learn: Execution simulator** | Visual Learn | Python Tutor-style frame interpreter (WASM?) |
| **Visual Learn: Algorithm viz** | Visual Learn | VisuAlgo-style interactive visualizations (React) |
| **Chat: Agentic loop** | AI Chat | Tool calls: graph_walk, symbol_lookup, code_fetch, verify |
| **Chat: Streaming + citations** | AI Chat | SSE from Edge Function; inline citation chips |
| **Source Explorer: Symbol index** | Source Explorer | Searchable table with kind filters, goto definition |
| **Source Explorer: Cross-refs** | Source Explorer | Call graph, type hierarchy, import chain views |

### 4.3 Medium Priority (Quality & Polish)

| Feature | Area | Implementation |
|---------|------|----------------|
| **AI Quality Eval Harness** | All AI | `scripts/eval.ts` + LangSmith datasets + CI gate |
| **Token Budgeting** | All AI | Per-request budgets, daily quota tracking, fallback models |
| **pg_cron Cleanup** | Infra | TTL for `ai_cache`, `chat_messages`, `queue_jobs` |
| **Rate Limiting** | API | Per-org, per-user limits on AI endpoints |
| **Error Boundaries** | UI | React error boundaries per tab; graceful degradation |
| **Keyboard Navigation** | Explore | Arrow keys, Escape, Tab order on canvas |
| **Offline-First Caching** | All | SWR/React Query with Supabase Realtime sync |

### 4.4 Known Limitations (Honest Assessment)

| Limitation | Impact | Mitigation |
|------------|--------|------------|
| **Vercel 60s timeout** | Large repo parsing | Offload to Supabase Edge Functions + Queues; streaming progress |
| **Supabase 500MB DB** | Many analyses | Retention policy (90 days), archival to Storage, compression |
| **DeepSeek concurrency** | Parallel AI requests | Client semaphore (max 10), request queuing, exponential backoff |
| **No private repos** | Enterprise use | Out of scope for v1; document clearly |
| **WASM execution simulator** | Visual Learn | Python Tutor uses WASM; evaluate Pyodide size vs. server-side |
| **Multilanguage parser parity** | All | TS/JS first; Python/Go/Rust/Java follow; track coverage per language |
| **No Neo4j/Graph DB** | Deep graph queries | Postgres recursive CTEs + materialized paths; sufficient for ≤100K nodes |

---

## 5. Phased Implementation Roadmap

> **Principle**: Each phase ships a verifiable slice. Terminal checks (types, lint, build, unit tests) are mine; browser/E2E checks are yours. No scaffolding for future phases. Additive, reversible migrations only.

---

### Phase 0 — Foundation & Governance (Week 1)

**Goal**: Establish permanent development instructions, verify infrastructure, lock dependencies.

**Deliverables**:
1. **`AGENTS.md`** — Updated with new workspace architecture, multilanguage rules, AI grounding requirements
2. **`.github/copilot-instructions.md`** — Copilot-specific rules for this codebase
3. **Infrastructure verification** — Confirm Vercel Hobby + Supabase Free limits via test deploy
4. **DeepSeek V4 integration** — Replace OpenAI client; verify streaming, token counting, model pinning
5. **Token budgeting framework** — Per-request budgets, daily quota tracker, alerting

**Acceptance**:
- `pnpm lint && pnpm build` passes
- Test deploy to Vercel Hobby + Supabase Free succeeds
- DeepSeek V4 chat completion works with tracing
- Daily quota tracker logs usage per model/task

---

### Phase 1 — Multilanguage Parser & Symbol Index (Weeks 2-3)

**Goal**: Extend parser to support Python, Go, Rust, Java; emit symbol index + cross-refs.

**Scope**:
- New adapters in `lib/parser/adapters/` using tree-sitter (via `tree-sitter` npm packages)
- Parser contract v5: `symbols`, `symbolRefs`, `callGraph`, `languages`
- Storage: new tables `symbols`, `symbol_refs`, `call_graph`
- CLI: `pnpm parse` outputs symbol counts, cross-ref stats
- Tests: Golden files for each language (fixtures in `test/fixtures/`)

**Languages & Parsers**:
| Language | Parser | Key Constructs |
|----------|--------|----------------|
| Python | tree-sitter-python | imports, classes, functions, decorators, type hints |
| Go | tree-sitter-go | packages, imports, funcs, methods, interfaces, structs |
| Rust | tree-sitter-rust | modules, imports, fns, structs, enums, traits, impls |
| Java | tree-sitter-java | packages, imports, classes, interfaces, methods, annotations |

**Acceptance**:
1. `pnpm parse` on mixed-language repo → symbols + refs for all languages
2. Cross-language refs resolved (e.g., Python calling Rust via FFI — best effort)
3. Schema v5 validates; round-trip JSON contract holds
4. Unit tests: ≥90% coverage on extract/resolve for each language

---

### Phase 2 — Supabase Queues, Edge Functions & Storage (Week 4)

**Goal**: Offload long-running work from Vercel to Supabase infrastructure.

**Scope**:
- **Queues**: `queue_jobs` table + Edge Function workers for parsing, AI generation
- **Edge Functions**: `chat`, `wiki`, `lesson`, `verify` endpoints with streaming
- **Storage**: Buckets `wiki`, `lessons`, `diagrams`, `exports` with RLS
- **Pipeline refactor**: `run.ts` → enqueue job; worker does parse+store
- **Progress**: Realtime broadcasts from worker (not Vercel `after()`)

**Queue Job Types**:
```typescript
type QueueJob =
  | { type: 'parse'; analysisId: string; repoUrl: string; commitSha: string }
  | { type: 'generate_wiki'; analysisId: string; scope: 'full' | 'incremental' }
  | { type: 'generate_lesson'; analysisId: string; topic: string; files: string[] }
  | { type: 'chat_turn'; sessionId: string; messageId: string; userQuery: string }
  | { type: 'verify_citations'; messageId: string; citations: Citation[] };
```

**Acceptance**:
1. Submit analysis → job enqueued → worker picks up → progress via Realtime → complete
2. Edge Function chat endpoint streams response with citations
3. Storage upload/download works with org-scoped RLS
4. `pg_cron` cleans `queue_jobs` older than 7 days

---

### Phase 3 — Explore Workspace (Weeks 5-6)

**Goal**: Ship the Explore tab with dependency graphs, impact analysis, architecture maps.

**Scope**:
- **Workspace shell**: 5-tab layout (`Explore | Wiki | Visual Learn | Chat | Source`)
- **Dependency Map**: Refactor existing canvas into `components/explore/dependency-map.tsx`
- **Impact Analysis**: Interactive blast radius + what-if (hypothetical edge/file changes)
- **Architecture Map**: Service detection (folders with `package.json`/`pyproject.toml`/`Cargo.toml`/`go.mod`), cluster layout
- **Category Rail**: Extended with language-aware categories
- **Route Table**: Multilanguage (Python Flask/FastAPI, Go Gin/Chi, Rust Axum/Actix, Java Spring)

**New Graph Algorithms** (`lib/graph/`):
- `architecture.ts` — service boundary detection, cluster layout
- `whatIf.ts` — hypothetical graph mutations, impact diff
- `serviceMap.ts` — entry points, data flows, external dependencies

**Acceptance**:
1. Explore tab loads for TS/JS/Python/Go/Rust/Java repos
2. Blast radius + what-if updates instantly (no network)
3. Architecture map shows service clusters with external deps
4. Route table lists endpoints for all supported frameworks
5. All Phase 4-6 acceptance checks still pass

---

### Phase 4 — Wiki Workspace (Weeks 7-8)

**Goal**: Auto-generated + curated repository documentation with citations.

**Scope**:
- **Wiki Generator** (Edge Function): Graph → structured markdown
  - Architecture overview (from architecture map)
  - Module catalog (from folded groups + roles)
  - Key flows (blast radius from entry points)
  - Data models (entities, DTOs, schemas)
  - API reference (from routes table)
  - Dependency insights (cycles, heavy fan-in, unimported)
- **Wiki Viewer**: Markdown renderer with citation chips → file/symbol on map
- **Wiki Editor**: Curated edits with version history, ADR template
- **Storage**: Generated markdown in `wiki` bucket; versions in `wiki_versions` table

**Generator Prompt Strategy**:
- One pass per section (not whole repo at once)
- Each section grounded in specific graph subsets
- Citations: `[[file:path]]` → clickable links to Source Explorer
- Verification pass: fact-check each claim against graph/symbols

**Acceptance**:
1. Generate wiki for a 200-file repo → complete in <60s (Edge Function)
2. Every factual claim has a citation to a real file/symbol
3. Viewer renders citations as clickable chips; click → reveals on map
4. Editor saves new version; history shows diff
5. Wiki persists across re-analyses (incremental update)

---

### Phase 5 — Visual Learn Workspace (Weeks 9-11)

**Goal**: Dynamically generated animated lessons and interactive simulations.

**Scope**:
- **Lesson Generator** (Edge Function): Code + graph → structured lesson
  - Identify teachable concepts: algorithms, patterns, data flows
  - Create step-by-step narrative with code snippets + state
  - Generate simulation config for algorithm visualizations
- **Lesson Player**: Step navigator, code panel, state panel, explanation panel
- **Execution Simulator**: Python Tutor-style frame-by-frame
  - Option A: Pyodide (WASM) for Python — ~6MB, runs in browser
  - Option B: Server-side interpreter (Edge Function) — simpler, no WASM
  - Start with Option B; evaluate Option A for interactivity
- **Algorithm Visualizations**: VisuAlgo-style interactive
  - Sorting, searching, graph traversal, tree operations, DP
  - Config-driven: data + algorithm → animated SVG/Canvas
  - User controls: speed, step, input data

**Lesson Schema** (`lessons`, `lesson_steps`, `simulations`):
```typescript
interface Lesson {
  slug: string;
  title: string;
  concept: 'algorithm' | 'pattern' | 'data_flow' | 'architecture';
  difficulty: 'beginner' | 'intermediate' | 'advanced';
  estimatedMinutes: number;
  steps: LessonStep[];
  simulation?: SimulationConfig;
}

interface LessonStep {
  order: number;
  title: string;
  code: string;           // highlighted snippet
  language: string;
  state?: Record<string, unknown>;  // variable values at this step
  explanation: string;    // markdown with citations
  visualization?: 'code' | 'memory' | 'call_stack' | 'graph' | 'custom';
}
```

**Acceptance**:
1. Generate lesson for a known algorithm (e.g., Dijkstra in repo) → plays correctly
2. Execution simulator shows frame-by-frame state for Python code
3. Algorithm viz runs interactively with user controls
4. Lesson steps cite real code; citations link to Source Explorer
5. Lessons persist in DB; re-generatable incrementally

---

### Phase 6 — AI Chat Workspace (Weeks 12-13)

**Goal**: Agentic repository-wide conversational assistance with citations.

**Scope**:
- **Chat Panel**: Streaming conversation, message history, citation chips
- **Agent Loop** (Edge Function): Tool calls grounded in graph/symbols
  - `graph_walk(direction, depth, start)` → blast radius / dependency chain
  - `symbol_lookup(name, kind?)` → definitions, references, callers
  - `code_fetch(paths[])` → source snippets with line numbers
  - `verify_claim(claim, citations[])` → fact-check against graph
- **Citation System**: Every factual claim → `[file:path]` or `[symbol:name]` chips
- **Verification Pass**: Post-generation fact-check; flag hallucinations
- **Context Management**: Sliding window + repository summary + current selection

**Tool Definitions** (OpenAI-compatible function calling):
```typescript
const tools = [
  { name: 'graph_walk', description: 'Walk dependency graph', parameters: { ... } },
  { name: 'symbol_lookup', description: 'Find symbol definitions/references', parameters: { ... } },
  { name: 'code_fetch', description: 'Fetch source code for files', parameters: { ... } },
  { name: 'verify_claim', description: 'Fact-check a claim against graph', parameters: { ... } },
];
```

**Acceptance**:
1. Ask "What breaks if I change auth.ts?" → answer matches Blast Radius button
2. Ask "How does authentication work?" → agent walks graph, cites files
3. Every factual claim has a citation chip; click → reveals on map/source
4. Verification pass catches hallucinated file names (0 tolerance)
5. Streaming response; first token <2s; complete <30s for typical queries

---

### Phase 7 — Source Explorer Workspace (Weeks 14-15)

**Goal**: Symbol index, cross-references, semantic navigation.

**Scope**:
- **Symbol Index**: Searchable table (name, kind, file, language, signature)
  - Filters: kind, language, file pattern, exported only
  - Sort: name, file, kind, fan-in/out
- **Code Viewer**: Syntax-highlighted source (Shiki/Monaco) with:
  - Goto definition (click symbol → jump)
  - Find references (inline markers + list)
  - Type hierarchy (for classes/interfaces)
  - Call graph (callers/callees)
- **Cross-References Panel**: Tabbed views
  - References: all usages with context snippets
  - Call Graph: interactive caller/callee tree
  - Type Hierarchy: implements/extends tree
  - Import Chain: transitive import path

**Acceptance**:
1. Search "UserService" → finds class + all methods across languages
2. Click method → jumps to definition in code viewer
3. "Find references" shows all call sites with context
4. Call graph navigates caller→callee bidirectionally
5. Works for all supported languages (TS/JS/Python/Go/Rust/Java)

---

### Phase 8 — AI Quality Evaluation & Production Hardening (Week 16)

**Goal**: Measure AI quality; ensure free-tier viability.

**Scope**:
- **Evaluation Harness** (`scripts/eval.ts`):
  - Ground-truth dataset: 20 repos × 5 files × 3 tasks (explain, wiki, chat)
  - Metrics: Citation accuracy (real files only), Completeness, Conciseness, Latency
  - LLM-as-judge + exact file-name check
  - LangSmith dataset + experiment runs
  - Local gate: `pnpm eval` exits non-zero on regression; run before a phase is called done, not in CI
- **Token Budgeting**: already enforced by `lib/ai/client.ts` (semaphore, token bucket, daily quota, per-request `maxOutputTokens`); phase 8 adds the per-org rate limits and eval-driven tuning on top
- **Retention/Archival**: 90-day analysis retention; archive to Storage; `pg_cron` cleanup
- **Rate Limiting**: Per-org, per-user limits on AI endpoints
- **Error Boundaries**: Per-tab React error boundaries; graceful degradation
- **Monitoring**: LangSmith traces + Supabase logs + custom metrics

**Acceptance**:
1. `pnpm eval` exits non-zero on regression and prints per-metric scores
2. Regression on known-good model+prompt caught
3. Deploy to Vercel Hobby + Supabase Free → all workspaces functional
4. Large repo (near 100MB) fails gracefully with clear message
5. Daily DeepSeek usage <80M tokens (20M buffer)

---

### Phase 9 — Polish, Documentation & Onboarding (Week 17)

**Goal**: Production-ready polish; new contributor onboarding <10 min.

**Scope**:
- **Keyboard Navigation**: Explore canvas (arrows, Escape, Tab), Source Explorer (Vim bindings optional)
- **Accessibility**: ARIA labels, focus management, color contrast (WCAG AA)
- **Loading States**: Skeleton screens, progressive hydration, streaming placeholders
- **Empty States**: Helpful guidance for each workspace when no analysis
- **Error Messages**: Actionable, user-friendly, with retry affordances
- **Documentation**:
  - `docs/DEVELOPMENT.md` — local setup, env vars, `pnpm dev`, `pnpm parse`, `pnpm analyze`, `pnpm eval`
  - `docs/ARCHITECTURE.md` — this document's architecture section
  - `docs/DEPLOYMENT.md` — Vercel + Supabase Free, env vars, `pg_cron`, Edge Functions
  - `docs/WORKSPACES.md` — Explore/Wiki/Visual Learn/Chat/Source guide
  - `CONTRIBUTING.md` — spec-driven workflow, adapter guide, eval process
  - `README.md` — updated quick-start, workspace overview, architecture diagram

**Acceptance**:
1. New contributor clones → `pnpm install` → `pnpm dev` → working in <10 min
2. All workspaces keyboard-navigable; no focus traps
3. Empty states guide user to next action
4. Error messages actionable (not "something went wrong")
5. Docs cover all common tasks; architecture diagram current

---

## 6. Dependency Ordering (Critical Path)

```
Phase 0 (Foundation)
    │
    ├─→ Phase 1 (Multilanguage Parser) ──→ Phase 3 (Explore)
    │                                      │
    │                                      ├─→ Phase 4 (Wiki) ───┐
    │                                      │                     │
    │                                      ├─→ Phase 5 (Visual Learn) │
    │                                      │                     │
    │                                      ├─→ Phase 6 (Chat) ──────┤
    │                                      │                     │
    │                                      └─→ Phase 7 (Source) ───┘
    │
    └─→ Phase 2 (Queues/Edge/Storage) ──────────────────────────────┘
                              │
                              └─→ Phase 8 (Eval/Hardening) → Phase 9 (Polish)
```

**Parallelizable after Phase 2**: Phases 3, 4, 5, 6, 7 can proceed in parallel (different teams/workstreams) since they share only the parser + queue/edge infrastructure.

---

## 7. Acceptance Criteria Summary (Per Phase)

| Phase | Terminal Checks | Browser Checks |
|-------|-----------------|----------------|
| 0 | `lint`, `build`, `typecheck`, test deploy | Vercel + Supabase dashboards show healthy |
| 1 | `lint`, `build`, `test` (≥90% parser), `pnpm parse` on fixtures | — |
| 2 | `lint`, `build`, queue job completes, Edge Function streams | Realtime progress updates; Storage upload/download |
| 3 | `lint`, `build`, `test` (graph algos) | Explore tab: map, blast radius, what-if, architecture map, routes |
| 4 | `lint`, `build`, wiki generates <60s | Wiki viewer: citations clickable; editor: version history |
| 5 | `lint`, `build`, lesson generates | Lesson plays; simulator steps; algorithm viz interactive |
| 6 | `lint`, `build`, chat streams | Chat: citations chips; verification catches hallucinations |
| 7 | `lint`, `build`, symbol index builds | Source: search, goto def, find refs, call graph, type hierarchy |
| 8 | `lint`, `build`, `pnpm eval` passes CI | Deployed app: all workspaces work on free tier |
| 9 | `lint`, `build`, `pnpm eval` passes | Keyboard nav, a11y, empty states, error messages, docs complete |
| 12 | `lint`, `build`, `test` (retrieval), benchmark prints | In Supabase: one chunk row per symbol plus a module row per file, `search` non-null, no source text stored |

---

## 8. Files That Will Change (By Phase)

| Phase | New Files | Modified Files |
|-------|-----------|----------------|
| 0 | `lib/ai/config.ts`, `lib/ai/env.ts`, `lib/ai/client.test.ts` | `lib/ai/client.ts`, `lib/ai/tasks.ts`, `lib/ai/prompts.ts`, `package.json`, `.env.example` |
| 1 | `lib/parser/adapters/{python,go,rust,java}.ts`, `lib/parser/adapters/treeSitter.ts`, `lib/graph/symbols.ts`, `lib/graph/callGraph.ts`, `supabase/migrations/20261207000000_multilang_parser.sql`, `test/fixtures/*` | `lib/parser/types.ts` (v5), `lib/parser/index.ts`, `lib/parser/extract.ts`, `lib/parser/contract.ts`, `scripts/parse.ts` |
| 2 | `lib/pipeline/queue.ts`, `lib/supabase/edge.ts`, `lib/supabase/storage.ts`, `lib/supabase/queue.ts`, `supabase/functions/{chat,wiki,lesson,verify}/index.ts`, `supabase/migrations/20261207000005_queues.sql`, `20261207000006_storage.sql`, `20261207000007_ai_cache_ttl.sql` | `lib/pipeline/run.ts`, `lib/pipeline/submit.ts`, `app/(workspace)/analyses/[id]/page.tsx` |
| 3 | `components/workspace-tabs.tsx`, `components/explore/{dependency-map,impact-analysis,architecture-map}.tsx`, `lib/graph/{architecture,whatIf,serviceMap}.ts` | `components/shell.tsx`, `components/category-rail.tsx`, `components/route-table.tsx`, `app/(workspace)/layout.tsx` |
| 4 | `components/wiki/{wiki-viewer,wiki-editor,wiki-generator}.tsx`, `supabase/migrations/20261207000001_wiki.sql`, `scripts/generate-wiki.ts` | `app/(workspace)/analyses/[id]/wiki/page.tsx`, `components/detail-pane.tsx` |
| 5 | `components/visual-learn/{lesson-player,execution-simulator,algorithm-viz,lesson-generator}.tsx`, `supabase/migrations/20261207000002_visual_learn.sql`, `scripts/generate-lesson.ts` | `app/(workspace)/analyses/[id]/visual-learn/page.tsx` |
| 6 | `components/chat/{chat-panel,message,tool-call}.tsx`, `lib/ai/tasks.ts` (chat), `lib/ai/verification.ts`, `supabase/migrations/20261207000003_chat.sql` | `app/(workspace)/analyses/[id]/chat/page.tsx`, `app/api/edge/chat/route.ts` |
| 7 | `components/source/{symbol-index,code-viewer,cross-references}.tsx`, `supabase/migrations/20261207000004_source_explorer.sql` | `app/(workspace)/analyses/[id]/source/page.tsx` |
| 8 | `scripts/eval.ts`, `eval/dataset/` | `lib/ai/client.ts`, `supabase/migrations/20261207000007_ai_cache_ttl.sql` |
| 9 | `docs/{DEVELOPMENT,ARCHITECTURE,DEPLOYMENT,WORKSPACES}.md`, `CONTRIBUTING.md` | `README.md`, `components/map/dependency-map.tsx` (keyboard), all workspace pages |

---

## 9. Permanent Development Instructions

### 9.1 AGENTS.md (Updated)

```markdown
# Cartograph — Agent Instructions

## Project Identity
A multilanguage, AI-powered repository intelligence and interactive learning platform.
Five workspaces: Explore, Wiki, Visual Learn, AI Chat, Source Explorer.

## Core Principles (Non-Negotiable)
1. **Grounded in truth**: Every AI output cites real files/symbols from the parser. Zero hallucinations.
2. **Parser is law**: The AST parser (ts-morph + tree-sitter) is the single source of truth. AI never decides connections.
3. **Multilanguage parity**: TypeScript/JavaScript first; Python/Go/Rust/Java follow same contracts.
4. **Free-tier viable**: Vercel Hobby + Supabase Free must run all features without paid upgrades.
5. **Spec-driven**: No code without a spec. Phases ship verifiable slices.
6. **Additive migrations**: Schema changes are additive, reversible, with RLS by default.

## Workspace Boundaries
- **Explore**: Graph algorithms, canvas, impact analysis — pure TS, no AI
- **Wiki**: Markdown generation, viewer, editor — AI generates, human curates
- **Visual Learn**: Lesson player, simulator, viz — AI generates lessons from code
- **AI Chat**: Agentic loop with tools — every claim verified against graph
- **Source Explorer**: Symbol index, cross-refs — pure TS, no AI

## AI Rules
- One client construction (`lib/ai/client.ts`) — traced, cached, budgeted
- DeepSeek V4 via OpenAI-compatible API — pinned model, token budgets
- Verification pass mandatory for Chat, Wiki, Lessons
- Citation format: `[[file:path]]` or `[[symbol:name]]` — clickable in UI
- Daily quota: 100M tokens — track per model/task; alert at 80M

## Infrastructure Rules
- Vercel: ≤60s functions; heavy work → Supabase Edge Functions + Queues
- Supabase: RLS on every table; org-scoped policies; `ensure_rls` trigger
- Storage: Buckets per artifact type; RLS on paths
- Cron: `pg_cron` for TTL cleanup (ai_cache, chat_messages, queue_jobs)
- No Redis, Neo4j, Elasticsearch, Kubernetes, Inngest, GitHub Actions required

## Code Quality
- Strict TypeScript, no `any` — if awkward, ask rather than cast
- Comment decisions, not syntax
- Unit tests for parser, graph algos, verification (≥90%)
- Eval harness for AI quality — CI gate on regression
- Never execute untrusted repository code (no WASM execution of user code)
```

### 9.2 .github/copilot-instructions.md

```markdown
# Copilot Instructions for Cartograph

## Context
This is a multilanguage repository intelligence platform with five workspaces.
Key files to understand before making changes:
- `IMPLEMENTATION_PLAN.md` — full roadmap and architecture
- `lib/parser/` — standalone parser (no framework imports)
- `lib/graph/` — pure graph algorithms (no I/O)
- `lib/ai/` — single AI client, traced, cached, verified
- `supabase/migrations/` — additive, RLS-enabled schema

## Rules for Copilot
1. **Never guess dependencies** — use the parser's resolved edges/symbols
2. **Never invent API calls** — check existing patterns in `lib/supabase/`, `lib/pipeline/`
3. **Preserve RLS** — every new table needs org-scoped policy; `ensure_rls` trigger enforces
4. **Provider-independent AI** — one client in `lib/ai/client.ts`, provider assumptions in `lib/ai/config.ts`; never call a vendor SDK directly
5. **Token budgets** — every AI task declares a budget; the semaphore, token bucket and daily quota inside `lib/ai/client.ts` enforce it
6. **Citations required** — AI outputs must use `[[file:path]]` or `[[symbol:name]]`
7. **Verification pass** — Chat/Wiki/Lesson tasks call `verify_claim` before returning
8. **Multilanguage adapters** — follow `FrameworkAdapter` interface in `lib/parser/adapters/types.ts`
9. **Pure graph functions** — `lib/graph/` has no I/O; test with fixtures, not mocks
10. **Edge Functions for AI** — streaming responses; no long-running Vercel functions

## Common Patterns
- **New parser adapter**: Copy `fallback.ts`, implement `detect`, `roleOf`, `routes`, `excludeDirectory`, `reachedBy`
- **New graph algorithm**: Pure function in `lib/graph/`; input: files[] + edges[]; output: typed result
- **New AI task**: add the prompt to `lib/ai/prompts.ts` and the task to `lib/ai/tasks.ts`; read the cache inside the call and go through `getAiClient()`
- **New workspace tab**: Add to `components/workspace-tabs.tsx`; page in `app/(workspace)/analyses/[id]/<tab>/page.tsx`
- **New migration**: Additive only; `supabase migration new`; test up + down; RLS enabled by trigger

## Anti-Patterns (Will Be Rejected)
- ❌ `any` type without justification
- ❌ AI deciding file connections (parser owns the graph)
- ❌ Vercel function >60s for parsing/generation
- ❌ New table without RLS policy
- ❌ Hardcoded model ids (use `lib/ai/config.ts`; model ids come from env, never a literal in a task)
- ❌ Placeholder/fake implementations
- ❌ Skipping verification for AI outputs
- ❌ Direct Supabase client without Clerk token (use `createServerSupabase`/`useBrowserSupabase`)
```

---

## 10. License Verification

**Cartograph Repository License: none declared (verified, not assumed).**

Checked 2026-12-08, all three sources agree there is no license:

| Source | Result |
| --- | --- |
| `LICENSE` / `LICENSE.md` / `COPYING` at repo root | absent |
| `license` field in `package.json` | absent |
| `gh repo view AnitSarkar123/CodeBaseExplainer --json licenseInfo` | `null` (repo is public) |

**What this means.** No license is not the same as permissive. Under default
copyright the author keeps all rights: nobody else may copy, modify or
redistribute the code, and GitHub's own terms only grant viewing and forking
inside GitHub. This does not block the author's own work on this repository, so
every phase below is unaffected. It does block the plan from claiming the
repository is MIT, and it blocks vendoring this code into another project
without a license.

**Action required (author's decision, one file).** Add a `LICENSE` at repo root
and a matching `"license"` field to `package.json`. MIT is the natural fit —
every dependency is already MIT/Apache-2.0 and the plan's goals are unaffected.
Do not present the repository as MIT until that file exists.

**Third-Party Dependencies & Licenses**:
| Package | License | Reusable here? |
|---------|---------|-----------------|
| Next.js | MIT | ✅ |
| ts-morph | MIT | ✅ |
| React Flow | MIT | ✅ |
| dagre | MIT | ✅ |
| Clerk | Proprietary (service) | ✅ (service, not code) |
| Supabase JS | Apache-2.0 | ✅ |
| OpenAI SDK | MIT | ✅ (no longer used — `lib/ai/client.ts` calls `fetch` directly) |
| LangSmith | Proprietary (service) | ✅ |
| Tailwind CSS | MIT | ✅ |
| tree-sitter | MIT | ✅ |
| tree-sitter-* grammars | MIT/Apache-2.0 | ✅ |
| Shiki | MIT | ✅ |
| Pyodide (if used) | Apache-2.0 | ✅ |

**No GPL or copyleft dependencies**. All code dependencies are MIT/Apache-2.0
compatible. Services (Clerk, Supabase, LangSmith) are external APIs — no license
contamination. Third-party source may be read and re-implemented from, but
copying it verbatim requires keeping its copyright notice.

---

## 11. Risk Register & Mitigations

| Risk | Likelihood | Impact | Mitigation |
|------|------------|--------|------------|
| Vercel 60s timeout blocks large repo parsing | High | High | Phase 2: Queue + Edge Functions; streaming progress |
| DeepSeek concurrency limits cause queueing | Medium | Medium | Token budgeting, client semaphore, fallback to smaller model |
| Supabase 500MB DB exceeded | Medium | High | 90-day retention, archival to Storage, `pg_cron` cleanup |
| Multilanguage parser parity gaps | High | Medium | TS/JS first; incremental language support; track coverage |
| AI hallucinations in Chat/Wiki | Medium | Critical | Verification pass mandatory; citation chips; eval harness |
| Pyodide WASM size (~6MB) hurts load | Low | Medium | Start server-side; evaluate WASM only if interactivity demands |
| Tree-sitter grammar bugs | Low | Medium | Pin grammar versions; test fixtures per language; upstream fixes |
| Supabase Edge Function cold starts | Medium | Low | Keep functions warm via Cron; accept ~1s first request |
| Clerk org_name claim missing | Low | High | Document setup; fail fast with actionable error |

---

## 12. Success Metrics (Post-Launch)

| Metric | Target | Measurement |
|--------|--------|-------------|
| **Parse success rate** | >99% | Pipeline status = complete / total submissions |
| **AI citation accuracy** | 100% (zero hallucinated files) | Eval harness + user reports |
| **Chat response latency (p50)** | <3s first token | LangSmith traces |
| **Lesson generation time** | <60s | Edge Function logs |
| **Wiki generation time** | <60s | Edge Function logs |
| **Free-tier cost** | $0/month | Vercel + Supabase dashboards |
| **Daily token usage** | <80M (20M buffer) | Token budget tracker |
| **Contributor onboarding** | <10 min | `docs/DEVELOPMENT.md` validation |
| **Test coverage (parser/graph)** | >90% | `pnpm test --coverage` |

---

**End of Revised Implementation Plan.**

This plan transforms Cartograph into a comprehensive multilanguage repository intelligence platform while preserving its core architectural integrity (standalone parser, pure graph algorithms, RLS-first data model, grounded AI). Every phase ships a verifiable slice; all infrastructure stays within Vercel Hobby + Supabase Free limits.
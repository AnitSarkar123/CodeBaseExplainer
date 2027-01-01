# Phase 25 — Narrated repository explainer video (optional, local)

## Behaviour

A stored Visual Learn lesson can be turned into a narrator script and a
storyboard without touching the analysis pipeline.

`pnpm video:plan --analysis=<uuid> [--lesson=<id|index>] [--mode=overview|walkthrough] [--format=landscape|portrait]`
writes, under `videos/<analysis>-<lesson>/`:

- `script.md` — the spoken narration, one section per segment.
- `subtitles.srt` / `subtitles.vtt` — the same lines split into cues.
- `plan.json` — the timing model (segments, cues, size, fps).
- `storyboard.html` — a self-contained player of the stored scene.

Two modes: `overview` (at most five segments, first sentence of each step) and
`walkthrough` (every step, full step text). Both formats render from the same
plan: 1920×1080 or 1080×1920.

Every node, edge, label and sentence comes from the stored scene
(`learn_lessons` → `sceneFromStoredLesson`). The plan never adds a file, symbol
or connection, and a drawn flow is the lesson's teaching diagram — it is not,
and must not be labelled as, a recording of the program executing.

## Acceptance

- `pnpm video:plan` on an analysis with lessons produces the five files and
  reports the segment count, cue count and duration.
- `node --test lib/video/video.test.ts` covers mode trimming, contiguous
  timing, cue limits, subtitle serialisation and storyboard escaping.
- No API route, no Edge Function and no Vercel function renders video; the
  app is unaware the feature exists.

## Later (planned)

Hosting the finished mp4 for learners is planned through Cloudinary; see
`docs/planned/video.md`. Rendering and storage stay out of the app for now.

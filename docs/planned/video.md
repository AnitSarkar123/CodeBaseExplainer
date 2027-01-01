# Narrated repository explainer videos

Optional, local, derived from what the platform already stored. The app never
renders video: no route, no Edge Function and no Vercel build step touches
this, and the analysis pipeline does not know it exists.

## What is produced, and from what

A video is a replay of **one stored Visual Learn lesson** (`learn_lessons`)
plus its narration. Nothing is regenerated:

| Piece | Source |
| --- | --- |
| nodes, edges, labels, order of events | the stored lesson scene (`lib/lesson/adapt.ts`) |
| narration | the lesson step's own `body` and `insight` text |
| timing | `lib/video/plan.ts` — words ÷ 2.6 words/second, min 3 s per step |
| subtitles | the narration split into ≤ 9-word cues |
| architecture prose | DeepWiki sections are the same evidence the lesson was built from |

A lesson is a teaching diagram of parsed facts. It is **not** a recording of
the program running, and nothing in the video says otherwise: there are no
fake terminal prompts, no invented runtime numbers, no "live" labels.

## Modes and formats

- `--mode=overview` — at most 5 segments, the first sentence of each step.
- `--mode=walkthrough` — every step, the full step text and insight.
- `--format=landscape` — 1920×1080.
- `--format=portrait` — 1080×1920.

## Run it

```bash
pnpm video:plan --analysis=<analysis-uuid> --lesson=0 --mode=overview --format=portrait
```

Output: `videos/<analysis>-<lesson>/{script.md, subtitles.srt, subtitles.vtt, plan.json, storyboard.html}`.

Then, all local:

1. **Picture.** Open `storyboard.html` in Chromium and screen-record the stage,
   or record it headlessly with Playwright (Apache-2.0) or Puppeteer
   (Apache-2.0) — set the viewport to the plan's `width` × `height` and capture
   until `window.__storyboardDone` is true.
2. **Voice.** Either record the script yourself, or synthesize it locally:
   - **Piper** — MIT engine, per-voice licences vary (many are CC-BY 4.0);
     `piper --model en_US-amy-medium.onnx --output_file narration.wav < script.txt`.
   - **Kokoro** (`kokoro-82M`) — model Apache-2.0, `kokoro-js` Apache-2.0,
     runs on ONNX locally, no account.
3. **Mux.** FFmpeg (LGPL-2.1+, or GPL if built with `--enable-gpl`/x264):

   ```bash
   ffmpeg -i picture.webm -i narration.wav -i subtitles.srt \
     -c:v libx264 -pix_fmt yuv420p -c:a aac -c:s mov_text \
     -shortest out.mp4
   ```

   Burn-in instead: `-vf subtitles=subtitles.srt`.

## Components investigated

| Tool | Licence | Verdict |
| --- | --- | --- |
| **Remotion** | not open source — free only for individuals / ≤ 3-employee companies, paid company licence otherwise | **not used**: a licence-incompatible dependency for a general app |
| **Playwright / Puppeteer** | Apache-2.0 | usable for headless capture of `storyboard.html` |
| **FFmpeg** | LGPL-2.1+/GPL (build-dependent) | usable as a local CLI |
| **Kokoro** | Apache-2.0 (model + `kokoro-js`) | usable for local narration |
| **Piper** | MIT engine, voices under their own (often CC-BY) licences | usable for local narration |

## Storing the finished video (planned)

Not built. The intended host is **Cloudinary** (free tier, upload via its SDK or
unsigned preset) — the app would store only the asset URL next to the lesson.
Until then the mp4 stays local in the git-ignored `videos/` folder.

## Resources

- Chromium for capture: ~400 MB install, ~0.5–1 GB RAM.
- Kokoro via ONNX: ~300–500 MB model download, CPU-only.
- Piper: ~60–100 MB per voice model.
- Rendering a one-minute 1080p/30 storyboard on a laptop CPU takes roughly
  1–2 minutes; ffmpeg re-encode is the rest.

## Deployment limits

- **Not in Vercel functions**: a 60 s Hobby function cannot record or encode
  video, and there is no reason to.
- **Not in Supabase Edge Functions**: same wall-clock and memory limits.
- No video is uploaded or stored by the app; the scripts write to the local
  `videos/` folder, which is git-ignored.
- On this machine `ffmpeg`, `piper` and Playwright are **not installed**, so
  steps 1–3 are documented but unverified here. The plan, script, subtitles
  and storyboard generation are verified (`lib/video/video.test.ts` plus a real
  run on the pgmpy lesson).

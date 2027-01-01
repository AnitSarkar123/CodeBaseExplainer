import type { SubtitleCue } from "./plan.ts";

// Subtitle files from the plan's cues. Plain SRT and WebVTT so the renderer
// can mux them with ffmpeg or burn them in as a subtitle track.

function stamp(seconds: number, separator: "." | ","): string {
  const total = Math.max(0, seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = Math.floor(total % 60);
  const millis = Math.round((total - Math.floor(total)) * 1000);
  const pad = (value: number, width = 2): string => String(value).padStart(width, "0");
  return `${pad(hours)}:${pad(minutes)}:${pad(secs)}${separator}${pad(millis, 3)}`;
}

export function toSrt(cues: SubtitleCue[]): string {
  return cues
    .map((cue, index) => `${index + 1}\n${stamp(cue.start, ",")} --> ${stamp(cue.end, ",")}\n${cue.text}\n`)
    .join("\n");
}

export function toVtt(cues: SubtitleCue[]): string {
  const body = cues.map((cue) => `${stamp(cue.start, ".")} --> ${stamp(cue.end, ".")}\n${cue.text}\n`).join("\n");
  return `WEBVTT\n\n${body}`;
}

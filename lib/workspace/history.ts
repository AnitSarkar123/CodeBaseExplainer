// Pure bookmark + recently-viewed list arithmetic. The browser storage wrapper
// lives below it; everything worth testing is a pure function.

export type HistoryKind = "file" | "symbol" | "lesson" | "wiki";

export type HistoryEntry = {
  analysisId: string;
  kind: HistoryKind;
  id: string;
  label: string;
  href: string;
  at: number;
};

export const HISTORY_LIMIT = 15;

export function pushRecent(list: readonly HistoryEntry[], entry: HistoryEntry, limit = HISTORY_LIMIT): HistoryEntry[] {
  const rest = list.filter((item) => !(item.analysisId === entry.analysisId && item.kind === entry.kind && item.id === entry.id));
  return [entry, ...rest].slice(0, limit);
}

export function toggleBookmark(list: readonly HistoryEntry[], entry: HistoryEntry): HistoryEntry[] {
  const exists = list.some((item) => item.analysisId === entry.analysisId && item.kind === entry.kind && item.id === entry.id);
  if (exists) {
    return list.filter((item) => !(item.analysisId === entry.analysisId && item.kind === entry.kind && item.id === entry.id));
  }
  return [entry, ...list].slice(0, 50);
}

export function isBookmarked(list: readonly HistoryEntry[], entry: Pick<HistoryEntry, "analysisId" | "kind" | "id">): boolean {
  return list.some((item) => item.analysisId === entry.analysisId && item.kind === entry.kind && item.id === entry.id);
}

export function forAnalysis(list: readonly HistoryEntry[], analysisId: string): HistoryEntry[] {
  return list.filter((item) => item.analysisId === analysisId);
}

// ---- Browser storage (guarded so SSR and private mode never throw) -----------

const RECENT_KEY = "cartograph.recent.v1";
const BOOKMARKS_KEY = "cartograph.bookmarks.v1";
export const HISTORY_EVENT = "cartograph:history";

function read(key: string): HistoryEntry[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is HistoryEntry =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as HistoryEntry).id === "string" &&
        typeof (item as HistoryEntry).analysisId === "string" &&
        typeof (item as HistoryEntry).href === "string",
    );
  } catch {
    return [];
  }
}

function write(key: string, value: HistoryEntry[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
    window.dispatchEvent(new Event(HISTORY_EVENT));
  } catch {
    // Storage may be unavailable; the UI simply keeps no history.
  }
}

export function readRecent(): HistoryEntry[] {
  return read(RECENT_KEY);
}

export function readBookmarks(): HistoryEntry[] {
  return read(BOOKMARKS_KEY);
}

export function recordRecent(entry: HistoryEntry): void {
  write(RECENT_KEY, pushRecent(read(RECENT_KEY), entry));
}

export function toggleStoredBookmark(entry: HistoryEntry): boolean {
  const next = toggleBookmark(read(BOOKMARKS_KEY), entry);
  write(BOOKMARKS_KEY, next);
  return isBookmarked(next, entry);
}

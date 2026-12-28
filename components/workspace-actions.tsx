"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";

import type { CourseOutline } from "@/lib/course/schema";
import { openChat } from "@/lib/ui/chat-url";
import {
  HISTORY_EVENT,
  isBookmarked,
  readBookmarks,
  recordRecent,
  toggleStoredBookmark,
  type HistoryKind,
} from "@/lib/workspace/history";
import { actionLinks, chatAttachFor, type WorkspaceRef } from "@/lib/workspace/links";

// The shared context action bar: Ask AI, Explore Source, Visualize This, Learn
// Interactively, Trace Possible Execution, Find Dependencies, Find Callers and
// Analyze Impact. Each action is a link built by lib/workspace/links, so the
// same repository context travels to whichever section handles it.

export type HistoryTarget = { kind: HistoryKind; id: string; label: string; href: string };

export function WorkspaceActions({
  target,
  outline,
  history,
}: {
  target: WorkspaceRef;
  outline?: CourseOutline | null;
  /** When given, the bar records a recent visit and offers a bookmark toggle. */
  history?: HistoryTarget;
}) {
  const links = useMemo(() => actionLinks(target, outline), [target, outline]);
  const [bookmarked, setBookmarked] = useState(false);

  useEffect(() => {
    if (!history) return;
    recordRecent({
      analysisId: target.analysisId,
      kind: history.kind,
      id: history.id,
      label: history.label,
      href: history.href,
      at: Date.now(),
    });
    const load = () => {
      setBookmarked(
        isBookmarked(readBookmarks(), { analysisId: target.analysisId, kind: history.kind, id: history.id }),
      );
    };
    load();
    window.addEventListener(HISTORY_EVENT, load);
    return () => window.removeEventListener(HISTORY_EVENT, load);
  }, [history, target.analysisId]);

  const attach = chatAttachFor(target);

  return (
    <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Repository actions">
      {links.map((link) =>
        link.id === "ask-ai" ? (
          <button
            key={link.id}
            type="button"
            onClick={() => openChat(attach)}
            className="rounded border border-line px-1.5 py-0.5 text-[0.6875rem] hover:bg-raised"
          >
            {link.label}
          </button>
        ) : (
          <Link
            key={link.id}
            href={link.href}
            className="rounded border border-line px-1.5 py-0.5 text-[0.6875rem] hover:bg-raised"
          >
            {link.label}
          </Link>
        ),
      )}
      {history && (
        <button
          type="button"
          aria-pressed={bookmarked}
          onClick={() => {
            setBookmarked(
              toggleStoredBookmark({
                analysisId: target.analysisId,
                kind: history.kind,
                id: history.id,
                label: history.label,
                href: history.href,
                at: Date.now(),
              }),
            );
          }}
          className={`rounded border px-1.5 py-0.5 text-[0.6875rem] hover:bg-raised ${bookmarked ? "border-accent text-accent" : "border-line"}`}
        >
          {bookmarked ? "★ Bookmarked" : "☆ Bookmark"}
        </button>
      )}
    </div>
  );
}

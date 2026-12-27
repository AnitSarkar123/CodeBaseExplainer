"use client";

import { useCallback, useEffect } from "react";
import { usePathname, useSearchParams } from "next/navigation";

import { closeChat, openChat } from "@/lib/ui/chat-url";
import { ChatWorkspace } from "./chat-workspace";

// The chat docked beside the page. The URL is the single source of truth:
// ?chat=1 shows the panel, Close or Esc strips it again. Opening it never
// unmounts the page behind it — the panel overlays the right 400px.
export function ChatDock() {
  const params = useSearchParams();
  const open = params.get("chat") === "1";

  const close = useCallback(() => closeChat(), []);

  useEffect(() => {
    if (!open) return;
    const handler = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [open, close]);

  const analysisId = analysisIdFromPath(usePathname());

  if (!analysisId) return null;

  return (
    <>
      {!open && (
        <button
          type="button"
          onClick={() => openChat()}
          className="fixed bottom-4 right-4 z-30 rounded-full border border-accent bg-surface px-3 py-2 text-xs text-accent shadow-sm hover:bg-raised"
        >
          Chat
        </button>
      )}
      {open && (
        <div className="fixed inset-y-0 right-0 z-30 flex w-full max-w-[400px] flex-col border-l border-line bg-surface shadow-2xl" role="dialog" aria-label="Chat">
          <div className="flex h-9 shrink-0 items-center justify-between border-b border-line px-2">
            <span className="text-xs font-semibold">Chat</span>
            <button type="button" onClick={close} aria-label="Close chat" className="text-xs text-fg-muted hover:text-fg">
              Close (Esc)
            </button>
          </div>
          <ChatWorkspace analysisId={analysisId} />
        </div>
      )}
    </>
  );
}

function analysisIdFromPath(pathname: string | null): string | null {
  const match = /^\/analyses\/([0-9a-f-]{36})/.exec(pathname ?? "");
  return match ? match[1] : null;
}
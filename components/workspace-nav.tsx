"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { openChat } from "@/lib/ui/chat-url";

// Section switcher shared by every analysis page. The analysis id comes from
// the pathname, so the same bar sits above the map (with its symbols/routes
// tabs), the source explorer and the wiki — there is always a way back.
// Chat is an overlay on the map: the link asks the map page to open the dock.
const ANALYSIS_PATH = /^\/analyses\/([0-9a-fA-F-]{36})(?:\/(source|wiki|learn))?/;

export function WorkspaceNav() {
  const pathname = usePathname() ?? "";
  const chatting = useSearchParams().get("chat") === "1";
  const match = ANALYSIS_PATH.exec(pathname);
  if (!match) return null;
  const base = `/analyses/${match[1]}`;
  const section = match[2];

  const styles = (on: boolean) =>
    `rounded border px-2 py-0.5 hover:bg-raised ${on ? "border-accent text-accent" : "border-line"}`;

  return (
    <nav aria-label="Analysis sections" className="flex gap-1">
      <Link href={base} className={styles(!section)}>Map</Link>
      <button type="button" onClick={() => openChat()} className={styles(chatting)}>Chat</button>
      <Link href={`${base}/source`} className={styles(section === "source")}>Source</Link>
      <Link href={`${base}/wiki`} className={styles(section === "wiki")}>Wiki</Link>
      <Link href={`${base}/learn`} className={styles(section === "learn")}>Learn</Link>
    </nav>
  );
}
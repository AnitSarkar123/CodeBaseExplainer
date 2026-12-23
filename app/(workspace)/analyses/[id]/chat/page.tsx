import { Suspense } from "react";

import { ChatWorkspace } from "@/components/chat/chat-workspace";

// The chat workspace for one analysis. Streaming, tool activity and citations
// are client-side; history and authorization are server-side (RLS).

export default async function ChatPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <Suspense fallback={<p className="p-4 text-sm text-fg-muted">loading chat…</p>}>
      <ChatWorkspace analysisId={id} />
    </Suspense>
  );
}

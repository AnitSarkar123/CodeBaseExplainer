import { Suspense } from "react";

import { SourceExplorer } from "@/components/source/source-explorer";

// The source explorer for one analysis: file tree, viewer, symbol outline and
// graph navigation. Citation clicks from chat land here with path + range.

export default async function SourcePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <Suspense fallback={<p className="p-4 text-sm text-fg-muted">loading source…</p>}>
      <SourceExplorer analysisId={id} />
    </Suspense>
  );
}

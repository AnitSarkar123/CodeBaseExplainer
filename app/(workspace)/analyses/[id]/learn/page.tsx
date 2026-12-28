import { Suspense } from "react";

import { VisualLearn } from "@/components/learn/visual-learn";

// Visual Learn for one analysis: the generated course plus sample scenes,
// with the tutor. Deep links (?lesson=, ?file=) select the matching lesson.

export default async function LearnPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <Suspense fallback={<p className="p-4 text-sm text-fg-muted">loading lessons…</p>}>
      <VisualLearn analysisId={id} />
    </Suspense>
  );
}

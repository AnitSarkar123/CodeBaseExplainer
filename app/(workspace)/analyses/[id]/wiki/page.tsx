import { WikiViewer } from "@/components/wiki/wiki-viewer";

// The wiki for one analysis: generated from the parsed structure, cited, and
// replaceable on demand.

export default async function WikiPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <WikiViewer analysisId={id} />;
}

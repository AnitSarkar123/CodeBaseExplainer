import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";

import { createServerSupabase } from "@/lib/supabase/server";

// Resource dashboard: actual database size, artifact storage, AI token usage,
// queue state and analysis counts for the signed-in organization.

export const dynamic = "force-dynamic";

type Report = {
  database: { sizeBytes: number; limitBytes: number; rows: Record<string, number> };
  artifacts: { count: number; totalBytes: number; limitBytes: number; byBucket: Record<string, number> };
  tokens: { today: Record<string, number>; last7Days: number };
  queue: Record<string, number>;
  jobsLast24h: number;
  analyses: Record<string, number>;
  generatedAt: string;
};

function bytes(value: number): string {
  if (value >= 1024 * 1024 * 1024) return `${(value / 1024 / 1024 / 1024).toFixed(2)} GB`;
  if (value >= 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`;
  if (value >= 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${value} B`;
}

function percent(used: number, limit: number): string {
  return limit > 0 ? `${Math.min(100, Math.round((used / limit) * 100))}%` : "—";
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded border border-line bg-surface p-3 text-xs">
      <h2 className="font-mono text-[0.65rem] uppercase tracking-wider text-fg-muted">{title}</h2>
      <div className="mt-1.5 space-y-1">{children}</div>
    </section>
  );
}

function Rows({ data }: { data: Record<string, number> }) {
  const entries = Object.entries(data);
  if (entries.length === 0) return <p className="text-fg-muted">none</p>;
  return (
    <ul className="space-y-0.5">
      {entries.map(([key, value]) => (
        <li key={key} className="flex justify-between gap-3">
          <span className="text-fg-muted">{key}</span>
          <span className="font-mono">{value.toLocaleString("en-US")}</span>
        </li>
      ))}
    </ul>
  );
}

export default async function ResourcesPage() {
  const { userId, orgId } = await auth();
  if (!userId || !orgId) redirect("/start");
  const db = await createServerSupabase();
  const report = await db.rpc("resource_report", { p_organization_id: orgId });
  if (report.error) {
    return <p className="p-4 text-sm text-fg-muted">Could not read resource usage.</p>;
  }
  const data = (report.data ?? {}) as unknown as Report;
  return (
    <div className="mx-auto max-w-4xl p-4">
      <h1 className="text-sm font-semibold">Resources</h1>
      <p className="mt-0.5 text-[0.7rem] text-fg-muted">
        Actual usage for this organization, against the Supabase Free plan limits (500 MB database, 1 GB storage).
      </p>
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <Card title="Database storage">
          <p className="flex justify-between">
            <span>Size</span>
            <span className="font-mono">{bytes(data.database?.sizeBytes ?? 0)} / {bytes(data.database?.limitBytes ?? 0)} ({percent(data.database?.sizeBytes ?? 0, data.database?.limitBytes ?? 0)})</span>
          </p>
          <Rows data={data.database?.rows ?? {}} />
        </Card>
        <Card title="Artifact storage">
          <p className="flex justify-between">
            <span>Objects</span>
            <span className="font-mono">{bytes(data.artifacts?.totalBytes ?? 0)} / {bytes(data.artifacts?.limitBytes ?? 0)} ({percent(data.artifacts?.totalBytes ?? 0, data.artifacts?.limitBytes ?? 0)})</span>
          </p>
          <p className="flex justify-between">
            <span>Count</span>
            <span className="font-mono">{(data.artifacts?.count ?? 0).toLocaleString("en-US")}</span>
          </p>
          <Rows data={data.artifacts?.byBucket ?? {}} />
        </Card>
        <Card title="AI tokens">
          <Rows data={data.tokens?.today ?? {}} />
          <p className="flex justify-between pt-1 text-fg-muted">
            <span>Last 7 days</span>
            <span className="font-mono text-fg">{(data.tokens?.last7Days ?? 0).toLocaleString("en-US")}</span>
          </p>
        </Card>
        <Card title="Queue">
          <Rows data={data.queue ?? {}} />
          <p className="flex justify-between pt-1 text-fg-muted">
            <span>Jobs created (24 h)</span>
            <span className="font-mono text-fg">{(data.jobsLast24h ?? 0).toLocaleString("en-US")}</span>
          </p>
        </Card>
        <Card title="Analyses">
          <Rows data={data.analyses ?? {}} />
        </Card>
      </div>
      <p className="mt-3 text-[0.65rem] text-fg-muted">
        Reported at {data.generatedAt ? new Date(data.generatedAt).toLocaleString() : "—"}. A repository larger than the free-tier
        limits is sampled in large mode; only indexed, accepted files are stored.
      </p>
    </div>
  );
}

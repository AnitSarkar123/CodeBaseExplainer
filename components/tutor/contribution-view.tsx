"use client";

import type { ContributionData } from "@/lib/tutor/contribution";

// Renders the contribution learning mode: repository documents, local dev
// commands, test conventions, navigation, extension points, real open issues
// and clearly-labelled practice tasks.

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <details open className="rounded border border-line bg-surface">
      <summary className="cursor-pointer select-none px-2 py-1 font-mono text-[0.65rem] uppercase tracking-wider text-fg-muted">
        {title}
      </summary>
      <div className="border-t border-line px-2 py-1.5 text-[0.75rem] leading-relaxed">{children}</div>
    </details>
  );
}

export function ContributionView({ data }: { data: ContributionData }) {
  return (
    <div className="space-y-1.5">
      <p className="text-[0.75rem] leading-relaxed text-fg-muted">
        Built from the repository at its analysed commit and the GitHub API. Anything that could not be read is
        reported as missing — never filled in.
      </p>

      <Section title={`Repository documents (${data.documents.length})`}>
        {data.documents.length === 0 ? (
          <p className="text-fg-muted">No README, CONTRIBUTING or template files were found in the parsed structure.</p>
        ) : (
          <ul className="space-y-2">
            {data.documents.map((doc) => (
              <li key={doc.path}>
                <p className="font-mono text-[0.7rem]">{doc.path}</p>
                <p className="mt-0.5 whitespace-pre-line text-fg-muted">{doc.excerpt}</p>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title={`Local development (${data.localDev.length})`}>
        {data.localDev.length === 0 ? (
          <p className="text-fg-muted">No package.json scripts, Makefile targets or compose files were found.</p>
        ) : (
          <ul className="space-y-1">
            {data.localDev.map((entry) => (
              <li key={`${entry.source}-${entry.label}`} className="flex items-baseline justify-between gap-2">
                <code className="font-mono text-[0.7rem]">{entry.command}</code>
                <span className="text-[0.65rem] text-fg-muted">{entry.source}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Testing conventions">
        <p>{data.testing.notes.join(" ")}</p>
        {data.testing.frameworks.length > 0 && <p className="mt-1 text-fg-muted">Detected: {data.testing.frameworks.join(", ")}</p>}
        {data.testing.files.length > 0 && (
          <ul className="mt-1 space-y-0.5 font-mono text-[0.68rem] text-fg-muted">
            {data.testing.files.slice(0, 8).map((file) => (
              <li key={file}>{file}</li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Where to start reading">
        <ul className="space-y-1">
          {data.navigation.map((entry) => (
            <li key={entry.path}>
              <span className="font-mono text-[0.7rem]">{entry.path}</span>
              <span className="text-fg-muted"> — {entry.why}</span>
            </li>
          ))}
        </ul>
      </Section>

      <Section title={`Extension points (${data.extensionPoints.length})`}>
        <ul className="space-y-1">
          {data.extensionPoints.map((point) => (
            <li key={point.path}>
              <span className="font-mono text-[0.7rem]">{point.path}</span>
              <span className="text-fg-muted"> · imported by {point.fanIn}</span>
              {point.symbols.length > 0 && <span className="block pl-2 font-mono text-[0.65rem] text-fg-muted">{point.symbols.join(", ")}</span>}
            </li>
          ))}
        </ul>
      </Section>

      <Section title={`Real open issues (${data.issues.length})`}>
        <p className="text-[0.7rem] text-fg-muted">{data.issuesNote}</p>
        {data.issues.length > 0 && (
          <ul className="mt-1 space-y-1">
            {data.issues.map((issue) => (
              <li key={issue.number}>
                <a href={issue.url} target="_blank" rel="noreferrer" className="text-fg underline decoration-line hover:decoration-accent">
                  #{issue.number} {issue.title}
                </a>
                {issue.goodFirstIssue && (
                  <span className="ml-1 rounded border border-accent px-1 font-mono text-[0.6rem] text-accent">good first issue</span>
                )}
                <span className="block text-[0.65rem] text-fg-muted">
                  {issue.comments} comments{issue.labels.length > 0 ? ` · ${issue.labels.join(", ")}` : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Practice tasks — not real issues">
        <ul className="space-y-1.5">
          {data.practiceTasks.map((task) => (
            <li key={task.title}>
              <p className="font-medium">{task.title}</p>
              <p className="text-fg-muted">{task.description}</p>
              {task.files.length > 0 && <p className="font-mono text-[0.65rem] text-fg-muted">{task.files.join(", ")}</p>}
            </li>
          ))}
        </ul>
      </Section>
    </div>
  );
}

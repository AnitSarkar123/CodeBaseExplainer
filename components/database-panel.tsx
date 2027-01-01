"use client";

import { useCallback, useEffect, useState } from "react";

type DbEntry = { id: string; label: string; host: string | null; active: boolean };
type DbStatus = {
  configured: boolean;
  host: string | null;
  updatedAt: string | null;
  databases?: DbEntry[];
  encryptionConfigured?: boolean;
  provisionConfigured?: boolean;
};

// The "use your own Postgres/Neon database" form. The URL is sent once to the
// server, which validates it, creates the schema there and encrypts it.

export function DatabasePanel() {
  const [status, setStatus] = useState<DbStatus | null>(null);
  const [url, setUrl] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const response = await fetch("/api/db/url", { cache: "no-store" });
    if (response.ok) setStatus((await response.json()) as DbStatus);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const response = await fetch("/api/db/url", { cache: "no-store" });
      if (cancelled || !response.ok) return;
      const body = (await response.json()) as DbStatus;
      if (!cancelled) setStatus(body);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function createOne() {
    setBusy(true);
    setMessage("Creating your Neon database…");
    try {
      const response = await fetch("/api/db/url", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ create: true }),
      });
      const body = (await response.json().catch(() => null)) as { error?: string; tables?: number; host?: string } | null;
      if (!response.ok) {
        setMessage(body?.error ?? "Could not create the database.");
        return;
      }
      setMessage(`Created your database (${body?.host ?? ""}, ${body?.tables ?? "?"} tables).`);
      await load();
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch("/api/db/url", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url }),
      });
      const body = (await response.json().catch(() => null)) as { error?: string; tables?: number } | null;
      if (!response.ok) {
        setMessage(body?.error ?? "Could not connect.");
        return;
      }
      setUrl("");
      setMessage(`Connected. Schema ready (${body?.tables ?? "?"} tables). Your analyses now live in your database.`);
      await load();
    } finally {
      setBusy(false);
    }
  }

  async function remove(id?: string) {
    setBusy(true);
    await fetch(id ? `/api/db/url?id=${encodeURIComponent(id)}` : "/api/db/url", { method: "DELETE" });
    setMessage(id ? "Removed. That database is no longer used." : "Removed. Data will use the app's database again.");
    await load();
    setBusy(false);
  }

  async function activate(id: string) {
    setBusy(true);
    const response = await fetch("/api/db/url", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ activate: id }),
    });
    if (!response.ok) setMessage("Could not switch databases.");
    await load();
    setBusy(false);
  }

  return (
    <div className="mt-6 border-t border-line pt-4">
      <h2 className="text-sm font-semibold">Database — use your own Postgres (Neon)</h2>
      <p className="mt-1 text-fg-muted">
        Paste a postgres:// connection string. The app creates its schema on that database and stores the URL encrypted.
      </p>

      {status && (
        <div className="mt-3 rounded border border-line bg-surface p-3">
          {status.configured ? (
            <p>
              <span className="text-accent">Using your database</span> — <span className="font-mono">{status.host}</span>
            </p>
          ) : (
            <p>Using the app&apos;s default database.</p>
          )}
          {status.encryptionConfigured === false && (
            <p className="mt-1 text-fg-muted">AI_KEY_ENCRYPTION_SECRET must be set on the server before a URL can be stored.</p>
          )}
        </div>
      )}

      <div className="mt-3 space-y-2">
        <label className="block">
          <span className="font-mono text-fg-muted">Postgres URL</span>
          <input
            type="password"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            placeholder="postgresql://user:pass@ep-xxx.neon.tech/neondb?sslmode=require"
            autoComplete="off"
            className="mt-0.5 w-full rounded border border-line bg-canvas px-2 py-1 font-mono text-[0.7rem] outline-none focus:border-accent"
          />
        </label>
        <div className="flex gap-2">
          {status?.provisionConfigured && (
            <span className="group relative inline-block">
              <button
                type="button"
                onClick={() => void createOne()}
                disabled={busy}
                title="One click: creates a new Neon branch in the app's own project, just for your account. Nothing to paste."
                aria-describedby="create-tip"
                className="rounded border border-accent px-2 py-1 text-fg hover:bg-raised disabled:opacity-40"
              >
                Use the app&apos;s Neon (one click)
              </button>
              <span
                id="create-tip"
                role="tooltip"
                className="pointer-events-none absolute bottom-full left-0 z-10 mb-1 hidden w-64 rounded border border-line bg-raised p-2 text-[0.65rem] text-fg-muted shadow group-hover:block group-focus-within:block"
              >
                Creates a brand-new Neon branch in the app&apos;s own project exclusively for your account
                — the tables are made for you and the branch becomes your database. No URL to paste.
              </span>
            </span>
          )}
          <span className="group relative inline-block">
            <button
              type="button"
              onClick={() => void save()}
              disabled={busy || url.trim() === ""}
              title="Connects a database you already have: paste its postgres:// URL and the app creates its tables there."
              aria-describedby="connect-tip"
              className="rounded border border-accent px-2 py-1 text-fg hover:bg-raised disabled:opacity-40"
            >
              Connect database
            </button>
            <span
              id="connect-tip"
              role="tooltip"
              className="pointer-events-none absolute bottom-full left-0 z-10 mb-1 hidden w-64 rounded border border-line bg-raised p-2 text-[0.65rem] text-fg-muted shadow group-hover:block group-focus-within:block"
            >
              Use a database you already have (your own Neon project, Supabase, any Postgres). Paste its
              postgres:// URL above; the app connects to it and creates its tables inside it.
            </span>
          </span>
          {status?.configured && (
            <button type="button" onClick={() => void remove()} disabled={busy} className="rounded border border-line px-2 py-1 hover:bg-raised">
              Remove all databases
            </button>
          )}
        </div>
        {status?.databases && status.databases.length > 0 && (
          <ul className="mt-3 space-y-1">
            {status.databases.map((entry) => (
              <li key={entry.id} className="flex items-center gap-2 rounded border border-line bg-surface px-2 py-1">
                <span className="min-w-0 flex-1 truncate font-mono text-[0.7rem]">{entry.label}</span>
                {entry.active ? (
                  <span className="text-accent">active</span>
                ) : (
                  <button
                    type="button"
                    onClick={() => void activate(entry.id)}
                    disabled={busy}
                    title="Switch your account to this database"
                    className="rounded border border-accent px-2 py-0.5 text-accent hover:bg-raised disabled:opacity-40"
                  >
                    Use this
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void remove(entry.id)}
                  disabled={busy}
                  className="rounded border border-line px-2 py-0.5 hover:bg-raised disabled:opacity-40"
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
        {message && <p className="text-fg-muted">{message}</p>}
      </div>
    </div>
  );
}

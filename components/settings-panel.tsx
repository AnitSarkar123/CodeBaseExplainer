"use client";

import { useCallback, useEffect, useState } from "react";
import { DatabasePanel } from "./database-panel";

type Status = {
  configured: boolean;
  last4: string | null;
  baseUrl: string | null;
  model: string | null;
  updatedAt: string | null;
  encryptionConfigured?: boolean;
  serverKeyConfigured?: boolean;
};

// The "use your own API key" form. The key is sent once to the server, which
// encrypts it; the browser only ever sees the last four characters back.

export function SettingsPanel() {
  const [status, setStatus] = useState<Status | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [model, setModel] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const response = await fetch("/api/ai/credentials", { cache: "no-store" });
    if (response.ok) setStatus((await response.json()) as Status);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const response = await fetch("/api/ai/credentials", { cache: "no-store" });
      if (cancelled || !response.ok) return;
      const body = (await response.json()) as Status;
      if (!cancelled) setStatus(body);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function save() {
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch("/api/ai/credentials", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ apiKey, baseUrl, model }),
      });
      const body = (await response.json().catch(() => null)) as { error?: string } | null;
      if (!response.ok) {
        setMessage(body?.error ?? "Could not save the key.");
        return;
      }
      setApiKey("");
      setMessage("Saved. Your key will be used for AI features on this account.");
      await load();
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    await fetch("/api/ai/credentials", { method: "DELETE" });
    setMessage("Removed. The server's configured key will be used instead.");
    await load();
    setBusy(false);
  }

  return (
    <div className="mx-auto max-w-2xl p-4 text-xs">
      <h1 className="text-sm font-semibold">AI settings — use your own API key</h1>
      <p className="mt-1 text-fg-muted">
        Every AI feature (chat, tutor, wiki, lessons, verification) uses this key for your account. The key is encrypted
        before storage and never shown again.
      </p>

      {status && (
        <div className="mt-3 rounded border border-line bg-surface p-3">
          {status.configured ? (
            <p>
              <span className="text-accent">Your key is active</span> — ends with <span className="font-mono">{status.last4}</span>
              {status.model ? `, model ${status.model}` : ""}
              {status.baseUrl ? `, endpoint ${status.baseUrl}` : ""}.
            </p>
          ) : status.serverKeyConfigured ? (
            <p>The server key is active. Add your own below to use your quota instead.</p>
          ) : (
            <p className="text-fg">No server key is configured — add your own key to use AI features.</p>
          )}
          {status.encryptionConfigured === false && (
            <p className="mt-1 text-fg-muted">This deployment needs AI_KEY_ENCRYPTION_SECRET set on the server before keys can be stored.</p>
          )}
        </div>
      )}

      <div className="mt-4 space-y-2">
        <label className="block">
          <span className="font-mono text-fg-muted">API key</span>
          <input
            type="password"
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
            placeholder="..."
            autoComplete="off"
            className="mt-0.5 w-full rounded border border-line bg-canvas px-2 py-1 font-mono text-[0.7rem] outline-none focus:border-accent"
          />
        </label>
        <label className="block">
          <span className="font-mono text-fg-muted">Base URL (optional — defaults to the server provider)</span>
          <input
            type="text"
            value={baseUrl}
            onChange={(event) => setBaseUrl(event.target.value)}
            placeholder="https://api.deepseek.com/v1"
            className="mt-0.5 w-full rounded border border-line bg-canvas px-2 py-1 font-mono text-[0.7rem] outline-none focus:border-accent"
          />
        </label>
        <label className="block">
          <span className="font-mono text-fg-muted">Model (optional)</span>
          <input
            type="text"
            value={model}
            onChange={(event) => setModel(event.target.value)}
            placeholder="e.g. deepseek-chat"
            className="mt-0.5 w-full rounded border border-line bg-canvas px-2 py-1 font-mono text-[0.7rem] outline-none focus:border-accent"
          />
        </label>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => void save()}
            disabled={busy || apiKey.trim() === ""}
            className="rounded border border-accent px-2 py-1 text-fg hover:bg-raised disabled:opacity-40"
          >
            Save key
          </button>
          {status?.configured && (
            <button type="button" onClick={() => void remove()} disabled={busy} className="rounded border border-line px-2 py-1 hover:bg-raised">
              Remove key
            </button>
          )}
        </div>
        {message && <p className="text-fg-muted">{message}</p>}
      </div>
      <DatabasePanel />
    </div>
  );
}

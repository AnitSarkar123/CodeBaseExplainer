"use client";

import { useActionState } from "react";
import { submitAnalysis, type FormState } from "@/app/(workspace)/actions";

const INITIAL: FormState = { error: null };

export function SubmitForm() {
  const [state, action, pending] = useActionState(submitAnalysis, INITIAL);
  return (
    <form action={action} className="flex min-w-0 items-center gap-2">
      <input
        name="url"
        required
        autoComplete="off"
        spellCheck={false}
        placeholder="github.com/owner/repo"
        aria-label="Public GitHub repository URL"
        aria-invalid={state.error ? true : undefined}
        className="h-6 w-72 min-w-0 rounded border border-line bg-canvas px-2 font-mono text-xs outline-none placeholder:text-fg-muted focus:border-accent"
      />
      <input
        name="ref"
        autoComplete="off"
        spellCheck={false}
        placeholder="branch / tag"
        aria-label="Optional branch, tag or commit"
        className="h-6 w-28 min-w-0 rounded border border-line bg-canvas px-2 font-mono text-xs outline-none placeholder:text-fg-muted focus:border-accent"
      />
      <select
        name="ref_type"
        aria-label="Reference type"
        className="h-6 rounded border border-line bg-canvas px-1 text-xs outline-none"
        defaultValue="branch"
      >
        <option value="branch">Branch</option>
        <option value="tag">Tag</option>
        <option value="commit">Commit</option>
      </select>
      <button
        type="submit"
        disabled={pending}
        className="h-6 shrink-0 rounded bg-accent px-2 text-xs text-accent-fg disabled:opacity-60"
      >
        {pending ? "Starting…" : "Analyse"}
      </button>
      {state.error && (
        <span role="alert" className="truncate text-xs text-fg">
          {state.error}
        </span>
      )}
    </form>
  );
}

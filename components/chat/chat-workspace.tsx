"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";

import { Markdown } from "@/components/chat/markdown";
import { callTool } from "@/lib/ui/tool-client";

// The chat workspace: sessions, streaming markdown, tool activity (files
// inspected, symbols searched, graph edges explored), clickable citations,
// file/symbol/module attachments, suggested questions, stop and regenerate.
// Model reasoning is not shown — only what the tools actually did.

type Citation = { path: string; startLine: number; endLine: number; commitSha: string };
type SessionRow = { id: string; title: string; created_at: string };
type ChatRow = { id: string; role: string; content: string; citations: Citation[] | null; created_at: string };

type ToolActivity = { tool: string; ok: boolean; cached: boolean; detail?: string };

type StreamEvent =
  | { type: "answer"; text: string }
  | { type: "tool_result"; tool: string; ok: boolean; cached: boolean; detail?: string }
  | { type: "status"; step: number; tool?: string }
  | { type: "citations"; citations: Citation[]; dropped: { marker: string; reason: string }[]; labelled: boolean }
  | { type: "done" }
  | { type: "error"; message: string };

const SUGGESTIONS = [
  "What does this repository do at a high level?",
  "Which files change most often together?",
  "Where is the main entry point, and what does it call?",
  "What is untested here?",
];

const TOOL_LABEL: Record<string, string> = {
  search_code: "searched code",
  search_symbols: "searched symbols",
  list_symbols: "listed symbols",
  list_files: "listed files",
  get_directory_tree: "walked the file tree",
  read_file: "read a file",
  read_source_range: "read source lines",
  get_symbol_definition: "read a definition",
  find_references: "followed references",
  get_dependencies: "walked dependencies",
  get_dependents: "walked dependents",
  find_callers: "explored callers",
  find_callees: "explored callees",
  trace_possible_call_path: "traced a call path",
  get_blast_radius: "measured blast radius",
  get_module_graph: "mapped modules",
  get_repository_architecture: "summarized architecture",
  get_repository_metadata: "read repository metadata",
  get_git_history: "read git history",
  list_routes: "listed routes",
  find_tests: "looked at tests",
};

export function ChatWorkspace({ analysisId }: { analysisId: string }) {
  const router = useRouter();
  const params = useSearchParams();
  const attachment = params.get("attach") ?? "";

  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatRow[]>([]);
  const [draft, setDraft] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [streamText, setStreamText] = useState("");
  const [activity, setActivity] = useState<ToolActivity[]>([]);
  const [liveCitations, setLiveCitations] = useState<Citation[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [attachedFiles, setAttachedFiles] = useState<string[]>([]);
  const [attachedSymbols, setAttachedSymbols] = useState<string[]>([]);
  // The @-mention: set while the text before the caret ends with "@something",
  // listing files and symbols to attach inline from the message box itself.
  const [mention, setMention] = useState<{ query: string; start: number } | null>(null);
  const [mentionResults, setMentionResults] = useState<{ files: string[]; symbols: { name: string; qualifiedName: string }[] }>({ files: [], symbols: [] });
  const [mentionIndex, setMentionIndex] = useState(0);
  const mentionSeq = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    void (async () => {
      const response = await fetch(`/api/chat/sessions?analysisId=${analysisId}`);
      if (!response.ok) return;
      const body = (await response.json()) as { sessions: SessionRow[] };
      setSessions(body.sessions);
      if (body.sessions.length > 0) setSessionId(body.sessions[0].id);
    })();
  }, [analysisId]);

  useEffect(() => {
    if (!sessionId) return;
    void (async () => {
      const response = await fetch(`/api/chat/sessions/${sessionId}`);
      if (!response.ok) return;
      const body = (await response.json()) as { messages: ChatRow[] };
      setMessages(body.messages);
    })();
  }, [sessionId]);

  // An attachment handed over from the source explorer (or a citation).
  useEffect(() => {
    if (attachment === "") return;
    // Deferred a tick so the URL hand-off from the explorer applies without a
    // synchronous setState inside the effect.
    const timer = setTimeout(() => {
      if (attachment.startsWith("file:")) setAttachedFiles((previous) => [...new Set([...previous, attachment.slice(5)])]);
      else if (attachment.startsWith("symbol:")) setAttachedSymbols((previous) => [...new Set([...previous, attachment.slice(7)])]);
      else if (attachment.startsWith("module:")) setAttachedFiles((previous) => [...new Set([...previous, attachment.slice(7)])]);
      inputRef.current?.focus();
    }, 0);
    return () => clearTimeout(timer);
  }, [attachment]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [messages, streamText, activity]);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key === "Escape" && streaming) stop();
      if (event.key === "/" && document.activeElement?.tagName !== "TEXTAREA" && document.activeElement?.tagName !== "INPUT") {
        event.preventDefault();
        inputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [streaming]);

  const createSession = useCallback(async (): Promise<string | null> => {
    const response = await fetch("/api/chat/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ analysisId }),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { session: SessionRow };
    setSessions((previous) => [body.session, ...previous]);
    setSessionId(body.session.id);
    setMessages([]);
    setActivity([]);
    return body.session.id;
  }, [analysisId]);

  const newSession = useCallback(async () => {
    await createSession();
  }, [createSession]);

  function stop() {
    abortRef.current?.abort();
    abortRef.current = null;
    setStreaming(false);
  }

  function composeMessage(text: string): string {
    const context = [
      ...attachedFiles.map((file) => `Context file: ${file}`),
      ...attachedSymbols.map((symbol) => `Context symbol: ${symbol}`),
    ];
    return context.length > 0 ? `${context.join("\n")}\n\n${text}` : text;
  }

  async function send(text: string) {
    if (text.trim() === "" || streaming) return;
    // Suggested questions and the first message have no conversation yet:
    // start one, then send into it.
    let activeSession = sessionId;
    if (!activeSession) {
      activeSession = await createSession();
      if (!activeSession) {
        setError("could not start a conversation");
        return;
      }
    }
    const message = composeMessage(text);
    setDraft("");
    setStreaming(true);
    setStreamText("");
    setActivity([]);
    setLiveCitations([]);
    setError(null);
    setMessages((previous) => [...previous, { id: `local-${Date.now()}`, role: "user", content: text, citations: null, created_at: new Date().toISOString() }]);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: activeSession, message }),
        signal: controller.signal,
      });
      if (!response.ok || !response.body) {
        setError(`the chat request failed (${response.status})`);
        setStreaming(false);
        return;
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split("\n\n");
        buffer = frames.pop() ?? "";
        for (const frame of frames) {
          if (!frame.startsWith("data: ")) continue;
          const payload = frame.slice(6);
          if (payload === "[DONE]") continue;
          const event = JSON.parse(payload) as StreamEvent;
          if (event.type === "answer") setStreamText((previous) => previous + event.text);
          else if (event.type === "tool_result") setActivity((previous) => [...previous, { tool: event.tool, ok: event.ok, cached: event.cached, detail: event.detail }]);
          else if (event.type === "citations") setLiveCitations(event.citations);
          else if (event.type === "error") setError(event.message);
        }
      }
    } catch (fetchError) {
      if (!(fetchError instanceof DOMException && fetchError.name === "AbortError")) {
        setError(fetchError instanceof Error ? fetchError.message : "the chat request failed");
      }
    } finally {
      setStreaming(false);
      abortRef.current = null;
      // Refresh from the store: the server persisted the exchange.
      const refreshed = await fetch(`/api/chat/sessions/${activeSession}`);
      if (refreshed.ok) {
        const body = (await refreshed.json()) as { messages: ChatRow[] };
        setMessages(body.messages);
      }
      setStreamText("");
    }
  }

  async function regenerate() {
    if (!sessionId || streaming) return;
    const response = await fetch(`/api/chat/sessions/${sessionId}/regenerate`, { method: "POST" });
    if (!response.ok) return;
    const body = (await response.json()) as { message: string };
    await send(body.message);
  }

  // @-mention search: everything after the "@" to the caret narrows the pick
  // list. The sequence token drops stale answers that arrive after a newer key.
  async function searchMention(query: string) {
    mentionSeq.current = mentionSeq.current + 1;
    const currentSeq = mentionSeq.current;
    if (query.trim() === "") {
      setMentionResults({ files: [], symbols: [] });
      return;
    }
    const [files, symbols] = await Promise.all([
      callTool<{ items: { path: string }[] }>(analysisId, "list_files", { pathPrefix: query, limit: 6 }),
      callTool<{ items: { name: string; qualifiedName: string }[] }>(analysisId, "search_symbols", { query, limit: 5 }),
    ]);
    if (currentSeq !== mentionSeq.current) return;
    setMentionResults({
      files: files.ok ? files.data.items.map((item) => item.path) : [],
      symbols: symbols.ok ? symbols.data.items : [],
    });
    setMentionIndex(0);
  }

  function chooseMention(choice: { kind: "file"; value: string } | { kind: "symbol"; value: string }) {
    if (choice.kind === "file") setAttachedFiles((previous) => [...new Set([...previous, choice.value])]);
    else setAttachedSymbols((previous) => [...new Set([...previous, choice.value])]);
    // Drop the "@query" token the caret was typing.
    setDraft((previous) => previous.replace(/@[\w./-]*$/, "").replace(/\s+$/, (match, offset) => (offset === 0 ? "" : " ")));
    setMention(null);
    setMentionResults({ files: [], symbols: [] });
    inputRef.current?.focus();
  }

  function updateDraft(value: string, caret: number) {
    setDraft(value);
    const before = value.slice(0, caret);
    const match = /(?:^|\s)@([\w./-]*)$/.exec(before);
    if (match) {
      setMention({ query: match[1], start: caret - match[1].length - 1 });
      void searchMention(match[1]);
    } else {
      setMention(null);
    }
  }

  const openCitation = useCallback(
    (path: string, start: number, end: number) => {
      router.push(`/analyses/${analysisId}/source?path=${encodeURIComponent(path)}&start=${start}&end=${end}`);
    },
    [analysisId, router],
  );

  const inspectedFiles = useMemo(
    () => [...new Set(activity.map((entry) => entry.detail).filter((detail): detail is string => typeof detail === "string" && !detail.includes("→")))],
    [activity],
  );
  const exploredGraph = useMemo(() => activity.filter((entry) => ["get_dependencies", "get_dependents", "find_callers", "find_callees", "trace_possible_call_path", "get_blast_radius", "get_module_graph"].includes(entry.tool)), [activity]);

  return (
    <div className="flex h-full min-h-0 flex-1">
      {/* Conversation */}
      <section className="flex min-w-0 flex-1 flex-col" aria-label="Chat" aria-live="polite">
        <div className="flex items-center gap-1 border-b border-line px-2 py-1">
            <select
              value={sessionId ?? ""}
              onChange={(event) => setSessionId(event.target.value || null)}
              aria-label="Conversation"
              className="min-w-0 flex-1 truncate rounded border border-line bg-surface px-1 py-0.5 text-xs outline-none focus:border-accent"
            >
              {sessions.length === 0 && <option value="">New conversation</option>}
              {sessions.map((session) => (
                <option key={session.id} value={session.id}>
                  {session.title}
                </option>
              ))}
            </select>
            <button type="button" onClick={() => void newSession()} aria-label="New conversation" className="rounded border border-line px-1.5 py-0.5 text-xs hover:bg-raised">
              +
            </button>
          </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {messages.length === 0 && !streaming && (
            <div className="mx-auto max-w-xl pt-8">
              <p className="mb-2 text-sm font-semibold">Ask about this repository.</p>
              <ul className="space-y-1 text-xs">
                {SUGGESTIONS.map((suggestion) => (
                  <li key={suggestion}>
                    <button type="button" onClick={() => void send(suggestion)} className="w-full rounded border border-line px-2 py-1.5 text-left hover:bg-raised">
                      {suggestion}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {messages.map((message) => (
            <article key={message.id} className={`mb-3 ${message.role === "user" ? "rounded border border-line bg-surface p-2" : ""}`}>
              <p className="mb-0.5 text-[0.6875rem] uppercase tracking-wide text-fg-muted">{message.role === "user" ? "You" : "Assistant"}</p>
              {message.role === "user" ? (
                <p className="whitespace-pre-wrap text-[0.8125rem]">{message.content}</p>
              ) : (
                <>
                  <Markdown text={message.content} onCitation={openCitation} />
                  {message.citations !== null && message.citations.length > 0 && <CitationChips citations={message.citations} onOpen={openCitation} />}
                </>
              )}
            </article>
          ))}

          {(activity.length > 0 || streamText !== "") && (
            <article className="mb-3">
              {activity.length > 0 && (
                <div className="mb-2 rounded border border-line bg-surface p-2 text-xs" aria-label="Tool activity">
                  <p className="mb-1 font-semibold">What the agent looked at</p>
                  <ul className="space-y-0.5 text-fg-muted">
                    {activity.map((entry, index) => (
                      <li key={index} className="font-mono">
                        <span className={entry.ok ? "" : "text-red-600 dark:text-red-400"}>{entry.ok ? "✓" : "✗"}</span>{" "}
                        {entry.detail ?? TOOL_LABEL[entry.tool] ?? entry.tool}
                        {entry.cached && " (cached)"}
                      </li>
                    ))}
                  </ul>
                  {inspectedFiles.length > 0 && <p className="mt-1">Files inspected: {inspectedFiles.join(", ")}</p>}
                  {exploredGraph.length > 0 && <p className="mt-1">Graph relationships explored: {exploredGraph.length}</p>}
                </div>
              )}
              <Markdown text={streamText} onCitation={openCitation} />
              {streaming && streamText !== "" && <span className="chat-caret" aria-hidden="true" />}
              {streaming && streamText === "" && (
                <p className="text-xs text-fg-muted">
                  investigating
                  <span className="ml-0.5 inline-flex gap-[3px]" aria-hidden="true">
                    {[0, 1, 2].map((index) => (
                      <span key={index} className="h-1 w-1 animate-pulse rounded-full bg-fg-muted" style={{ animationDelay: `${index * 150}ms` }} />
                    ))}
                  </span>
                </p>
              )}
              {liveCitations.length > 0 && <CitationChips citations={liveCitations} onOpen={openCitation} />}
            </article>
          )}
          {error && <p className="text-xs text-red-600 dark:text-red-400">{error}</p>}
          <div ref={bottomRef} />
        </div>

        {/* Composer */}
        <div className="border-t border-line p-2">
          {(attachedFiles.length > 0 || attachedSymbols.length > 0) && (
            <div className="mb-1 flex flex-wrap gap-1 text-xs">
              {[...attachedFiles.map((file) => ({ kind: "file", label: file })), ...attachedSymbols.map((symbol) => ({ kind: "symbol", label: symbol }))].map((entry) => (
                <span key={`${entry.kind}:${entry.label}`} className="flex items-center gap-1 rounded border border-line px-1.5 py-0.5 font-mono">
                  {entry.label}
                  <button
                    type="button"
                    aria-label={`Remove ${entry.label}`}
                    onClick={() =>
                      entry.kind === "file"
                        ? setAttachedFiles((previous) => previous.filter((candidate) => candidate !== entry.label))
                        : setAttachedSymbols((previous) => previous.filter((candidate) => candidate !== entry.label))
                    }
                    className="text-fg-muted hover:text-fg"
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
          <div className="relative">
            {mention !== null && (mentionResults.files.length > 0 || mentionResults.symbols.length > 0) && (
              <ul className="absolute bottom-full left-0 z-20 mb-1 max-h-48 w-full overflow-y-auto rounded border border-line bg-raised p-1 text-xs shadow-lg" role="listbox" aria-label="Attach context">
                {mentionResults.files.map((file, index) => (
                  <li key={file}>
                    <button
                      type="button"
                      onClick={() => chooseMention({ kind: "file", value: file })}
                      className={`block w-full truncate px-1 py-0.5 text-left font-mono hover:bg-surface ${mentionIndex === index ? "bg-surface" : ""}`}
                    >
                      {file}
                    </button>
                  </li>
                ))}
                {mentionResults.symbols.map((symbol, offset) => {
                  const index = mentionResults.files.length + offset;
                  return (
                    <li key={symbol.qualifiedName}>
                      <button
                        type="button"
                        onClick={() => chooseMention({ kind: "symbol", value: symbol.qualifiedName })}
                        className={`block w-full truncate px-1 py-0.5 text-left font-mono hover:bg-surface ${mentionIndex === index ? "bg-surface" : ""}`}
                      >
                        {symbol.name} <span className="text-fg-muted">{symbol.qualifiedName}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            <div className="flex items-end gap-2">
            <textarea
              ref={inputRef}
              value={draft}
              onChange={(event) => updateDraft(event.target.value, event.target.selectionStart ?? event.target.value.length)}
              onKeyDown={(event) => {
                if (mention !== null && (mentionResults.files.length > 0 || mentionResults.symbols.length > 0)) {
                  const total = mentionResults.files.length + mentionResults.symbols.length;
                  if (event.key === "ArrowDown") {
                    event.preventDefault();
                    setMentionIndex((mentionIndex + 1) % total);
                    return;
                  }
                  if (event.key === "ArrowUp") {
                    event.preventDefault();
                    setMentionIndex((mentionIndex - 1 + total) % total);
                    return;
                  }
                  if (event.key === "Escape") {
                    event.preventDefault();
                    setMention(null);
                    return;
                  }
                  if (event.key === "Enter" || event.key === "Tab") {
                    event.preventDefault();
                    if (mentionIndex < mentionResults.files.length) chooseMention({ kind: "file", value: mentionResults.files[mentionIndex] });
                    else chooseMention({ kind: "symbol", value: mentionResults.symbols[mentionIndex - mentionResults.files.length].qualifiedName });
                    return;
                  }
                }
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  void send(draft);
                }
              }}
              rows={2}
              placeholder="Ask about this repository — type @ to attach a file as context"
              aria-label="Message"
              className="min-h-0 flex-1 resize-none rounded border border-line bg-surface px-2 py-1.5 text-[0.8125rem] outline-none focus:border-accent"
            />
            {streaming ? (
              <button type="button" onClick={stop} className="rounded border border-line px-3 py-2 text-xs hover:bg-raised">
                Stop (Esc)
              </button>
            ) : (
              <button type="button" onClick={() => void send(draft)} disabled={draft.trim() === ""} className="rounded border border-accent px-3 py-2 text-xs text-accent hover:bg-raised disabled:opacity-40">
                Send
              </button>
            )}
          </div>
          </div>
          {messages.length >= 2 && !streaming && (
            <button type="button" onClick={() => void regenerate()} className="mt-1 text-xs text-fg-muted hover:text-fg">
              Regenerate last response
            </button>
          )}
        </div>
      </section>
    </div>
  );
}

function CitationChips({ citations, onOpen }: { citations: Citation[]; onOpen: (path: string, start: number, end: number) => void }) {
  return (
    <div className="mt-1 flex flex-wrap gap-1">
      {citations.map((citation) => (
        <button
          key={`${citation.path}:${citation.startLine}`}
          type="button"
          onClick={() => onOpen(citation.path, citation.startLine, citation.endLine)}
          className="rounded border border-line px-1.5 py-0.5 font-mono text-[0.75rem] text-accent hover:bg-raised"
          title={`Open ${citation.path}:${citation.startLine}-${citation.endLine} at ${citation.commitSha.slice(0, 7)}`}
        >
          {citation.path.split("/").pop()}:{citation.startLine}-{citation.endLine}
        </button>
      ))}
    </div>
  );
}

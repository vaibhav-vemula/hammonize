"use client";

import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import { Fragment, useMemo, useRef, useState, type ReactNode } from "react";
import type { ChatUIMessage, Citation } from "@/lib/types";

// Matches a citation group in any form the model produces:
// [2]  ·  [1][3]  ·  [1, 2, 3]  ·  [1] [2]
const CITATION_GROUP = /(\[[\d\s,]+\](?:\s*\[[\d\s,]+\])*)/g;

function renderWithCitations(text: string): ReactNode[] {
  return text.split(CITATION_GROUP).map((part, i) => {
    if (!/^\[[\d\s,\]\[]+\]$/.test(part)) return <Fragment key={i}>{part}</Fragment>;
    // Dedupe and cap — the model sometimes stacks 4+ near-identical citations.
    const nums = [...new Set(part.match(/\d+/g) ?? [])].slice(0, 3);
    return (
      <span key={i} className="ml-0.5 inline-flex gap-0.5 align-baseline">
        {nums.map((n, j) => (
          <span
            key={j}
            className="rounded bg-surface-2 px-1 text-[11px] font-medium text-accent"
          >
            [{n}]
          </span>
        ))}
      </span>
    );
  });
}

function SourceList({ citations }: { citations: Citation[] }) {
  const [open, setOpen] = useState(false);
  if (citations.length === 0) return null;
  return (
    <div className="mt-2 border-t border-border pt-2">
      <button
        onClick={() => setOpen((v) => !v)}
        className="text-[11px] font-medium text-muted hover:text-foreground"
      >
        {open ? "▾" : "▸"} {citations.length} source{citations.length === 1 ? "" : "s"}
      </button>
      {open && (
        <ol className="mt-1.5 flex flex-col gap-1.5">
          {citations.map((c) => (
            <li key={c.n} className="text-[11px] text-muted">
              <span className="font-medium text-foreground">[{c.n}]</span> {c.filename}
              {c.page != null && ` · p.${c.page}`}
              {c.section && ` · ${c.section}`}
              <div className="mt-0.5 line-clamp-2 opacity-80">{c.snippet}…</div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

export function ChatPanel({
  readyCount,
  totalCount,
}: {
  readyCount: number;
  totalCount: number;
}) {
  const transport = useMemo(
    () => new DefaultChatTransport<ChatUIMessage>({ api: "/api/chat" }),
    [],
  );
  const { messages, sendMessage, status, stop, error } = useChat<ChatUIMessage>({
    transport,
  });
  const [input, setInput] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);

  const busy = status === "submitted" || status === "streaming";

  const submit = () => {
    const q = input.trim();
    if (!q || busy) return;
    sendMessage({ text: q });
    setInput("");
    requestAnimationFrame(() =>
      scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight }),
    );
  };

  return (
    <section className="flex min-h-0 flex-1 flex-col bg-background">
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-3xl flex-col gap-6 px-5 py-6">
          {messages.length === 0 && (
            <div className="mt-16 text-center">
              <p className="text-sm font-medium">Ask a question about your documents</p>
              <p className="mt-1 text-xs text-muted">
                {totalCount === 0
                  ? "Upload documents on the left to begin."
                  : `${readyCount} of ${totalCount} document${totalCount === 1 ? "" : "s"} ready to search.`}
              </p>
            </div>
          )}

          {messages.map((message) => {
            const text = message.parts
              .filter((p): p is { type: "text"; text: string } => p.type === "text")
              .map((p) => p.text)
              .join("");
            const sourcePart = message.parts.find(
              (p) => p.type === "data-sources",
            ) as
              | { type: "data-sources"; data: { citations: Citation[]; lowConfidence: boolean } }
              | undefined;

            const isUser = message.role === "user";
            return (
              <div key={message.id} className={isUser ? "flex justify-end" : ""}>
                <div
                  className={
                    isUser
                      ? "max-w-[85%] rounded-2xl bg-accent px-4 py-2 text-sm text-accent-fg"
                      : "w-full text-sm leading-relaxed"
                  }
                >
                  {!isUser && sourcePart?.data.lowConfidence && (
                    <p className="mb-1 text-[11px] text-warn">Low-confidence retrieval</p>
                  )}
                  <div className="whitespace-pre-wrap">
                    {isUser ? text : renderWithCitations(text)}
                    {!isUser && busy && !text && (
                      <span className="text-muted">Searching documents…</span>
                    )}
                  </div>
                  {!isUser && sourcePart && (
                    <SourceList citations={sourcePart.data.citations} />
                  )}
                </div>
              </div>
            );
          })}

          {error && (
            <p className="text-xs text-err">
              {error.message || "Something went wrong. Try again."}
            </p>
          )}
        </div>
      </div>

      <div className="border-t border-border bg-surface px-5 py-3">
        <div className="mx-auto flex max-w-3xl items-end gap-2">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                submit();
              }
            }}
            rows={1}
            placeholder="Ask something…"
            className="max-h-40 min-h-[40px] flex-1 resize-y rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-accent"
          />
          {busy ? (
            <button
              onClick={stop}
              className="rounded-lg border border-border px-3 py-2 text-sm hover:bg-surface-2"
            >
              Stop
            </button>
          ) : (
            <button
              onClick={submit}
              disabled={!input.trim()}
              className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-accent-fg disabled:opacity-40"
            >
              Ask
            </button>
          )}
        </div>
      </div>
    </section>
  );
}

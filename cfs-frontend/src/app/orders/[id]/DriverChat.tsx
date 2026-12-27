"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { MessageCircle, Send } from "lucide-react";

type Message = { id: string; from: "driver" | "member"; name: string; text: string; at: number };
type Chat = { messages: Message[]; open: boolean };

/** The server's codes for "there's nothing more to come here" (cfs-backend/app/api/live.py). */
const ENDED = [4404, 4410];
/** Messages are only ever added, so of two answers that crossed on the way, the longer one is newer. */
const newer = (was: Chat | null, now: Chat) => (was && was.messages.length > now.messages.length ? { ...now, messages: was.messages } : now);
const time = (at: number) => new Date(at * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/**
 * Messages with the driver, from when one has the order until it's delivered. They arrive over a WebSocket.
 * Being connected also tells Val the member is looking, so new messages aren't texted to them as well; that's
 * why it's only connected while the page is on screen.
 */
export function DriverChat({ id, k, driver, live }: { id: string; k: string; driver: string; live: boolean }) {
  const [chat, setChat] = useState<Chat | null>(null);
  const [shown, setShown] = useState(() => window.location.hash === "#messages");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const section = useRef<HTMLElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const attempt = useRef({ text: "", key: "" }); // the same text sent again after a lost connection is one message
  const url = `/api/orders/${encodeURIComponent(id)}/messages?k=${encodeURIComponent(k)}`;

  const load = useCallback(async () => {
    const r = await fetch(url, { cache: "no-store" }).catch(() => null);
    if (!r?.ok) return;
    const d = (await r.json()) as Chat;
    setChat((c) => newer(c, d));
  }, [url]);

  // connected while it's on screen; if the connection drops, again after 1 second, 2, 4, up to 30
  useEffect(() => {
    if (!live) return void load(); // finished: only something to read
    let socket: WebSocket | null = null;
    let timer = 0, tries = 0, ended = false;
    const connect = () => {
      window.clearTimeout(timer);
      if (socket || ended || document.visibilityState !== "visible") return;
      const s = new WebSocket(`${window.location.protocol === "https:" ? "wss" : "ws"}://${window.location.host}/api/live/orders/${encodeURIComponent(id)}?k=${encodeURIComponent(k)}`);
      socket = s;
      s.onmessage = (e) => {
        tries = 0;
        const d = JSON.parse(e.data as string) as Chat;
        setChat((c) => newer(c, d));
      };
      s.onclose = (e) => {
        if (socket !== s) return; // closed here, on purpose
        socket = null;
        if (ENDED.includes(e.code)) return void (ended = true);
        if (e.code === 1000 && !tries) return connect(); // the server's time limit, not a fault
        void load(); // where WebSockets are blocked, this still brings messages in
        timer = window.setTimeout(connect, Math.min(1000 * 2 ** tries++, 30_000));
      };
    };
    const leave = () => {
      window.clearTimeout(timer);
      const s = socket;
      socket = null;
      s?.close();
    };
    const look = () => (document.visibilityState === "visible" ? connect() : leave());
    connect();
    document.addEventListener("visibilitychange", look);
    window.addEventListener("online", connect);
    return () => {
      document.removeEventListener("visibilitychange", look);
      window.removeEventListener("online", connect);
      leave();
    };
  }, [id, k, live, load]);

  const count = chat?.messages.length ?? 0;
  const open = shown || count > 0;

  // the texted link lands here, once there's something to land on
  const ready = !!chat;
  useEffect(() => {
    if (ready && window.location.hash === "#messages") section.current?.scrollIntoView({ block: "center" });
  }, [ready]);
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [count, open]);

  const send = async () => {
    const said = text.trim();
    if (!said || busy) return;
    if (attempt.current.text !== said) attempt.current = { text: said, key: `${Date.now()}-${Math.random().toString(36).slice(2)}` };
    setBusy(true);
    setError("");
    const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: said, key: attempt.current.key }) }).catch(() => null);
    const d = (await r?.json().catch(() => null)) as (Chat & { message?: string }) | null;
    if (r?.ok && d?.messages) {
      setChat((c) => newer(c, d));
      setText("");
      attempt.current = { text: "", key: "" };
    } else setError(d?.message ?? "That didn’t send. Check your connection and try again.");
    setBusy(false);
  };

  const canWrite = live && chat?.open;
  if (!chat || (!canWrite && !count)) return null;
  if (!open) {
    return (
      <button type="button" className="btn btn-outline mt-8" onClick={() => setShown(true)}>
        <MessageCircle size={17} aria-hidden /> Message {driver}
      </button>
    );
  }

  return (
    <section ref={section} id="messages" aria-labelledby="chat-title" className="mt-10 max-w-[640px] rounded-[var(--radius-panel)] border border-[var(--color-hairline)] bg-[var(--color-raised)] p-5 sm:p-6">
      <h2 id="chat-title" className="text-[15px] font-medium">Messages with {driver}</h2>
      {count > 0 ? (
        <ol ref={list} tabIndex={0} aria-live="polite" aria-label={`Messages with ${driver}`} className="mt-4 flex max-h-[320px] flex-col gap-3 overflow-y-auto">
          {chat.messages.map((m) => {
            const mine = m.from === "member";
            return (
              <li key={m.id} className={`max-w-[85%] ${mine ? "self-end text-right" : "self-start"}`}>
                <p className={`inline-block px-3.5 py-2.5 text-left text-[15px] leading-snug break-words whitespace-pre-wrap ${mine ? "bg-[var(--color-brass)]/15" : "bg-[var(--color-canvas)]"}`}>
                  <span className="sr-only">{mine ? "You" : m.name}: </span>
                  {m.text}
                </p>
                <p className="tnum mt-1 text-[12px] text-[var(--color-muted)]">{mine ? "" : `${m.name} · `}{time(m.at)}</p>
              </li>
            );
          })}
        </ol>
      ) : (
        <p className="mt-2 text-[14px] text-[var(--color-muted)]">Share a gate code, or where to meet you.</p>
      )}
      {canWrite ? (
        <form
          className="mt-4 flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <label htmlFor="chat-text" className="sr-only">Message {driver}</label>
          <input id="chat-text" className="field min-w-0 flex-1 text-[16px]" maxLength={500} autoComplete="off" enterKeyHint="send" placeholder={`Message ${driver}`} value={text} onChange={(e) => setText(e.target.value)} />
          <button className="btn btn-primary shrink-0" disabled={busy || !text.trim()}>
            <Send size={16} aria-hidden /> {busy ? "Sending…" : "Send"}
          </button>
        </form>
      ) : (
        !live && <p className="mt-4 text-[13px] text-[var(--color-muted)]">This order is finished, so messages are closed.</p>
      )}
      {error && <p role="alert" className="mt-3 text-[14px] text-[var(--color-clay)]">{error}</p>}
    </section>
  );
}

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUp } from "lucide-react";
import { Failed, call, clock, firstName, haptics, type Chat, type Order } from "./driver";
import { Caps, Line, Sheet } from "./pieces";

const QUICK = ["I’m on my way.", "I’m outside.", "I can’t find the address.", "Please have your ID ready."];
/** The server's codes for "there's nothing more to come here" (cfs-backend/app/api/live.py). */
const ENDED = [4404, 4410];

/** The conversation with the member. They read it on their order page, or as a text from Val. */
export function ChatSheet({ order, driver, onClose }: { order: Order; driver: string; onClose: () => void }) {
  const [chat, setChat] = useState<Chat | null>(null);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const tried = useRef({ text: "", key: "" }); // the same text sent again after a lost connection is one message
  const list = useRef<HTMLDivElement>(null);
  const who = firstName(order.customer), typed = text.trim();
  const path = `${encodeURIComponent(driver)}/orders/${encodeURIComponent(order.id)}`;

  /** Messages are only ever added, so of two answers that crossed on the way, the longer one is newer. */
  const show = useCallback((d: Chat) => setChat((was) => (was && was.messages.length > d.messages.length ? { ...d, messages: was.messages } : d)), []);

  // Connected while this is on screen, and not behind Maps: being connected marks messages as seen. If the connection
  // drops it reads once the ordinary way, then connects again after 1 second, 2, 4, up to 30.
  useEffect(() => {
    let socket: WebSocket | null = null;
    let timer = 0, tries = 0, over = false;
    const connect = () => {
      window.clearTimeout(timer);
      if (socket || over || document.visibilityState !== "visible") return;
      const s = new WebSocket(`${window.location.protocol === "https:" ? "wss" : "ws"}://${window.location.host}/api/live/driver/${path}`);
      socket = s;
      s.onmessage = (e) => {
        tries = 0;
        show(JSON.parse(e.data as string) as Chat);
      };
      s.onclose = (e) => {
        if (socket !== s) return; // closed here, on purpose
        socket = null;
        if (ENDED.includes(e.code)) return void (over = true);
        if (e.code === 1000 && !tries) return connect(); // the server's time limit, not a fault
        call<Chat>(`${path}/messages`).then((d) => !over && show(d), () => null);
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
      over = true;
      document.removeEventListener("visibilitychange", look);
      window.removeEventListener("online", connect);
      leave();
    };
  }, [path, show]);

  const count = chat?.messages.length ?? 0;
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight }); // in braces: newer browsers return a promise, which React would take for a cleanup
  }, [count]);

  const send = async (said: string) => {
    if (!said || sending) return;
    if (tried.current.text !== said) tried.current = { text: said, key: `${Date.now()}-${Math.random().toString(36).slice(2)}` };
    setSending(true);
    try {
      show(await call<Chat>(`${path}/messages`, { text: said, key: tried.current.key }));
      if (said === typed) setText("");
      tried.current = { text: "", key: "" };
      setError("");
      haptics.tap();
    } catch (e) {
      setError(e instanceof Failed ? e.message : "That didn’t send. Try again.");
      haptics.error();
    }
    setSending(false);
  };

  return (
    <Sheet label={`Messages with ${who}`} height="calc(100% - max(10px, env(safe-area-inset-top)))" onClose={onClose}>
      <div className="flex items-center justify-between px-5 pt-2 pb-2">
        <div>
          <p className="text-[18px] font-medium">{who}</p>
          <div className="mt-0.5"><Caps>Order {order.id}</Caps></div>
        </div>
        <button type="button" className="min-h-11 min-w-11 text-[16px] font-medium text-[var(--color-copper)]" onClick={onClose}>Done</button>
      </div>
      <Line />
      <div ref={list} role="log" aria-label={`Messages with ${who}`} tabIndex={0} className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain p-5">
        <div className="mt-auto" />
        {chat && !count && <p className="mb-auto pt-6 text-center text-[14px] text-[var(--color-muted)]">Val texts {who} your message with a link to answer. You won’t see each other’s phone numbers.</p>}
        <div className="flex flex-col gap-3">
          {chat?.messages.map((m) => {
            const mine = m.from === "driver";
            return (
              <div key={m.id} className={`max-w-[290px] ${mine ? "self-end text-right" : "self-start"}`}>
                <p className={`inline-block px-3.5 py-2.5 text-left text-[16px] break-words whitespace-pre-wrap select-text ${mine ? "bg-[var(--color-ink)] text-[var(--color-canvas)]" : "bg-[var(--color-plate)]"}`}>
                  <span className="sr-only">{mine ? "You" : m.name}: </span>{m.text}
                </p>
                <p className="mt-1 text-[11px] text-[var(--color-muted)]">{clock(m.at)}</p>
              </div>
            );
          })}
        </div>
      </div>
      <Line />
      {chat?.open === false ? (
        <p className="p-5 text-center text-[14px] text-[var(--color-muted)]">This order is finished, so messages are closed.</p>
      ) : (
        <div className="pt-3 pb-[max(12px,env(safe-area-inset-bottom))]">
          {error && <p role="alert" className="mb-3 px-5 text-[13px] text-[var(--color-clay)]">{error}</p>}
          <div className="flex gap-2 overflow-x-auto px-5 [scrollbar-width:none]">
            {QUICK.map((q) => (
              <button key={q} type="button" disabled={sending} onClick={() => void send(q)} className="min-h-11 shrink-0 border border-[var(--color-hairline-strong)] px-3.5 text-[14px] whitespace-nowrap disabled:opacity-50">{q}</button>
            ))}
          </div>
          <form className="mt-3 flex items-end gap-2.5 px-5" onSubmit={(e) => (e.preventDefault(), void send(typed))}>
            <textarea rows={1} value={text} maxLength={500} aria-label={`Message ${who}`} placeholder={`Message ${who}`} onChange={(e) => setText(e.target.value)}
              className="[field-sizing:content] max-h-[100px] min-h-11 flex-1 resize-none bg-[var(--color-plate)] px-3.5 py-3 text-[16px] leading-[1.25] outline-none placeholder:text-[var(--color-muted)]" />
            <button aria-label="Send" disabled={!typed || sending} className="grid size-11 shrink-0 place-items-center rounded-full bg-[var(--color-ink)] text-[var(--color-canvas)] disabled:bg-[var(--color-faint)]">
              <ArrowUp size={20} strokeWidth={2.5} />
            </button>
          </form>
        </div>
      )}
    </Sheet>
  );
}

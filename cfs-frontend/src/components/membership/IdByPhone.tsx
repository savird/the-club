"use client";

import { useEffect, useRef, useState } from "react";
import { Smartphone } from "lucide-react";
import { QrCode } from "@/components/QrCode";
import { accountStep } from "@/lib/account";

type State = "waiting" | "open" | "reading" | "retry" | "done" | "ended";

const SAYS: Partial<Record<State, string>> = {
  open: "Your phone is connected. Take the photos there.",
  reading: "Checking your ID…",
  retry: "That didn’t pass yet. Your phone says what to fix.",
};

/** Computers only: a phone or tablet takes the photos itself. */
const onComputer = () => window.matchMedia("(hover: hover) and (pointer: fine)").matches;

/**
 * On a computer, a code that opens the phone's camera for the ID photos (/id). This page asks how it's going and
 * carries on once the ID has passed. The code is only for this name and birth date: a change makes a new one.
 */
export function IdByPhone({ ticket, name, dob, onPassed, onGone }: { ticket: string; name: string; dob: string; onPassed: () => void; onGone: (message: string) => void }) {
  const [computer] = useState(onComputer);
  const [link, setLink] = useState("");
  const [state, setState] = useState<State>("waiting");
  const [failed, setFailed] = useState("");
  const [round, setRound] = useState(0);
  const then = useRef({ onPassed, onGone });
  useEffect(() => { then.current = { onPassed, onGone }; });

  useEffect(() => {
    setLink(""); setState("waiting"); setFailed("");
    if (!computer || !dob) return;
    let over = false;
    let timer: ReturnType<typeof setTimeout>;
    const again = (what: () => Promise<void>, ms: number) => { if (!over) timer = setTimeout(() => void what(), ms); };
    const ask = (mine: string) => async () => {
      const r = await accountStep<{ state: State }>("id/phone/state", { ticket, link: mine });
      if (over) return;
      if (r.state === "done") return then.current.onPassed();
      if (/timed out/.test(r.message)) return then.current.onGone(r.message);
      if (r.state) setState(r.state); // no answer this time: keep what's shown and ask again
      if (r.state !== "ended") again(ask(mine), 1500);
    };
    // a moment's wait, so details that are still changing don't each make a code
    again(async () => {
      const r = await accountStep<{ link: string }>("id/phone", { ticket, name, dob });
      if (over) return;
      if (r.ok && r.link) {
        setLink(r.link);
        again(ask(r.link), 1500);
      } else if (/timed out/.test(r.message)) then.current.onGone(r.message);
      else setFailed(r.message);
    }, 200);
    return () => { over = true; clearTimeout(timer); };
  }, [computer, ticket, name, dob, round]);

  if (!computer) return null;
  const stopped = failed || (state === "ended" ? "This code has stopped working." : "");
  return (
    <div className="flex flex-wrap items-center justify-between gap-6 rounded-[var(--radius-card)] border border-[var(--color-hairline-strong)] p-5">
      <div className="min-w-0 flex-1 basis-[240px]">
        <p className="flex items-center gap-2 text-[15px] font-medium">
          <Smartphone size={17} strokeWidth={1.6} aria-hidden /> Take the photos with your phone
        </p>
        <p className="mt-1 text-[14px] text-[var(--color-muted)]">
          Point your phone’s camera at the code and open the link. Once your ID is verified, this page carries on by itself.
        </p>
        <p role="status" className="mt-3 text-[14px] font-medium">{dob ? stopped || SAYS[state] : "Enter your date of birth first, and the code appears here."}</p>
        {stopped && <button type="button" className="btn btn-sm btn-outline mt-3" onClick={() => setRound(round + 1)}>Show a new code</button>}
      </div>
      {link && !stopped && (
        <div className="mx-auto w-[192px] sm:mx-0" role="img" aria-label="Code to open on your phone" data-val="id-code">
          <QrCode value={`${window.location.origin}/id#${link}`}>
            <rect width="60" height="60" rx="13.5" fill="#111" />
            <path d="M23.5 17.5 21 21.5h-5a4 4 0 0 0-4 4V41a4 4 0 0 0 4 4h28a4 4 0 0 0 4-4V25.5a4 4 0 0 0-4-4h-5l-2.5-4a3 3 0 0 0-2.5-1.5h-8a3 3 0 0 0-2.5 1.5z" fill="#fff" />
            <circle cx="30" cy="32.5" r="7.5" fill="#111" />
            <circle cx="30" cy="32.5" r="4.2" fill="#fff" />
          </QrCode>
        </div>
      )}
    </div>
  );
}

"use client";

import { useEffect, useState } from "react";
import { Check, ScanLine } from "lucide-react";
import { Monogram } from "@/components/brand";
import { CaptureFrame, FailCard, idPhotos } from "@/app/join/Verify";
import { accountStep } from "@/lib/account";

const ENDED = "This code has stopped working. Scan the one on your computer again.";

/** The phone's half of the ID step: a photo of each side, then the check. The code after the # says which sign-up it's for. */
export function IdOnPhone() {
  const [link, setLink] = useState("");
  const [first, setFirst] = useState("");
  const [page, setPage] = useState<"loading" | "photos" | "done" | "ended" | "offline">("loading");
  const [front, setFront] = useState<string | null>(null);
  const [back, setBack] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);

  const open = async () => {
    const code = window.location.hash.slice(1); // after the #, so it never reaches a server's logs
    setLink(code);
    setPage("loading");
    const r = await accountStep<{ first: string; done: boolean }>("id/phone/open", { link: code });
    if (r.ok) setFirst(r.first ?? "");
    setPage(r.ok ? (r.done ? "done" : "photos") : r.message === ENDED || !code ? "ended" : "offline");
  };
  useEffect(() => {
    void open();
    const scanned = () => void open(); // a newer code, opened in the same tab
    window.addEventListener("hashchange", scanned);
    return () => window.removeEventListener("hashchange", scanned);
  }, []);

  const check = async () => {
    setBusy(true);
    setProblems([]);
    try {
      const r = await accountStep<{ passed: boolean; problems: string[] }>("id/phone/photos", { link, ...(await idPhotos(front, back)) });
      if (r.ok && r.passed) setPage("done");
      else if (r.message === ENDED) setPage("ended");
      else setProblems(r.problems?.length ? r.problems : [r.message]);
    } catch {
      setProblems(["That photo couldn’t be opened. Take it again."]);
    }
    setBusy(false);
  };
  const h1 = "display text-[40px] leading-[1.05]";
  const muted = "mt-3 text-[var(--color-muted)]";

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-[520px] flex-col px-5 pb-10">
      <header className="flex h-[76px] items-center gap-2.5">
        <Monogram size={32} color="currentColor" />
        <span className="font-[family-name:var(--font-display)] text-[25px] leading-none font-medium">Val</span>
      </header>
      <main className="flex-1 pt-4">
        {page === "loading" && <p className="text-[var(--color-muted)]" role="status">One moment…</p>}

        {page === "photos" && (
          <>
            <h1 className={h1}>Your ID photos</h1>
            <p className={muted}>{first ? `For ${first}’s sign-up. ` : ""}We check them right away and don’t keep them.</p>
            <div className="mt-8 space-y-6">
              <CaptureFrame id="id-front" label="Front of your ID" camera image={front} onImage={(u) => { setFront(u); setProblems([]); }} scanning={busy} />
              <CaptureFrame id="id-back" label="Back of your ID (not needed for a passport)" camera image={back} onImage={(u) => { setBack(u); setProblems([]); }} scanning={busy} />
            </div>
            {problems.length > 0 ? (
              <FailCard title="We couldn’t verify this ID" problems={problems} onRetry={() => setProblems([])} />
            ) : (
              <button className="btn btn-lg btn-primary mt-8 w-full" disabled={!front || busy} onClick={() => void check()}>
                <ScanLine size={17} aria-hidden /> {busy ? "Checking…" : "Verify my ID"}
              </button>
            )}
          </>
        )}

        {page === "done" && (
          <div role="status">
            <span className="grid size-12 place-items-center rounded-full bg-[var(--color-sage)] text-white"><Check size={24} strokeWidth={3} aria-hidden /></span>
            <h1 className={`${h1} mt-6`}>ID verified</h1>
            <p className={muted}>Go back to your computer to finish signing up. You can close this page.</p>
          </div>
        )}

        {page === "ended" && (
          <div role="alert">
            <h1 className={h1}>This code has stopped working</h1>
            <p className={muted}>If you’re still signing up, scan the code on your computer again, or press “Show a new code” there.</p>
          </div>
        )}

        {page === "offline" && (
          <div role="alert">
            <h1 className={h1}>That didn’t load</h1>
            <p className={muted}>Check your phone’s connection.</p>
            <button className="btn btn-outline mt-6" onClick={() => void open()}>Try again</button>
          </div>
        )}
      </main>
    </div>
  );
}

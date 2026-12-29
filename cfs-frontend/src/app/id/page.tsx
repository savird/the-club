import type { Metadata } from "next";
import { IdOnPhone } from "./IdOnPhone";

export const metadata: Metadata = { title: "Your ID photos · Val", referrer: "no-referrer" };

/** Opened by the code on a computer's sign-up page. It's open to phones without the site password (middleware.ts), so it comes without the shop's data. */
export default function Page() {
  return <IdOnPhone />;
}

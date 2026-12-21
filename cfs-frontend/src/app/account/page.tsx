import type { Metadata } from "next";
import { AccountView } from "./AccountView";

export const metadata: Metadata = { title: "Account · Val" };

export default function Account() {
  return <AccountView />;
}

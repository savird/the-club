import { CarFront, Clock, FileText, FlaskConical, KeyRound, Landmark, LayoutGrid, PackageCheck, Percent, Phone, Route, ShieldCheck, Truck, Users, type LucideIcon } from "lucide-react";
import { ACTIVE, needsFollowUp, type Overview } from "./data";

/**
 * The dashboard's views. To add one: put its page in app/admin/<name>/page.tsx (read live data with
 * useAdmin()) and add a line here. `action` is from ACTIONS in cfs-backend/app/store/admins.py: people
 * whose role doesn't allow it don't see the view. The backend route behind it must check it too.
 */
export type View = { href: string; label: string; Icon: LucideIcon; action: string; badge?: (d: Overview) => number; alert?: boolean };

export const VIEWS: View[] = [
  { href: "/admin", label: "On shift", Icon: LayoutGrid, action: "orders.view" },
  { href: "/admin/clients", label: "Clients", Icon: Users, action: "carts.view" },
  { href: "/admin/calls", label: "Calls", Icon: Phone, action: "calls.view", badge: (d) => d.calls.filter(needsFollowUp).length, alert: true },
  { href: "/admin/deliveries", label: "Deliveries", Icon: Truck, action: "orders.view", badge: (d) => d.orders.filter((o) => ACTIVE.has(o.status)).length },
  { href: "/admin/routes", label: "Routes", Icon: Route, action: "orders.assign_driver" },
  { href: "/admin/drivers", label: "Drivers", Icon: CarFront, action: "drivers.view" },
  { href: "/admin/stock", label: "Stock", Icon: PackageCheck, action: "carts.view" },
  { href: "/admin/trips", label: "Trip reports", Icon: FileText, action: "trips.view" },
  { href: "/admin/payments", label: "Payments", Icon: Landmark, action: "payments.view" },
  { href: "/admin/pilot", label: "Pilot", Icon: FlaskConical, action: "pilot.settings" },
  { href: "/admin/hours", label: "Order hours", Icon: Clock, action: "pilot.settings" },
  { href: "/admin/discounts", label: "Discounts", Icon: Percent, action: "discounts.settings" },
  { href: "/admin/team", label: "Team", Icon: ShieldCheck, action: "admins.manage" },
  { href: "/admin/pin", label: "Text PIN", Icon: KeyRound, action: "orders.view" },
];

export const isOn = (href: string, path: string) => (href === "/admin" ? path === "/admin" : path === href || path.startsWith(`${href}/`));

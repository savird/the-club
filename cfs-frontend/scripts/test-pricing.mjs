// The approved pricing rule (PRICING.md): its worked examples, and the site and server agreeing to the cent.
//   node scripts/test-pricing.mjs    (needs cfs-backend/.venv; no servers)
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import ts from "typescript";
const data = (f) => JSON.parse(readFileSync(new URL(`../../cfs-backend/data/${f}.json`, import.meta.url)));
// what the examples in PRICING.md are worked with
const settings = data("settings"), catalog = data("catalog"), bundles = data("bundles");
const byId = (id) => examplePrices[id] ?? catalog.find((p) => p.id === id);
// PRICING.md's examples are worked at these prices; the live menu's own prices move.
let examplePrices = { "edb-003": { retail_price: 30, member_price: 21 }, "flw-001": { retail_price: 38, member_price: 26.6 } };
const unitPrice = (p, q) => { const b = bundles.find((x) => x.brand === p.brand && x.category === p.category && x.format === p.format); return b && q >= b.min_qty ? b.price_each : p.member_price; };
const js = ts.transpileModule(readFileSync(new URL("../src/lib/pricing.ts", import.meta.url), "utf8").replace(/^import .*$/m, ""), { compilerOptions: { module: "ESNext", target: "ES2022" } }).outputText.replaceAll("export function", "function");
const { orderTotals } = new Function("BOX", "SERVICE_FEE_PCT", "SUBSCRIBE", "TAX_RATE", "byId", "unitPrice", `${js}; return { orderTotals };`)(settings.box, settings.service_fee_pct, settings.subscribe, settings.tax_rate, byId, unitPrice);

const G = { id: "edb-003", qty: 1 }, F = { id: "flw-001", qty: 2 };
const examples = [
  [[G], false, false, [21, 1.05, 3.78, 5.27, 31.1]],
  [[G], true, false, [19.95, 1, 3.59, 5.01, 29.55]],
  [[G, F], false, false, [66.78, 3.34, 12.02, 16.76, 98.9]],
  [[G, F], true, false, [63.44, 3.17, 11.42, 15.92, 93.95]],
  [[G, F], false, true, [66.78, 0, 0, 0, 0]],
];
let bad = 0;
for (const [lines, subscribed, free, want] of examples) {
  const t = orderTotals(lines, { subscribed, off: free ? 100 : 0, tip: { pct: 18 } });
  const got = [t.items, t.fee, t.tip, t.tax, t.total];
  if (JSON.stringify(got) !== JSON.stringify(want)) { bad++; console.log("FAIL  example", want, "got", got); }
}
examplePrices = {}; // from here on, the real menu
const rnd = (n) => Math.floor(Math.random() * n);
const carts = Array.from({ length: 5000 }, () => {
  const lines = [...new Set(Array.from({ length: 1 + rnd(6) }, () => catalog[rnd(catalog.length)].id))].map((id) => ({ id, qty: 1 + rnd(8) }));
  const o = { subscribed: rnd(2) === 1, off: [0, 0, 100, 10, 35][rnd(5)], tip: rnd(2) ? { pct: [15, 18, 20][rnd(3)] } : { amount: rnd(5000) / 100 } };
  return { lines, o, t: orderTotals(lines, o) };
});
const py = `
import json,sys
from app.agent.shop import PROMOS, order_totals
PROMOS.update({"OFF%d" % n: {"pct": n, "active": True} for n in (10, 35, 100)})
print(json.dumps([order_totals(c["lines"], subscribed=c["o"]["subscribed"], tip=c["t"]["tip"], code="OFF%d" % c["o"]["off"] if c["o"]["off"] else None) for c in json.load(sys.stdin)]))`;
const server = JSON.parse(execFileSync(process.env.PYTHON ?? ".venv/bin/python", ["-c", py], { cwd: new URL("../../cfs-backend/", import.meta.url), input: JSON.stringify(carts), maxBuffer: 1e8 }));
carts.forEach(({ t }, i) => {
  const s = server[i];
  const c = (n) => Math.round(n * 100);
  if (c(t.items) !== c(s.items) || c(t.total) !== c(s.total) || c(t.tax) !== c(s.tax) || c(t.fee) !== c(s.service_fee) || c(t.box) !== c(s.box) || c(t.subscribe) !== c(s.subscribe)) bad++;
  if (c(t.items) - c(t.promo) + c(t.fee) + c(t.tip) + c(t.tax) !== c(t.total)) bad++;
});
console.log(bad ? `FAIL  ${bad} differences` : `ok    ${examples.length} worked examples; site and server agree on ${carts.length} carts, and every line adds up`);
process.exitCode = bad ? 1 : 0;

// The first page, "Shop everything", product cards and checkout labels, on phone, tablet and desktop, light and dark.
// Same throwaway setup as test-bag-remove.mjs. SHOTS=<folder> saves screenshots. ONLY=home|shop|drawer|checkout|outage runs one part.
// The drawer is also checked in WebKit (npx playwright install webkit). ENGINE=chrome|webkit picks one.
// ONLY=refused needs a backend with no stock source, and a site just started on it:
//   .venv/bin/python -m tests.browser_server 8232 http://localhost:3232 8932 off
// UNKNOWN=<id> and MISSING=<id> name products whose stock the backend reports as unknown, or not at all.
import { chromium, webkit } from "playwright";
import { adminHeader } from "./admin-sign-in.mjs";
import { customer, signInAs } from "./customer-sign-in.mjs";
const U = process.env.SITE ?? "http://localhost:3203";
const A = process.env.AGENT ?? "http://127.0.0.1:8203";
const { SHOTS, ONLY, UNKNOWN, MISSING, ENGINE } = process.env;
const inStock = (p) => p.stock?.status === "in_stock";
const ok = (c, m) => { if (!c) process.exitCode = 1; console.log(c ? "ok   " : "FAIL ", m); };
const sms = await fetch(`${A}/sms/status`).then((r) => r.json()).catch(() => ({}));
if (sms.active && !sms.dry_run) { console.log("This backend can send real texts. Use a throwaway one."); process.exit(1); }
const { catalog, settings } = await fetch(`${A}/data`).then((r) => r.json());
const selling = catalog.filter((p) => !p.retired);
const OLD = /val['’]s club|the club|\bnora\b|copper ?state|shop the house|member discount|box of \d/i;
const SIZES = [[375, 667], [375, 812], [768, 1024], [1440, 900]];
const b = await chromium.launch({ channel: "chrome" });

async function open(path, [width, height], { dark = false, reducedMotion = "no-preference", who, browser = b } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, reducedMotion, hasTouch: width < 1000, isMobile: width < 1000 });
  if (who) await signInAs(ctx, U, who);
  await ctx.addInitScript(() => localStorage.setItem("club-age-ok", "1"));
  const p = await ctx.newPage();
  p.setDefaultTimeout(30000);
  p.on("pageerror", (e) => ok(false, `page error on ${path}: ${e.message}`));
  await p.goto(U + path, { waitUntil: "domcontentloaded" });
  await p.waitForFunction(() => document.querySelector("[data-val-by] img")?.complete ?? true);
  await p.waitForTimeout(500); // hydration
  if (dark) {
    // a click before the page is ready does nothing, so try until it takes
    for (let i = 0; i < 20 && (await p.evaluate(() => document.documentElement.dataset.theme)) !== "dark"; i++) {
      await p.getByRole("button", { name: "Switch to dark mode" }).click({ timeout: 1000 }).catch(() => {});
      await p.waitForTimeout(300);
    }
  }
  await p.waitForTimeout(1300); // entrances
  return p;
}
const shot = (p, name, fullPage = false) => SHOTS && p.screenshot({ path: `${SHOTS}/${name}.png`, fullPage });
/** Every corner and the middle of the element is on screen and belongs to it: nothing covers it. */
const clear = (loc) => loc.evaluate((el) => {
  const r = el.getBoundingClientRect();
  return [[0.5, 0.5], [0.02, 0.1], [0.98, 0.1], [0.02, 0.9], [0.98, 0.9]].every(([x, y]) => {
    const px = r.left + r.width * x, py = r.top + r.height * y;
    return px >= 0 && py >= 0 && px < innerWidth && py < innerHeight && el.contains(document.elementFromPoint(px, py));
  });
});
const wide = (p) => p.evaluate(() => document.documentElement.scrollWidth - innerWidth);

/** Runs fn for every size, light and dark, two pages at a time. */
async function each(sizes, fn) {
  const jobs = sizes.flatMap((s) => [[s, false], [s, true]]);
  await Promise.all([0, 1].map(async () => { for (let j; (j = jobs.shift()); ) await fn(...j).catch((e) => ok(false, `${j.join(" ")}: ${e.message.split("\n")[0]}`)); }));
}

async function home() {
  const gate = await b.newPage();
  await gate.goto(U, { waitUntil: "domcontentloaded" });
  ok(await gate.getByRole("dialog", { name: "Are you 21 or older?" }).waitFor({ timeout: 15000 }).then(() => true, () => false), "home: the 21+ gate comes first");
  await gate.close();
  await each(SIZES, async (s, dark) => {
    const n = `home-${s.join("x")}-${dark ? "dark" : "light"}`;
    const p = await open("/", s, { dark });
    await shot(p, n);
    const start = p.locator("[data-start-shopping]"), hint = p.locator(s[0] < 640 ? ".btn-primary + [data-scroll-hint]" : ".sticky > [data-scroll-hint]");
    ok(await clear(p.locator("[data-val-by]")), `${n}: "– Val" is in view on load`);
    const face = await p.locator("[data-val-by] img").boundingBox();
    ok(face.width <= 48 && Math.abs(face.width - face.height) < 1, `${n}: her picture is a small circle beside her name`);
    ok((await p.locator(".val-hero a[aria-label] img, .val-hero a[href^='/shop/'] img").count()) === 3, `${n}: the three Copperstate products are in the hero`);
    const order = await p.locator("main h2, .page-in h2").allInnerTexts();
    ok(order.findIndex((t) => /^The shelf$/i.test(t.trim())) === 0, `${n}: the shelf comes first (${order[0]})`);
    ok(await clear(start), `${n}: Start Shopping is in full view, uncovered`);
    ok(/^“Tell us what you want, we bring it to your door\.”$/.test((await p.locator("[data-val-quote]").innerText()).trim()), `${n}: the quote is exact`);
    ok(await clear(hint), `${n}: the scroll hint is in view, uncovered`);
    ok((await wide(p)) <= 0, `${n}: nothing runs off the side`);
    const text = await p.locator("body").innerText();
    const other = text.replace(/Copperstate Farms/gi, ""); // the company keeps its name
    ok(!OLD.test(other), `${n}: no old names (${other.match(OLD)?.[0] ?? "none"})`);
    await start.click();
    await p.waitForTimeout(1200);
    const top = await p.locator("#products").evaluate((e) => e.getBoundingClientRect().top);
    const bar = await p.locator("header.bar").evaluate((e) => e.getBoundingClientRect().bottom);
    ok(top >= bar - 2 && top < s[1] / 2, `${n}: Start Shopping lands on the products (${Math.round(top)}px, header ends ${Math.round(bar)}px)`);
    ok(await hint.waitFor({ state: "hidden", timeout: 3000 }).then(() => true, () => false), `${n}: the hint is gone after scrolling`);
    await p.context().close();
  });
  const still = await open("/", SIZES[0], { reducedMotion: "reduce" });
  ok((await still.locator("[data-scroll-hint] svg").first().evaluate((e) => getComputedStyle(e).animationName)) === "none", "home: reduced motion, the hint doesn't move");
  ok(await clear(still.locator("[data-scroll-hint]").first()), "home: reduced motion, the hint is still shown");
  await still.context().close();
  await each([SIZES[0], SIZES[2], SIZES[3]], async (s, dark) => {
    const p = await open("/", s, { dark, reducedMotion: "reduce" });
    if (SHOTS) { await p.evaluate(async () => { for (let y = 0; y < document.body.scrollHeight; y += 700) { scrollTo(0, y); await new Promise((r) => setTimeout(r, 60)); } scrollTo(0, 0); }); await shot(p, `full-${s[0]}-${dark ? "dark" : "light"}`, true); }
    await p.context().close();
  });
  const w = await open("/welcome", SIZES[3]);
  ok(await w.getByRole("heading", { name: /Your personal\s*cannabis concierge/ }).isVisible(), "the landing page is kept, at /welcome");
  await w.context().close();
}

async function shop() {
  await each([SIZES[0], SIZES[2], SIZES[3]], async (s, dark) => {
    const n = `shop-${s[0]}-${dark ? "dark" : "light"}`;
    const p = await open("/shop", s, { dark });
    await shot(p, n);
    ok(await p.getByRole("heading", { level: 1, name: "Shop everything" }).isVisible(), `${n}: its own page`);
    ok((await p.locator("main").innerText()).includes(`${selling.length} results`), `${n}: all ${selling.length} products`);
    ok((await wide(p)) <= 0, `${n}: nothing runs off the side`);
    ok(!OLD.test((await p.locator("main article").allInnerTexts()).join("\n")), `${n}: no old names on cards`);
    await p.context().close();
  });
  const p = await open("/", SIZES[3]);
  await p.locator("[data-shop-everything]").click();
  await p.waitForURL(`${U}/shop`);
  await p.getByRole("heading", { level: 1, name: "Shop everything" }).waitFor();
  await p.locator("#sort").selectOption("price-asc");
  const first = Number((await p.locator("main article").first().locator("[data-card-price]").innerText()).match(/Member price\s*\$([\d.]+)/)[1]);
  ok(first === Math.min(...selling.map((x) => x.member_price)), "shop: sorting by price works on everything");
  await p.locator("#sort").selectOption("featured");
  for (let i = 0; i < 40 && (await p.locator("[data-show-more]").count()); i++) await p.locator("[data-show-more]").click();
  const cards = p.locator("main article");
  await p.waitForFunction((n) => document.querySelectorAll("main article").length === n, selling.length);
  ok(true, `shop: every one of the ${selling.length} cards can be reached`);
  ok(!OLD.test((await cards.allInnerTexts()).join("\n")), "shop: no old names on any card");
  const gone = selling.filter((x) => !inStock(x)).length;
  ok((await cards.locator('[data-stock]').filter({ hasText: "Out of stock" }).count()) === gone, `shop: ${gone} cards say Out of stock`);
  const out = cards.filter({ has: p.locator('[data-stock]', { hasText: "Out of stock" }) });
  ok(!/to be confirmed/i.test((await cards.allInnerTexts()).join()), "shop: no card says anything is to be confirmed");
  ok((await out.getByRole("button").count()) === 0, "shop: none of those can be added");
  await p.getByLabel("In stock only").first().check();
  ok((await p.locator("main").innerText()).includes(`${selling.filter(inStock).length} results`), "shop: the in-stock filter still works");
  await p.goto(`${U}/shop/${selling.find((x) => x.stock?.status === "out_of_stock").id}`);
  const buy = p.getByRole("complementary", { name: "Buy" });
  ok(/Out of stock/.test(await buy.innerText()) && (await buy.getByRole("button", { name: /add to cart|buy now/i }).count()) === 0, "product page: out of stock, and can't be added");
  for (const [id, why] of [[UNKNOWN, "unknown"], [MISSING, "missing"]]) {
    if (!id) continue;
    const x = selling.find((y) => y.id === id);
    await p.goto(`${U}/shop/${id}`);
    ok(/Out of stock/.test(await buy.innerText()) && (await buy.getByRole("button", { name: /add to cart|buy now|subscribe/i }).count()) === 0, `product page: ${why} stock reads Out of stock, and can't be added`);
    await p.goto(`${U}/shop?q=${encodeURIComponent(x.name)}`);
    const card = p.locator("main article").filter({ has: p.locator(`a[href="/shop/${id}"]`) });
    ok(/Out of stock/.test(await card.innerText()) && (await card.getByRole("button").count()) === 0, `card: ${why} stock is still shown, reads Out of stock, and can't be added`);
    await shot(p, `stock-${why}`);
  }
  await p.context().close();
}

async function checkout() {
  await each([SIZES[0], SIZES[2], SIZES[3]], async (s, dark) => {
    const n = `checkout-${s[0]}-${dark ? "dark" : "light"}`;
    const who = await customer(A);
    await fetch(`${A}/cart`, { method: "PUT", headers: { "Content-Type": "application/json", ...who.headers }, body: JSON.stringify({ lines: [{ id: "edb-003", qty: 1 }, { id: "flw-001", qty: 2 }] }) });
    const p = await open("/", s, { dark, who });
    // through the bag, as the theme lasts only while moving inside the site; tried again if the page wasn't ready
    const review = p.locator("[data-review-order]");
    for (let i = 0; i < 20 && !(await review.isVisible()); i++) {
      await p.locator("#cart-button").click({ timeout: 1000 }).catch(() => {});
      await p.waitForTimeout(400);
    }
    await p.waitForFunction(() => document.querySelector("#cart-button")?.getAttribute("aria-label")?.includes("3 items"));
    await review.click();
    await p.waitForURL("**/checkout");
    await p.getByRole("heading", { name: "Items (3)" }).waitFor();
    const main = p.locator("main");
    const money = async (loc) => Number((await loc.innerText()).replace(/[^\d.]/g, ""));
    const row = (label) => main.locator("[data-savings] dl > div").filter({ hasText: label }).locator("dd");
    const line = (k) => p.locator(`[data-line="${k}"] dd`);
    const [G, F] = ["edb-003", "flw-001"].map((id) => catalog.find((x) => x.id === id));
    const c = (v) => Math.round(v * 100);
    const retail = c(G.retail_price) + 2 * c(F.retail_price), member = c(G.member_price) + 2 * c(F.member_price), box = Math.floor((member * settings.box.pct + 50) / 100);
    ok((await row("Member prices").innerText()).includes(((retail - member) / 100).toFixed(2)), `${n}: "Member prices" takes off ${(retail - member) / 100}`);
    ok((await row("Box discount").innerText()).includes((box / 100).toFixed(2)), `${n}: "Box discount" takes off ${box / 100}`);
    await p.getByLabel("Promo code").pressSequentially("pilot");
    ok((await p.getByLabel("Promo code").inputValue()) === "PILOT", `${n}: the code shows in capitals`);
    await p.getByRole("button", { name: "Apply" }).click();
    await p.getByText("This order is free").waitFor();
    ok(c(await money(line("items"))) === member - box && c(await money(line("promo"))) === member - box && (await money(line("total"))) === 0, `${n}: member prices, box and PILOT together: ${(member - box) / 100} less ${(member - box) / 100} is $0`);
    const t = await main.innerText();
    ok(!OLD.test(t), `${n}: no old names (${t.match(OLD)?.[0] ?? "none"})`);
    ok((await wide(p)) <= 0, `${n}: nothing runs off the side`);
    ok(!dark || (await p.evaluate(() => document.documentElement.dataset.theme)) === "dark", `${n}: dark`);
    await shot(p, n, true);
    if (UNKNOWN === "flw-001") { // in the bag already, and no longer confirmed
      const place = p.locator('[data-val="place-order"]');
      ok(new RegExp(`${F.name} is out of stock`).test(await p.locator("[data-out]").innerText()), `${n}: the item that can't be confirmed is named`);
      ok(await place.isDisabled(), `${n}: and the order can't be placed`);
      ok(await main.getByRole("group", { name: `Quantity for ${F.name}` }).getByRole("button", { name: "Increase quantity" }).isDisabled(), `${n}: nor more of it added`);
      const bag = await fetch(`${A}/cart`, { headers: who.headers }).then((r) => r.json());
      ok(bag.lines.length === 2, `${n}: the bag is kept`);
      await main.getByRole("button", { name: `Remove ${F.name}` }).click();
      await p.locator("[data-out]").waitFor({ state: "detached" });
      ok(await place.isEnabled(), `${n}: without it, the order can be placed`);
    }
    await p.context().close();
  });
}

/** The item stops being confirmed after checkout has loaded: the page still offers the order, and the server says no. */
async function refused() {
  const [G, F] = ["edb-003", "flw-001"].map((id) => catalog.find((x) => x.id === id));
  const team = { "Content-Type": "application/json", ...(await adminHeader(A)) };
  const byHand = (id, status) => fetch(`${A}/admin/stock/${id}/manual`, { method: "POST", headers: team, body: JSON.stringify({ status }) });
  const status = async (id) => (await fetch(`${A}/stock?ids=${id}`).then((r) => r.json()))[id].status;
  await Promise.all([G, F].map((x) => byHand(x.id, "in_stock")));
  ok((await status(G.id)) === "in_stock" && (await status(F.id)) === "in_stock", "refused: both are confirmed to begin with");
  const who = await customer(A);
  const as = { "Content-Type": "application/json", ...who.headers };
  const lines = [{ id: G.id, qty: 1 }, { id: F.id, qty: 1 }];
  await fetch(`${A}/cart`, { method: "PUT", headers: as, body: JSON.stringify({ lines }) });
  const orders = async () => (await fetch(`${A}/account/orders`, { headers: as }).then((r) => r.json())).orders.length;
  const p = await open("/checkout", SIZES[0], { who });
  await p.getByRole("heading", { name: "Items (2)" }).waitFor();
  await p.getByLabel("Promo code").fill("pilot");
  await p.getByRole("button", { name: "Apply" }).click();
  await p.getByText("This order is free").waitFor();
  const place = p.locator('[data-val="place-order"]');
  ok(await place.isEnabled(), "refused: the page offers the order");

  await byHand(F.id, null); // back to the live check, and there's no source: unknown
  ok((await status(F.id)) === "unknown", "refused: then one can't be confirmed any more");
  await place.click();
  const why = p.getByRole("alert").filter({ hasText: `${F.name} is out of stock` });
  ok(await why.waitFor().then(() => true, () => false), "refused: the server says no, and names it");
  ok(/wasn.t placed.*cart is still here/i.test(await why.innerText().catch(() => "")), "refused: it says nothing was placed and the cart is kept");
  await shot(p, "refused", true);
  ok(new URL(p.url()).pathname === "/checkout" && (await orders()) === 0, "refused: no order was made");
  ok((await fetch(`${A}/cart`, { headers: as }).then((r) => r.json())).lines.length === 2, "refused: both items are still in the bag");
  const direct = await fetch(`${A}/orders`, { method: "POST", headers: as, body: JSON.stringify({ lines, slot: "11am - 1pm", address_line: "418 Ocotillo Lane, Phoenix, AZ 85018", promo: "PILOT" }) });
  ok(direct.status === 409 && (await direct.json()).message.includes(F.name), "refused: straight to the server, the same");
  await p.locator("main").getByRole("button", { name: `Remove ${F.name}` }).click();
  await p.getByRole("heading", { name: "Items (1)" }).waitFor();
  await place.click();
  await p.waitForURL("**/orders/**");
  ok((await orders()) === 1, "refused: without it, the order goes through");
  await p.context().close();
}

/** Fixed elements stuck to something other than the screen, because a wrapper around them is transformed. */
const stuck = (p) => p.evaluate(() => [...document.querySelectorAll("body *")].filter((el) => getComputedStyle(el).position === "fixed").flatMap((el) => {
  for (let a = el.parentElement; a; a = a.parentElement) {
    const c = getComputedStyle(a);
    if ([c.transform, c.translate, c.scale, c.rotate, c.perspective, c.filter, c.backdropFilter ?? "none"].some((v) => v && v !== "none") || /paint|layout|strict|content/.test(c.contain) || /transform|filter/.test(c.willChange)) return [`${el.className} in ${a.className}`.slice(0, 160)];
  }
  return [];
}));

/** The filters below 1024 px: a panel fixed to the screen, over everything, that closes every way it should. */
async function drawer() {
  for (const [engine, start] of [["chrome", () => b], ["webkit", () => webkit.launch()]]) {
    if (ENGINE && ENGINE !== engine) continue;
    const browser = await start();
    for (const size of [[375, 812], [768, 1024], [1023, 768]]) for (const dark of [false, true]) {
      const n = `drawer-${engine}-${size[0]}-${dark ? "dark" : "light"}`;
      const p = await open("/shop", size, { dark, browser });
      const opener = p.getByRole("button", { name: "Filters", exact: true }), d = p.getByRole("dialog", { name: "Filters" });
      await p.evaluate(() => scrollTo({ top: 200, behavior: "instant" }));
      const show = async () => { await opener.click(); await d.waitFor(); await p.waitForTimeout(400); };
      const y = () => p.evaluate(() => scrollY);
      await show();
      await shot(p, n);
      const box = await d.boundingBox();
      ok(box.x === 0 && box.y === 0 && box.width === size[0] && box.height === size[1], `${n}: fills the screen (${box.width}x${box.height})`);
      const [x, reset, done] = [d.locator(".icon-btn"), d.getByRole("button", { name: "Clear" }), d.getByRole("button", { name: /^Show \d+$/ })];
      ok((await clear(x)) && (await clear(reset)) && (await clear(done)), `${n}: X, Clear and Show are in view, uncovered`);
      const over = await d.evaluate((el) => {
        const hit = [];
        for (let px = 5; px < innerWidth; px += 20) for (let py = 5; py < innerHeight; py += 20) { const t = document.elementFromPoint(px, py); if (!el.contains(t)) hit.push(t?.outerHTML.slice(0, 80)); }
        return [...new Set(hit)];
      });
      ok(over.length === 0, `${n}: nothing sits on top ${over.join(" ")}`);
      const at = await y();
      // mobile WebKit has no wheel here, so there only the lock is checked
      if (engine === "chrome" || size[0] > 1000) { await p.mouse.move(size[0] - 10, size[1] / 2); await p.mouse.wheel(0, 600); await p.waitForTimeout(300); }
      ok((await y()) === at && (await p.evaluate(() => getComputedStyle(document.documentElement).overflowY)) === "hidden", `${n}: the page behind stays still`);
      const closes = { X: () => x.click(), "the grey area": () => p.mouse.click(size[0] - 10, size[1] / 2), Escape: () => p.keyboard.press("Escape"), Show: () => done.click() };
      for (const [how, close] of Object.entries(closes)) {
        if (!(await d.isVisible())) await show();
        await close();
        const gone = await d.waitFor({ state: "detached", timeout: 3000 }).then(() => true, () => false);
        await p.waitForTimeout(100);
        ok(gone && (await opener.evaluate((el) => el === document.activeElement)), `${n}: ${how} closes it, and focus goes back to Filters`);
      }
      ok((await p.evaluate(() => getComputedStyle(document.documentElement).overflowY)) !== "hidden", `${n}: the page scrolls again`);
      if (size[0] === 1023 && !dark) {
        await show();
        await p.setViewportSize({ width: 1200, height: 768 });
        ok(await d.waitFor({ state: "detached", timeout: 3000 }).then(() => p.evaluate(() => getComputedStyle(document.documentElement).overflowY !== "hidden"), () => false), `${n}: widening to desktop closes it and the page scrolls`);
      }
      await p.context().close();
    }
    if (browser !== b) await browser.close();
  }
  const who = await customer(A);
  for (const path of ["/", "/shop", `/shop/${selling[0].id}`, "/account", "/checkout"]) {
    const p = await open(path, SIZES[1], { who });
    const bad = await stuck(p);
    ok(bad.length === 0, `drawer: on ${path}, every fixed element is fixed to the screen ${bad.join("; ")}`);
    await p.context().close();
  }
}

/** The backend answers 503 (or stops answering for the cart alone): what isn't known is never shown as "signed out" or "empty". */
async function outage() {
  const EMPTY = /your cart is empty/i, WAIT = "We can’t load your cart right now. Trying again.";
  const who = await customer(A);
  await fetch(`${A}/cart`, { method: "PUT", headers: { "Content-Type": "application/json", ...who.headers }, body: JSON.stringify({ lines: [{ id: "edb-003", qty: 1 }, { id: "flw-001", qty: 2 }] }) });
  for (const size of [SIZES[1], SIZES[3]]) for (const what of ["everything", "the cart"]) for (const path of ["/checkout", "/shop"]) {
    const n = `outage-${size[0]}, ${what} is down, ${path}`;
    const ctx = await b.newContext({ viewport: { width: size[0], height: size[1] } });
    await signInAs(ctx, U, who);
    await ctx.addInitScript(() => {
      localStorage.setItem("club-age-ok", "1");
      // everything the page ever says, so a moment of "empty" on the way back isn't missed
      window.said = new Set();
      new MutationObserver(() => {
        const t = document.querySelector("main")?.innerText ?? "", bag = document.querySelector("#cart-button")?.innerText ?? "";
        if (window.watching) { if (/your cart is empty/i.test(t)) window.said.add("empty"); if (/\(0\)/.test(bag)) window.said.add("(0)"); if (/sign in/i.test(document.querySelector("#account-button")?.innerText ?? "")) window.said.add("sign in"); }
      }).observe(document, { childList: true, subtree: true, characterData: true });
    });
    let down = true;
    const refuse = (route) => (down ? route.fulfill({ status: 503, contentType: "application/json", body: '{"message":"Down for a moment."}' }) : route.continue());
    await ctx.route("**/api/val/cart?*", refuse);
    if (what === "everything") await ctx.route("**/api/account/**", refuse);
    const p = await ctx.newPage();
    p.setDefaultTimeout(20000);
    p.on("pageerror", (e) => ok(false, `${n}: page error: ${e.message}`));
    await p.goto(U + path, { waitUntil: "domcontentloaded" });
    await p.waitForTimeout(3000);
    await shot(p, `outage-${size[0]}-${what.replace(" ", "-")}-${path.slice(1)}`);
    if (path === "/checkout") {
      const t = await p.locator("main").innerText();
      ok(!/\$0(\.00)?\b/.test(t), `${n}: no $0.00 totals`);
      if (what === "everything") ok(!/finish joining/i.test(t), `${n}: doesn't tell a member to finish joining`);
      ok(!EMPTY.test(t) && !/items \(0\)/i.test(t) && t.includes(WAIT), `${n}: says the cart can't be loaded, not that it's empty`);
    } else {
      const bag = p.locator("#cart-button"), account = p.locator("#account-button");
      ok(!/\d/.test(`${await bag.innerText()} ${await bag.getAttribute("aria-label")}`), `${n}: no count on the bag (${(await bag.innerText()).replace(/\s+/g, " ")})`);
      if (what === "everything") ok(!/join at checkout/i.test(await p.locator("header").first().innerText()), `${n}: the header doesn't ask them to join`);
      const says = `${await account.innerText()} ${await account.getAttribute("aria-label")}`;
      ok(what === "everything" ? !/sign in/i.test(says) : says.includes(who.first), `${n}: the account button doesn't say "Sign in" (${says.replace(/\s+/g, " ")})`);
    }
    if (path === "/shop") {
      await p.locator("#cart-button").click();
      const drawer = await p.getByRole("dialog", { name: "Cart" }).innerText();
      ok(!EMPTY.test(drawer) && drawer.includes(WAIT), `${n}: the bag drawer says so too`);
      await shot(p, `outage-${size[0]}-${what.replace(" ", "-")}-drawer`);
      await p.keyboard.press("Escape");
    }
    await p.evaluate(() => { window.watching = true; });
    down = false;
    if (path === "/checkout") ok(await p.getByRole("heading", { name: "Items (3)" }).waitFor().then(() => true, () => false), `${n}: it comes back by itself, with all 3 items`);
    else ok(await p.waitForFunction((first) => document.querySelector("#cart-button").getAttribute("aria-label").includes("3 items") && document.querySelector("#account-button").getAttribute("aria-label").includes(first), who.first).then(() => true, () => false), `${n}: it comes back by itself, signed in with 3 items`);
    const said = await p.evaluate(() => [...window.said]);
    ok(said.length === 0, `${n}: never "empty" or "Sign in" on the way back ${said.join(", ")}`);
    await ctx.close();
  }
  // a guest with nothing in their bag is told so, once that's known
  const g = await open("/checkout", SIZES[3]);
  ok(EMPTY.test(await g.locator("main").innerText()), "outage: with the backend up, a guest's empty cart still says it's empty");
  await g.context().close();
}

const parts = { home, shop, drawer, checkout, outage };
if (ONLY === "refused") Object.assign(parts, { refused });
await Promise.all(Object.entries(parts).filter(([k]) => !ONLY || k === ONLY).map(([k, f]) => f().catch((e) => ok(false, `${k}: ${e.message.split("\n").slice(0, 3).join(" ")}`))));
await Promise.race([b.close(), new Promise((r) => setTimeout(r, 5000))]);
process.exit();

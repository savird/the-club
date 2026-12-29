// The code a guest would read out, asked for the way their page does. `at` is the backend.
export const codeOf = async (at, guestId) => (await fetch(`${at}/cart/code?guest=${guestId}`, { method: "POST" }).then((r) => r.json())).code;
/** The id of the guest a page is, or undefined. */
export const guestId = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("club-guest") ?? "{}").id);

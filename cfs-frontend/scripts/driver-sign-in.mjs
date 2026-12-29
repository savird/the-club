// Adds a driver and signs in as them, for scripts that call the backend directly: their id, and the header to
// send with /driver requests. `admin` is the header from admin-sign-in.mjs.
import { randomInt } from "node:crypto";

export async function driver(agent, admin, { name = "Marco Alvarez", vehicle = "Gray Toyota Prius", plate = "TST1234" } = {}) {
  const post = async (path, body, headers = {}) => {
    const r = await fetch(agent + path, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
    const d = await r.json();
    if (!r.ok) throw new Error(`${path}: ${r.status} ${JSON.stringify(d)}`);
    return d;
  };
  const username = `driver.${randomInt(1e6, 1e7)}`, password = "copper-kettle-47";
  const { driver: d } = await post("/admin/drivers", { name, username, password, vehicle, plate }, admin);
  const { token } = await post("/driver/login", { username, password });
  return { id: d.id, name, username, password, headers: { "x-driver-session": token } };
}

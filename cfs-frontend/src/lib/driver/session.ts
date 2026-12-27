// Server-only: the driver app's sign-in. A driver enters an approved number and the code Val texts to it;
// the backend returns a random session token, kept in an httpOnly cookie and checked there on every call.
const COOKIE = "val_driver";
const TTL_S = 60 * 60 * 12; // the backend's SESSION_TTL_S

const cookie = (value: string, maxAge: number) =>
  `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${process.env.NODE_ENV === "production" ? "; Secure" : ""}`;
export const setDriver = (token: string) => cookie(token, TTL_S);
export const clearDriver = () => cookie("", 0);

export const driverHeaders = (req: Request) => ({
  "x-driver-session": (req.headers.get("cookie") ?? "").split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1) ?? "",
});

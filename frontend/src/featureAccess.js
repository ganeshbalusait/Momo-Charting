// Who may use the Webull features and the chart Trade (2026-12-02, his "Webull features and trade turn off the users
// only allow to me for now, in settings our app give me option to enable the features").
// The server decides (feature_access.py) and says so on the signed-in user (/api/auth/status user.features); the
// screen only hides what that account cannot use. The server refuses the routes anyway.
import { useSyncExternalStore } from "react";

export const FEATURE_ACCESS_URL = "/api/settings/feature-access";

let state = { webullTrade: false, isOwner: false };
const listeners = new Set();

export function setAccessUser(user) {
  const features = user && typeof user === "object" && user.features && typeof user.features === "object" ? user.features : {};
  const next = { webullTrade: features.webullTrade === true, isOwner: features.isOwner === true };
  if (next.webullTrade === state.webullTrade && next.isOwner === state.isOwner) return;
  state = next;
  listeners.forEach((listener) => listener());
}

export const canTrade = () => state.webullTrade;
export const isOwner = () => state.isOwner;

export function subscribeAccess(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** True when the signed-in account may use Webull and the chart Trade; the screen re-draws when it changes. */
export function useCanTrade() {
  return useSyncExternalStore(subscribeAccess, canTrade, () => false);
}

const ROLE = { admin: "Admin", user: "User" };

/** The Settings list from GET /api/settings/feature-access: the owner first and always on, the others with a switch. */
export function accessRows(doc) {
  const list = Array.isArray(doc?.accounts) ? doc.accounts : [];
  return list.map((a) => ({
    email: String(a.email || ""),
    name: String(a.displayName || "").trim() || String(a.email || ""),
    role: a.isOwner ? "Owner" : ROLE[a.role] || "User",
    allowed: a.allowed === true,
    locked: a.isOwner === true,
    state: a.isOwner ? "Always on" : a.allowed ? "On" : "Off",
  }));
}

/** True when the signed-in account is the owner (the Settings switches are his alone). */
export function useIsOwner() {
  return useSyncExternalStore(subscribeAccess, isOwner, () => false);
}

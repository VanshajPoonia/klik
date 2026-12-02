import type { JWT } from "next-auth/jwt";
import { eq } from "drizzle-orm";
import { db } from "./db";
import { users } from "./schema";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Klik's own staff, whose session can grant plans and erase clients. */
const ADMIN_SESSION_DAYS = 30;

/** The jwt callback's work on every request after sign-in. Null ends the session. */
export async function refreshAccountToken(token: JWT, now = Date.now()): Promise<JWT | null> {
  // A superadmin signs in again every 30 days, however often they visit.
  // A token from before this was counted starts counting now.
  if (token.role === "superadmin") {
    const since = typeof token.signedInAt === "number" ? token.signedInAt : now;
    if (now - since > ADMIN_SESSION_DAYS * DAY_MS) return null;
    token.signedInAt = since;
  }

  // Every account, not only password ones: a code or Google account's first token has no username yet.
  if (typeof token.id === "string") {
    const [currentUser] = await db
      .select({ credentialVersion: users.credentialVersion, username: users.username })
      .from(users)
      .where(eq(users.id, token.id))
      .limit(1);
    if (
      !currentUser ||
      typeof token.credentialVersion !== "number" ||
      currentUser.credentialVersion !== token.credentialVersion
    ) {
      return null;
    }
    // ID-2: a handle can change mid-session. The row is read here anyway,
    // so the token follows it rather than naming the old one until expiry.
    token.username = currentUser.username;
  }
  return token;
}

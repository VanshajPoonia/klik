import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import type { JWT } from "next-auth/jwt";

vi.mock("@/lib/db", async () => ({ db: (await import("./harness")).testDb }));

const { refreshAccountToken } = await import("@/lib/account-token");
const { users } = await import("@/lib/schema");
const { closeDatabase, makeUser, resetDatabase, testDb } = await import("./harness");

beforeEach(resetDatabase);
afterAll(closeDatabase);

const DAY = 24 * 60 * 60 * 1000;
// A code or Google account's first token has no username, because the handle
// is written by the createUser event after Auth.js has built the token.
const tokenFor = (id: string, username: string | null, extra: Partial<JWT> = {}): JWT => ({
  id,
  role: "organizer",
  username,
  credentialVersion: 0,
  signedInAt: Date.now(),
  ...extra,
});
const bumpCredentials = (id: string) =>
  testDb.update(users).set({ credentialVersion: sql`${users.credentialVersion} + 1` }).where(eq(users.id, id));

describe("the session check on every request", () => {
  it("ends a password account's session after its password changes", async () => {
    const id = await makeUser({ username: "ana" });
    await bumpCredentials(id);
    expect(await refreshAccountToken(tokenFor(id, "ana"))).toBeNull();
  });

  it("ends a code or Google account's first session after its password changes", async () => {
    const id = await makeUser({ username: "bo" });
    await bumpCredentials(id);
    expect(await refreshAccountToken(tokenFor(id, null))).toBeNull();
  });

  it("gives that first session the handle written after sign-in", async () => {
    const id = await makeUser({ username: "cy" });
    expect((await refreshAccountToken(tokenFor(id, null)))?.username).toBe("cy");
  });

  it("ends the session of an account that no longer exists", async () => {
    expect(await refreshAccountToken(tokenFor("usr_gone", null))).toBeNull();
  });

  it("keeps a session whose credentials have not changed", async () => {
    const id = await makeUser({ username: "di" });
    expect((await refreshAccountToken(tokenFor(id, "di")))?.id).toBe(id);
  });

  it("ends a superadmin's session 30 days after sign-in however often it is used", async () => {
    const id = await makeUser({ username: "boss", role: "superadmin" });
    const token = tokenFor(id, "boss", { role: "superadmin", signedInAt: Date.now() - 31 * DAY });
    expect(await refreshAccountToken(token)).toBeNull();
  });
});

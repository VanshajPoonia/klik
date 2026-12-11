import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import bcrypt from "bcryptjs";

vi.mock("@/lib/db", async () => ({ db: (await import("./harness")).testDb }));
vi.mock("@/lib/auth", () => ({ auth: async () => null }));

const { POST: join } = await import("@/app/api/e/[slug]/session/route");
const { events } = await import("@/lib/schema");
const { closeDatabase, makeEvent, makeUser, resetDatabase, testDb } = await import("./harness");

beforeEach(resetDatabase);
afterAll(closeDatabase);

const PASSWORD = "cake-and-candles";

async function passwordGallery() {
  const owner = await makeUser();
  const id = await makeEvent(owner, {
    planKey: "premium",
    licensedAt: new Date(),
    visibility: "password",
    passwordHash: await bcrypt.hash(PASSWORD, 4),
  });
  const [row] = await testDb.select().from(events).where(eq(events.id, id));
  return row.slug;
}

const attempt = (slug: string, password: string, ip: string) =>
  join(
    new Request("https://example.test/x", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-forwarded-for": ip },
      body: JSON.stringify({ consent: true, password }),
    }),
    { params: Promise.resolve({ slug }) },
  );

describe("a password gallery", () => {
  it("lets a whole venue on one address in with the right password", async () => {
    const slug = await passwordGallery();
    const statuses: number[] = [];
    for (let i = 0; i < 15; i++) statuses.push((await attempt(slug, PASSWORD, "198.51.100.7")).status);
    expect(statuses).toEqual(Array(15).fill(200));
  });

  it("still stops an address after ten wrong passwords, even when it then gets it right", async () => {
    const slug = await passwordGallery();
    for (let i = 0; i < 10; i++) expect((await attempt(slug, `guess-${i}`, "198.51.100.8")).status).toBe(401);
    expect((await attempt(slug, PASSWORD, "198.51.100.8")).status).toBe(429);
  });

  it("checks only ten guesses from one address sent all at once", async () => {
    const slug = await passwordGallery();
    const burst = await Promise.all(Array.from({ length: 40 }, (_, i) => attempt(slug, `guess-${i}`, "198.51.100.10")));
    const statuses = burst.map((r) => r.status);
    expect(statuses.filter((s) => s === 401)).toHaveLength(10);
    expect(statuses.filter((s) => s === 429)).toHaveLength(30);
  });

  it("does not let a stopped address use up the gallery's tries", async () => {
    const slug = await passwordGallery();
    for (let i = 0; i < 10; i++) await attempt(slug, `guess-${i}`, "198.51.100.11");
    for (let i = 0; i < 95; i++) expect((await attempt(slug, `more-${i}`, "198.51.100.11")).status).toBe(429);
    expect((await attempt(slug, PASSWORD, "203.0.113.5")).status).toBe(200);
  });

  it("does not hold one address's wrong guesses against another", async () => {
    const slug = await passwordGallery();
    for (let i = 0; i < 10; i++) await attempt(slug, `guess-${i}`, "198.51.100.9");
    expect((await attempt(slug, PASSWORD, "203.0.113.4")).status).toBe(200);
  });
});

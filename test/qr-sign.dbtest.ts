import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

let session: { user: { id: string; role: string } } | null = null;
vi.mock("@/lib/db", async () => ({ db: (await import("./harness")).testDb }));
vi.mock("@/lib/auth", () => ({ auth: async () => session }));

const { GET: qr } = await import("@/app/api/events/[id]/qr/route");
const { grantEntitlement } = await import("@/lib/entitlements");
const { PLAN_KEYS } = await import("@/lib/plans");
const { closeDatabase, makeEvent, makeUser, resetDatabase } = await import("./harness");

beforeEach(async () => {
  session = null;
  await resetDatabase();
});
afterAll(closeDatabase);

const sign = (eventId: string) =>
  qr(new Request(`https://klik.test/api/events/${eventId}/qr?format=sign`), { params: Promise.resolve({ id: eventId }) });

describe("the printable QR sign", () => {
  it.each(PLAN_KEYS)("downloads on %s once the event is live", async (planKey) => {
    const owner = await makeUser();
    const eventId = await makeEvent(owner);
    await grantEntitlement({ userId: owner, planKey, source: "admin", reason: "Test", grantedBy: null, applyToEventId: eventId });
    session = { user: { id: owner, role: "organizer" } };

    const response = await sign(eventId);
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("image/png");
  });

  it("is not made for a draft, which has no QR code yet", async () => {
    const owner = await makeUser();
    session = { user: { id: owner, role: "organizer" } };
    expect((await sign(await makeEvent(owner))).status).toBe(409);
  });
});

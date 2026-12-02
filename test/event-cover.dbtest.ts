import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

const session = { user: null as { id: string; role?: string } | null };
vi.mock("@/lib/db", async () => ({ db: (await import("./harness")).testDb }));
vi.mock("@/lib/auth", () => ({ auth: async () => (session.user ? { user: session.user } : null) }));
vi.mock("@/lib/roles", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/roles")>()),
  requireEventCapability: async () => (session.user ? { session: { user: session.user }, role: "owner" } : null),
}));

const { loadEventCover } = await import("@/lib/event-cover");
const { PATCH: saveEvent } = await import("@/app/api/events/[id]/route");
const { grantEntitlement } = await import("@/lib/entitlements");
const { events, media } = await import("@/lib/schema");
const { closeDatabase, makeEvent, makeGuest, makeMedia, makeUser, resetDatabase, testDb } = await import("./harness");

beforeEach(async () => {
  session.user = null;
  await resetDatabase();
});
afterAll(closeDatabase);

async function galleryWithCover(
  eventOverrides: Parameters<typeof makeEvent>[1] = {},
  photoOverrides: Parameters<typeof makeMedia>[1] = {},
) {
  const eventId = await makeEvent(await makeUser(), eventOverrides);
  const uploader = await makeGuest(eventId);
  const visitor = await makeGuest(eventId);
  const photo = await makeMedia(eventId, { guestId: uploader, ...photoOverrides });
  await testDb.update(events).set({ coverMediaId: photo }).where(eq(events.id, eventId));
  const [event] = await testDb.select().from(events).where(eq(events.id, eventId));
  return { event, photo, uploader, visitor };
}
const asGuest = (guestId: string) => ({ isManager: false, guestId });
const asHost = { isManager: true, guestId: null };

describe("the gallery cover", () => {
  it("shows an approved gallery photo to every guest", async () => {
    const { event, photo, visitor } = await galleryWithCover();
    expect((await loadEventCover(event, asGuest(visitor)))?.id).toBe(photo);
  });

  it("disappears for other guests once its uploader hides it", async () => {
    const { event, visitor } = await galleryWithCover({}, { visibility: "private", uploaderHidden: true });
    expect(await loadEventCover(event, asGuest(visitor))).toBeNull();
  });

  it("disappears once the host rejects it", async () => {
    const { event, visitor } = await galleryWithCover({}, { status: "rejected" });
    expect(await loadEventCover(event, asGuest(visitor))).toBeNull();
  });

  it("disappears once it is in a team-only folder", async () => {
    const { event, visitor } = await galleryWithCover({}, { folderHidden: true });
    expect(await loadEventCover(event, asGuest(visitor))).toBeNull();
  });

  it("stays dark until a disposable roll develops", async () => {
    const { event, visitor } = await galleryWithCover({ disposableMode: true, developsAt: null });
    expect(await loadEventCover(event, asGuest(visitor))).toBeNull();
  });

  it("still shows the host a cover its uploader hid", async () => {
    const { event, photo } = await galleryWithCover({}, { visibility: "private", uploaderHidden: true });
    expect((await loadEventCover(event, asHost))?.id).toBe(photo);
  });
});

describe("choosing a cover", () => {
  async function hostWithPhoto(photoOverrides: Parameters<typeof makeMedia>[1] = {}) {
    const owner = await makeUser();
    session.user = { id: owner, role: "organizer" };
    const eventId = await makeEvent(owner);
    await grantEntitlement({ userId: owner, planKey: "premium", source: "admin", reason: "Test", grantedBy: null, applyToEventId: eventId });
    const photo = await makeMedia(eventId, photoOverrides);
    return { eventId, photo };
  }
  const choose = (eventId: string, coverMediaId: string) =>
    saveEvent(
      new Request(`https://example.test/api/events/${eventId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ coverMediaId }),
      }),
      { params: Promise.resolve({ id: eventId }) },
    );

  it("accepts an approved gallery photo", async () => {
    const { eventId, photo } = await hostWithPhoto();
    expect((await choose(eventId, photo)).status).toBe(200);
  });

  it("refuses a photo in the trash", async () => {
    const { eventId, photo } = await hostWithPhoto({ deletedAt: new Date() });
    expect((await choose(eventId, photo)).status).toBe(400);
  });

  it("refuses a photo its uploader hid", async () => {
    const { eventId, photo } = await hostWithPhoto({ visibility: "private", uploaderHidden: true });
    expect((await choose(eventId, photo)).status).toBe(400);
  });

  it("still saves when the current cover was hidden after it was chosen", async () => {
    const { eventId, photo } = await hostWithPhoto();
    expect((await choose(eventId, photo)).status).toBe(200);
    await testDb.update(media).set({ visibility: "private", uploaderHidden: true }).where(eq(media.id, photo));
    expect((await choose(eventId, photo)).status).toBe(200);
  });
});

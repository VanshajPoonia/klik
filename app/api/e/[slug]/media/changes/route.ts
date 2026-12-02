import { NextResponse } from "next/server";
import { and, asc, eq, gt, isNull, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { findEventBySlug } from "@/lib/slugs";
import { events, media } from "@/lib/schema";
import { resolveEventViewer } from "@/lib/event-viewer";
import { canViewMedia, rollUndeveloped, videoHeldBack } from "@/lib/media-access";
import { toGalleryMedia } from "@/lib/gallery-media";
import { reactorFor, withViewerReactions } from "@/lib/reactions";
import { galleryFolderPayload, galleryMoments } from "@/lib/folders";
import { gallerySearch } from "@/lib/search";
import { challengeBoard } from "@/lib/challenges";
import { eventPlan } from "@/lib/license";
import { canUseAlbums } from "@/lib/plans";
import type { Event } from "@/lib/schema";

/**
 * What changed in a gallery since a phone last asked.
 *
 * Replaces polling for new rows only, which had two problems. It was the
 * expensive keyset query on every poll from every phone, about 1,500 a minute
 * at a 200-guest wedding with nothing happening. And it only ever added: a
 * photo the host deleted, hid or rejected stayed on every phone until somebody
 * reloaded, which for the photo a host most wants gone is the worst case.
 *
 * Now the answer to "anything new?" comes from `events.media_changed_at`, which
 * a trigger keeps current, so a quiet gallery costs one event read per poll.
 * When something did change, the rows whose `changed_at` moved come back,
 * sorted into what this viewer may now see (`upserts`) and what they may not
 * (`removed`), using the same access rule as the grid and the content route.
 *
 * `at` is the database's own clock, so the next `since` is never skewed by the
 * function's. Rows are re-read across an overlap because a statement's
 * timestamp is taken when it starts and it may commit after a poll that ran in
 * between; re-sending a row is harmless, missing one is not.
 */

const OVERLAP_MS = 15_000;

/** Past this, a full first-page reload is cheaper and simpler than a delta. */
const MAX_CHANGES = 300;

const noStore = { "Cache-Control": "private, no-store" };

function galleryFeatures(event: { reactionsEnabled: boolean; commentsEnabled: boolean }) {
  return { reactions: event.reactionsEnabled, comments: event.commentsEnabled };
}

/**
 * MED-4: the folder list, sent with a resync, which is how a folder change
 * arrives (the folder routes stamp the event). A photo landing in an empty
 * folder is not a folder change; the phone marks that tab filled itself, from
 * the delta, rather than every poll at a busy wedding costing two queries.
 */
async function folderUpdate(event: Event, isManager: boolean) {
  if (!canUseAlbums(eventPlan(event).key)) return undefined;
  if (!isManager && rollUndeveloped(event)) return [];
  return galleryFolderPayload(event.id, { isManager });
}

/**
 * Everything a phone starting over needs beside the media: the switches
 * (MED-9), the folders (MED-4), the moments (AI-1), the challenges (GRW-3),
 * and search with its scenes and smart folders (AI-2, AI-4).
 * Each of those changes by stamping the event, which is what sends a resync.
 */
async function resyncPayload(event: Event, at: string, isManager: boolean, guestId: string | null) {
  const [folders, moments, board, search] = await Promise.all([
    folderUpdate(event, isManager),
    !isManager && rollUndeveloped(event) ? Promise.resolve([]) : galleryMoments(event, { isManager }),
    challengeBoard(event, { guestId }),
    // AI-2, AI-4: a smart folder added or a host turning scenes off.
    !isManager && rollUndeveloped(event)
      ? Promise.resolve({ searchable: false, scenes: [], folders: [] })
      : gallerySearch(event, { isManager, guestId }),
  ]);
  return { at, resync: true, features: galleryFeatures(event), folders, moments, board, search };
}

export async function GET(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const sinceParam = new URL(request.url).searchParams.get("since");
  const since = sinceParam ? new Date(sinceParam) : null;
  if (!since || Number.isNaN(since.getTime())) {
    return NextResponse.json({ error: "since must be an ISO timestamp" }, { status: 400 });
  }

  // QR-1: any address the event has had, current or former.
  const found = await findEventBySlug(slug);
  if (!found) return NextResponse.json({ error: "Not found" }, { status: 404, headers: noStore });
  const { event } = found;
  const [clock] = await db.select({ dbNow: sql<string>`now()` }).from(events).limit(1);
  const at = new Date(clock?.dbNow ?? Date.now()).toISOString();

  const viewer = await resolveEventViewer(event);
  const isManager = Boolean(viewer.ownerSession);
  if (!viewer.access.allowed) {
    return NextResponse.json({ error: viewer.access.reason }, { status: 403, headers: noStore });
  }
  // VEN-2: a kiosk takes photos and reads nothing back.
  if (viewer.kioskId) return NextResponse.json({ error: "Not on a kiosk" }, { status: 403, headers: noStore });
  if (!viewer.ownerSession && !viewer.guestId) {
    return NextResponse.json({ error: "Join the gallery to view media" }, { status: 401, headers: noStore });
  }

  // A settings change can alter what this viewer may see without touching a
  // media row: moderation switched on, or a host turning off "uploaders see
  // their own hidden photos". Those stamp the event, so the phone starts over.
  if (event.updatedAt > since) {
    // MED-9: the switches travel with the resync, so turning hearts or
    // comments on reaches phones already open without a reload.
    return NextResponse.json(await resyncPayload(event, at, isManager, viewer.guestId), { headers: noStore });
  }

  const from = new Date(since.getTime() - OVERLAP_MS);
  // CAM-4: a roll developing changes what every guest may see without any row
  // changing, because it is a time passing. When that moment falls inside this
  // poll's window, the phone starts over and gets the whole reveal at once.
  if (event.disposableMode && event.developsAt && event.developsAt > from && event.developsAt <= new Date(at)) {
    return NextResponse.json(await resyncPayload(event, at, isManager, viewer.guestId), { headers: noStore });
  }
  if (event.mediaChangedAt <= from) {
    return NextResponse.json({ at, upserts: [], removed: [] }, { headers: noStore });
  }

  const changed = await db
    .select()
    .from(media)
    .where(and(eq(media.eventId, event.id), gt(media.changedAt, from)))
    .orderBy(asc(media.changedAt))
    .limit(MAX_CHANGES + 1);
  if (changed.length > MAX_CHANGES) {
    return NextResponse.json(await resyncPayload(event, at, isManager, viewer.guestId), { headers: noStore });
  }

  const mediaViewer = { isManager: Boolean(viewer.ownerSession), guestId: viewer.guestId };
  // MED-8: the same hold-back the grid's SQL applies, which managers skip.
  const visible = changed.filter(
    (item) =>
      !item.deletedAt &&
      canViewMedia(item, mediaViewer, event) &&
      (mediaViewer.isManager || !videoHeldBack(item, mediaViewer)),
  );
  const visibleIds = new Set(visible.map((item) => item.id));
  // Only rows the phone could already hold. A photo uploaded and hidden since
  // the last poll was never sent, so naming it would only announce that it
  // exists. Ids are opaque and the content route 404s them either way.
  const removed = changed
    .filter((item) => !visibleIds.has(item.id) && item.createdAt <= since)
    .map((item) => item.id);

  const upserts = await withViewerReactions(
    await toGalleryMedia(
      visible.map((item) => ({ ...item, mine: viewer.guestId != null && item.guestId === viewer.guestId })),
      event.slug,
    ),
    event,
    reactorFor({ guestId: viewer.guestId, userId: viewer.ownerSession?.user?.id ?? null }),
  );

  // GRW-3: counts and the leaderboard move only when photos do, so they come
  // with a delta that carries something, never with an empty poll.
  const board = upserts.length > 0 || removed.length > 0 ? await challengeBoard(event, { guestId: viewer.guestId }) : undefined;
  return NextResponse.json({ at, upserts, removed, board }, { headers: noStore });
}

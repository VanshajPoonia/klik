import { and, eq, isNull } from "drizzle-orm";
import { db } from "./db";
import { media, type Event, type Media } from "./schema";
import { canViewMedia, videoHeldBack, type MediaViewer } from "./media-access";

/** The gallery cover for this viewer, or null when there is none to show them. */
export async function loadEventCover(event: Event, viewer: MediaViewer): Promise<Media | null> {
  if (!event.coverMediaId) return null;
  const [row] = await db
    .select()
    .from(media)
    .where(and(eq(media.id, event.coverMediaId), isNull(media.deletedAt)))
    .limit(1);
  if (!row) return null;
  // The same rule as a gallery tile, so a hidden, rejected or undeveloped photo is not the cover.
  if (!canViewMedia(row, viewer, event) || (!viewer.isManager && videoHeldBack(row, viewer))) return null;
  return row;
}

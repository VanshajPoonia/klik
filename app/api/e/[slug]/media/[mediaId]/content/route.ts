import { and, eq, isNull } from "drizzle-orm";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { findEventBySlug } from "@/lib/slugs";
import { events, media } from "@/lib/schema";
import { resolveEventViewer } from "@/lib/event-viewer";
import { playbackMimeType, r2 } from "@/lib/storage";
import { canViewMedia, videoHeldBack } from "@/lib/media-access";
import { cleanOriginalFor } from "@/lib/proof-access";
import { playsFromStream, signedManifestUrl } from "@/lib/stream";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ slug: string; mediaId: string }> },
) {
  const { slug, mediaId } = await params;
  const event = (await findEventBySlug(slug))?.event;
  if (!event) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const [item] = await db
    .select()
    .from(media)
    .where(and(eq(media.id, mediaId), eq(media.eventId, event.id)))
    .limit(1);
  if (!item) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const viewer = await resolveEventViewer(event);
  if (!viewer.access.allowed) {
    return NextResponse.json({ error: "Not authorized to view this item" }, { status: 403 });
  }
  // VEN-2: a kiosk takes photos and reads nothing back.
  if (viewer.kioskId) return NextResponse.json({ error: "Not on a kiosk" }, { status: 403 });
  // Trashed media stays viewable to event managers and to nobody else, so the
  // trash screen can show thumbnails of what is about to be restored. Guests
  // see a 404 exactly as if the row were gone, which from their side it is.
  if (item.deletedAt && !viewer.ownerSession) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  if (!viewer.ownerSession) {
    if (!viewer.guestId) {
      return NextResponse.json({ error: "Join the gallery to view media" }, { status: 401 });
    }
    // Same rule the grid query uses, from the same module, because a photo the
    // grid hides must not be served by its direct URL. 404 rather than 403: a
    // 403 confirms the photo exists, which for a hidden photo is already a
    // disclosure.
    if (!canViewMedia(item, { isManager: false, guestId: viewer.guestId }, event)) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
  }

  // ?poster=1 serves the still extracted at upload time instead of the video
  // itself, and ?thumb=1 the small grid rendition. Both go through this same
  // route so they inherit every access check above: a thumbnail of a private
  // gallery is still that gallery's content. ?thumb=1 is what a grid tile falls
  // back to when its signed URL has expired, so it degrades to the poster or the
  // photo itself rather than failing when no thumbnail has been made yet.
  const searchParams = new URL(request.url).searchParams;
  const stillKey =
    searchParams.get("thumb") === "1"
      ? (item.thumbPathname ?? (item.kind === "video" ? item.posterPathname : null))
      : searchParams.get("poster") === "1"
        ? item.posterPathname
        : null;
  if (stillKey) {
    const stillUrl = await getSignedUrl(
      r2,
      new GetObjectCommand({
        Bucket: process.env.R2_BUCKET_NAME,
        Key: stillKey,
        ResponseContentType: "image/jpeg",
        ResponseContentDisposition: "inline",
      }),
      { expiresIn: 60 * 60 },
    );
    return NextResponse.redirect(stillUrl, {
      status: 307,
      headers: { "Cache-Control": "private, no-store" },
    });
  }

  // OPS-1: the Stream copy, behind a token signed here, after every check
  // above. Its renditions carry no metadata, so a video whose location could
  // not be removed (MED-8) plays this way for everyone; one still being
  // cleaned has no copy yet.
  if (searchParams.get("hls") === "1") {
    const manifest =
      item.kind === "video" && playsFromStream(item) && item.metadataState !== "pending"
        ? await signedManifestUrl(item.streamUid!)
        : null;
    if (!manifest) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.redirect(manifest, { status: 307, headers: { "Cache-Control": "private, no-store" } });
  }

  // MED-8: a video still being cleaned of its location, or that could not be,
  // plays only for the guest who filmed it.
  if (videoHeldBack(item, { isManager: Boolean(viewer.ownerSession), guestId: viewer.guestId })) {
    return NextResponse.json({ error: "This video is still being prepared. Try again in a minute." }, { status: 409 });
  }

  // A photo is one request, so a 60-second URL is plenty. Video is not: the
  // browser follows this redirect once, then issues range requests against the
  // resolved URL for the rest of playback, for buffering and for every seek.
  // With a 60-second signature those range requests start returning 403 from R2
  // one minute in, so any clip longer than that died mid-playback, and seeking
  // back into a watched video failed outright. The window has to cover a
  // plausible viewing session instead.
  //
  // The cost of the longer window is that the resolved URL is a bearer token
  // for that object while it lives, so it stays well short of the gallery
  // session and is still far tighter than making the bucket public.
  const isVideo = item.kind === "video";
  const contentUrl = await getSignedUrl(
    r2,
    new GetObjectCommand({
      Bucket: process.env.R2_BUCKET_NAME,
      // MED-10: clean for the photographer alone while a proof is locked.
      Key: cleanOriginalFor(item, viewer.ownerSession?.user?.id) ?? item.blobPathname,
      ResponseContentType: playbackMimeType(item.mimeType, searchParams.get("as")),
      ResponseContentDisposition: "inline",
    }),
    { expiresIn: isVideo ? 6 * 60 * 60 : 60 },
  );

  return NextResponse.redirect(contentUrl, {
    status: 307,
    headers: { "Cache-Control": "private, no-store" },
  });
}

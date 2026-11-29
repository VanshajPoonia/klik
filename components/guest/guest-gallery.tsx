"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import Image from "next/image";
import dynamic from "next/dynamic";
import { nanoid } from "nanoid";
import { Camera, Check, CheckCircle2, ChevronLeft, Circle, EyeOff, Eye, FolderInput, Heart, ImagePlus, Layers, Link2, MessageCircle, Play, Printer, Stamp, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PasswordInput } from "@/components/ui/password-input";
import { InvitePeople } from "@/components/share/invite-people";
import { inFolderOrder } from "@/lib/folder-order";
import type { PublicEvent } from "@/lib/events";
import { ensureContrast, readableOn } from "@/lib/color";
import { galleryContentTheme } from "@/components/guest/gallery-theme";
import { LanguageSwitch, useGuestCopy } from "@/components/guest/guest-copy";
import { formatDuration } from "@/lib/video-poster";
import { uploadToGallery } from "@/lib/upload-client";
import { UploadTray } from "@/components/upload/upload-tray";
import { useUploadQueue } from "@/components/upload/use-upload-queue";
import { AddToHomeScreen } from "@/components/guest/add-to-home-screen";
import { LookHero } from "@/components/guest/look-hero";
import { eventTemplate } from "@/lib/gallery-templates";
import type { PendingUploads } from "@/components/guest/media-share-panel";
import type { AddedEvent } from "@/lib/upload-queue/page-queue";
import {
  VIEW_ENHANCE_FILTER,
  getEnhancePreference,
  getEnhancePreferenceOnServer,
  setEnhancePreference,
  subscribeEnhancePreference,
} from "@/lib/enhance-view";
import { Lightbox } from "@/components/guest/lightbox";
import type { CapturedItem } from "@/components/guest/camera-capture";
import { encodeMediaCursor } from "@/lib/media-cursor";
import { mergeGalleryChanges } from "@/lib/gallery-sync";
import { childrenOf, flattenFolders, folderPath, inFolder } from "@/lib/folder-tree";
import type { ChallengeBoard } from "@/lib/challenges";
import type { GallerySearchPayload } from "@/lib/search";
import { GallerySearchBar, useGallerySearch } from "@/components/media/gallery-search";
import { PrintCartSheet, usePrintCart } from "@/components/guest/print-cart";

/** MED-4: a folder as the gallery holds it. See `galleryFolderPayload`. */
interface GalleryFolder {
  id: string;
  name: string;
  parentId: string | null;
  position: number;
  createdAt: string;
  /** Something a guest can see is in it. Only filled folders get a tab. */
  filled: boolean;
}

/** AI-1: a stretch of the event, worked out from when photos were taken. */
interface GalleryMoment {
  id: string;
  name: string;
  count: number;
}

// The camera carries the looks engine and its pixel passes. Most guests never
// open it, so it stays out of the initial bundle until they do.
const CameraCapture = dynamic(
  () => import("@/components/guest/camera-capture").then((m) => m.CameraCapture),
  { ssr: false },
);

interface MediaItem {
  id: string;
  /** Signed, direct from R2. See lib/media-urls.ts. Absent on items from an
   *  older deployment's payload, which is why every use falls back. */
  src?: string | null;
  thumbSrc?: string | null;
  posterSrc?: string | null;
  posterUrl?: string | null;
  durationS?: number | null;
  kind: "photo" | "video";
  status: "pending" | "approved" | "rejected";
  visibility: "gallery" | "private" | "link";
  blobUrl: string;
  albumId: string | null;
  /** MED-16: its place in its folder, when the hosts arranged it. */
  folderPosition?: number | null;
  mine: boolean;
  /** Date over RSC, ISO string over JSON - normalize before using. */
  createdAt: string | Date;
  /** MED-9. Absent on payloads from before it shipped. */
  reactionCount?: number;
  commentCount?: number;
  reacted?: boolean;
  /** AI-1. The moment it was taken in, and the burst it stacks under. */
  momentId?: string | null;
  burstId?: string | null;
  /** GRW-3. The challenge it was taken for. */
  challengeId?: string | null;
  /** MED-10. A watermarked proof. */
  proof?: boolean;
  /** MED-11. Their own, hidden by them, so they may show it again. */
  hiddenByMe?: boolean;
}

interface PendingUpload {
  file: File;
  /** Set when the file is already at final size and quality (camera captures),
   * letting the uploader skip a redundant decode/re-encode. */
  prepared?: { width: number; height: number };
  /** GRW-3: taken from a challenge card. */
  challengeId?: string | null;
  /** CAM-1: when the in-app camera took it. */
  capturedAt?: string;
}

const MAX_FILES_PER_PICK = 20;
const PAGE_SIZE = 60;

// Polling backs off while nothing happens and snaps back the moment something
// does. Two hundred phones at a fixed 8 seconds is 1,500 requests a minute
// against a gallery where, most of the evening, nothing new has arrived.
const POLL_FAST_MS = 8_000;
const POLL_SLOW_MS = 60_000;

/**
 * An image that falls back to the authorized route when its signed URL fails,
 * which is what happens to a gallery left open past the signing window. Keyed
 * on the primary URL by its caller, so a new URL starts a fresh attempt.
 */
function FallbackImage({
  primary,
  fallback,
  ...props
}: Omit<React.ComponentProps<typeof Image>, "src"> & { primary: string; fallback: string }) {
  const [src, setSrc] = useState(primary);
  return (
    <Image
      {...props}
      src={src}
      alt={props.alt}
      onError={() => {
        if (src !== fallback) setSrc(fallback);
      }}
    />
  );
}

/** AI-2: the search route answers with gallery items in the grid's own shape. */
const searchItems = (json: unknown) => (json as { media?: MediaItem[] }).media ?? [];

export function GuestGallery({
  event,
  isOwner,
  initialMedia,
  syncedAt,
  folders: initialFolders = [],
  canMakeFolders = false,
  moments: initialMoments = [],
  coverUrl = null,
  canSlideshow = false,
  showBranding = true,
  referralHref = null,
  maxVideoSeconds,
  galleryFull = false,
  disposable = null,
  signedIn = false,
  otherGalleries = 0,
  canModerateComments = false,
  linked = null,
  linkedMissing = false,
  board: initialBoard = null,
  proofs = null,
  keepPhotoDetails = false,
  search: initialSearch = null,
  prints = false,
}: {
  event: PublicEvent;
  isOwner: boolean;
  initialMedia: MediaItem[];
  /** When the server read `initialMedia`. The first poll asks what changed since. */
  syncedAt: string;
  folders?: GalleryFolder[];
  /** MED-15: a guest may start a folder when filing their own photos. */
  canMakeFolders?: boolean;
  moments?: GalleryMoment[];
  coverUrl?: string | null;
  canSlideshow?: boolean;
  showBranding?: boolean;
  /** GRW-5: the host's referral link, behind the "made with Klik" line. */
  referralHref?: string | null;
  maxVideoSeconds: number;
  /** PAY-7: storage is used up, so uploads are off and the guest is told why. */
  galleryFull?: boolean;
  /** CAM-4: this event is a disposable camera, and this is the guest's roll. */
  disposable?: { shotsPerGuest: number; shotsLeft: number; developsAt: string | null; developed: boolean } | null;
  /** ACC-4: whether this guest is signed in, which only changes one line of copy. */
  signedIn?: boolean;
  /** Other galleries this browser has joined, which "Your galleries" leads back to. */
  otherGalleries?: number;
  /** MED-9: a team member whose role may hide comments. */
  canModerateComments?: boolean;
  /** CAM-3: the photo a shared link points at, opened on arrival. */
  linked?: MediaItem | null;
  /** The link pointed at something this viewer cannot see, or that is gone. */
  linkedMissing?: boolean;
  /** GRW-3: the host's photo challenges, their counts, and the leaderboard. */
  board?: ChallengeBoard | null;
  /**
   * MED-10: this team member may upload watermarked proofs. `label` is their
   * watermark's words, or null when they have not made one yet.
   */
  proofs?: { label: string | null } | null;
  /** MED-8: the team's JPEGs go up as shot, for the host's "keep camera details". */
  keepPhotoDetails?: boolean;
  /** AI-2, AI-4: whether the gallery can be searched, its scenes and smart folders. */
  search?: GallerySearchPayload | null;
  /** GRW-6: prints are on for Klik and for this gallery. */
  prints?: boolean;
}) {
  // TRS-3: the guest's language, chosen by the page.
  const { t, locale } = useGuestCopy();
  // The server's count. What the guest sees also takes off shots still in the
  // upload queue on this phone, which the server has not heard of yet.
  const [shotsOnServer, setShotsOnServer] = useState(disposable?.shotsLeft ?? 0);
  // MED-9. Held as state because the host can switch either on while phones
  // are open; the change sync brings the new values with its resync.
  const [features, setFeatures] = useState({
    reactions: event.reactionsEnabled,
    comments: event.commentsEnabled,
  });
  // A disposable is shot in the moment, so guests use the camera and not their
  // camera roll. The host can still add from anywhere.
  const cameraOnly = Boolean(disposable) && !isOwner;
  // A single accumulating, always-sorted list: new arrivals are prepended via
  // a `since` cursor (never re-polls a fixed window, so nothing can be pushed
  // out of it by new uploads), older history is appended via loadMore below.
  // Growing both ends independently this way means there's no seam between a
  // "live head" and a "frozen tail" for an upload to fall through.
  const [items, setItems] = useState<MediaItem[]>(initialMedia);
  const [cursor, setCursor] = useState<string | null>(
    initialMedia.length === PAGE_SIZE
      ? encodeMediaCursor(initialMedia[PAGE_SIZE - 1])
      : null,
  );
  const [hasMore, setHasMore] = useState(initialMedia.length === PAGE_SIZE);

  // Items that were already in the gallery when it loaded (or arrived as older
  // history). Only genuinely new arrivals get the camera-flash entrance.
  const [settledIds, setSettledIds] = useState(
    () => new Set(initialMedia.map((item) => item.id)),
  );

  const [notice, setNotice] = useState<string | null>(
    linkedMissing ? t.gallery.linkedMissing : null,
  );
  const [cameraOpen, setCameraOpen] = useState(false);
  // Tracked by id, not position: new photos stream in at the head every poll,
  // which would otherwise shift the open item out from under the viewer.
  const [lightboxId, setLightboxId] = useState<string | null>(linked?.id ?? null);
  /**
   * Viewer-side enhancement, on by default, stored per browser. Subscribed to
   * rather than read into state, so there is no render with the wrong value
   * before an effect corrects it.
   */
  const enhanced = useSyncExternalStore(
    subscribeEnhancePreference,
    getEnhancePreference,
    getEnhancePreferenceOnServer,
  );
  // Grid tiles get the cheap GPU approximation. A hundred of them are on screen
  // at once, so the per-image histogram pass belongs in the lightbox, not here.
  const gridFilter = enhanced ? VIEW_ENHANCE_FILTER : undefined;
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreFailed, setLoadMoreFailed] = useState(false);
  // MED-4. Kept fresh by the sync, which sends folders whenever they or what
  // is in them may have changed.
  const [folders, setFolders] = useState<GalleryFolder[]>(initialFolders);
  const [chosenFolderId, setChosenFolderId] = useState<string | null>(null);
  const [moments, setMoments] = useState<GalleryMoment[]>(initialMoments);
  const [chosenMomentId, setChosenMomentId] = useState<string | null>(null);
  // AI-2, AI-4. While a search or scene is open, it is the grid.
  const gallerySearch = useGallerySearch<MediaItem>({
    endpoint: `/api/e/${event.slug}/search`,
    initial: initialSearch,
    toItems: searchItems,
  });
  const { applyChanges: applySearchChanges, setPayload: setSearchPayload } = gallerySearch;
  // GRW-6. Kept on this phone until paid.
  const printCart = usePrintCart(event.id);
  const [printSheetOpen, setPrintSheetOpen] = useState(false);
  const [printNotice, setPrintNotice] = useState(false);
  useEffect(() => {
    // Back from a checkout that was not finished.
    const url = new URL(window.location.href);
    if (url.searchParams.get("prints") !== "cancelled") return;
    url.searchParams.delete("prints");
    window.history.replaceState(window.history.state, "", url);
    const timer = window.setTimeout(() => setPrintNotice(true), 0);
    return () => window.clearTimeout(timer);
  }, []);
  const [uploadAlbumId, setUploadAlbumId] = useState<string>("");
  // GRW-3. Kept fresh by the sync, which sends it with any change to photos.
  const [board, setBoard] = useState<ChallengeBoard>(initialBoard ?? { challenges: [], done: [], leaderboard: null });
  // Ticks earned on this phone since the board was last sent.
  const [doneHere, setDoneHere] = useState<ReadonlySet<string>>(() => new Set());
  const [chosenChallengeId, setChosenChallengeId] = useState<string | null>(null);
  // The card a camera or file picker was opened from. A ref, not state: it is
  // read once, when the files come back, and must not tag the next upload.
  const challengeRef = useRef<string | null>(null);
  const challengeInputRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);

  // Read inside async callbacks, which must see the latest values without
  // being re-created on every change.
  const hasMoreRef = useRef(hasMore);
  useEffect(() => {
    hasMoreRef.current = hasMore;
  }, [hasMore]);
  const syncNow = useRef<() => void>(() => {});

  const applyChanges = useCallback((upserts: MediaItem[], removed: string[]) => {
    setItems((current) => mergeGalleryChanges(current, upserts, removed, hasMoreRef.current));
    applySearchChanges(upserts, removed);
    // MED-4: a photo everyone can see, landing in a folder whose tab is hidden
    // for being empty, fills it and every folder above it.
    const landed = upserts
      .filter((item) => item.albumId && item.status === "approved" && item.visibility === "gallery")
      .map((item) => item.albumId as string);
    if (landed.length > 0) {
      setFolders((current) => {
        const fill = new Set(landed.flatMap((id) => folderPath(current, id).map((folder) => folder.id)));
        return current.some((folder) => fill.has(folder.id) && !folder.filled)
          ? current.map((folder) => (fill.has(folder.id) ? { ...folder, filled: true } : folder))
          : current;
      });
    }
  }, [applySearchChanges]);

  /** Starts over from the first page, for when a delta would not be honest:
   *  the host changed a setting, or too much changed at once. */
  const reloadFirstPage = useCallback(async () => {
    const res = await fetch(`/api/e/${event.slug}/media?limit=${PAGE_SIZE}`, { cache: "no-store" });
    if (!res.ok) return;
    const json: { media: MediaItem[]; nextCursor: string | null } = await res.json();
    setItems(json.media);
    setSettledIds((current) => new Set([...current, ...json.media.map((item) => item.id)]));
    setCursor(json.nextCursor ?? null);
    setHasMore(Boolean(json.nextCursor));
  }, [event.slug]);

  // Asks the server what changed since the last answer. The quiet case costs
  // the server one event read, so the expensive part only runs when something
  // actually moved. Paused while the tab is hidden, and run at once on return,
  // which is when someone glancing back at their phone expects it to be fresh.
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let inFlight = false;
    let delay = POLL_FAST_MS;
    let since = syncedAt;

    const schedule = () => {
      if (cancelled) return;
      clearTimeout(timer);
      timer = setTimeout(poll, delay);
    };

    async function poll() {
      if (cancelled || inFlight || document.visibilityState === "hidden") return;
      inFlight = true;
      try {
        const res = await fetch(
          `/api/e/${event.slug}/media/changes?since=${encodeURIComponent(since)}`,
          { cache: "no-store" },
        );
        if (!res.ok) {
          // Access ended or the event is gone. Keep what is on screen and ask
          // rarely, rather than hammering a door that is now closed.
          delay = POLL_SLOW_MS;
          return;
        }
        const data: {
          at: string;
          resync?: boolean;
          upserts?: MediaItem[];
          removed?: string[];
          features?: { reactions: boolean; comments: boolean };
          folders?: GalleryFolder[];
          moments?: GalleryMoment[];
          board?: ChallengeBoard;
          search?: GallerySearchPayload;
        } = await res.json();
        if (data.search) setSearchPayload(data.search);
        if (data.folders) setFolders(data.folders);
        if (data.board) setBoard(data.board);
        if (data.moments) setMoments(data.moments);
        if (data.resync) {
          if (data.features) setFeatures(data.features);
          await reloadFirstPage();
          delay = POLL_FAST_MS;
        } else {
          const upserts = data.upserts ?? [];
          const removed = data.removed ?? [];
          if (upserts.length > 0 || removed.length > 0) {
            applyChanges(upserts, removed);
            delay = POLL_FAST_MS;
          } else {
            delay = Math.min(POLL_SLOW_MS, Math.round(delay * 1.5));
          }
        }
        since = data.at;
      } catch {
        delay = Math.min(POLL_SLOW_MS, delay * 2);
      } finally {
        inFlight = false;
        schedule();
      }
    }

    syncNow.current = () => {
      delay = POLL_FAST_MS;
      clearTimeout(timer);
      void poll();
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") syncNow.current();
    };
    document.addEventListener("visibilitychange", onVisibility);
    schedule();

    return () => {
      cancelled = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [applyChanges, event.slug, reloadFirstPage, setSearchPayload, syncedAt]);

  /**
   * OPS-3: every pick goes into the upload queue, which keeps the files on this
   * phone until they are in the gallery and survives the wifi dropping, the
   * screen locking and the tab closing. This hears each one land, from this
   * page or from whatever else on the phone sent it.
   */
  const onUploaded = useCallback(
    ({ media: landed }: AddedEvent) => {
      // Shown straight away from the registration response rather than
      // waiting for the next poll, so the uploader sees their own photo land.
      if (landed) applyChanges([landed as MediaItem], []);
      // The tick shows now, not at the next sync. Only if the server kept the
      // challenge, which it drops when the host removed it meanwhile.
      const kept = (landed as MediaItem | null)?.challengeId;
      if (kept) setDoneHere((current) => (current.has(kept) ? current : new Set(current).add(kept)));
      if (disposable && !isOwner) setShotsOnServer((left) => Math.max(0, left - 1));
      syncNow.current();
    },
    [applyChanges, disposable, isOwner],
  );
  // MED-10: remembered per event on this device, off until switched on.
  const proofKey = `klik_proofs_${event.id}`;
  const [proofMode, setProofMode] = useState(false);
  useEffect(() => {
    if (!proofs?.label) return;
    let saved = false;
    try {
      saved = window.localStorage.getItem(proofKey) === "1";
    } catch {
      // Storage blocked: it starts off each visit.
    }
    if (saved) {
      const timer = window.setTimeout(() => setProofMode(true), 0);
      return () => window.clearTimeout(timer);
    }
  }, [proofKey, proofs?.label]);
  const sendingProofs = Boolean(proofs?.label) && proofMode;
  const uploads = useUploadQueue(
    {
      eventId: event.id,
      slug: event.slug,
      albumId: uploadAlbumId || null,
      maxVideoSeconds,
      proof: sendingProofs,
      keepDetails: keepPhotoDetails && isOwner,
    },
    onUploaded,
  );
  const { enqueue, clear: clearUploads } = uploads;
  // What this phone added that is not in the gallery yet, so sharing can say so.
  const notYetIn = uploads.items.filter((item) => item.status !== "refused");
  const notYetInVideos = notYetIn.filter((item) => item.kind === "video").length;
  const pendingUploads: PendingUploads | null =
    notYetIn.length === 0
      ? null
      : {
          count: notYetIn.length,
          kind: notYetInVideos === 0 ? "photo" : notYetInVideos === notYetIn.length ? "video" : "mixed",
          preparing: notYetIn.some((item) => item.status === "preparing"),
        };
  const shotsLeft = Math.max(0, shotsOnServer - uploads.items.filter((item) => item.status !== "refused").length);

  const uploadFiles = useCallback(
    (chosen: PendingUpload[]) => {
      // MED-10: a video cannot carry a watermark yet, so it is not sent
      // unmarked while proofs are on. Said, so it is not a silent drop.
      const picked = sendingProofs ? chosen.filter((upload) => !upload.file.type.startsWith("video/")) : chosen;
      const skippedVideos = chosen.length - picked.length;
      if (picked.length === 0) {
        if (skippedVideos > 0) setNotice(t.gallery.videosNotWatermarked);
        return;
      }
      const batch = picked.slice(0, MAX_FILES_PER_PICK);
      setNotice(
        picked.length > batch.length
          ? t.gallery.addedFirst(batch.length, picked.length)
          : skippedVideos > 0
            ? t.gallery.leftOutVideos(skippedVideos)
            : null,
      );
      void enqueue(batch).catch(() => setNotice(t.gallery.couldNotAdd));
    },
    [enqueue, sendingProofs, t],
  );

  const handleFiles = useCallback(
    (files: FileList | null, challengeId: string | null = null) => {
      if (!files) return;
      uploadFiles(Array.from(files).map((file) => ({ file, challengeId })));
    },
    [uploadFiles],
  );

  const loadMore = useCallback(async () => {
    if (loadingMore || !cursor) return;
    setLoadingMore(true);
    setLoadMoreFailed(false);
    try {
      const res = await fetch(
        `/api/e/${event.slug}/media?limit=${PAGE_SIZE}&cursor=${encodeURIComponent(cursor)}`,
      );
      if (!res.ok) throw new Error("Failed to load more");
      const json: { media: MediaItem[]; nextCursor: string | null } = await res.json();
      setSettledIds((current) => {
        const next = new Set(current);
        for (const item of json.media ?? []) next.add(item.id);
        return next;
      });
      setItems((current) => {
        const seen = new Set(current.map((item) => item.id));
        const older = (json.media ?? []).filter((item) => !seen.has(item.id));
        return [...current, ...older];
      });
      setCursor(json.nextCursor ?? null);
      setHasMore(Boolean(json.nextCursor));
    } catch {
      // The cursor stays put, so the retry button asks for this same page.
      setLoadMoreFailed(true);
    } finally {
      setLoadingMore(false);
    }
  }, [cursor, event.slug, loadingMore]);

  useEffect(() => {
    const node = sentinelRef.current;
    if (!node || !hasMore || loadMoreFailed) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) void loadMore();
      },
      { rootMargin: "400px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasMore, loadMore, loadMoreFailed]);

  /** MED-6: a guest deletes one of their own uploads. Erased on the server,
   *  so it is gone from every phone at the next poll as well as this one. */
  const deleteOwn = useCallback(
    async (mediaId: string): Promise<string | null> => {
      const res = await fetch(`/api/e/${event.slug}/media/${mediaId}`, { method: "DELETE" });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        return body.error ?? t.gallery.deleteFailed;
      }
      setItems((current) => current.filter((item) => item.id !== mediaId));
      setLightboxId(null);
      return null;
    },
    [event.slug, t],
  );

  /** TRS-1: reports one photo. If the report hid it, the next poll takes it off
   *  this phone like every other, after the reporter has seen the thank-you. */
  const reportItem = useCallback(
    async (mediaId: string, reason: string, note: string): Promise<string | null> => {
      const res = await fetch(`/api/e/${event.slug}/media/${mediaId}/report`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason, note: note || undefined }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) return body.error ?? t.gallery.reportFailed;
      return null;
    },
    [event.slug, t],
  );

  /**
   * MED-9: hearts or un-hearts, on screen at once and on the server after. The
   * server's count wins when it answers, since others are hearting too; a
   * failure puts the heart back where it was.
   */
  const react = useCallback(
    async (mediaId: string, on: boolean) => {
      const patch = (fields: (item: MediaItem) => Partial<MediaItem>) =>
        setItems((current) => current.map((item) => (item.id === mediaId ? { ...item, ...fields(item) } : item)));
      patch((item) => ({
        reacted: on,
        reactionCount: Math.max(0, (item.reactionCount ?? 0) + (on ? 1 : -1) * (item.reacted === on ? 0 : 1)),
      }));
      const res = await fetch(`/api/e/${event.slug}/media/${mediaId}/reaction`, { method: on ? "PUT" : "DELETE" }).catch(
        () => null,
      );
      if (res?.ok) {
        const body: { reacted: boolean; count: number } = await res.json();
        patch(() => ({ reacted: body.reacted, reactionCount: body.count }));
      } else {
        // Only undoes what the optimistic step did, if it is still showing.
        patch((item) =>
          item.reacted === on
            ? { reacted: !on, reactionCount: Math.max(0, (item.reactionCount ?? 0) + (on ? -1 : 1)) }
            : {},
        );
      }
    },
    [event.slug],
  );

  const setCommentCount = useCallback((mediaId: string, count: number) => {
    setItems((current) =>
      current.map((item) => (item.id === mediaId && item.commentCount !== count ? { ...item, commentCount: count } : item)),
    );
  }, []);

  /**
   * CAM-2: an edited copy goes up through the ordinary upload path as a new
   * photo that points at the original, so compression, quotas and moderation
   * all apply, and it is opened in the viewer once it lands. The moment tabs
   * go back to "any time" first: the copy is placed in its moment by a job a
   * moment later, and must not vanish from the viewer meanwhile.
   */
  const saveEdit = useCallback(
    async (original: { id: string }, edited: Blob): Promise<string | null> => {
      const source = items.find((item) => item.id === original.id);
      const registered = await uploadToGallery({
        eventId: event.id,
        slug: event.slug,
        mediaId: nanoid(),
        file: new File([edited], `edited-${original.id}.jpg`, { type: edited.type || "image/jpeg" }),
        albumId: source?.albumId ?? null,
        challengeId: source?.challengeId ?? null,
        derivedFromId: original.id,
        maxVideoSeconds,
      });
      const added = registered.media as MediaItem | undefined;
      if (!added) return null;
      applyChanges([added], []);
      setChosenMomentId(null);
      setLightboxId(added.id);
      syncNow.current();
      return added.id;
    },
    [applyChanges, event.id, event.slug, items, maxVideoSeconds],
  );

  /** CAM-2: the original, taken down after an edit, without leaving the viewer. */
  const removeOriginal = useCallback(
    async (mediaId: string): Promise<string | null> => {
      const res = await fetch(`/api/e/${event.slug}/media/${mediaId}`, { method: "DELETE" });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        return body.error ?? t.gallery.removeFailed;
      }
      setItems((current) => current.filter((item) => item.id !== mediaId));
      return null;
    },
    [event.slug, t],
  );

  /** GRW-3: opens the camera or the picker for one challenge card. */
  const startChallenge = useCallback((challengeId: string, from: "camera" | "library") => {
    challengeRef.current = challengeId;
    if (from === "camera") setCameraOpen(true);
    else challengeInputRef.current?.click();
  }, []);

  const [leaving, setLeaving] = useState<"idle" | "confirm" | "working">("idle");
  const [leaveError, setLeaveError] = useState<string | null>(null);
  /** Everything this guest added, and their name, erased in one go. The Privacy
   *  Policy promises it; the cookie is cleared, so the page returns to the
   *  entry sheet as a stranger would see it. */
  const removeEverythingMine = useCallback(async () => {
    setLeaving("working");
    setLeaveError(null);
    const res = await fetch(`/api/e/${event.slug}/me`, { method: "DELETE" });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      setLeaveError(body.error ?? t.gallery.removeAllFailed);
      setLeaving("confirm");
      return;
    }
    // Nothing still waiting on this phone goes up after they asked for everything to go.
    await clearUploads().catch(() => {});
    window.location.reload();
  }, [clearUploads, event.slug, t]);

  // MED-11: a guest arranging what they uploaded. Selecting is only ever over
  // their own; everyone else's tiles fade and do nothing while it is on.
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [arranging, setArranging] = useState(false);
  const [madeLink, setMadeLink] = useState<{
    id: string;
    url: string;
    count: number;
    expiresAt: string | null;
    locked: boolean;
    inviteOnly: boolean;
    invited: number;
  } | null>(null);
  const [linkCopied, setLinkCopied] = useState(false);
  // MED-15: naming a new folder for what they picked.
  const [newFolder, setNewFolder] = useState<{ name: string; busy: boolean; error: string | null } | null>(null);
  // The limits on the link just made: an end and a password, set after making it.
  const [limitOpen, setLimitOpen] = useState(false);
  const [limitDays, setLimitDays] = useState<1 | 7 | 30 | null>(null);
  const [limitPassword, setLimitPassword] = useState("");
  const [limitBusy, setLimitBusy] = useState(false);
  const [limitNote, setLimitNote] = useState<{ error: boolean; text: string } | null>(null);
  const [linksOpen, setLinksOpen] = useState(false);
  const [myLinks, setMyLinks] = useState<
    Array<{
      id: string;
      url: string;
      count: number;
      off: boolean;
      expiresAt: string | null;
      locked: boolean;
      inviteOnly: boolean;
      invited: number;
    }> | null
  >(null);
  const hasMine = !isOwner && items.some((item) => item.mine);
  const stopSelecting = useCallback(() => {
    setSelecting(false);
    setSelectedIds(new Set());
    setNewFolder(null);
  }, []);
  const toggleSelected = useCallback((id: string) => {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  /** Hide, show or file the guest's own uploads, and show the result at once. */
  const arrange = useCallback(
    async (body: { action: "hide" | "show" | "move"; ids?: string[]; all?: true; albumId?: string | null }) => {
      setArranging(true);
      setNotice(null);
      try {
        const res = await fetch(`/api/e/${event.slug}/me/media`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          setNotice(data.error ?? t.gallery.arrangeFailed);
          return;
        }
        const changed = new Set<string>(data.changed ?? []);
        setItems((current) =>
          current.map((item) => {
            if (!changed.has(item.id)) return item;
            if (body.action === "hide") return { ...item, visibility: "private", hiddenByMe: true };
            if (body.action === "show") return { ...item, visibility: "gallery", hiddenByMe: false };
            return { ...item, albumId: body.albumId ?? null };
          }),
        );
        const done =
          body.action === "hide"
            ? t.gallery.hiddenNotice(changed.size)
            : body.action === "show"
              ? t.gallery.shownNotice(changed.size)
              : t.gallery.movedNotice(changed.size);
        const skipped = (data.skipped ?? []).length;
        setNotice(skipped > 0 ? `${done} ${t.gallery.skippedNotice(skipped)}` : done);
        stopSelecting();
      } catch {
        setNotice(t.common.noConnection);
      } finally {
        setArranging(false);
      }
    },
    [event.slug, stopSelecting, t],
  );

  /** MED-15: makes the folder, then files what they picked into it. */
  const makeFolderAndMove = useCallback(async () => {
    if (!newFolder || newFolder.busy) return;
    const name = newFolder.name.trim();
    if (!name) {
      setNewFolder({ ...newFolder, error: t.gallery.newFolderErrors.no_name });
      return;
    }
    setNewFolder({ ...newFolder, busy: true, error: null });
    try {
      const res = await fetch(`/api/e/${event.slug}/me/folders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setNewFolder({ name, busy: false, error: t.gallery.newFolderErrors[data.code] ?? data.error ?? t.gallery.arrangeFailed });
        return;
      }
      const folder = data.folder as GalleryFolder;
      setFolders((current) => [...current, { ...folder, filled: true }]);
      setNewFolder(null);
      await arrange({ action: "move", ids: [...selectedIds], albumId: folder.id });
    } catch {
      setNewFolder({ name, busy: false, error: t.common.noConnection });
    }
  }, [arrange, event.slug, newFolder, selectedIds, t]);

  /** The sheet for one of their links: one just made, or one from Your links. */
  const openLinkSheet = useCallback((link: NonNullable<typeof madeLink>) => {
    setLinkCopied(false);
    setLimitOpen(false);
    setLimitDays(null);
    setLimitPassword("");
    setLimitNote(null);
    setMadeLink(link);
  }, []);

  /** A share link to what they picked, made by them and turned off by them. */
  const makeLink = useCallback(async () => {
    setArranging(true);
    setNotice(null);
    try {
      const res = await fetch(`/api/e/${event.slug}/me/shares`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: [...selectedIds] }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setNotice(data.error ?? t.gallery.arrangeFailed);
        return;
      }
      openLinkSheet({ id: data.id, url: data.url, count: data.count, expiresAt: null, locked: false, inviteOnly: false, invited: 0 });
      setMyLinks(null);
      stopSelecting();
    } catch {
      setNotice(t.common.noConnection);
    } finally {
      setArranging(false);
    }
  }, [event.slug, openLinkSheet, selectedIds, stopSelecting, t]);

  const saveLimits = useCallback(async () => {
    if (!madeLink) return;
    const password = limitPassword.trim();
    if (password && password.length < 4) {
      setLimitNote({ error: true, text: t.gallery.linkPasswordShort });
      return;
    }
    setLimitBusy(true);
    setLimitNote(null);
    try {
      const res = await fetch(`/api/e/${event.slug}/me/shares`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: madeLink.id, expiresInDays: limitDays, password: password || null }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setLimitNote({ error: true, text: data.code === "password_short" ? t.gallery.linkPasswordShort : t.gallery.arrangeFailed });
        return;
      }
      setMadeLink((current) => (current ? { ...current, expiresAt: data.expiresAt ?? null, locked: Boolean(data.locked) } : current));
      setLimitNote({ error: false, text: t.gallery.limitsSaved });
      setMyLinks(null);
    } catch {
      setLimitNote({ error: true, text: t.common.noConnection });
    } finally {
      setLimitBusy(false);
    }
  }, [event.slug, limitDays, limitPassword, madeLink, t]);

  /** "Ends 25 Oct", "Ended", "Needs a password", "For 3 people", for a link's line. */
  const linkLimits = useCallback(
    (link: { expiresAt: string | null; locked: boolean; inviteOnly?: boolean; invited?: number }) => {
      const parts: string[] = [];
      if (link.inviteOnly) parts.push(t.gallery.linkForPeople(link.invited ?? 0));
      if (link.expiresAt) {
        const ends = new Date(link.expiresAt);
        parts.push(
          ends.getTime() <= Date.now()
            ? t.gallery.linkEnded
            : t.gallery.linkEndsOn(ends.toLocaleDateString(locale === "es" ? "es-US" : "en-US", { day: "numeric", month: "short" })),
        );
      }
      if (link.locked) parts.push(t.gallery.linkLocked);
      return parts;
    },
    [locale, t],
  );

  const loadMyLinks = useCallback(async () => {
    const res = await fetch(`/api/e/${event.slug}/me/shares`, { cache: "no-store" }).catch(() => null);
    if (!res?.ok) return;
    const data = await res.json().catch(() => ({ links: [] }));
    setMyLinks(data.links ?? []);
  }, [event.slug]);

  // Tabs are for folders with something in them; a folder that empties or
  // goes away under someone browsing it drops them back to everything.
  const tabFolders = folders.filter((folder) => folder.filled);
  const activeFolderId = chosenFolderId && tabFolders.some((folder) => folder.id === chosenFolderId) ? chosenFolderId : null;
  const activePath = folderPath(tabFolders, activeFolderId);
  const activeMomentId =
    chosenMomentId && moments.some((moment) => moment.id === chosenMomentId) ? chosenMomentId : null;
  // MED-16: a folder in the hosts' order, where they gave one.
  const inFolderItems = activeFolderId ? inFolderOrder(inFolder(items, tabFolders, activeFolderId)) : items;
  const inMomentItems = activeMomentId
    ? inFolderItems.filter((item) => item.momentId === activeMomentId)
    : inFolderItems;
  // GRW-3: a challenge card, pressed, shows the photos taken for it.
  const activeChallengeId =
    chosenChallengeId && board.challenges.some((challenge) => challenge.id === chosenChallengeId) ? chosenChallengeId : null;
  const filteredItems = activeChallengeId
    ? inMomentItems.filter((item) => item.challengeId === activeChallengeId)
    : inMomentItems;
  const searching = gallerySearch.selection !== null;
  const visibleItems = gallerySearch.results ?? (searching ? [] : filteredItems);
  const doneChallenges = new Set([...board.done, ...doneHere]);
  const canTakeChallenge = event.uploadsEnabled && !(cameraOnly && shotsLeft === 0);

  // AI-1: a burst shows as its first photo with a count. Only when that photo
  // is itself on screen; otherwise the rest show as they are.
  const shownIds = new Set(visibleItems.map((item) => item.id));
  const burstSizes = new Map<string, number>();
  for (const item of visibleItems) {
    if (item.burstId && shownIds.has(item.burstId)) {
      burstSizes.set(item.burstId, (burstSizes.get(item.burstId) ?? 0) + 1);
    }
  }
  const gridItems = visibleItems.filter(
    (item) => !item.burstId || item.burstId === item.id || !shownIds.has(item.burstId),
  );
  // Resolves to -1 if the open item was removed (moderated away), which closes.
  const lightboxIndex = lightboxId ? visibleItems.findIndex((item) => item.id === lightboxId) : -1;
  // CAM-3: a linked photo older than the first page opens on its own until
  // it is closed. The copy in `items`, once it loads, carries fresher counts.
  const linkedAlone =
    lightboxIndex < 0 && linked && lightboxId === linked.id
      ? (items.find((item) => item.id === linked.id) ?? linked)
      : null;
  const viewerItems = linkedAlone ? [linkedAlone] : visibleItems;
  const viewerIndex = linkedAlone ? 0 : lightboxIndex;
  const closeViewer = useCallback(() => {
    setLightboxId(null);
    // Back to the gallery's own address, so a reload does not reopen it.
    const url = new URL(window.location.href);
    if (url.searchParams.has("m")) {
      url.searchParams.delete("m");
      window.history.replaceState(window.history.state, "", url);
    }
  }, []);
  // One row of tabs per level, down to the folder being browsed and one below.
  const tabRows: Array<{ parentId: string | null; selected: string | null }> = [{ parentId: null, selected: activePath[0]?.id ?? null }];
  for (let level = 0; level < activePath.length; level += 1) {
    const parent = activePath[level];
    if (childrenOf(tabFolders, parent.id).length === 0) break;
    tabRows.push({ parentId: parent.id, selected: activePath[level + 1]?.id ?? null });
  }

  // Premium galleries pick their own colors. Keep text, borders, and buttons
  // readable whatever was chosen. The camera and viewer sit outside the content
  // wrapper on purpose: they are always dark, so they only take the accent.
  // TRS-3: every colour held to WCAG AA against the chosen background, the
  // accent included where it is a link, an icon or a button (lib/color.ts).
  const contentTheme = galleryContentTheme(event.accentColor, event.backgroundColor);
  // TPL-1: the look the host chose, already resolved by the page. Plain keeps
  // the header every gallery had; the others are headed by LookHero.
  const look = eventTemplate({ templateKey: event.templateKey, accentColor: event.accentColor, backgroundColor: event.backgroundColor });
  const lookCentered = look.key === "black-tie" || look.key === "white-lace" || look.key === "diploma";
  // The camera and the viewer are always near black, outside the content.
  const darkVolt = ensureContrast(event.accentColor, "#050505", 3);

  return (
    <div
      // Fades in over the entry sheet it replaces, in the same colours.
      className="look-page klik-fade-in min-h-screen px-6 py-10 md:px-10"
      data-look={look.key}
      style={{
        backgroundColor: event.backgroundColor,
        // The viewer and camera are always dark, so out here the accent is
        // held to that; the content wrapper holds it to the chosen background.
        ["--event-accent" as string]: event.accentColor,
        ["--color-volt" as string]: darkVolt,
        ["--color-on-volt" as string]: readableOn(darkVolt),
        ["--color-canvas" as string]: event.backgroundColor,
      }}
    >
      <div className="look mx-auto max-w-5xl" data-look={look.key} style={contentTheme}>
        {coverUrl && (
          <div className="relative mb-8 aspect-[16/6] overflow-hidden rounded-2xl border border-white/10">
            <Image
              src={coverUrl}
              alt={t.gallery.coverAlt(event.name)}
              fill
              unoptimized
              priority
              sizes="(min-width: 1024px) 960px, 100vw"
              className="object-cover"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-black/55 to-transparent" />
          </div>
        )}
        <header
          className={
            look.key === "plain"
              ? "mb-8 flex flex-wrap items-center justify-between gap-4"
              : `mb-10 flex flex-col gap-7 ${lookCentered ? "items-stretch" : "items-stretch md:flex-row md:items-end md:justify-between"}`
          }
        >
          <div className={look.key === "plain" ? undefined : "min-w-0 flex-1"}>
            {/* Back to every gallery this guest is in, when there is more than this one. */}
            {!isOwner && (signedIn || otherGalleries > 0) && (
              <a
                href="/me"
                className={`mb-1 inline-flex min-h-8 items-center gap-1 text-xs text-muted transition-colors hover:text-paper ${look.key === "plain" ? "" : "mb-5"}`}
              >
                <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                {t.gallery.yourGalleries}
              </a>
            )}
            {look.key === "plain" ? (
              <>
                <h1 className="font-display text-2xl text-paper">{event.name}</h1>
                <p className="mt-1 text-sm text-muted">
                  {t.gallery.itemsShared(items.length, hasMore)}
                  {isOwner && t.gallery.viewingAsOrganizer}
                </p>
              </>
            ) : (
              <LookHero
                templateKey={look.key}
                fields={event.templateFields ?? {}}
                eventName={event.name}
                eventDate={event.eventDate}
                locale={locale}
                size="page"
              >
                <p className="look-count mt-5 text-sm text-muted">
                  {t.gallery.itemsShared(items.length, hasMore)}
                  {isOwner && t.gallery.viewingAsOrganizer}
                </p>
              </LookHero>
            )}
          </div>
          {event.uploadsEnabled && (
            <div
              className={`flex flex-wrap items-center gap-2 ${
                look.key === "plain" ? "justify-end" : lookCentered ? "justify-center" : "justify-start md:justify-end"
              }`}
            >
              {/* MED-10: for a photographer on the team. */}
              {proofs &&
                (proofs.label ? (
                  <button
                    type="button"
                    aria-pressed={proofMode}
                    onClick={() => {
                      const next = !proofMode;
                      setProofMode(next);
                      try {
                        window.localStorage.setItem(proofKey, next ? "1" : "0");
                      } catch {
                        // Lasts this visit only.
                      }
                    }}
                    title={
                      proofMode
                        ? t.gallery.proofsOnTitle
                        : t.gallery.proofsOffTitle
                    }
                    className={`inline-flex min-h-11 items-center gap-2 rounded-full border px-4 text-sm transition-colors ${
                      proofMode ? "border-volt bg-volt text-on-volt" : "border-canvas-line text-paper hover:border-paper/40"
                    }`}
                  >
                    <Stamp className="h-4 w-4" aria-hidden="true" />
                    {proofMode ? t.gallery.proofsOn : t.gallery.proofsOff}
                  </button>
                ) : (
                  <a
                    href="/dashboard/account#watermark"
                    className="inline-flex min-h-11 items-center gap-2 rounded-full border border-canvas-line px-4 text-sm text-muted hover:text-paper"
                  >
                    <Stamp className="h-4 w-4" aria-hidden="true" />
                    {t.gallery.setUpProofs}
                  </a>
                ))}
              {folders.length > 0 && (
                <select
                  aria-label={t.gallery.addToFolder}
                  value={folders.some((folder) => folder.id === uploadAlbumId) ? uploadAlbumId : ""}
                  onChange={(event) => setUploadAlbumId(event.target.value)}
                  className="min-h-11 rounded-full border border-canvas-line bg-canvas px-4 text-sm text-paper"
                >
                  <option value="">{t.gallery.noFolder}</option>
                  {flattenFolders(folders).map((folder) => (
                    <option key={folder.id} value={folder.id}>
                      {"\u00a0\u00a0\u00a0".repeat(folder.depth - 1)}
                      {folder.name}
                    </option>
                  ))}
                </select>
              )}
              <Button
                onClick={() => {
                  challengeRef.current = null;
                  setCameraOpen(true);
                }}
                className="gap-2"
                disabled={cameraOnly && shotsLeft === 0}
              >
                <Camera className="h-4 w-4" />
                {cameraOnly ? (shotsLeft === 0 ? t.gallery.rollFinished : t.gallery.shotsLeft(shotsLeft)) : t.gallery.camera}
              </Button>
              {!cameraOnly && (
                <Button variant="ghost" onClick={() => inputRef.current?.click()}>
                  {t.gallery.addMedia}
                </Button>
              )}
              <input
                ref={inputRef}
                type="file"
                accept="image/*,video/mp4,video/quicktime,video/webm"
                multiple
                className="hidden"
                onChange={(event) => {
                  handleFiles(event.target.files);
                  event.target.value = "";
                }}
              />
              {/* GRW-3: the same picker, for a challenge card, so a photo
                  chosen here is tagged and one from "Add media" never is. */}
              <input
                ref={challengeInputRef}
                type="file"
                accept="image/*,video/mp4,video/quicktime,video/webm"
                multiple
                className="hidden"
                onChange={(event) => {
                  handleFiles(event.target.files, challengeRef.current);
                  challengeRef.current = null;
                  event.target.value = "";
                }}
              />
            </div>
          )}
        </header>

        {disposable && !isOwner && !disposable.developed && (
          <div className="mb-6 rounded-2xl border border-volt/30 bg-volt/10 px-4 py-4" role="status">
            <p className="text-sm font-semibold text-paper">{t.gallery.disposableTitle}</p>
            {/* The time is the phone's own, so it may differ from the server's render. */}
            <p className="mt-1 text-sm text-muted" suppressHydrationWarning>
              {t.gallery.disposableNote(
                shotsLeft,
                disposable.shotsPerGuest,
                disposable.developsAt
                  ? new Date(disposable.developsAt).toLocaleString(locale === "es" ? "es-US" : "en-US", {
                      weekday: "long",
                      hour: "numeric",
                      minute: "2-digit",
                    })
                  : null,
              )}
            </p>
          </div>
        )}

        {galleryFull && (
          <p className="mb-6 rounded-xl border border-canvas-line bg-canvas-raised px-4 py-3 text-sm text-muted" role="status">
            {/* Never the plan's name: what a guest can do about it is ask. */}
            {t.gallery.galleryFull}
          </p>
        )}

        {!isOwner && <AddToHomeScreen eventId={event.id} />}

        {notice && (
          <p className="mb-6 text-sm text-muted" role="status">
            {notice}
          </p>
        )}

        <UploadTray
          items={uploads.items}
          online={uploads.online}
          durable={uploads.durable}
          onRetry={(id) => void uploads.retry(id)}
          onRetryNow={() => void uploads.retryNow()}
          onRemove={(id) => void uploads.remove(id)}
        />

        {board.challenges.length > 0 && (
          <section className="mb-6" aria-labelledby="challenges-heading">
            <div className="mb-2 flex items-baseline justify-between gap-3">
              <h2 id="challenges-heading" className="text-sm font-semibold text-paper">
                {t.gallery.challenges}
              </h2>
              {!isOwner && (
                <span className="text-xs tabular-nums text-muted">
                  {t.gallery.challengesDone(
                    board.challenges.filter((challenge) => doneChallenges.has(challenge.id)).length,
                    board.challenges.length,
                  )}
                </span>
              )}
            </div>
            <div className="-mx-1 flex gap-3 overflow-x-auto px-1 pb-1">
              {board.challenges.map((challenge) => {
                const done = doneChallenges.has(challenge.id);
                const pressed = activeChallengeId === challenge.id;
                return (
                  <div
                    key={challenge.id}
                    className={`flex w-60 shrink-0 flex-col justify-between gap-3 rounded-2xl border bg-canvas-raised p-3 ${
                      pressed ? "border-volt" : "border-canvas-line"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setChosenChallengeId(pressed ? null : challenge.id)}
                      aria-pressed={pressed}
                      className="text-left"
                    >
                      <span className="flex items-start gap-2">
                        {done ? (
                          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-volt" aria-label={t.gallery.done} />
                        ) : (
                          <Circle className="mt-0.5 h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
                        )}
                        <span className="text-sm leading-snug text-paper">{challenge.prompt}</span>
                      </span>
                      <span className="mt-1.5 block pl-6 text-xs text-muted">
                        {t.gallery.challengeCount(challenge.count, pressed)}
                      </span>
                    </button>
                    {canTakeChallenge && (
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => startChallenge(challenge.id, "camera")}
                          className="inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-full bg-volt px-3 text-sm font-medium text-on-volt transition-transform active:scale-95"
                        >
                          <Camera className="h-4 w-4" aria-hidden="true" />
                          {done ? t.gallery.takeAnother : t.gallery.takeIt}
                        </button>
                        {!cameraOnly && (
                          <button
                            type="button"
                            onClick={() => startChallenge(challenge.id, "library")}
                            aria-label={t.gallery.chooseFor(challenge.prompt)}
                            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-canvas-line text-paper"
                          >
                            <ImagePlus className="h-4 w-4" aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {board.leaderboard && board.leaderboard.length > 0 && (
          <section
            className="mb-6 max-w-sm rounded-2xl border border-canvas-line bg-canvas-raised p-4"
            aria-labelledby="leaderboard-heading"
          >
            <h2 id="leaderboard-heading" className="text-sm font-semibold text-paper">
              {t.gallery.mostShared}
            </h2>
            <ol className="mt-2 space-y-1.5">
              {board.leaderboard.map((row, index) => (
                <li key={`${index}:${row.name}`} className="flex items-center gap-3 text-sm">
                  <span className={`w-5 tabular-nums ${index === 0 ? "text-volt" : "text-muted"}`}>{index + 1}</span>
                  <span className="min-w-0 flex-1 truncate text-paper">{row.name}</span>
                  <span className="tabular-nums text-muted">{row.count}</span>
                </li>
              ))}
            </ol>
          </section>
        )}

        <GallerySearchBar search={gallerySearch} copy={t.gallery} locale={locale} />

        {!searching && moments.length > 1 && (
          <nav className="mb-3 flex gap-2 overflow-x-auto pb-1" aria-label={t.gallery.moments}>
            {[{ id: null, name: t.gallery.anyTime }, ...moments].map((moment) => {
              const pressed = activeMomentId === moment.id;
              return (
                <button
                  key={moment.id ?? "any"}
                  onClick={() => setChosenMomentId(moment.id)}
                  aria-pressed={pressed}
                  className={`min-h-11 shrink-0 rounded-full border px-4 text-sm transition-colors ${
                    pressed
                      ? "border-transparent bg-paper text-canvas"
                      : "border-canvas-line text-muted hover:text-paper"
                  }`}
                >
                  {moment.name}
                </button>
              );
            })}
          </nav>
        )}

        {!searching && tabFolders.length > 0 && (
          <nav className="mb-6 space-y-2" aria-label={t.gallery.folders}>
            {tabRows.map((row, level) => {
              const options = childrenOf(tabFolders, row.parentId);
              const parentName = row.parentId ? tabFolders.find((folder) => folder.id === row.parentId)?.name : null;
              const tab = (key: string, label: string, pressed: boolean, onSelect: () => void) => (
                <button
                  key={key}
                  onClick={onSelect}
                  aria-pressed={pressed}
                  className={`min-h-11 shrink-0 rounded-full border px-4 text-sm transition-colors ${
                    pressed
                      ? "border-transparent bg-volt text-on-volt"
                      : "border-canvas-line text-muted hover:text-paper"
                  }`}
                >
                  {label}
                </button>
              );
              return (
                <div
                  key={row.parentId ?? "top"}
                  className={`flex gap-2 overflow-x-auto pb-1 ${level > 0 ? "border-l-2 border-canvas-line pl-3" : ""}`}
                  role="group"
                  aria-label={parentName ? t.gallery.inside(parentName) : t.gallery.folders}
                >
                  {/* The first tab of a lower row is the whole of its parent. */}
                  {tab(
                    `${row.parentId ?? "top"}:all`,
                    parentName ? t.gallery.allOf(parentName) : t.gallery.everything,
                    row.selected === null && activeFolderId === row.parentId,
                    () => setChosenFolderId(row.parentId),
                  )}
                  {options.map((folder) =>
                    tab(folder.id, folder.name, row.selected === folder.id, () => setChosenFolderId(folder.id)),
                  )}
                </div>
              );
            })}
          </nav>
        )}

        {/* MED-11: the guest's own uploads, chosen to hide, show, file or send. */}
        {hasMine && !searching && (
          <div className="mb-3 flex items-center justify-end gap-3">
            {selecting && <span className="mr-auto text-xs text-muted">{t.gallery.selectHint}</span>}
            <button
              type="button"
              onClick={() => (selecting ? stopSelecting() : setSelecting(true))}
              aria-pressed={selecting}
              className={`inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3.5 text-sm transition-colors ${
                selecting ? "border-volt bg-volt text-on-volt" : "border-canvas-line text-paper hover:border-paper/40"
              }`}
            >
              {selecting ? <X className="h-3.5 w-3.5" aria-hidden="true" /> : <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />}
              {selecting ? t.gallery.doneSelecting : t.gallery.selectYours}
            </button>
          </div>
        )}

        {/* While searching, the line under the search box says what it found. */}
        {visibleItems.length === 0 && searching ? null : visibleItems.length === 0 ? (
          <div className="rounded-2xl border border-canvas-line bg-canvas-raised px-6 py-16 text-center text-sm text-muted">
            {items.length === 0
              ? disposable && !isOwner && !disposable.developed
                ? t.gallery.emptyRoll
                : t.gallery.emptyGallery
              : activeChallengeId
                ? t.gallery.emptyChallenge
                : t.gallery.emptyFolder}
          </div>
        ) : (
          <div className="look-grid grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4">
            {gridItems.map((item) => (
              <button
                key={item.id}
                onClick={() => {
                  // MED-11: while choosing, a tap picks your own and does nothing on anyone else's.
                  if (selecting) {
                    if (item.mine) toggleSelected(item.id);
                    return;
                  }
                  setLightboxId(item.id);
                }}
                aria-label={item.kind === "video" ? t.gallery.openVideo : t.gallery.openPhoto}
                aria-pressed={selecting && item.mine ? selectedIds.has(item.id) : undefined}
                disabled={selecting && !item.mine}
                className={`look-tile relative aspect-square overflow-hidden bg-canvas-raised transition-[transform,opacity] duration-150 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-volt ${
                  settledIds.has(item.id) ? "" : "klik-frame"
                } ${selecting && !item.mine ? "opacity-35" : ""} ${
                  selecting && selectedIds.has(item.id) ? "ring-[3px] ring-volt ring-offset-2 ring-offset-canvas" : ""
                }`}
              >
                {selecting && item.mine && (
                  <span
                    className={`absolute right-2 top-2 z-10 flex h-6 w-6 items-center justify-center rounded-full border-2 ${
                      selectedIds.has(item.id) ? "border-volt bg-volt text-on-volt" : "border-white/90 bg-black/30"
                    }`}
                    aria-hidden="true"
                  >
                    {selectedIds.has(item.id) && <Check className="h-3.5 w-3.5" strokeWidth={3} />}
                  </span>
                )}
                {item.kind === "video" ? (
                  <>
                    {/* A poster image where we have one. The old path rendered
                        <video preload="metadata"> per tile, and on iPhone .mov
                        files "metadata" means reaching to the end of the file
                        for the moov atom, once per visible video. Clips that
                        predate poster extraction still fall back to that. */}
                    {item.thumbSrc || item.posterUrl ? (
                      <FallbackImage
                        key={item.thumbSrc ?? item.posterUrl!}
                        primary={item.thumbSrc ?? item.posterUrl!}
                        fallback={item.posterUrl ?? `${item.blobUrl}?thumb=1`}
                        alt=""
                        fill
                        unoptimized
                        loading="lazy"
                        sizes="(min-width: 768px) 25vw, 50vw"
                        className="pointer-events-none object-cover"
                        style={{ filter: gridFilter }}
                      />
                    ) : (
                      <video
                        src={item.blobUrl}
                        className="pointer-events-none h-full w-full object-cover"
                        muted
                        preload="metadata"
                      />
                    )}
                    <span className="absolute inset-0 flex items-center justify-center">
                      <span className="flex h-10 w-10 items-center justify-center rounded-full bg-black/50 backdrop-blur">
                        <Play className="h-4 w-4 text-white" />
                      </span>
                    </span>
                    {item.durationS ? (
                      <span className="absolute bottom-1.5 right-1.5 rounded bg-black/60 px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-white backdrop-blur">
                        {formatDuration(item.durationS)}
                      </span>
                    ) : null}
                  </>
                ) : (
                  <FallbackImage
                    key={item.thumbSrc ?? item.blobUrl}
                    primary={item.thumbSrc ?? `${item.blobUrl}?thumb=1`}
                    fallback={`${item.blobUrl}?thumb=1`}
                    alt=""
                    fill
                    unoptimized
                    loading="lazy"
                    sizes="(min-width: 768px) 25vw, 50vw"
                    className="object-cover"
                    style={{ filter: gridFilter }}
                  />
                )}
                {/* Badges over a photo sit on their own dark pill, so their text
                    is white whatever the gallery's colours: on a light look,
                    the theme's text colour is dark and vanished into the pill. */}
                {item.status === "pending" && item.mine && (
                  <span className="absolute left-2 top-2 rounded-full bg-black/60 px-2 py-0.5 text-[10px] text-white">
                    {t.gallery.awaitingApproval}
                  </span>
                )}
                {/* Only ever reaches a guest for their own upload, since that
                    is the only non-gallery media the access rule lets through.
                    Without it their photo is simply there, with no hint the
                    host took it out of the gallery. */}
                {item.visibility === "private" && item.mine && (
                  <span className="absolute left-2 top-2 flex items-center gap-1 rounded-full bg-black/60 px-2 py-0.5 text-[10px] text-white">
                    <EyeOff className="h-3 w-3" aria-hidden="true" />
                    {item.hiddenByMe ? t.gallery.hiddenByYou : t.gallery.onlyYou}
                  </span>
                )}
                {/* MED-9. Only when there is something to count, so a quiet
                    gallery is not a grid of zeros. */}
                {((features.reactions && (item.reactionCount ?? 0) > 0) ||
                  (features.comments && (item.commentCount ?? 0) > 0)) && (
                  <span className="absolute bottom-1.5 left-1.5 flex items-center gap-2 rounded-full bg-black/60 px-2 py-0.5 text-[11px] font-medium tabular-nums text-white backdrop-blur">
                    {features.reactions && (item.reactionCount ?? 0) > 0 && (
                      <span className="flex items-center gap-1">
                        <Heart className={`h-3 w-3 ${item.reacted ? "fill-volt text-volt" : ""}`} aria-hidden="true" />
                        {item.reactionCount}
                        <span className="sr-only">{t.gallery.hearts(item.reactionCount ?? 0)}</span>
                      </span>
                    )}
                    {features.comments && (item.commentCount ?? 0) > 0 && (
                      <span className="flex items-center gap-1">
                        <MessageCircle className="h-3 w-3" aria-hidden="true" />
                        {item.commentCount}
                        <span className="sr-only">{t.gallery.comments(item.commentCount ?? 0)}</span>
                      </span>
                    )}
                  </span>
                )}
                {/* AI-1: the rest of the burst is a swipe away in the viewer. */}
                {(burstSizes.get(item.id) ?? 0) > 1 && (
                  <span className="absolute right-1.5 top-1.5 flex items-center gap-1 rounded-full bg-black/60 px-2 py-0.5 text-[11px] font-medium tabular-nums text-white backdrop-blur">
                    <Layers className="h-3 w-3" aria-hidden="true" />
                    {burstSizes.get(item.id)}
                    <span className="sr-only">{t.gallery.takenTogether}</span>
                  </span>
                )}
              </button>
            ))}
          </div>
        )}

        {hasMore && (
          <div ref={sentinelRef} className="py-8 text-center text-sm text-muted">
            {loadingMore ? t.gallery.loadingMore : ""}
            {loadMoreFailed && (
              <div className="flex flex-col items-center gap-3">
                <p role="alert">{t.common.noConnection}</p>
                <Button variant="ghost" size="sm" onClick={() => void loadMore()}>
                  {t.common.tryAgain}
                </Button>
              </div>
            )}
          </div>
        )}

        {!isOwner && (
          <p className="mt-12 text-center text-xs text-muted">
            {/* ACC-4. Optional, and said once, at the bottom: nobody needs an
                account to be here, and the upload button never asks for one. */}
            {signedIn ? (
              <>
                {t.gallery.savedToAccount}{" "}
                <a href="/me" className="underline underline-offset-2 transition-colors hover:text-paper">
                  {t.gallery.yourGalleries}
                </a>
              </>
            ) : (
              <>
                {otherGalleries > 0 && (
                  <>
                    <a href="/me" className="underline underline-offset-2 transition-colors hover:text-paper">
                      {t.gallery.yourGalleries}
                    </a>
                    {" · "}
                  </>
                )}
                {t.gallery.findAgain}{" "}
                <a
                  href={`/login?next=${encodeURIComponent(`/e/${event.slug}`)}`}
                  className="underline underline-offset-2 transition-colors hover:text-paper"
                >
                  {t.gallery.signInWithEmail}
                </a>
              </>
            )}
          </p>
        )}

        {!isOwner && (
          <div className="mt-4 text-center text-xs text-muted">
            {leaving === "idle" ? (
              <>
                {/* MED-11: out of everyone's view in one tap, and back the same way. */}
                {hasMine && (
                  <span className="mb-1 flex flex-wrap items-center justify-center gap-x-3">
                    <button
                      type="button"
                      disabled={arranging}
                      onClick={() => void arrange({ action: "hide", all: true })}
                      className="inline-flex min-h-11 items-center underline underline-offset-2 transition-colors hover:text-paper disabled:opacity-50"
                    >
                      {arranging ? t.gallery.hidingAll : t.gallery.hideAllMine}
                    </button>
                    <span aria-hidden="true">·</span>
                    <button
                      type="button"
                      aria-expanded={linksOpen}
                      onClick={() => {
                        const next = !linksOpen;
                        setLinksOpen(next);
                        if (next && myLinks === null) void loadMyLinks();
                      }}
                      className="inline-flex min-h-11 items-center underline underline-offset-2 transition-colors hover:text-paper"
                    >
                      {t.gallery.yourLinks}
                    </button>
                  </span>
                )}
                <span className="inline-flex flex-wrap items-center justify-center gap-x-3">
                  {/* TRS-2: a copy of everything this guest added, and what Klik holds about them here. */}
                  <a
                    href={`/api/e/${encodeURIComponent(event.slug)}/me/export`}
                    download
                    className="inline-flex min-h-11 items-center underline underline-offset-2 transition-colors hover:text-paper"
                  >
                    {t.gallery.downloadMine}
                  </a>
                  <span aria-hidden="true">·</span>
                  <button
                    type="button"
                    onClick={() => setLeaving("confirm")}
                    className="inline-flex min-h-11 items-center underline underline-offset-2 transition-colors hover:text-paper"
                  >
                    {t.gallery.removeMine}
                  </button>
                </span>
              </>
            ) : (
              <div className="mx-auto max-w-sm space-y-3 rounded-2xl border border-canvas-line bg-canvas-raised p-4 text-left">
                <p className="text-sm text-paper">
                  {t.gallery.removeMineConfirm}
                </p>
                {leaveError && (
                  <p className="text-xs text-red-400" role="alert">
                    {leaveError}
                  </p>
                )}
                <div className="flex gap-2">
                  <Button
                    variant="danger"
                    size="sm"
                    disabled={leaving === "working"}
                    onClick={() => void removeEverythingMine()}
                  >
                    {leaving === "working" ? t.gallery.removing : t.gallery.removeEverything}
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => setLeaving("idle")}>
                    {t.common.cancel}
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* MED-11: the links this guest made here, each turned off with one tap. */}
        {!isOwner && linksOpen && (
          <div className="mx-auto mt-4 max-w-sm rounded-2xl border border-canvas-line bg-canvas-raised p-4 text-left">
            <p className="text-sm font-medium text-paper">{t.gallery.yourLinks}</p>
            {myLinks === null ? (
              <p className="mt-2 text-xs text-muted">…</p>
            ) : myLinks.length === 0 ? (
              <p className="mt-2 text-xs text-muted">{t.gallery.noLinks}</p>
            ) : (
              <ul className="mt-2 divide-y divide-canvas-line">
                {myLinks.map((link) => (
                  <li key={link.id} className="flex items-center justify-between gap-3 py-2">
                    <span className="min-w-0">
                      <span className={`block truncate text-xs ${link.off ? "text-muted line-through" : "text-paper"}`}>{link.url}</span>
                      <span className="block text-[11px] text-muted" suppressHydrationWarning>
                        {link.off ? t.gallery.linkIsOff : [t.gallery.linkItems(link.count), ...linkLimits(link)].join(" · ")}
                      </span>
                    </span>
                    {!link.off && (
                      <span className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            openLinkSheet({
                              id: link.id,
                              url: link.url,
                              count: link.count,
                              expiresAt: link.expiresAt,
                              locked: link.locked,
                              inviteOnly: link.inviteOnly,
                              invited: link.invited,
                            })
                          }
                          className="inline-flex min-h-9 shrink-0 items-center rounded-full border border-canvas-line px-3 text-xs text-paper hover:border-paper/40"
                        >
                          {t.gallery.manageLink}
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            const res = await fetch(`/api/e/${event.slug}/me/shares?id=${encodeURIComponent(link.id)}`, { method: "DELETE" }).catch(() => null);
                            if (res?.ok) setMyLinks((current) => (current ?? []).map((row) => (row.id === link.id ? { ...row, off: true } : row)));
                          }}
                          className="inline-flex min-h-9 shrink-0 items-center rounded-full border border-canvas-line px-3 text-xs text-paper hover:border-paper/40"
                        >
                          {t.gallery.turnOff}
                        </button>
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {/* TRS-3: the guest's own language, whatever the host or the browser chose. */}
        <LanguageSwitch className="mt-6" />

        {showBranding && (
          <p className="mt-12 text-center text-xs text-muted">
            {t.gallery.sharedWith} <span className="font-medium text-paper">klik</span>
            {referralHref && (
              <>
                {" · "}
                <a href={referralHref} className="inline-flex min-h-11 items-center text-paper underline-offset-2 hover:underline">
                  {t.gallery.makeYourOwn}
                </a>
              </>
            )}
          </p>
        )}
      </div>

      {/* MED-11: what can be done with the guest's own picks. Fixed to the
          bottom, in reach of a thumb, only while choosing. */}
      {selecting && (
        <div
          className="klik-sheet-up fixed inset-x-3 bottom-3 z-40 mx-auto max-w-xl rounded-2xl border border-canvas-line bg-canvas-raised p-3"
          style={contentTheme}
          role="toolbar"
          aria-label={t.gallery.selectYours}
        >
          <div className="mb-2 flex items-center justify-between gap-3 px-1">
            <span className="text-sm font-medium text-paper" aria-live="polite">
              {t.gallery.selectedCount(selectedIds.size)}
            </span>
            <button
              type="button"
              onClick={() => setSelectedIds(new Set(items.filter((item) => item.mine).map((item) => item.id)))}
              className="min-h-9 text-sm text-muted underline underline-offset-2 hover:text-paper"
            >
              {t.gallery.selectAllYours}
            </button>
          </div>
          <div className="grid grid-cols-4 gap-2">
            {(
              [
                ["hide", EyeOff, t.gallery.hideFromOthers],
                ["show", Eye, t.gallery.showToEveryone],
              ] as const
            ).map(([action, Icon, label]) => (
              <button
                key={action}
                type="button"
                disabled={arranging || selectedIds.size === 0}
                onClick={() => void arrange({ action, ids: [...selectedIds] })}
                className="flex min-h-14 flex-col items-center justify-center gap-1 rounded-xl border border-canvas-line text-xs text-paper transition-transform active:scale-[0.97] disabled:opacity-40"
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
                {label}
              </button>
            ))}
            <label
              className={`relative flex min-h-14 flex-col items-center justify-center gap-1 rounded-xl border border-canvas-line text-xs text-paper ${
                arranging || selectedIds.size === 0 || (folders.length === 0 && !canMakeFolders) ? "opacity-40" : ""
              }`}
            >
              <FolderInput className="h-4 w-4" aria-hidden="true" />
              {t.gallery.moveToFolder}
              <select
                aria-label={t.gallery.moveToFolder}
                disabled={arranging || selectedIds.size === 0 || (folders.length === 0 && !canMakeFolders)}
                value=""
                onChange={(change) => {
                  const value = change.target.value;
                  if (!value) return;
                  if (value === "__new") {
                    setNewFolder({ name: "", busy: false, error: null });
                    return;
                  }
                  void arrange({ action: "move", ids: [...selectedIds], albumId: value === "none" ? null : value });
                }}
                className="absolute inset-0 cursor-pointer opacity-0"
              >
                <option value="">{t.gallery.moveToFolder}</option>
                <option value="none">{t.gallery.noFolderOption}</option>
                {flattenFolders(folders).map((folder) => (
                  <option key={folder.id} value={folder.id}>
                    {"\u00a0\u00a0\u00a0".repeat(folder.depth - 1)}
                    {folder.name}
                  </option>
                ))}
                {canMakeFolders && <option value="__new">{t.gallery.newFolderOption}</option>}
              </select>
            </label>
            <button
              type="button"
              disabled={arranging || selectedIds.size === 0}
              onClick={() => void makeLink()}
              className="flex min-h-14 flex-col items-center justify-center gap-1 rounded-xl bg-volt text-xs font-medium text-on-volt transition-transform active:scale-[0.97] disabled:opacity-40"
            >
              <Link2 className="h-4 w-4" aria-hidden="true" />
              {t.gallery.makeLink}
            </button>
          </div>
        </div>
      )}

      {/* MED-15: naming a folder for what they picked, above the bar. */}
      {selecting && newFolder && (
        <form
          className="klik-sheet-up fixed inset-x-3 bottom-3 z-50 mx-auto max-w-md rounded-2xl border border-canvas-line bg-canvas-raised p-4"
          style={contentTheme}
          role="dialog"
          aria-labelledby="new-folder-title"
          onSubmit={(submit) => {
            submit.preventDefault();
            void makeFolderAndMove();
          }}
        >
          <div className="flex items-start justify-between gap-3">
            <p id="new-folder-title" className="text-sm font-medium text-paper">
              {t.gallery.newFolderTitle}
            </p>
            <button
              type="button"
              onClick={() => setNewFolder(null)}
              aria-label={t.common.close}
              className="-mr-1 -mt-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-muted hover:text-paper"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
          <label htmlFor="new-folder-name" className="mb-2 mt-3 block text-xs text-muted">
            {t.gallery.newFolderLabel}
          </label>
          <input
            id="new-folder-name"
            value={newFolder.name}
            onChange={(change) => setNewFolder({ ...newFolder, name: change.target.value, error: null })}
            maxLength={60}
            autoFocus
            autoComplete="off"
            enterKeyHint="done"
            className="min-h-11 w-full rounded-xl border border-canvas-line bg-canvas px-3 py-2 text-sm text-paper focus:border-volt/60 focus:outline-none focus:ring-1 focus:ring-volt/60"
          />
          <p className="mt-2 text-xs leading-relaxed text-muted">{t.gallery.newFolderHint(selectedIds.size)}</p>
          {newFolder.error && (
            <p className="mt-2 text-xs text-red-400" role="alert">
              {newFolder.error}
            </p>
          )}
          <Button type="submit" size="sm" className="mt-3 w-full" disabled={newFolder.busy || !newFolder.name.trim()}>
            {t.gallery.newFolderSubmit(selectedIds.size)}
          </Button>
        </form>
      )}

      {/* MED-11: the link a guest just made, ready to send. */}
      {madeLink && (
        <div
          className="klik-sheet-up fixed inset-x-3 bottom-3 z-40 mx-auto max-w-md rounded-2xl border border-canvas-line bg-canvas-raised p-4"
          style={contentTheme}
          role="dialog"
          aria-labelledby="made-link-title"
        >
          <div className="flex items-start justify-between gap-3">
            <p id="made-link-title" className="text-sm font-medium text-paper">
              {t.gallery.linkReady(madeLink.count)}
            </p>
            <button
              type="button"
              onClick={() => setMadeLink(null)}
              aria-label={t.common.close}
              className="-mr-1 -mt-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-muted hover:text-paper"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
          <input
            readOnly
            value={madeLink.url}
            onFocus={(focus) => focus.currentTarget.select()}
            className="mt-3 w-full rounded-xl border border-canvas-line bg-canvas px-3 py-2 text-xs text-paper"
            aria-label={t.gallery.makeLink}
          />
          <p className="mt-2 text-xs leading-relaxed text-muted">{madeLink.inviteOnly ? t.gallery.linkNoteInvited : t.gallery.linkNote}</p>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(madeLink.url);
                  setLinkCopied(true);
                } catch {
                  // The field above is selectable by hand.
                }
              }}
              className="inline-flex min-h-11 items-center justify-center rounded-full border border-canvas-line text-sm text-paper"
            >
              {linkCopied ? t.gallery.linkCopied : t.gallery.copyLink}
            </button>
            <button
              type="button"
              onClick={async () => {
                if (typeof navigator.share === "function") {
                  await navigator.share({ url: madeLink.url, title: event.name }).catch(() => {});
                } else {
                  await navigator.clipboard.writeText(madeLink.url).then(() => setLinkCopied(true)).catch(() => {});
                }
              }}
              className="inline-flex min-h-11 items-center justify-center rounded-full bg-volt text-sm font-medium text-on-volt"
            >
              {t.gallery.shareLink}
            </button>
          </div>
          {(madeLink.expiresAt || madeLink.locked || madeLink.inviteOnly) && (
            <p className="mt-3 text-xs text-muted" suppressHydrationWarning>
              {linkLimits(madeLink).join(" · ")}
            </p>
          )}
          <button
            type="button"
            aria-expanded={limitOpen}
            aria-controls="made-link-limits"
            onClick={() => setLimitOpen((open) => !open)}
            className="mt-2 inline-flex min-h-11 items-center text-sm text-muted underline underline-offset-2 transition-colors hover:text-paper"
          >
            {t.gallery.limitLink}
          </button>
          {limitOpen && (
            <form
              id="made-link-limits"
              className="space-y-3 border-t border-canvas-line pt-3"
              onSubmit={(submit) => {
                submit.preventDefault();
                void saveLimits();
              }}
            >
              <fieldset>
                <legend className="mb-2 text-xs text-muted">{t.gallery.linkEnds}</legend>
                <div className="flex flex-wrap gap-2">
                  {([
                    [null, t.gallery.linkEndsNever],
                    [1, t.gallery.linkEndsDay],
                    [7, t.gallery.linkEndsWeek],
                    [30, t.gallery.linkEndsMonth],
                  ] as const).map(([days, label]) => (
                    <label
                      key={String(days)}
                      className="cursor-pointer rounded-full border border-canvas-line px-3 py-2 text-xs text-paper transition-colors has-[:checked]:border-volt has-[:checked]:bg-volt has-[:checked]:text-on-volt has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-volt"
                    >
                      <input
                        type="radio"
                        name="made-link-ends"
                        checked={limitDays === days}
                        onChange={() => setLimitDays(days)}
                        className="sr-only"
                      />
                      {label}
                    </label>
                  ))}
                </div>
              </fieldset>
              <div>
                <label htmlFor="made-link-password" className="mb-2 block text-xs text-muted">
                  {t.gallery.linkPassword}
                </label>
                <PasswordInput
                  id="made-link-password"
                  value={limitPassword}
                  onChange={(change) => setLimitPassword(change.target.value)}
                  autoComplete="off"
                  maxLength={200}
                />
                <p className="mt-1.5 text-[11px] leading-relaxed text-muted">{t.gallery.linkPasswordHint}</p>
              </div>
              {limitNote && (
                <p className={`text-xs ${limitNote.error ? "text-red-400" : "text-paper"}`} role={limitNote.error ? "alert" : "status"}>
                  {limitNote.text}
                </p>
              )}
              <Button type="submit" size="sm" disabled={limitBusy}>
                {t.gallery.saveLimits}
              </Button>
            </form>
          )}
          {/* MED-14: the same link, for particular people only. */}
          <InvitePeople
            key={madeLink.id}
            endpoint={`/api/e/${event.slug}/me/shares/${madeLink.id}/invites`}
            copy={t.gallery.invite}
            inviteOnly={madeLink.inviteOnly}
            inviteCount={madeLink.invited}
            onChange={(data) => {
              setMadeLink((current) => (current ? { ...current, inviteOnly: data.inviteOnly, invited: data.invites.length } : current));
              setMyLinks(null);
            }}
          />
        </div>
      )}

      {cameraOpen && (
        <CameraCapture
          disposable={cameraOnly ? { shotsLeft } : undefined}
          onComplete={(captured: CapturedItem[]) =>
            uploadFiles(
              captured.map(({ file, width, height, capturedAt }) => ({
                file,
                prepared: width && height ? { width, height } : undefined,
                challengeId: challengeRef.current,
                capturedAt,
              })),
            )
          }
          onClose={() => {
            challengeRef.current = null;
            setCameraOpen(false);
          }}
        />
      )}

      {viewerIndex >= 0 && (
        <Lightbox
          items={viewerItems}
          index={viewerIndex}
          onIndexChange={(next) => setLightboxId(viewerItems[next]?.id ?? null)}
          onClose={closeViewer}
          canDownload={event.downloadsEnabled || isOwner}
          canSlideshow={canSlideshow}
          downloadBaseUrl={`/api/e/${event.slug}/media`}
          slug={event.slug}
          enhanced={enhanced}
          onEnhancedChange={setEnhancePreference}
          onDeleteOwn={isOwner ? undefined : deleteOwn}
          onReport={isOwner ? undefined : reportItem}
          edit={
            // Guests edit their own photos, the team any. Not on a disposable
            // camera, where looking back at a shot is not part of the deal.
            disposable && !isOwner
              ? undefined
              : {
                  // MED-10: a proof is edited from the dashboard, where its
                  // photographer sees it clean, never from the watermark.
                  canEdit: (item) => !item.proof && (isOwner || Boolean(item.mine)),
                  save: saveEdit,
                  removeOriginal: isOwner ? undefined : removeOriginal,
                  accent: event.accentColor,
                }
          }
          share={{
            eventName: event.name,
            accent: event.accentColor,
            // A guest's own upload is theirs to send on, whatever the setting.
            canTakeFile: (item) => event.downloadsEnabled || isOwner || Boolean(item.mine),
            notInGallery: pendingUploads,
          }}
          // GRW-6: a print is a copy, so it follows the download rule, and
          // never a watermarked proof.
          print={
            prints
              ? {
                  canPrint: (item) => !item.proof && (event.downloadsEnabled || isOwner || Boolean(item.mine)),
                  add: (item, product, copies) => printCart.add(item.id, product, copies),
                  checkout: () => setPrintSheetOpen(true),
                }
              : undefined
          }
          social={
            features.reactions || features.comments
              ? {
                  slug: event.slug,
                  reactions: features.reactions,
                  comments: features.comments,
                  onReact: (id, on) => void react(id, on),
                  canModerate: canModerateComments,
                  signInHref: isOwner ? null : `/login?next=${encodeURIComponent(`/e/${event.slug}`)}`,
                  onCommentCount: setCommentCount,
                }
              : undefined
          }
        />
      )}

      {/* GRW-6: the prints waiting to be paid for, bottom left, clear of the upload button. */}
      {prints && printCart.count > 0 && !printSheetOpen && viewerIndex < 0 && (
        <div className="fixed bottom-4 left-4 z-30 flex flex-col items-start gap-2">
          {printNotice && (
            <p className="max-w-xs rounded-2xl border border-canvas-line bg-canvas-raised px-3 py-2 text-xs text-paper" role="status">
              {t.prints.cancelled}
            </p>
          )}
          <button
            type="button"
            onClick={() => {
              setPrintNotice(false);
              setPrintSheetOpen(true);
            }}
            className="inline-flex min-h-11 items-center gap-2 rounded-full border border-canvas-line bg-canvas-raised px-4 text-sm font-medium text-paper shadow-none transition-transform active:scale-95"
          >
            <Printer className="h-4 w-4 text-volt" aria-hidden="true" />
            {t.prints.count(printCart.count)}
          </button>
        </div>
      )}
      {printSheetOpen && (
        <PrintCartSheet
          slug={event.slug}
          cart={printCart}
          thumbs={new Map(items.map((item) => [item.id, item.thumbSrc ?? null]))}
          onClose={() => setPrintSheetOpen(false)}
        />
      )}
    </div>
  );
}

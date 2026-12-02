import { describe, expect, it } from "vitest";
import { decodeJwt, SignJWT } from "jose";
import {
  GUEST_PASS_DAYS,
  SHARE_COOKIE_MAX_AGE,
  renewGuestPass,
  signEventUnlock,
  signGuestSession,
  signShareViewer,
  verifyEventUnlock,
  verifyGuestSession,
  verifyShareViewer,
} from "./guest";

const DAY = 24 * 60 * 60 * 1000;

describe("guest passes", () => {
  it("last a year, not the 30 days that sent guests back to the entry sheet", async () => {
    const token = await signGuestSession({ guestId: "g1", eventId: "e1" });
    const { iat, exp } = decodeJwt(token);
    expect(exp! - iat!).toBe(GUEST_PASS_DAYS * 24 * 60 * 60);
    expect(GUEST_PASS_DAYS).toBe(365);
  });

  it("are left alone on a visit the same day, so a gallery's requests sign nothing", async () => {
    const token = await signGuestSession({ guestId: "g1", eventId: "e1" });
    expect(await renewGuestPass(token)).toBeNull();
  });

  it("are renewed for another year a day or more later, with the same claims", async () => {
    const token = await signGuestSession({ guestId: "g1", eventId: "e1", kioskId: "k1" });
    const later = Date.now() + 40 * DAY;
    const renewed = await renewGuestPass(token, later);
    expect(renewed).not.toBeNull();
    const { iat, exp } = decodeJwt(renewed!);
    expect(iat).toBe(Math.floor(later / 1000));
    expect(exp! - iat!).toBe(GUEST_PASS_DAYS * 24 * 60 * 60);
    expect(await verifyGuestSession(renewed!)).toEqual({ guestId: "g1", eventId: "e1", kioskId: "k1" });
  });

  it("renew a gallery's password unlock the same way, still tied to its access version", async () => {
    const token = await signEventUnlock("e1", 3);
    const renewed = await renewGuestPass(token, Date.now() + 2 * DAY);
    expect(await verifyEventUnlock(renewed!, "e1", 3)).toBe(true);
    expect(await verifyEventUnlock(renewed!, "e1", 4)).toBe(false);
  });

  it("never renew a token Klik did not sign, or one already expired", async () => {
    const forged = await new SignJWT({ guestId: "g1", eventId: "e1" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt(Math.floor((Date.now() - 5 * DAY) / 1000))
      .setExpirationTime("30d")
      .sign(new TextEncoder().encode("someone-else"));
    expect(await renewGuestPass(forged)).toBeNull();
    expect(await renewGuestPass("not a token")).toBeNull();
    const old = await new SignJWT({ guestId: "g1", eventId: "e1" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt(Math.floor((Date.now() - 400 * DAY) / 1000))
      .setExpirationTime(Math.floor((Date.now() - DAY) / 1000))
      .sign(new TextEncoder().encode("test-auth-secret-not-used-to-sign-anything-real"));
    expect(await renewGuestPass(old)).toBeNull();
  });
});

describe("share cookies", () => {
  const secret = new TextEncoder().encode(process.env.AUTH_SECRET);

  it("are never renewed into a year-long guest pass", async () => {
    const token = await signShareViewer({ shareId: "s1", unlocked: true, counted: true });
    expect(await renewGuestPass(token, Date.now() + 2 * DAY)).toBeNull();
  });

  it("are refused when they claim a lifetime longer than a share cookie has", async () => {
    const stretched = await new SignJWT({ shareId: "s1", unlocked: true, counted: true })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt()
      .setExpirationTime("365d")
      .sign(secret);
    expect(await verifyShareViewer(stretched, "s1")).toBeNull();
  });

  it("still verify when made today", async () => {
    const token = await signShareViewer({ shareId: "s1", unlocked: true, counted: false });
    expect(await verifyShareViewer(token, "s1")).toEqual({ shareId: "s1", unlocked: true, counted: false });
  });

  it("still verify when made before they carried a type", async () => {
    const legacy = await new SignJWT({ shareId: "s1", unlocked: false, counted: true })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt()
      .setExpirationTime(`${SHARE_COOKIE_MAX_AGE}s`)
      .sign(secret);
    expect(await verifyShareViewer(legacy, "s1")).toEqual({ shareId: "s1", unlocked: false, counted: true });
  });
});

describe("renewal", () => {
  it("still renews a gallery unlock", async () => {
    const token = await signEventUnlock("e1", 3);
    const renewed = await renewGuestPass(token, Date.now() + 2 * DAY);
    expect(renewed).not.toBeNull();
    expect(await verifyEventUnlock(renewed!, "e1", 3)).toBe(true);
  });

  it("leaves alone a token of our own that is neither a pass nor an unlock", async () => {
    const other = await new SignJWT({ c: "challenge", p: "login" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt()
      .setExpirationTime("365d")
      .sign(new TextEncoder().encode(process.env.AUTH_SECRET));
    expect(await renewGuestPass(other, Date.now() + 2 * DAY)).toBeNull();
  });
});

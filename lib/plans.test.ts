import { describe, expect, it } from "vitest";
import { PLAN_KEYS, canDownloadQrSign, canUsePrintStudio } from "./plans";

describe("canDownloadQrSign", () => {
  it.each(PLAN_KEYS)("lets %s print the sign (QR-5)", (planKey) => {
    expect(canDownloadQrSign(planKey)).toBe(true);
  });
});

describe("canUsePrintStudio", () => {
  it("is Premium and Venue only (QR-4)", () => {
    expect(PLAN_KEYS.filter(canUsePrintStudio)).toEqual(["premium", "venue"]);
  });
});

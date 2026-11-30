import { describe, expect, it } from "vitest";
import { PLAN_KEYS, canUsePrintStudio } from "./plans";

describe("canUsePrintStudio", () => {
  it("is Premium and Venue only (QR-4)", () => {
    expect(PLAN_KEYS.filter(canUsePrintStudio)).toEqual(["premium", "venue"]);
  });
});

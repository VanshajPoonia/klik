import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("./custom-domains", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./custom-domains")>()),
  venueForHost: async () => "venue",
}));

import { proxy } from "../proxy";

function request(path: string) {
  return new NextRequest(`https://photos.venue.test${path}`, { headers: { host: "photos.venue.test" } });
}

describe("proxy on a venue's own domain", () => {
  it("sends a dashboard path to Klik's domain", async () => {
    const response = await proxy(request("/dashboard?tab=1"));
    expect(response.status).toBe(308);
    expect(response.headers.get("location")).toBe("https://example.test/dashboard?tab=1");
  });

  it("keeps a double-slash path on Klik's domain", async () => {
    const response = await proxy(request("//other.test/path"));
    expect(new URL(response.headers.get("location") ?? "").host).toBe("example.test");
  });
});

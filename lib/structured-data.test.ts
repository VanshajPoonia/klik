import { describe, expect, it } from "vitest";
import { PLANS, PLAN_KEYS } from "./plans";
import { FAQ_ITEMS, homeStructuredData } from "./structured-data";

type Graph = {
  "@graph": Array<{
    "@type": string;
    offers?: Array<{ price: string; priceSpecification?: { billingDuration: string } }>;
  }>;
};

const graph = homeStructuredData("https://x.test") as Graph;
const costAnswer = FAQ_ITEMS.find((item) => item.question === "How much does Klik cost?")?.answer ?? "";

describe("home structured data", () => {
  it("lists one offer per plan at the plan price", () => {
    const app = graph["@graph"].find((node) => node["@type"] === "WebApplication");
    expect(app?.offers).toHaveLength(PLAN_KEYS.length);
    expect(app?.offers?.map((offer) => offer.price)).toEqual(
      PLAN_KEYS.map((key) => (PLANS[key].priceCents / 100).toFixed(2)),
    );
  });

  it("matches the price the pricing section shows", () => {
    const app = graph["@graph"].find((node) => node["@type"] === "WebApplication");
    expect(app?.offers?.map((offer) => `$${Number(offer.price)}`)).toEqual(PLAN_KEYS.map((key) => PLANS[key].price));
  });

  it("marks only the monthly plan as billed monthly", () => {
    const app = graph["@graph"].find((node) => node["@type"] === "WebApplication");
    expect(app?.offers?.map((offer) => offer.priceSpecification?.billingDuration ?? null)).toEqual(
      PLAN_KEYS.map((key) => (PLANS[key].priceSuffix === "per month" ? "P1M" : null)),
    );
  });

  it("states every plan price in the cost answer", () => {
    expect(costAnswer).toContain(PLANS.event.price);
    expect(costAnswer).toContain(PLANS.premium.price);
    expect(costAnswer).toContain(PLANS.venue.price);
    expect(costAnswer).toContain(PLANS.venue.priceNote);
  });

  it("keeps the upload answer in step with the plans", () => {
    expect(PLANS.event.features).toContain("30-day upload window");
    expect(PLANS.event.features).toContain("6-month gallery access");
    expect(PLANS.premium.features).toContain("12-month upload window");
  });

  it("makes no review or rating claim", () => {
    const json = JSON.stringify(graph);
    expect(json).not.toContain("AggregateRating");
    expect(json).not.toContain('"Review"');
  });

  it("has four answers with no em dash", () => {
    expect(FAQ_ITEMS).toHaveLength(4);
    for (const item of FAQ_ITEMS) expect(item.answer).not.toContain("—");
  });
});

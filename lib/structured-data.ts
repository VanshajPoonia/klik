import { PLANS, PLAN_KEYS } from "@/lib/plans";

export const KLIK_DESCRIPTION =
  "Give your event a QR code. Guests scan it, upload photos and videos from their own phone, and watch one shared gallery fill up live. No app, no account.";

const { event, premium, venue } = PLANS;

// Questions hosts ask, answered only with what the home page already says.
export const FAQ_ITEMS: ReadonlyArray<{ question: string; answer: string }> = [
  {
    question: "How do guests share photos with Klik?",
    answer:
      "Guests scan your event's QR code and add photos and videos from their own phone to one shared album. No app, no account, no sign-up for them. Every upload lands in the gallery within seconds.",
  },
  {
    question: "How much does Klik cost?",
    answer: `${event.name} is ${event.price} and ${premium.name} is ${premium.price}, both paid once with no subscription. ${venue.name} is ${venue.price} ${venue.priceSuffix} (${venue.billingNote}), or the ${venue.priceNote}. Every option includes unlimited guests with no per-person fees.`,
  },
  {
    question: "Can I keep the gallery private?",
    answer:
      "Yes. Make the gallery public, password-protected, or fully private. You can approve every photo before it's public, and choose whether guests can save photos and videos.",
  },
  {
    question: "How long can guests upload?",
    answer: `${event.name} includes a 30-day upload window and 6-month gallery access. ${premium.name} has a 12-month upload window.`,
  },
];

const kreativVantage = {
  "@type": "Organization",
  "@id": "https://www.kreativvantage.com/#organization",
  name: "KreativVantage",
  url: "https://www.kreativvantage.com",
};

export function homeStructuredData(appUrl: string) {
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebApplication",
        "@id": `${appUrl}/#app`,
        name: "Klik",
        url: `${appUrl}/`,
        description: KLIK_DESCRIPTION,
        applicationCategory: "MultimediaApplication",
        featureList: event.features.slice(0, 6),
        offers: PLAN_KEYS.map((key) => {
          const price = (PLANS[key].priceCents / 100).toFixed(2);
          return {
            "@type": "Offer",
            name: PLANS[key].name,
            price,
            priceCurrency: "USD",
            description: `${PLANS[key].price} ${PLANS[key].priceSuffix}`,
            // A monthly plan says so in the data, not only in the description.
            ...(PLANS[key].priceSuffix === "per month" && {
              priceSpecification: { "@type": "UnitPriceSpecification", price, priceCurrency: "USD", billingDuration: "P1M" },
            }),
          };
        }),
        publisher: kreativVantage,
      },
      {
        "@type": "FAQPage",
        "@id": `${appUrl}/#faq`,
        mainEntity: FAQ_ITEMS.map((item) => ({
          "@type": "Question",
          name: item.question,
          acceptedAnswer: { "@type": "Answer", text: item.answer },
        })),
      },
    ],
  };
}

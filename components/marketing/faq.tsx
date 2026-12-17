import { FAQ_ITEMS } from "@/lib/structured-data";
import { Container } from "./container";

export function Faq() {
  return (
    <section aria-labelledby="faq-title" className="bg-canvas py-24 sm:py-32">
      <Container>
        <h2 id="faq-title" className="max-w-2xl font-display text-4xl leading-tight tracking-tight text-paper sm:text-5xl">
          Questions hosts ask
        </h2>
        <div className="mt-12 grid gap-x-14 gap-y-10 md:grid-cols-2">
          {FAQ_ITEMS.map((item) => (
            <div key={item.question}>
              <h3 className="font-display text-2xl leading-snug text-paper">{item.question}</h3>
              <p className="mt-3 text-lg leading-relaxed text-muted">{item.answer}</p>
            </div>
          ))}
        </div>
      </Container>
    </section>
  );
}

import { PRODUCTS, plateCutout, type Product } from "@/lib/data";
import { ValAvatar } from "@/components/brand";

/** The three shown when they're all in stock; anything missing is filled from the same shelf. */
const FIRST = ["edb-003", "edb-002", "edb-004"];
const rank = (p: Product) => (FIRST.indexOf(p.id) + 1 || 99);
const shortName = (p: Product) => p.name.replace(/( \d[\d:]*)? Live Rosin Gummies$/, "");

/** An example of texting Val, on the join page's dark panel. The products, photos and prices are the shop's own. */
export function JoinChat() {
  const picks = PRODUCTS.filter((p) => p.house_brand && p.in_stock && /Gummies$/.test(p.name))
    .sort((a, b) => rank(a) - rank(b))
    .slice(0, 3);
  if (!picks.length) return null;
  const [chosen] = picks;

  return (
    <div className="mx-auto flex w-full max-w-[460px] flex-col text-[15px] leading-snug text-[#FAF9F6]">
      <div className="mb-6 flex items-center gap-3 [@media(max-height:760px)]:hidden">
        <ValAvatar size={44} />
        <div>
          <p className="font-medium">Val</p>
          <p className="text-[13px] text-[#B5AEA3]">Your concierge, by text</p>
        </div>
      </div>
      <Bubble mine at={0}>Any gummies you’d recommend for tonight?</Bubble>
      <Bubble at={1}>{picks.length > 1 ? "Here’s where I’d start." : "Here’s the one I’d start with."}</Bubble>
      <ul className="mt-2 grid grid-cols-3 gap-2 motion-safe:animate-[fade-up_520ms_var(--ease-out)_both]" style={{ animationDelay: "1150ms" }}>
        {picks.map((p) => (
          <li key={p.id} className="overflow-hidden rounded-[14px] bg-[#F3F0E9] text-[#111111]">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={plateCutout(p.image)} alt="" className="aspect-[4/5] w-full object-contain" />
            <div className="px-3 pb-3">
              <p className="text-[13px] leading-tight font-medium">{shortName(p)}</p>
              <p className="mt-0.5 text-[13px] text-[#5F5950]">${p.member_price.toFixed(2)}</p>
            </div>
          </li>
        ))}
      </ul>
      <div className="flex flex-col [@media(max-height:760px)]:hidden">
        <Bubble mine at={3}>{shortName(chosen)}, please.</Bubble>
        <Bubble at={4}>Done, it’s in your cart for ${chosen.member_price.toFixed(2)}.</Bubble>
      </div>
    </div>
  );
}

function Bubble({ mine = false, at, children }: { mine?: boolean; at: number; children: React.ReactNode }) {
  return (
    <p
      className={`mt-3 w-fit max-w-[80%] rounded-[20px] px-4 py-2.5 motion-safe:animate-[fade-up_520ms_var(--ease-out)_both] ${
        mine ? "self-end rounded-br-[6px] bg-[#F3F0E9] text-[#111111]" : "rounded-bl-[6px] bg-[#33312E]"
      }`}
      style={{ animationDelay: `${250 + at * 450}ms` }}
    >
      {children}
    </p>
  );
}

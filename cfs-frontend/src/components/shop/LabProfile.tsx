import { labProfile } from "@/lib/data";

const day = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });

function Values({ title, rows }: { title: string; rows: [string, string][] }) {
  return (
    <div>
      <h4 className="smallcaps text-[var(--color-muted)]">{title}</h4>
      <dl className="mt-3">
        {rows.map(([name, value]) => (
          <div key={name} className="flex items-baseline justify-between gap-4 border-b border-[var(--color-hairline)] py-2 text-[14px]">
            <dt>{name}</dt>
            <dd className="tnum text-[var(--color-muted)]">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/** Cannabinoids and terpenes, exactly as Copper State's own menu lists them (cfs-backend/data/profiles.json).
 *  A product with no listed values shows nothing here; values are never estimated. */
export function LabProfile({ id }: { id: string }) {
  const p = labProfile(id);
  if (!p) return null;
  const cannabinoids = p.cannabinoids ?? [];
  const terpenes = p.terpenes ?? [];
  return (
    <section aria-labelledby="lab" className="mt-10" data-lab-profile>
      <h3 id="lab" className="display text-[26px]">{terpenes.length || p.named_terpenes ? "THC and terpene profile" : "THC profile"}</h3>
      <div className="mt-5 grid gap-8 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
        {cannabinoids.length > 0 && <Values title="Cannabinoids" rows={cannabinoids} />}
        {terpenes.length > 0 && <Values title={p.total_terpenes ? `Terpenes · ${p.total_terpenes} total` : "Terpenes"} rows={terpenes} />}
      </div>
      {p.named_terpenes && (
        <p className="text-[14px]">
          Top terpenes: {p.named_terpenes.join(", ")}. <span className="text-[var(--color-muted)]">Amounts aren&rsquo;t listed.</span>
        </p>
      )}
      <p className="mt-4 text-[12px] leading-relaxed text-[var(--color-muted)]">
        {p.read_on ? (
          <>
            As listed on the <a href={p.source} target="_blank" rel="noreferrer" className="underline underline-offset-4">Sol Flower menu</a> on {day(p.read_on)}.
            Values vary by batch and can differ slightly from the potency shown above.
          </>
        ) : (
          "From the product’s menu description."
        )}
      </p>
    </section>
  );
}

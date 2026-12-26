/** The terms behind every "Free delivery*" on the site. General wording until Copper State Farms
 *  confirms the exact terms (minimum order, area, hours); change it here and it changes everywhere. */
export const DELIVERY_TERMS =
  "Restrictions apply. Delivery is available to eligible Arizona addresses for members 21 and older, with ID checked at the door.";

/** The restrictions note. Goes right under each free-delivery claim, which carries the asterisk. */
export function DeliveryNote({ className = "" }: { className?: string }) {
  return (
    <p data-delivery-note className={`text-[12px] leading-relaxed text-[var(--color-muted)] ${className}`}>
      <span aria-hidden>*</span>
      {DELIVERY_TERMS}
    </p>
  );
}

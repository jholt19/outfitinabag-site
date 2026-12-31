import { buyerPayment, type BuyerOrder } from "@/lib/buyer-payments";

export default function BuyerPayment({ order }: { order: BuyerOrder }) {
  const { original, currency, refunded, net } = buyerPayment(order);
  const formatter = new Intl.NumberFormat("en-US", { style: "currency", currency });
  const money = (cents: number | null) => cents === null ? "—" : formatter.format(cents / 100);
  if (refunded === 0) return <>{money(original)}</>;

  return (
    <dl className="space-y-1 text-sm font-normal tracking-normal tabular-nums text-neutral-700">
      <div className="flex justify-between gap-4">
        <dt>Original payment</dt><dd>{money(original)}</dd>
      </div>
      {refunded !== null && (
        <div className="flex justify-between gap-4 text-emerald-800">
          <dt>Refunded</dt><dd>−{money(refunded)}</dd>
        </div>
      )}
      <div className="flex justify-between gap-4 border-t border-black/10 pt-1 font-semibold text-black">
        <dt>Net payment</dt><dd>{money(net)}</dd>
      </div>
    </dl>
  );
}

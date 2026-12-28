"use client";

import { useActionState } from "react";
import { approveRefund } from "./refund-staging-action";

export function RefundStagingForm({ returnId, itemId, quantity, allowShipping, allowTax }: {
  returnId: string; itemId: string; quantity: number; allowShipping: boolean; allowTax: boolean;
}) {
  const [failure, submit, pending] = useActionState(approveRefund, null);
  return (
    <form action={submit} aria-label="Stage sandbox refund" aria-busy={pending}>
      <fieldset disabled={pending} className="flex flex-wrap gap-2">
        <input type="hidden" name="id" value={returnId} />
        <input type="hidden" name="item" value={itemId} />
        <label>Refund merchandise quantity <input name="quantity" type="number" min="1" max={quantity} defaultValue={quantity} required /></label>
        {allowShipping && <label>Approved shipping cents <input name="shipping" type="number" min="0" defaultValue={0} required /></label>}
        {allowTax && <label>Approved tax cents <input name="tax" type="number" min="0" defaultValue={0} required /></label>}
        <button className="rounded-full border px-3" type="submit">
          {pending ? "Staging sandbox refund…" : "Approve sandbox refund"}
        </button>
      </fieldset>
      {pending && <p role="status">Staging the refund. Please wait.</p>}
      {failure && !pending && <p role="alert">{failure.message} Reference: {failure.reference}</p>}
    </form>
  );
}

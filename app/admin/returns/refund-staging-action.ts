"use server";

import { randomUUID } from "node:crypto";
import { redirect } from "next/navigation";
import { getAdmin } from "@/lib/admin";
import { checkoutSandbox } from "@/lib/checkout-sandbox";
import { prisma } from "@/lib/prisma";
import { stageMerchandiseRefund } from "@/lib/settlement-adjustments";

export type RefundStagingFailure = { message: string; reference: string } | null;

function integer(value: FormDataEntryValue | null, minimum: number) {
  if (value === null && minimum === 0) return 0;
  if (typeof value !== "string" || !/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= minimum ? parsed : null;
}

export async function approveRefund(
  _previous: RefundStagingFailure,
  form: FormData,
): Promise<RefundStagingFailure> {
  const reference = randomUUID();
  const fail = (stage: string, message: string) => {
    console.warn("refund_staging_failed", { reference, stage });
    return { message, reference };
  };

  let phase = "administrator_check";
  let refundId: string;
  try {
    const admin = await getAdmin();
    if (!admin) return fail("unauthorized", "Sign in again as a verified administrator before staging a refund.");

    phase = "sandbox_check";
    if (!checkoutSandbox()) return fail("sandbox_unavailable", "Sandbox refund staging is unavailable. Ask an administrator to check the deployment configuration.");

    const id = form.get("id");
    const item = form.get("item");
    const quantity = integer(form.get("quantity"), 1);
    const shippingCents = integer(form.get("shipping"), 0);
    const taxCents = integer(form.get("tax"), 0);
    if (typeof id !== "string" || !id || typeof item !== "string" || !item ||
        quantity === null || shippingCents === null || taxCents === null) {
      return fail("invalid_fields", "Enter a whole merchandise quantity and valid shipping and tax amounts.");
    }
    phase = "return_lookup";
    const row = await prisma.returnRequest.findUnique({
      where: { id }, select: { orderId: true, lines: { select: { orderItemId: true, quantity: true } } },
    });
    if (!row || row.lines.length !== 1 || row.lines[0].orderItemId !== item || quantity > row.lines[0].quantity) {
      return fail("return_line_mismatch", "Refresh Returns administration and verify the selected return item and quantity.");
    }

    phase = "stage_transaction";
    const refund = await stageMerchandiseRefund({
      orderId: row.orderId, orderItemId: item, returnRequestId: id, quantity,
      shippingCents, taxCents, requestKey: `return-${id}`, actorId: admin.userId,
    });
    refundId = refund.id;
  } catch (error) {
    // Prisma and provider errors can include request values, connection details, or customer data.
    const code = typeof error === "object" && error && "code" in error && typeof error.code === "string" &&
      /^P\d{4}$/.test(error.code) ? error.code : undefined;
    console.warn("refund_staging_failed", { reference, stage: phase, code });
    return { reference, message: "Refund staging could not be confirmed. Refresh and check this return for an existing refund before retrying. If the problem persists, share this reference with support." };
  }

  // The redirect is outside the catch and runs only after the transaction returns.
  redirect(`/admin/returns?stagedRefund=${encodeURIComponent(refundId)}`);
}

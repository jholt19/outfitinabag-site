"use server";

import { notFound, redirect } from "next/navigation";
import { requireAdmin } from "@/lib/admin";
import { applyShippoSandboxDelivery, shippoRehearsalEnabled, shippoRehearsalShipment } from "@/lib/shippo-delivery";

export async function verifyShippoSandboxShipment(formData: FormData) {
  const admin = await requireAdmin();
  if (!shippoRehearsalEnabled()) notFound();

  const orderId = formData.get("orderId");
  const shipmentId = formData.get("shipmentId");
  if (typeof orderId !== "string" || !/^[a-z0-9_-]{1,80}$/i.test(orderId) ||
      typeof shipmentId !== "string") notFound();

  const scope = shippoRehearsalShipment(orderId, shipmentId);
  if (!scope) notFound();

  const result = await applyShippoSandboxDelivery(scope, `shippo-sandbox:${admin.userId}`);
  if (result === "not-found") notFound();
  redirect(`/admin/orders/${orderId}?shippo=${result}`);
}

export async function verifyShippoFinancialRehearsal() {
  const admin = await requireAdmin();
  if (!shippoRehearsalEnabled()) notFound();
  const { verifyFinancialRehearsalPackages } = await import("@/lib/shippo-financial-rehearsal");
  const result = await verifyFinancialRehearsalPackages(`shippo-sandbox:${admin.userId}`);
  if (result === "out-of-scope") notFound();
  redirect(`/admin/orders?carrierRehearsal=${result}#carrier-rehearsal`);
}

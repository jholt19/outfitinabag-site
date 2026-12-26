import { historicalOrderA, matchesHistoricalOrderA } from "@/lib/financial-rehearsal-policy";
import { accounts, orders } from "@/lib/financial-rehearsal-fixtures";
import { recordedPolicy } from "@/lib/financial-policy";
import { prisma } from "@/lib/prisma";
import { applyShippoSandboxDelivery, shippoRehearsalEnabled } from "@/lib/shippo-delivery";
import { shippoDeliveredFixture } from "@/lib/shippo-sandbox";

const labels = ["A", "B"] as const;
const bundleIds = labels.flatMap((label) => orders[label].lines.map(([bundle]) => bundle));

export async function financialRehearsalPackages() {
  if (!shippoRehearsalEnabled()) return null;
  const candidates = await prisma.order.findMany({
    where: { items: { some: { bundleId: { in: bundleIds } } } },
    take: 3,
    include: {
      items: { include: { vendor: true } },
      shipments: { include: { lines: true } },
      paymentEvents: { where: { liveMode: false, type: { in: [
        "checkout.session.completed", "checkout.session.async_payment_succeeded",
      ] } }, select: { objectId: true, stripeEventId: true, orderId: true, liveMode: true, type: true } },
    },
  });
  if (candidates.length !== 2 ||
      new Set(candidates.map((order) => order.stripePaymentId)).size !== 2) return null;

  const packages = [];
  for (const label of labels) {
    const expected = orders[label];
    const order = candidates.find(({ items }) => items.some(({ bundleId }) => bundleId === expected.lines[0][0]));
    if (!order || !order.orderNumber || order.orderNumber <= 1001 ||
        order.status !== "paid" || order.settlementType !== "PLATFORM" || order.currency !== "usd" ||
        !order.stripeSessionId.startsWith("cs_test_") || !order.stripePaymentId?.startsWith("pi_") ||
        !order.checkoutHoldId || order.amountTotal !== expected.charge || order.merchandiseCents !== expected.charge ||
        order.discountCents !== expected.discount || order.shippingCents !== 0 || order.taxCents !== 0 ||
        order.promoCode !== (label === "A" ? "PREVIEWFINA10" : null) ||
        order.items.length !== expected.lines.length || order.shipments.length !== expected.lines.length ||
        !order.paymentEvents.some(({ objectId }) => objectId === order.stripeSessionId)) return null;
    const terms = recordedPolicy(order.riskPolicy);
    if (!terms || terms.returnDays !== 14 || terms.settlementDays !== 15) return null;
    const hold = await prisma.checkoutHold.findUnique({ where: { id: order.checkoutHoldId } });
    if (hold?.status !== "CONSUMED" || hold.stripeSessionId !== order.stripeSessionId ||
        hold.activeUserId || hold.userId !== order.clerkUserId) return null;
    if (terms.marketTimeZone !== "America/Chicago" &&
        !matchesHistoricalOrderA(label, order, hold, order.paymentEvents.find(({ stripeEventId }) =>
          stripeEventId === historicalOrderA.completionEventId))) return null;

    for (const [bundleId, vendorIndex, quantity, merchandise, commission] of expected.lines) {
      const item = order.items.find((line) => line.bundleId === bundleId);
      if (!item || item.vendor.status.toLowerCase() !== "approved" ||
          item.vendor.stripeAccountId !== accounts[vendorIndex] || item.quantity !== quantity ||
          item.merchandiseCents !== merchandise || item.commissionCents !== commission ||
          item.vendorPayoutCents !== merchandise - commission) return null;
      const shipment = order.shipments.find(({ vendorId }) => vendorId === item.vendorId);
      if (!shipment?.shippedAt || shipment.shippedAt > new Date() ||
          shipment.carrier !== "shippo" || shipment.trackingNumber !== shippoDeliveredFixture ||
          shipment.lines.length !== 1 || shipment.lines[0].orderItemId !== item.id ||
          shipment.lines[0].quantity !== quantity) return null;
      const events = await prisma.carrierDeliveryEvent.findMany({ where: { shipmentId: shipment.id }, take: 2 });
      const event = events[0];
      if (shipment.carrierVerifiedAt ? (
        shipment.status !== "DELIVERED" || events.length !== 1 ||
        event.id !== `shippo-sandbox:${shipment.id}:delivered` ||
        shipment.deliveredAt?.getTime() !== event.deliveredAt.getTime() ||
        shipment.carrierEvidence !== "Simulated delivery confirmed by Shippo test tracking."
      ) : (shipment.status !== "SHIPPED" || shipment.deliveredAt || events.length)) return null;

      packages.push({
        orderId: order.id, orderNumber: order.orderNumber, label, shipmentId: shipment.id,
        vendorName: item.vendor.name, vendorAccount: accounts[vendorIndex], quantity,
        itemId: item.id, bundleId, verifiedAt: shipment.carrierVerifiedAt, deliveredAt: shipment.deliveredAt,
        evidence: shipment.carrierEvidence, eventId: event?.id,
      });
    }
  }
  return packages;
}

export async function verifyFinancialRehearsalPackages(actorId: string) {
  const packages = await financialRehearsalPackages();
  if (!packages) return "out-of-scope";
  if (!/^shippo_test_[A-Za-z0-9_-]+$/.test(process.env.SHIPPO_API_KEY ?? "")) {
    return "provider-unavailable";
  }

  let applied = false;
  for (const row of packages) {
    const result = await applyShippoSandboxDelivery({
      id: row.shipmentId, orderId: row.orderId,
      order: { orderNumber: row.orderNumber, status: "paid", stripeSessionId: { startsWith: "cs_test_" } },
      vendor: { stripeAccountId: row.vendorAccount, status: { equals: "approved", mode: "insensitive" } },
      lines: { some: { quantity: row.quantity, orderItemId: row.itemId, orderItem: { bundleId: row.bundleId } } },
    }, actorId);
    if (result === "provider-unavailable" || result === "not-found") {
      return result;
    }
    if (result === "verified") applied = true;
  }
  return applied ? "verified" : "already-verified";
}

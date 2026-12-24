import { accounts, orders, requireMatch as check } from "./financial-rehearsal-plan.mjs";

export async function verifyFixtureShipments({
  prisma, read, shipmentIds, execute, lookupDelivery, applyDelivery, trackingNumber,
}) {
  check(shipmentIds.length === 3 && new Set(shipmentIds).size === 3 &&
    shipmentIds.every((id) => /^c[a-z0-9]{24}$/.test(id)), "Expected three distinct shipment identifiers.");
  const snapshot = await read();
  const expected = Object.entries(orders).flatMap(([label, { lines }]) =>
    lines.map(([bundle, vendorIndex, quantity]) => {
      const { order } = snapshot[label];
      return { order, item: order.items.find((item) => item.bundleId === bundle), vendorIndex, quantity };
    }));
  check(Object.values(snapshot).every(({ order, providerRefund, providerTransfer, providerReversal }) =>
    order.orderNumber !== 1001 && !order.refunds.length && !providerRefund && !providerTransfer && !providerReversal &&
    order.transfers.every((row) => row.status === "PENDING" && !row.stripeTransferId && !row.attempts)),
  "Carrier rehearsal requires untouched financial fixtures.");

  const load = () => prisma.shipment.findMany({
    where: { orderId: { in: Object.values(snapshot).map(({ order }) => order.id) } },
    include: { lines: true, vendor: true },
  });
  const initial = await load();
  check(initial.length === 3, "Expected exactly three fixture packages.");
  const eventId = (id) => `shippo-sandbox:${id}:delivered`;
  const findEvent = (id) => prisma.carrierDeliveryEvent.findUnique({ where: { id: eventId(id) } });
  const eventCount = (id) => prisma.carrierDeliveryEvent.count({ where: { shipmentId: id } });
  const alreadyVerified = async (shipment) => {
    const event = await findEvent(shipment.id);
    const count = await eventCount(shipment.id);
    if (!shipment.carrierVerifiedAt) {
      check(shipment.status === "SHIPPED" && !shipment.deliveredAt && !event && count === 0,
        "Unexpected unverified shipment state.");
      return false;
    }
    check(shipment.status === "DELIVERED" && event?.shipmentId === shipment.id && count === 1 &&
      shipment.deliveredAt?.getTime() === event.deliveredAt.getTime() &&
      shipment.carrierEvidence === "Simulated delivery confirmed by Shippo test tracking.",
    "Existing delivery does not match the rehearsal evidence.");
    return true;
  };
  const packages = [];
  for (const [index, { order, item, vendorIndex, quantity }] of expected.entries()) {
    const shipment = initial.find(({ id }) => id === shipmentIds[index]);
    check(item && shipment?.orderId === order.id && shipment.vendorId === item.vendorId &&
      shipment.vendor.stripeAccountId === accounts[vendorIndex] && shipment.vendor.status.toLowerCase() === "approved" &&
      shipment.shippedAt && shipment.shippedAt <= new Date() && shipment.carrier === "shippo" &&
      shipment.trackingNumber === trackingNumber && shipment.lines.length === 1 &&
      shipment.lines[0].orderItemId === item.id && shipment.lines[0].quantity === quantity,
    "Shipment order, vendor, tracking or quantity does not match the fixture.");
    packages.push({ shipment, verified: await alreadyVerified(shipment) });
  }

  if (!execute) return packages.map(({ verified }) => verified ? "already verified" : "ready for Shippo lookup");
  if (packages.some(({ verified }) => !verified)) await lookupDelivery();
  for (const { shipment, verified } of packages) {
    if (verified) continue;
    await applyDelivery({
      eventId: eventId(shipment.id), shipmentId: shipment.id, deliveredAt: new Date(), carrier: "shippo",
      trackingNumber, actorId: "local-preview-financial-rehearsal",
      evidence: "Simulated delivery confirmed by Shippo test tracking.",
    });
    const saved = (await load()).find(({ id }) => id === shipment.id);
    check(saved && await alreadyVerified(saved), "Delivery did not reconcile. Stop and inspect before retrying.");
  }
  check(JSON.stringify(await read()) === JSON.stringify(snapshot), "Financial state changed during delivery rehearsal.");
  return packages.map(({ verified }) => verified ? "already verified" : "verified");
}

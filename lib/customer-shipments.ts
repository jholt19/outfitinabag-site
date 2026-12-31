export const shipmentLines = {
  select: {
    quantity: true,
    shipment: { select: {
      id: true, orderId: true, vendorId: true, status: true, shippedAt: true, deliveredAt: true,
    } },
  },
} as const;

type ShipmentLine = {
  quantity: number;
  shipment: { id: string; status: string; shippedAt: Date | null; deliveredAt: Date | null };
};

type Item = {
  quantity: number;
  orderId: string;
  vendorId: string | null;
  fulfillmentStatus: string | null;
  shipmentLines: (ShipmentLine & { shipment: { orderId: string; vendorId: string } })[];
};

function progress(quantity: number, lines: ShipmentLine[], legacy: string | null) {
  if (!lines.length) {
    const status = legacy || "PENDING";
    const delivered = status === "DELIVERED" ? quantity : 0;
    return { status, delivered, shipped: status === "SHIPPED" ? quantity : delivered };
  }
  let shipped = 0;
  let delivered = 0;
  for (const line of lines) {
    const done = line.shipment.status === "DELIVERED" && line.shipment.deliveredAt;
    if (done) delivered += line.quantity;
    if (done || line.shipment.shippedAt) shipped += line.quantity;
  }
  return {
    status: label(quantity, shipped, delivered),
    delivered: Math.min(quantity, delivered),
    shipped: Math.min(quantity, shipped),
  };
}

function label(quantity: number, shipped: number, delivered: number) {
  if (!quantity) return "PENDING";
  return delivered >= quantity ? "DELIVERED"
    : delivered > 0 ? "PARTIALLY DELIVERED"
      : shipped >= quantity ? "SHIPPED"
        : shipped > 0 ? "PARTIALLY SHIPPED" : "PENDING";
}

export function customerFulfillment(quantity: number, lines: ShipmentLine[], legacyStatus: string | null) {
  const { status, shipped } = progress(quantity, lines, legacyStatus);
  return { status, remaining: lines.length ? quantity - shipped : null };
}

export function itemProgress(item: Item) {
  const lines = item.shipmentLines.filter(({ shipment }) =>
    shipment.orderId === item.orderId && shipment.vendorId === item.vendorId);
  return progress(item.quantity, lines, item.fulfillmentStatus);
}

export function orderProgress(items: Item[]) {
  let quantity = 0;
  let shipped = 0;
  let delivered = 0;
  let cancelled = 0;
  let processing = false;
  for (const item of items) {
    const state = itemProgress(item);
    if (state.status === "CANCELLED") {
      cancelled++;
      continue;
    }
    processing ||= state.status === "PROCESSING";
    quantity += item.quantity;
    shipped += state.shipped;
    delivered += state.delivered;
  }
  const status = cancelled && !quantity ? "CANCELLED"
    : processing && !shipped ? "PROCESSING" : label(quantity, shipped, delivered);
  return { status, delivered };
}

export function vendorProgress(items: Item[]) {
  const orders = new Map<string, Item[]>();
  for (const item of items) {
    const group = orders.get(item.orderId) ?? [];
    group.push(item);
    orders.set(item.orderId, group);
  }
  const counts = { totalOrders: orders.size, deliveredCount: 0, deliveredUnits: 0,
    shippedCount: 0, partialCount: 0, processingCount: 0 };
  for (const group of orders.values()) {
    const { status, delivered } = orderProgress(group);
    counts.deliveredUnits += delivered;
    if (status === "DELIVERED") counts.deliveredCount++;
    else if (status === "SHIPPED") counts.shippedCount++;
    else if (status.startsWith("PARTIALLY")) counts.partialCount++;
    else if (status !== "CANCELLED") counts.processingCount++;
  }
  return counts;
}

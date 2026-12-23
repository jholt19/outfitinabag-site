type ShipmentLine = {
  quantity: number;
  shipment: { id: string; status: string; shippedAt: Date | null; deliveredAt: Date | null };
};

export function customerFulfillment(quantity: number, lines: ShipmentLine[], legacyStatus: string | null) {
  if (!lines.length) return { status: legacyStatus || "PENDING", remaining: null };
  const shipped = lines.reduce((total, line) => total + (line.shipment.shippedAt ? line.quantity : 0), 0);
  const delivered = lines.reduce((total, line) => total +
    (line.shipment.status === "DELIVERED" && line.shipment.deliveredAt ? line.quantity : 0), 0);
  const remaining = Math.max(0, quantity - shipped);
  const status = delivered >= quantity ? "DELIVERED"
    : delivered > 0 ? "PARTIALLY DELIVERED"
      : shipped >= quantity ? "SHIPPED"
        : shipped > 0 ? "PARTIALLY SHIPPED" : "PENDING";
  return { status, remaining };
}

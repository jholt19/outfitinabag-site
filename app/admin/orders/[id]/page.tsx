import { shipmentLines, itemProgress } from "@/lib/customer-shipments";
import { byVendor, emptyBalance, payoutEntries } from "@/lib/payout-balances";
import { shippoRehearsalEnabled, shippoRehearsal } from "@/lib/shippo-delivery";
import { verifyShippoSandboxShipment } from "../actions/verifyShippoSandboxShipment";
import { openShipping } from "@/lib/shipping-address";
import { requireAdmin } from "@/lib/admin";
import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { markVendorPaidForOrder } from "../actions/markVendorPaidForOrder";

export const dynamic = "force-dynamic";

function fmtCents(cents: number | null | undefined) {
  if (cents == null) return "—";
  return `$${(cents / 100).toFixed(2)}`;
}

export default async function AdminOrderDetailPage({
  params, searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ shippo?: string }>;
}) {
  await requireAdmin();
  const { id } = await params;

  const order = await prisma.order.findUnique({
    where: { id },
    include: {
      items: {
        orderBy: { createdAt: "asc" },
        include: { shipmentLines, vendor: true, bundle: true },
      },
    },
  });

  if (!order) {
    return (
      <main style={{ maxWidth: 1100, margin: "0 auto", padding: 24 }}>
        <h1 style={{ margin: 0 }}>Order not found</h1>
        <div style={{ marginTop: 16 }}>
          <Link href="/admin/orders">← Back to Orders</Link>
        </div>
      </main>
    );
  }

  const rehearsalShipments = shippoRehearsalEnabled() && order.orderNumber === shippoRehearsal.orderNumber
    ? await prisma.shipment.findMany({
        where: { orderId: order.id, id: { in: Object.keys(shippoRehearsal.shipments) } },
        select: { id: true, carrierVerifiedAt: true, vendor: { select: { name: true } } },
        orderBy: { vendor: { name: "asc" } },
      })
    : [];
  const { shippo } = await searchParams;
  const rehearsalMessage = shippo === "verified" ? "Sandbox delivery verified."
    : shippo === "already-verified" ? "Delivery was already verified. No new event was recorded."
      : shippo === "provider-unavailable" ? "Shippo sandbox tracking is unavailable." : null;

  let shipping: ReturnType<typeof openShipping> | null = null;
  if (order.shippingAddressEncrypted) {
    try {
      shipping = openShipping(order.shippingAddressEncrypted, order.stripeSessionId);
    } catch {
      // Keep the order available to the administrator if the address key is unavailable.
    }
  }

  const balances = byVendor(await payoutEntries({ orderId: order.id }));
  const vendors = new Map<
    string,
    { vendorId: string; name: string; email: string; pending: number; paid: number; total: number; count: number }
  >();

  for (const it of order.items) {
    const v = it.vendor;
    const vendorId = it.vendorId;
    const balance = balances.get(vendorId) ?? emptyBalance();

    if (!vendors.has(vendorId)) {
      vendors.set(vendorId, {
        vendorId,
        name: v?.name ?? "Unknown vendor",
        email: v?.email ?? "—",
        pending: balance.pending,
        paid: balance.paid,
        total: balance.pending + balance.paid,
        count: 0,
      });
    }

    const row = vendors.get(vendorId)!;
    row.count += 1;
  }

  const vendorRows = Array.from(vendors.values()).sort((a, b) => b.total - a.total);

  return (
    <main style={{ maxWidth: 1100, margin: "0 auto", padding: 24 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 12, flexWrap: "wrap" }}>
        <div>
          <h1 style={{ margin: 0 }}>Order Details</h1>
          <p style={{ color: "#666", marginTop: 8 }}>
            <span style={{ fontFamily: "monospace" }}>{order.id}</span>
          </p>
        </div>
        <Link href="/admin/orders" style={{ fontWeight: 900 }}>
          ← Back to Orders
        </Link>
      </div>

      {rehearsalShipments.length > 0 && (
        <section className="mt-4 space-y-3 rounded-xl border border-black/10 p-4">
          <h2 className="font-semibold">Shippo sandbox delivery</h2>
          {rehearsalMessage && <p role="status">{rehearsalMessage}</p>}
          {rehearsalShipments.map((shipment) => (
            <form key={shipment.id} action={verifyShippoSandboxShipment} className="flex flex-wrap items-center gap-3">
              <input type="hidden" name="orderId" value={order.id} />
              <input type="hidden" name="shipmentId" value={shipment.id} />
              <span>{shipment.vendor.name}</span>
              {shipment.carrierVerifiedAt && (
                <time dateTime={shipment.carrierVerifiedAt.toISOString()}>{shipment.carrierVerifiedAt.toISOString()}</time>
              )}
              <button type="submit" className="rounded border border-black/20 px-3 py-1 text-sm">
                {shipment.carrierVerifiedAt ? "Replay delivery check" : "Verify test delivery"}
              </button>
            </form>
          ))}
        </section>
      )}

      {order.shippingAddressEncrypted && (
        <section className="mt-4 rounded-xl border border-black/10 p-4">
          <h2 className="font-semibold">Shipping address</h2>
          {shipping ? (
            <address className="not-italic">
              {[shipping.name, shipping.address.line1, shipping.address.line2,
                [shipping.address.city, shipping.address.state, shipping.address.postal_code].filter(Boolean).join(" "),
                shipping.address.country].filter(Boolean).map((line, index) => <div key={index}>{line}</div>)}
            </address>
          ) : <p>Shipping address is temporarily unavailable.</p>}
        </section>
      )}

      <section style={{ marginTop: 14, border: "1px solid #e5e7eb", borderRadius: 12, background: "white", padding: 14 }}>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 12 }}>
          <div style={{ border: "1px solid #eee", borderRadius: 12, padding: 12 }}>
            <div style={{ fontSize: 12, opacity: 0.7, fontWeight: 900 }}>DATE</div>
            <div style={{ fontSize: 14, fontWeight: 950, marginTop: 6 }}>{new Date(order.createdAt).toLocaleString()}</div>
          </div>

          <div style={{ border: "1px solid #eee", borderRadius: 12, padding: 12 }}>
            <div style={{ fontSize: 12, opacity: 0.7, fontWeight: 900 }}>CUSTOMER</div>
            <div style={{ fontSize: 14, fontWeight: 950, marginTop: 6 }}>{order.email ?? "—"}</div>
          </div>

          <div style={{ border: "1px solid #eee", borderRadius: 12, padding: 12 }}>
            <div style={{ fontSize: 12, opacity: 0.7, fontWeight: 900 }}>TOTAL</div>
            <div style={{ fontSize: 14, fontWeight: 950, marginTop: 6 }}>
              {fmtCents(order.amountTotal)} {order.currency ? order.currency.toUpperCase() : ""}
            </div>
          </div>

          <div style={{ border: "1px solid #eee", borderRadius: 12, padding: 12 }}>
            <div style={{ fontSize: 12, opacity: 0.7, fontWeight: 900 }}>STATUS</div>
            <div style={{ fontSize: 14, fontWeight: 950, marginTop: 6 }}>{order.status ?? "—"}</div>
          </div>
        </div>

        <div style={{ marginTop: 10, fontSize: 12, opacity: 0.75 }}>
          Stripe session: <span style={{ fontFamily: "monospace" }}>{order.stripeSessionId}</span>
        </div>
      </section>

      <section style={{ marginTop: 16 }}>
        <h2 style={{ fontSize: 18, fontWeight: 950, margin: 0 }}>Vendor Payouts (this order)</h2>

        <div style={{ marginTop: 10, border: "1px solid #e5e7eb", borderRadius: 12, overflow: "hidden", background: "white" }}>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr style={{ background: "#f9fafb", textAlign: "left" }}>
                <th style={{ padding: 12, borderBottom: "1px solid #e5e7eb" }}>Vendor</th>
                <th style={{ padding: 12, borderBottom: "1px solid #e5e7eb" }}>Email</th>
                <th style={{ padding: 12, borderBottom: "1px solid #e5e7eb" }}>Pending</th>
                <th style={{ padding: 12, borderBottom: "1px solid #e5e7eb" }}>Transferred or paid</th>
                <th style={{ padding: 12, borderBottom: "1px solid #e5e7eb" }}>Total</th>
                <th style={{ padding: 12, borderBottom: "1px solid #e5e7eb" }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {vendorRows.map((v) => (
                <tr key={v.vendorId} style={{ borderTop: "1px solid #f1f1f1" }}>
                  <td style={{ padding: 12, fontWeight: 900 }}>{v.name}</td>
                  <td style={{ padding: 12 }}>{v.email}</td>
                  <td style={{ padding: 12 }}>{!balances.has(v.vendorId) || balances.get(v.vendorId)?.review
                    ? "Check settlement" : fmtCents(v.pending)}</td>
                  <td style={{ padding: 12 }}>{fmtCents(v.paid)}</td>
                  <td style={{ padding: 12, fontWeight: 900 }}>{fmtCents(v.total)}</td>
                  <td style={{ padding: 12 }}>
                    {(balances.get(v.vendorId)?.legacyPending ?? 0) > 0 ? (
                      <form action={markVendorPaidForOrder}>
                        <input type="hidden" name="orderId" value={order.id} />
                        <input type="hidden" name="vendorId" value={v.vendorId} />
                        <button
                          type="submit"
                          style={{ padding: "8px 10px", borderRadius: 10, border: "none", background: "#111", color: "white", fontWeight: 900, cursor: "pointer" }}
                        >
                          Mark legacy paid (this order)
                        </button>
                      </form>
                    ) : (
                      <span style={{ opacity: 0.6 }}>—</span>
                    )}
                  </td>
                </tr>
              ))}
              {vendorRows.length === 0 ? (
                <tr>
                  <td colSpan={6} style={{ padding: 16, opacity: 0.7 }}>No order items found.</td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </section>

      <section style={{ marginTop: 16 }}>
        <h2 style={{ fontSize: 18, fontWeight: 950, margin: 0 }}>Items</h2>

        <div style={{ marginTop: 10, border: "1px solid #e5e7eb", borderRadius: 12, overflow: "hidden", background: "white" }}>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr style={{ background: "#f9fafb", textAlign: "left" }}>
                <th style={{ padding: 12, borderBottom: "1px solid #e5e7eb" }}>Bundle</th>
                <th style={{ padding: 12, borderBottom: "1px solid #e5e7eb" }}>Vendor</th>
                <th style={{ padding: 12, borderBottom: "1px solid #e5e7eb" }}>Qty</th>
                <th style={{ padding: 12, borderBottom: "1px solid #e5e7eb" }}>Fulfillment</th>
                <th style={{ padding: 12, borderBottom: "1px solid #e5e7eb" }}>Unit</th>
                <th style={{ padding: 12, borderBottom: "1px solid #e5e7eb" }}>Original vendor share</th>
                <th style={{ padding: 12, borderBottom: "1px solid #e5e7eb" }}>Payout Status</th>
              </tr>
            </thead>
            <tbody>
              {order.items.map((it) => (
                <tr key={it.id} style={{ borderTop: "1px solid #f1f1f1" }}>
                  <td style={{ padding: 12, fontWeight: 900 }}>
                    {it.bundle?.title ?? it.title}
                    {order.checkoutHoldId && order.status === "paid" && (
                      <Link className="block text-xs font-normal underline"
                        href={`/admin/payouts/settlement?order=${encodeURIComponent(order.id)}&item=${encodeURIComponent(it.id)}`}>
                        Stage merchandise refund
                      </Link>
                    )}
                  </td>
                  <td style={{ padding: 12 }}>{it.vendor?.name ?? "—"}</td>
                  <td style={{ padding: 12 }}>{it.quantity}</td>
                  <td style={{ padding: 12 }}>{itemProgress(it).status}</td>
                  <td style={{ padding: 12 }}>{fmtCents(it.unitPrice)}</td>
                  <td style={{ padding: 12 }}>{fmtCents(it.vendorPayoutCents)}</td>
                  <td style={{ padding: 12 }}>
                    {order.settlementType || order.financialVersion != null ? "See settlement" : it.payoutStatus === "PAID"
                      ? `PAID ✅${it.paidAt ? ` (${new Date(it.paidAt).toLocaleDateString()})` : ""}`
                      : "PENDING ⏳"}
                  </td>
                </tr>
              ))}

              {order.items.length === 0 ? (
                <tr>
                  <td colSpan={7} style={{ padding: 16, opacity: 0.7 }}>No items on this order.</td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </section>
    </main>
  );
}

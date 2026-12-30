import { byVendor, emptyBalance, payoutEntries, summarize } from "@/lib/payout-balances";
import { requireAdmin } from "@/lib/admin";
import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { markVendorPaid } from "./actions/markPaid";

export const dynamic = "force-dynamic";

function fmtCents(cents: number) {
  return `$${(cents / 100).toFixed(2)}`;
}

export default async function AdminPayoutsPage() {
  await requireAdmin();
  const vendors = await prisma.vendor.findMany({
    orderBy: { name: "asc" },
    select: { id: true, name: true, email: true },
  });

  const rows = await payoutEntries({ all: true });
  const balances = byVendor(rows);
  const totals = summarize(rows);

  return (
    <main style={{ maxWidth: 1100, margin: "0 auto", padding: 24 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 12, flexWrap: "wrap" }}>
        <div>
          <h1 style={{ margin: 0 }}>Admin • Payouts</h1>
          <p style={{ marginTop: 8, color: "#666" }}>
            Pending USD · {fmtCents(totals.pending)} including holds. Stripe transfers are net of reversals.
            Bank payouts and destination charges are separate. Use Mark Paid only for reconciled legacy payments.
            {totals.review > 0 && <strong> Excluded pending review · {totals.review} records</strong>}
          </p>
        </div>
        <Link href="/admin/payouts/settlement" className="underline">Settlement review</Link>
        <Link href="/admin/dashboard" style={{ fontWeight: 900 }}>
          ← Back to Dashboard
        </Link>
      </div>

      <div style={{ marginTop: 16, border: "1px solid #e5e7eb", borderRadius: 12, overflow: "hidden", background: "white" }}>
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead>
            <tr style={{ background: "#f9fafb", textAlign: "left" }}>
              <th style={{ padding: 12, borderBottom: "1px solid #e5e7eb" }}>Vendor</th>
              <th style={{ padding: 12, borderBottom: "1px solid #e5e7eb" }}>Email</th>
              <th style={{ padding: 12, borderBottom: "1px solid #e5e7eb" }}>Stripe pending</th>
              <th style={{ padding: 12, borderBottom: "1px solid #e5e7eb" }}>Stripe transferred</th>
              <th style={{ padding: 12, borderBottom: "1px solid #e5e7eb" }}>Legacy pending</th>
              <th style={{ padding: 12 }}>Legacy paid</th>
              <th style={{ padding: 12, borderBottom: "1px solid #e5e7eb" }}>Actions</th>
            </tr>
          </thead>

          <tbody>
            {vendors.map((v) => {
              const balance = balances.get(v.id) ?? emptyBalance();
              return (
                <tr key={v.id}>
                  <td style={{ padding: 12, borderBottom: "1px solid #e5e7eb", fontWeight: 900 }}>{v.name}</td>
                  <td style={{ padding: 12, borderBottom: "1px solid #e5e7eb" }}>{v.email}</td>
                  <td style={{ padding: 12, borderBottom: "1px solid #e5e7eb" }}>{fmtCents(balance.pending - balance.legacyPending)}</td>
                  <td style={{ padding: 12, borderBottom: "1px solid #e5e7eb" }}>{fmtCents(balance.paid - balance.legacyPaid)}</td>
                  <td style={{ padding: 12, borderBottom: "1px solid #e5e7eb" }}>
                    {fmtCents(balance.legacyPending)}
                  </td>
                  <td style={{ padding: 12 }}>{fmtCents(balance.legacyPaid)}
                  </td>
                  <td style={{ padding: 12, borderBottom: "1px solid #e5e7eb" }}>
                    {balance.legacyPending > 0 && (
                      <form action={markVendorPaid}>
                        <input type="hidden" name="vendorId" value={v.id} />
                        <button type="submit" className="rounded-lg bg-black px-3 py-2 text-white">
                          Mark legacy paid
                        </button>
                      </form>
                    )}
                    {balance.review > 0 && <Link href="/admin/payouts/settlement">Review settlement</Link>}
                  </td>
                </tr>
              );
            })}

            {vendors.length === 0 && (
              <tr>
                <td colSpan={7} style={{ padding: 16, opacity: 0.7 }}>
                  No vendors yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </main>
  );
}

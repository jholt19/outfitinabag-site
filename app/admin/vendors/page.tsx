import { byVendor, emptyBalance, payoutEntries } from "@/lib/payout-balances";
import Link from "next/link";

import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin";

export const dynamic = "force-dynamic";

function statusBadge(status: string) {
  const normalized = status.toLowerCase();

  const styles =
    normalized === "approved"
      ? "border-emerald-200 bg-emerald-50 text-emerald-700"
      : normalized === "rejected"
        ? "border-red-200 bg-red-50 text-red-700"
        : "border-amber-200 bg-amber-50 text-amber-700";

  return (
    <div
      className={`rounded-full border px-4 py-2 text-xs font-semibold uppercase tracking-[0.14em] ${styles}`}
    >
      {status}
    </div>
  );
}

function stripeBadge(label: string, active: boolean) {
  return (
    <div
      className={`rounded-full border px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.14em] ${
        active
          ? "border-emerald-200 bg-emerald-50 text-emerald-700"
          : "border-black/10 bg-[#f7f5f2] text-neutral-500"
      }`}
    >
      {label} {active ? "✅" : "⏳"}
    </div>
  );
}

export default async function AdminVendorsPage() {
  await requireAdmin();

  const vendors = await prisma.vendor.findMany({
    orderBy: [
      {
        isFeatured: "desc",
      },
      {
        createdAt: "desc",
      },
    ],
    include: {
      bundles: true,
      orderItems: true,
    },
  });

  const balances = byVendor(await payoutEntries({ all: true }));
  const featuredCount = vendors.filter((vendor) => vendor.isFeatured).length;

  return (
    <main className="mx-auto max-w-7xl px-4 pb-12 pt-6 sm:px-6 lg:px-8">
      <section className="rounded-[32px] border border-black/10 bg-[#f7f5f2] p-6 sm:p-8">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="inline-flex rounded-full bg-black px-4 py-2 text-[11px] font-semibold uppercase tracking-[0.18em] text-white">
              Admin
            </div>

            <h1 className="mt-5 text-[clamp(2.5rem,7vw,5rem)] font-semibold leading-[0.92] tracking-[-0.06em] text-black">
              Vendors
            </h1>

            <p className="mt-4 max-w-xl text-base leading-7 text-neutral-600">
              Approve vendors, feature vendors, edit storefront profiles, and
              manage marketplace seller accounts.
            </p>
          </div>

          <div className="flex flex-wrap gap-3">
            <div className="rounded-full border border-black/10 bg-white px-5 py-3 text-sm font-semibold text-black">
              {vendors.length} Vendors
            </div>

            <div className="rounded-full border border-amber-200 bg-amber-50 px-5 py-3 text-sm font-semibold text-amber-700">
              {featuredCount} Featured
            </div>
          </div>
        </div>
      </section>

      <section className="mt-8 space-y-5">
        {vendors.length === 0 ? (
          <div className="rounded-[24px] border border-black/10 bg-white p-6">
            No vendors found yet.
          </div>
        ) : (
          vendors.map((vendor) => {
            const balance = balances.get(vendor.id) ?? emptyBalance();
            const totalPayouts = balance.pending + balance.paid;
            return (
              <div
                key={vendor.id}
                className="rounded-[24px] border border-black/10 bg-white p-6"
              >
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <div className="flex flex-wrap items-center gap-3">
                      <h2 className="text-2xl font-semibold tracking-[-0.04em] text-black">
                        {vendor.name}
                      </h2>

                      {vendor.isFeatured ? (
                        <span className="rounded-full border border-amber-200 bg-amber-50 px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.14em] text-amber-700">
                          Featured ⭐
                        </span>
                      ) : null}

                      {vendor.category ? (
                        <span className="rounded-full border border-black/10 bg-[#f7f5f2] px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.14em] text-neutral-600">
                          {vendor.category}
                        </span>
                      ) : null}
                    </div>

                    <p className="mt-2 text-sm text-neutral-600">
                      {vendor.email}
                    </p>

                    {vendor.bio ? (
                      <p className="mt-3 max-w-2xl text-sm leading-6 text-neutral-600">
                        {vendor.bio}
                      </p>
                    ) : (
                      <p className="mt-3 text-sm text-neutral-400">
                        No public bio added yet.
                      </p>
                    )}

                    <p className="mt-3 text-xs text-neutral-400">
                      Created: {new Date(vendor.createdAt).toLocaleDateString()}
                    </p>
                  </div>

                  {statusBadge(vendor.status)}
                </div>

                <div className="mt-5 grid gap-4 md:grid-cols-4">
                  <div className="rounded-2xl border border-black/10 bg-[#f7f5f2] p-4">
                    <div className="text-xs font-semibold uppercase tracking-[0.14em] text-neutral-500">
                      Bundles
                    </div>

                    <div className="mt-2 text-2xl font-semibold text-black">
                      {vendor.bundles.length}
                    </div>
                  </div>

                  <div className="rounded-2xl border border-black/10 bg-[#f7f5f2] p-4">
                    <div className="text-xs font-semibold uppercase tracking-[0.14em] text-neutral-500">
                      Order Items
                    </div>

                    <div className="mt-2 text-2xl font-semibold text-black">
                      {vendor.orderItems.length}
                    </div>
                  </div>

                  <div className="rounded-2xl border border-black/10 bg-[#f7f5f2] p-4">
                    <div className="text-xs font-semibold uppercase tracking-[0.14em] text-neutral-500">
                      Pending + transferred or paid
                    </div>

                    <div className="mt-2 text-2xl font-semibold text-black">
                      ${(totalPayouts / 100).toFixed(2)}
                    </div>
                  </div>

                  <div className="rounded-2xl border border-black/10 bg-[#f7f5f2] p-4">
                    <div className="text-xs font-semibold uppercase tracking-[0.14em] text-neutral-500">
                      Claimed Login
                    </div>

                    <div className="mt-2 text-sm font-semibold text-black">
                      {vendor.clerkUserId ? "Connected ✅" : "Not claimed"}
                    </div>
                  </div>
                </div>

                <div className="mt-5 flex flex-wrap gap-2">
                  {stripeBadge("Stripe", !!vendor.stripeAccountId)}
                  {stripeBadge("Onboarding", vendor.stripeOnboardingDone)}
                  {stripeBadge("Charges", vendor.stripeChargesEnabled)}
                  {stripeBadge("Payouts", vendor.stripePayoutsEnabled)}
                </div>

                <div className="mt-6 grid gap-4 lg:grid-cols-2">
                  <div className="rounded-2xl border border-black/10 bg-[#f7f5f2] p-4">
                    <div className="text-xs font-semibold uppercase tracking-[0.14em] text-neutral-500">
                      Approval Controls
                    </div>

                    <div className="mt-4 flex flex-wrap gap-3">
                      <form
                        action={`/api/admin/vendors/${vendor.id}/status`}
                        method="POST"
                      >
                        <input type="hidden" name="status" value="approved" />
                        <button
                          type="submit"
                          className="rounded-full bg-emerald-600 px-5 py-3 text-sm font-semibold text-white transition hover:opacity-90"
                        >
                          Approve
                        </button>
                      </form>

                      <form
                        action={`/api/admin/vendors/${vendor.id}/status`}
                        method="POST"
                      >
                        <input type="hidden" name="status" value="pending" />
                        <button
                          type="submit"
                          className="rounded-full bg-amber-500 px-5 py-3 text-sm font-semibold text-white transition hover:opacity-90"
                        >
                          Set Pending
                        </button>
                      </form>

                      <form
                        action={`/api/admin/vendors/${vendor.id}/status`}
                        method="POST"
                      >
                        <input type="hidden" name="status" value="rejected" />
                        <button
                          type="submit"
                          className="rounded-full bg-red-600 px-5 py-3 text-sm font-semibold text-white transition hover:opacity-90"
                        >
                          Reject
                        </button>
                      </form>
                    </div>
                  </div>

                  <div className="rounded-2xl border border-black/10 bg-[#f7f5f2] p-4">
                    <div className="text-xs font-semibold uppercase tracking-[0.14em] text-neutral-500">
                      Featured Controls
                    </div>

                    <form
                      action={`/api/admin/vendors/${vendor.id}/featured`}
                      method="POST"
                      className="mt-4"
                    >
                      <input
                        type="hidden"
                        name="isFeatured"
                        value={vendor.isFeatured ? "false" : "true"}
                      />

                      <button
                        type="submit"
                        className={`rounded-full px-5 py-3 text-sm font-semibold text-white transition hover:opacity-90 ${
                          vendor.isFeatured ? "bg-neutral-700" : "bg-black"
                        }`}
                      >
                        {vendor.isFeatured
                          ? "Remove Featured"
                          : "Make Featured"}
                      </button>
                    </form>
                  </div>
                </div>

                <div className="mt-6 flex flex-wrap gap-3">
                  <Link
                    href={`/admin/vendors/${vendor.id}/edit`}
                    className="rounded-full bg-black px-5 py-3 text-sm font-semibold text-white transition hover:opacity-90"
                  >
                    Edit Profile
                  </Link>

                  <Link
                    href={`/vendors/${vendor.id}`}
                    className="rounded-full border border-black/15 bg-white px-5 py-3 text-sm font-semibold text-black transition hover:border-black"
                  >
                    View Storefront
                  </Link>

                  <Link
                    href="/admin/dashboard"
                    className="rounded-full border border-black/15 bg-white px-5 py-3 text-sm font-semibold text-black transition hover:border-black"
                  >
                    Dashboard
                  </Link>
                </div>
              </div>
            );
          })
        )}
      </section>

      <div className="mt-8">
        <Link
          href="/admin/dashboard"
          className="rounded-full border border-black/15 bg-white px-5 py-3 text-sm font-semibold text-black transition hover:border-black"
        >
          ← Back to Dashboard
        </Link>
      </div>
    </main>
  );
}
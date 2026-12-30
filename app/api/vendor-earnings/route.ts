import { payoutEntries, summarize } from "@/lib/payout-balances";
import { NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { ownedVendor } from "@/lib/authorization";
import { prisma } from "@/lib/prisma";

export async function GET(req: Request) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { searchParams } = new URL(req.url);
  const vendorId = searchParams.get("vendorId");

  if (!vendorId) {
    return NextResponse.json({ error: "Missing vendorId" }, { status: 400 });
  }

  const vendor = await prisma.vendor.findFirst({ where: ownedVendor(userId, vendorId) });
  if (!vendor) return NextResponse.json({ error: "Vendor not found" }, { status: 404 });

  const [entries, count] = await Promise.all([
    payoutEntries({ vendorId: vendor.id }),
    prisma.orderItem.count({ where: { vendorId: vendor.id, order: { status: "paid" } } }),
  ]);
  const { pending, paid } = summarize(entries);
  const total = pending + paid;
  return NextResponse.json({
    total,
    pending,
    paid,
    count,
  });
}

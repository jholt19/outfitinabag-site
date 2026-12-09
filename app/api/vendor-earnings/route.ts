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

  const items = await prisma.orderItem.findMany({
    where: { vendorId: vendor.id, order: { status: "paid" } },
  });

  let total = 0;
  let pending = 0;
  let paid = 0;

  for (const i of items) {
    const amount = i.vendorPayoutCents || 0;
    total += amount;

    if (i.payoutStatus === "PAID") paid += amount;
    else pending += amount;
  }

  return NextResponse.json({
    total,
    pending,
    paid,
    count: items.length,
  });
}

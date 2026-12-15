import { ownedVendor } from "@/lib/authorization";
import { auth } from "@clerk/nextjs/server";
import { getAdmin } from "@/lib/admin";
import { prisma } from "@/lib/prisma";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { userId } = await auth();
  if (!userId) return new Response(null, { status: 404 });
  const { id } = await params;
  const admin = await getAdmin();
  const row = await prisma.returnRequest.findFirst({
    where: { id, ...(admin ? {} : { OR: [
      { order: { clerkUserId: userId } },
      { lines: { some: {}, every: { shipmentLine: { shipment: { vendor: ownedVendor(userId) } } } } },
    ] }) },
    select: { evidence: true, evidenceType: true },
  });
  if (!row?.evidence || !["image/jpeg", "image/png"].includes(row.evidenceType ?? "")) {
    return new Response(null, { status: 404 });
  }
  return new Response(Uint8Array.from(row.evidence), {
    headers: { "Content-Type": row.evidenceType!, "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store", "Content-Disposition": "attachment" },
  });
}

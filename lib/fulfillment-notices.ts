import { marketplaceEmailSender } from "@/lib/preview-isolation";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { resend } from "@/lib/emails";

export async function queueNotice(tx: Prisma.TransactionClient, key: string, email: string | null, message: string) {
  if (!email) return;
  await tx.fulfillmentNotice.upsert({ where: { key }, create: { key, email, message }, update: {} });
}

export async function sendDueNotices(now = new Date()) {
  if (!resend) return;
  const rows = await prisma.fulfillmentNotice.findMany({
    where: { sentAt: null, needsReview: false,
      AND: [{ OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }] },
        { OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] }] },
    orderBy: { createdAt: "asc" }, take: 20,
  });
  for (const row of rows) {
    const first = row.firstAttemptAt ?? now;
    const claim = await prisma.fulfillmentNotice.updateMany({
      where: { key: row.key, sentAt: null, leaseUntil: row.leaseUntil, firstAttemptAt: row.firstAttemptAt, needsReview: false },
      data: { leaseUntil: new Date(now.getTime() + 5 * 60_000), firstAttemptAt: first },
    });
    if (!claim.count) continue;
    if (now.getTime() - first.getTime() >= 20 * 60 * 60_000) {
      await prisma.fulfillmentNotice.update({ where: { key: row.key }, data: { needsReview: true, leaseUntil: null } });
      continue;
    }
    try {
      const result = await resend.emails.send({
        from: marketplaceEmailSender("onboarding@resend.dev"), to: row.email,
        subject: "OutfitInABag account update",
        text: `${row.message}\n\nOpen your OutfitInABag account for details.`,
      }, { idempotencyKey: row.key });
      if (result.error) throw new Error("Email needs retry.");
      await prisma.fulfillmentNotice.update({ where: { key: row.key }, data: { sentAt: new Date(), leaseUntil: null } });
    } catch {
      await prisma.fulfillmentNotice.update({
        where: { key: row.key }, data: { leaseUntil: null, nextAttemptAt: new Date(now.getTime() + 15 * 60_000) },
      });
    }
  }
}

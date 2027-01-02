import { approvalSubject, noticeText } from "@/lib/notice-content";
import { reservedRecipient, excludedRecipients } from "@/lib/recipient-policy";
import { marketplaceEmailSender } from "@/lib/preview-isolation";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { resend } from "@/lib/emails";

export async function queueNotice(tx: Prisma.TransactionClient, key: string, email: string | null, message: string) {
  if (!email) return;
  await tx.fulfillmentNotice.upsert({ where: { key }, create: { key, email, message }, update: {} });
}

export async function sendDueNotices(now = new Date(), onlyKey?: string) {
  const counts = { noticeAccepted: 0, noticeRetry: 0, noticeReview: 0, noticeErrors: 0 };
  if (!resend) return { ...counts, noticeErrors: 1 };
  const rows = await prisma.fulfillmentNotice.findMany({
    where: { NOT: excludedRecipients, key: onlyKey, sentAt: null, needsReview: false,
      AND: [{ OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }] },
        { OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] }] },
    orderBy: { createdAt: "asc" }, take: 20,
  });
  for (const row of rows) {
    if (reservedRecipient(row.email)) continue;
    const first = row.firstAttemptAt ?? now;
    const leaseUntil = new Date(now.getTime() + 5 * 60_000);
    const claim = await prisma.fulfillmentNotice.updateMany({
      where: { key: row.key, sentAt: null, nextAttemptAt: row.nextAttemptAt, leaseUntil: row.leaseUntil, firstAttemptAt: row.firstAttemptAt, needsReview: false },
      data: { leaseUntil, firstAttemptAt: first },
    });
    if (!claim.count) continue;
    const where = { key: row.key, sentAt: null, leaseUntil, needsReview: false };
    if (now.getTime() - first.getTime() >= 20 * 60 * 60_000) {
      await prisma.fulfillmentNotice.updateMany({ where, data: { needsReview: true, leaseUntil: null, nextAttemptAt: null } });
      counts.noticeReview++;
      continue;
    }
    try {
      const result = await resend.emails.send({
        from: marketplaceEmailSender("onboarding@resend.dev"), to: row.email,
        subject: approvalSubject(row.message) ?? (row.key.startsWith("vendor:") ? "OutfitInABag vendor application update" : "OutfitInABag account update"),
        text: noticeText(row.message),
      }, { idempotencyKey: row.key });
      if (result.error || !result.data?.id) throw new Error("Email needs retry.");
      await prisma.fulfillmentNotice.updateMany({ where, data: { sentAt: new Date(), leaseUntil: null, nextAttemptAt: null } });
      counts.noticeAccepted++;
    } catch {
      counts.noticeRetry++;
      await prisma.fulfillmentNotice.updateMany({
        where, data: { leaseUntil: null, nextAttemptAt: new Date(now.getTime() + 15 * 60_000) },
      });
    }
  }
  return counts;
}

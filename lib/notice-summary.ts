import type { PrismaClient } from "@prisma/client";

export async function waitingNoticeSummary(db: PrismaClient) {
  return db.$queryRaw<Array<{ category: string; examples: number; other: number }>>`
    SELECT category,
      count(*) FILTER (WHERE fixture)::int AS examples,
      count(*) FILTER (WHERE NOT fixture)::int AS other
    FROM (
      SELECT CASE
        WHEN key LIKE 'shipment-%' THEN 'Shipping'
        WHEN key LIKE 'return-%' THEN 'Returns'
        WHEN key LIKE 'refund-%' THEN 'Refunds'
        WHEN key LIKE 'vendor:%' THEN 'Vendor decisions'
        ELSE 'Unclassified'
      END AS category,
      lower(email) ~ '^[^@[:space:]]+@example[.](com|net|org)$' AS fixture
      FROM "FulfillmentNotice"
      WHERE "sentAt" IS NULL AND "firstAttemptAt" IS NULL AND NOT "needsReview"
    ) waiting
    GROUP BY category ORDER BY category
  `;
}

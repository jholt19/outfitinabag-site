import { prisma } from "@/lib/prisma";

export async function planRecovery(input: { recoveryId: string; payableId: string; cents: number; actorId: string }) {
  const configured = process.env.MARKETPLACE_RECOVERY_PLAN_CAP_BPS ?? "";
  if (!/^\d{1,5}$/.test(configured) || +configured > 10_000 || +configured < 1 ||
      !Number.isSafeInteger(input.cents) || input.cents < 1) {
    throw new Error("Recovery planning requires a configured cap and valid amount.");
  }
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "VendorRecovery" WHERE id = ${input.recoveryId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "VendorTransfer" WHERE id = ${input.payableId} FOR UPDATE`;
    const balance = await tx.vendorRecovery.findUniqueOrThrow({ where: { id: input.recoveryId } });
    const payable = await tx.vendorTransfer.findUniqueOrThrow({ where: { id: input.payableId }, include: { order: true } });
    const prior = await tx.recoveryPlan.findUnique({
      where: { recoveryId_payableId: { recoveryId: balance.id, payableId: payable.id } },
    });
    if (prior) {
      if (prior.amountCents !== input.cents) throw new Error("A different plan already exists.");
      return prior;
    }
    if (balance.status !== "OUTSTANDING" || balance.vendorId !== payable.vendorId || balance.currency !== payable.currency ||
        payable.stripeTransferId || payable.attempts || payable.order.settlementType !== "PLATFORM" ||
        !payable.order.checkoutHoldId || payable.createdAt <= balance.createdAt) {
      throw new Error("Recovery balance and future payable are incompatible.");
    }
    const [againstBalance, againstPayable] = await Promise.all([
      tx.recoveryPlan.aggregate({ where: { recoveryId: balance.id }, _sum: { amountCents: true } }),
      tx.recoveryPlan.aggregate({ where: { payableId: payable.id }, _sum: { amountCents: true } }),
    ]);
    const cap = Math.floor(payable.amountCents * Number(configured) / 10_000);
    if ((againstBalance._sum.amountCents ?? 0) + input.cents > balance.amountCents ||
        (againstPayable._sum.amountCents ?? 0) + input.cents > cap) {
      throw new Error("Recovery proposal exceeds the available balance or cap.");
    }
    const plan = await tx.recoveryPlan.create({
      data: { recoveryId: balance.id, payableId: payable.id, amountCents: input.cents, currency: balance.currency, approvedBy: input.actorId },
    });
    await tx.financialAudit.create({ data: {
      actorId: input.actorId, kind: "RECOVERY_PLAN_PROPOSED", subjectId: plan.id,
      detail: { recoveryId: balance.id, payableId: payable.id, amountCents: input.cents, capBps: Number(configured) },
    } });
    return plan;
  });
}

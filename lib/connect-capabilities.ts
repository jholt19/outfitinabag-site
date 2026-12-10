import type Stripe from "stripe";
import { prisma } from "@/lib/prisma";

export async function saveConnectCapabilities(account: Stripe.Account) {
  return prisma.vendor.updateMany({
    where: { stripeAccountId: account.id },
    data: {
      stripeTransfersActive: account.capabilities?.transfers === "active",
      stripeChargesEnabled: Boolean(account.charges_enabled),
      stripePayoutsEnabled: Boolean(account.payouts_enabled),
      stripeOnboardingDone: Boolean(account.details_submitted),
      stripeCapabilitiesCheckedAt: new Date(),
    },
  });
}

export async function refreshConnectCapabilities(stripe: Stripe, accountId: string) {
  const account = await stripe.accounts.retrieve(accountId);
  await saveConnectCapabilities(account);
  return account;
}

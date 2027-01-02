"use server";

import { requireAdmin } from "@/lib/admin";
import { sendSample, sendNoticeSamples } from "@/lib/email-test";

export async function testConfirmation() {
  await requireAdmin();
  return sendSample();
}

export async function testNotifications() {
  await requireAdmin();
  return sendNoticeSamples();
}

export async function testApprovals() {
  await requireAdmin();
  return sendNoticeSamples(true);
}

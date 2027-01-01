"use server";

import { requireAdmin } from "@/lib/admin";
import { sendSample } from "@/lib/email-test";

export async function testConfirmation() {
  await requireAdmin();
  return sendSample();
}

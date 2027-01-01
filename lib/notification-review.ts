export const confirmationWindowMs = 20 * 60 * 60_000;

export function confirmationReview(order: {
  email: string | null;
  createdAt: Date;
  stripeSessionId: string;
}, now: Date, preview: boolean) {
  if (!preview || !order.stripeSessionId.startsWith("cs_test_")) return "Check provider history before resending.";
  const fixture = /@example\.(com|net|org)$/i.test(order.email ?? "");
  const expired = now.getTime() - order.createdAt.getTime() >= confirmationWindowMs;
  return [
    fixture ? "Reserved example address. No customer inbox to verify." : "Check provider history before resending.",
    expired ? "Preview retry window closed." : "",
  ].filter(Boolean).join(" ");
}

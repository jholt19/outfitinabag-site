import { checkNotificationAuth } from "@/lib/notification-probe";
import { notificationConfig } from "@/lib/notification-config";
import { waitingNoticeSummary } from "@/lib/notice-summary";
import { confirmationReview } from "@/lib/notification-review";
import { EmailTest } from "./EmailTest";
import { previewEmailSetup } from "@/lib/email-test";
import Link from "next/link";
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/admin";
import { checkoutSandbox } from "@/lib/checkout-sandbox";
import { prisma } from "@/lib/prisma";
import { reconcileCheckout } from "@/lib/reconcile-checkout";

async function acknowledge(form: FormData) {
  "use server";
  await requireAdmin();
  const id = String(form.get("orderId") ?? "");
  await prisma.order.updateMany({
    where: { id, status: "paid_exception", exceptionResolvedAt: null },
    data: { exceptionResolvedAt: new Date() },
  });
  revalidatePath("/admin/orders/exceptions");
}

async function retryHold(form: FormData) {
  "use server";
  await requireAdmin();
  const stripe = checkoutSandbox();
  if (!stripe) throw new Error("Sandbox checkout is unavailable.");
  await reconcileCheckout(stripe, String(form.get("holdId") ?? ""));
  revalidatePath("/admin/orders/exceptions");
}

export default async function CheckoutExceptions() {
  await requireAdmin();
  const worker = notificationConfig();
  const authCheck = process.env.VERCEL_ENV === "preview" ? await checkNotificationAuth() : null;
  const setup = previewEmailSetup();
  const now = new Date();
  const [orders, holds, confirmations, attempted, review, accepted, summary] = await Promise.all([
    prisma.order.findMany({
      where: { status: "paid_exception", exceptionResolvedAt: null },
      select: { id: true, orderNumber: true, exceptionCode: true },
      orderBy: { createdAt: "asc" }, take: 100,
    }),
    prisma.checkoutHold.findMany({
      where: { status: "HELD", expiresAt: { lte: now } },
      select: { id: true, stripeSessionId: true, expiresAt: true },
      orderBy: { expiresAt: "asc" }, take: 100,
    }),
    prisma.order.findMany({
      where: {
        status: "paid", confirmationSentAt: null,
        confirmationClaimedAt: { lte: new Date(now.getTime() - 5 * 60_000) },
      },
      select: { id: true, orderNumber: true, email: true, stripeSessionId: true, createdAt: true, confirmationClaimedAt: true },
      orderBy: { createdAt: "asc" }, take: 100,
    }),
    prisma.fulfillmentNotice.count({ where: { sentAt: null, needsReview: false, firstAttemptAt: { not: null } } }),
    prisma.fulfillmentNotice.count({ where: { sentAt: null, needsReview: true } }),
    prisma.fulfillmentNotice.count({ where: { sentAt: { not: null } } }),
    waitingNoticeSummary(prisma),
  ]);
  return (
    <main className="mx-auto max-w-5xl space-y-8 px-4 py-10">
      <Link href="/admin/orders" className="underline">Back to orders</Link>
      <h1 className="text-3xl font-semibold">Checkout exceptions</h1>
      {setup?.issue && (
        <section className="rounded-2xl border p-5">
          <h2 className="text-xl font-semibold">Preview email test</h2>
          <p className="break-words">Sending disabled. {setup.issue}</p>
        </section>
      )}
      {setup?.inbox && <EmailTest inbox={setup.inbox} />}
      <section className="space-y-3 rounded-2xl border border-black/10 p-5">
        <h2 className="text-xl font-semibold">Paid orders needing review</h2>
        <p>Confirm the payment and resolve the customer case in Stripe before acknowledging it here. Acknowledgment does not refund the payment.</p>
        {!orders.length && <p>No open paid exceptions.</p>}
        {orders.map((order) => (
          <form key={order.id} action={acknowledge} className="flex flex-wrap items-center gap-3">
            <Link href={`/admin/orders/${order.id}`} className="underline">Order {order.orderNumber}</Link>
            <span>{order.exceptionCode}</span>
            <input type="hidden" name="orderId" value={order.id} />
            <button className="rounded-full border px-3 py-1">Acknowledge</button>
          </form>
        ))}
      </section>
      <section className="space-y-3 rounded-2xl border border-black/10 p-5">
        <h2 className="text-xl font-semibold">Expired reservations awaiting reconciliation</h2>
        {!holds.length && <p>No expired reservations awaiting reconciliation.</p>}
        {holds.map((hold) => (
          <form key={hold.id} action={retryHold} className="flex flex-wrap items-center gap-3">
            <code>{hold.id}</code>
            <span>{hold.stripeSessionId ? "Stripe session recorded" : "Stripe session pending verification"}</span>
            <input type="hidden" name="holdId" value={hold.id} />
            <button className="rounded-full border px-3 py-1">Recheck in sandbox</button>
          </form>
        ))}
      </section>
      <section className="space-y-3 rounded-2xl border border-black/10 p-5">
        <h2 className="text-xl font-semibold">Confirmations awaiting provider review</h2>
        {!confirmations.length && <p>No confirmation emails awaiting review.</p>}
        {confirmations.length > 0 && <p>These attempts have no recorded acceptance. Check Resend before taking action.</p>}
        {confirmations.map((order) => (
          <p key={order.id}><Link href={`/admin/orders/${order.id}`} className="underline">Order {order.orderNumber}</Link>
            {" · Last claim "}{order.confirmationClaimedAt?.toISOString()}<br />
            {confirmationReview(order, now, process.env.VERCEL_ENV === "preview")}
          </p>
        ))}
      </section>
      <section className="space-y-3 rounded-2xl border border-black/10 p-5">
        <h2 className="text-xl font-semibold">Notification queue</h2>
        <div className="rounded-xl border p-4">
          <h3 className="font-semibold">Notification worker · {worker.canRun ? "Enabled" : "Inactive"}</h3>
          <ul>
            <li>Delivery switch · {worker.enabled ? "On" : "Off"}</li>
            <li>Separate job secret · {worker.credentialsReady ? "Configured" : "Missing or shared"}</li>
            <li>Email provider key · {worker.providerConfigured ? "Present" : "Missing"}</li>
            <li>Preview confirmation retries · {worker.confirmationRetries ? "On" : "Off"}</li>
          </ul>
          {authCheck && <p>Internal authentication check · {authCheck}</p>}
          <p>This local check sends no mail. External scheduler access and timing are unverified.</p>
        </div>
        <p>Shipping, returns, refunds and vendor decisions. Order confirmations and sample emails are tracked separately.</p>
        <ul>
          <li>Waiting for first attempt (excluding reserved addresses) · {summary.reduce((sum, row) => sum + row.other, 0)}</li>
          <li>Reserved addresses skipped before first attempt · {summary.reduce((sum, row) => sum + row.examples, 0)}</li>
          <li>In progress or awaiting retry · {attempted}</li>
          <li>Needs review · {review}</li>
          <li>Recorded as sent · {accepted}</li>
        </ul>
        {summary.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <caption className="text-left font-semibold">Unattempted notices by recipient domain</caption>
              <thead><tr><th>Type</th><th>Reserved example</th><th>Other</th></tr></thead>
              <tbody>{summary.map(row => (
                <tr key={row.category}><th scope="row">{row.category}</th><td>{row.examples}</td><td>{row.other}</td></tr>
              ))}</tbody>
            </table>
            <p>Reserved example addresses are excluded from delivery. Their records are retained.</p>
          </div>
        )}
        <p>These counts do not confirm inbox delivery. Opening this page sends no messages.</p>
      </section>
    </main>
  );
}

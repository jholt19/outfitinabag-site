import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";

const target = new URL(process.env.REFUND_BROWSER_URL);
const database = new URL(process.env.REFUND_BROWSER_DATABASE_URL);
assert.equal(target.hostname, "127.0.0.1");
assert.equal(database.hostname, "127.0.0.1");
assert.equal(database.pathname, "/refund_browser_fixture");
const { chromium } = await import(process.env.REFUND_BROWSER_PLAYWRIGHT);
const prisma = new PrismaClient({ datasources: { db: { url: database.href } } });
const browser = await chromium.launch({ executablePath: process.env.MARKETPLACE_CHROMIUM || "/usr/bin/chromium",
  args: ["--no-sandbox"], timeout: 15_000 });

try {
  const vendor = await prisma.vendor.create({ data: { name: "Refund fixture Vendor", email: "vendor@test.invalid" } });
  async function seed(tag) {
    const order = await prisma.order.create({ data: {
      stripeSessionId: `cs_test_${tag}`, stripePaymentId: `pi_${tag}`, checkoutHoldId: `hold_${tag}`,
      status: "paid", settlementType: "PLATFORM", currency: "usd", amountTotal: 7200, platformFeeCents: 1440,
      vendorTotalCents: 5760,
      items: { create: { vendorId: vendor.id, title: tag, quantity: 1, merchandiseCents: 4500,
        commissionCents: 900, vendorPayoutCents: 3600 } },
      transfers: { create: { vendorId: vendor.id, currency: "usd", amountCents: 3600, idempotencyKey: `transfer-${tag}` } },
    }, include: { items: true } });
    const shipment = await prisma.shipment.create({ data: {
      orderId: order.id, vendorId: vendor.id, status: "DELIVERED", deliveredAt: new Date(),
      carrierVerifiedAt: new Date(), lines: { create: { orderItemId: order.items[0].id, quantity: 1 } },
    } });
    const request = await prisma.returnRequest.create({ data: {
      id: `return-${tag}`, orderId: order.id, status: "INSPECTED", reason: "PREFERENCE",
      lines: { create: { shipmentId: shipment.id, orderItemId: order.items[0].id, quantity: 1 } },
    } });
    return { orderId: order.id, requestId: request.id, title: tag };
  }
  const normal = await seed("browser-success");
  const invalid = await seed("browser-invalid");
  const denied = await seed("browser-denied");
  const rollback = await seed("browser-rollback");
  await prisma.$executeRawUnsafe(`
    CREATE FUNCTION refund_browser_fixture_rollback() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.kind = 'REFUND_APPROVED' AND NEW."subjectId" = 'return-browser-rollback' THEN
        RAISE EXCEPTION 'browser fixture forced rollback';
      END IF;
      RETURN NEW;
    END;
    $$`);
  await prisma.$executeRawUnsafe(`
    CREATE TRIGGER refund_browser_fixture_rollback BEFORE INSERT ON "FinancialAudit"
    FOR EACH ROW EXECUTE FUNCTION refund_browser_fixture_rollback()`);

  async function open() {
    const context = await browser.newContext();
    await context.route("**/*", (route) => new URL(route.request().url()).origin === target.origin
      ? route.continue() : route.abort());
    await context.addCookies([{ name: "local-admin-fixture", value: "admin", url: target.origin }]);
    const page = await context.newPage();
    await page.goto(new URL("/admin/returns", target).href);
    return { page, context };
  }
  const formFor = (page, fixture) => page.locator("article").filter({ hasText: fixture.title })
    .getByRole("form", { name: "Stage sandbox refund" });
  const press = (form) => form.getByRole("button", { name: "Approve sandbox refund" }).click();
  const state = (fixture) => prisma.returnRequest.findUniqueOrThrow({
    where: { id: fixture.requestId }, include: { refunds: { include: { lines: true } }, order: { include: { transfers: true } } },
  });
  async function untouched(fixture) {
    const row = await state(fixture);
    assert.equal(row.status, "INSPECTED");
    assert.equal(row.order.settlementRisk, null);
    assert.equal(row.refunds.length, 0);
    assert.equal(await prisma.financialAudit.count({ where: { subjectId: fixture.requestId } }), 0);
  }

  const { page } = await open();
  const duplicate = await open();
  const form = formFor(page, normal);
  assert.equal(await form.locator('[name="detail"]').count(), 0);
  assert.equal(await page.locator("article").filter({ hasText: normal.title })
    .getByRole("button", { name: "Save decision" }).count(), 1);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let posts = 0;
  await page.route("**/admin/returns", async (route) => {
    if (route.request().method() === "POST") {
      posts++;
      await gate;
    }
    await route.continue();
  });
  await press(form);
  const pending = form.getByRole("button", { name: "Staging sandbox refund…" });
  await pending.waitFor();
  assert.equal(await pending.isDisabled(), true);
  release();
  await page.getByRole("status").filter({ hasText: "Sandbox refund staged:" }).waitFor();
  assert.equal(posts, 1);
  const saved = await state(normal);
  assert.equal(saved.status, "REFUND_APPROVED");
  assert.equal(saved.order.settlementRisk, "REFUND_STAGED");
  assert.equal(saved.order.stripeRefundedCents, 0);
  assert.equal(saved.refunds.length, 1);
  const [refund] = saved.refunds;
  assert.match(await page.getByRole("status").innerText(), new RegExp(`${refund.id}.*\\$45\\.00`));
  assert.equal(refund.status, "APPROVED");
  assert.equal(refund.stripeRefundId, null);
  assert.equal(refund.firstAttemptAt, null);
  assert.equal(refund.lines[0].quantity, 1);
  assert.deepEqual([refund.merchandiseCents, refund.commissionCents, refund.merchandiseCents - refund.commissionCents], [4500, 900, 3600]);
  assert.deepEqual(saved.order.transfers.map((t) => [t.amountCents, t.status, t.eligibleAt, t.stripeTransferId]),
    [[3600, "PENDING", null, null]]);
  await press(formFor(duplicate.page, normal));
  await duplicate.page.getByRole("status").filter({ hasText: refund.id }).waitFor();
  assert.equal((await state(normal)).refunds.length, 1);
  assert.equal(await prisma.financialAudit.count({ where: { subjectId: normal.requestId, kind: "REFUND_APPROVED" } }), 1);

  const invalidPage = await open();
  const invalidForm = formFor(invalidPage.page, invalid);
  // Bypass native validation on this test form to verify the server rejects the value.
  await invalidForm.evaluate((element) => { element.noValidate = true; });
  await invalidForm.locator('[name="quantity"]').fill("0");
  await press(invalidForm);
  await invalidForm.getByRole("alert").filter({ hasText: "Enter a whole merchandise quantity" }).waitFor();
  await untouched(invalid);

  const deniedPage = await open();
  const deniedForm = formFor(deniedPage.page, denied);
  await deniedPage.context.clearCookies();
  await press(deniedForm);
  await deniedForm.getByRole("alert").filter({ hasText: "Sign in again as a verified administrator" }).waitFor();
  await untouched(denied);

  const rollbackPage = await open();
  const rollbackForm = formFor(rollbackPage.page, rollback);
  await press(rollbackForm);
  const alert = rollbackForm.getByRole("alert").filter({ hasText: "Refund staging could not be confirmed" });
  await alert.waitFor();
  assert.match(await alert.innerText(), /Reference: [a-f0-9-]{36}/);
  assert.doesNotMatch(await alert.innerText(), /forced rollback/);
  await untouched(rollback);
  assert.equal(await prisma.orderRefund.count(), 1);
  assert.equal(await prisma.transferReversal.count(), 0);
  console.log("PASS Chromium: independent form, pending state, staged receipt, duplicate, invalid input, authorization, rollback and financial invariants");
} finally {
  await browser.close();
  await prisma.$disconnect();
}

import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/lib/prisma") return { url: "data:text/javascript,export const prisma = {};", shortCircuit: true };
    return nextResolve(specifier, context);
  },
});

const { canRequestReturn, reserveLiability, recordedPolicy } = await import("../lib/financial-policy.ts");

test("day fourteen includes the last instant and day fifteen starts after the return deadline", () => {
  const delivered = new Date("2026-12-01T18:00:00Z");
  assert.equal(canRequestReturn(delivered, new Date("2026-12-15T23:59:59.999Z"), 14), true);
  assert.equal(canRequestReturn(delivered, new Date("2026-12-16T00:00:00Z"), 14), false);
  assert.equal(canRequestReturn(delivered, new Date("2026-12-01T17:59:59Z"), 14), false);
});

test("reserve calculation is a vendor liability and historical terms are not invented", () => {
  const result = reserveLiability(7200, 1000, 90, new Date("2026-12-01T00:00:00Z"));
  assert.equal(result.amountCents, 720);
  assert.equal(result.releaseAt.toISOString(), "2027-03-01T00:00:00.000Z");
  assert.equal(recordedPolicy(null), null);
});

test("Chicago purchase terms preserve local midnight across DST without changing UTC orders", async () => {
  const { marketDayStart, canRequestReturn } = await import("../lib/financial-policy.ts");
  const delivered = new Date("2026-10-25T22:00:00Z");
  assert.equal(marketDayStart(delivered, 15, "America/Chicago").toISOString(), "2026-11-09T06:00:00.000Z");
  assert.equal(marketDayStart(delivered, 15).toISOString(), "2026-11-09T00:00:00.000Z");
  const finalLocalHour = new Date("2026-11-09T05:59:59Z");
  assert.equal(canRequestReturn(delivered, finalLocalHour, 14, "America/Chicago"), true);
  assert.equal(canRequestReturn(delivered, finalLocalHour, 14), false);
});

test("Chicago spring-forward keeps the return cutoff and day-15 release at local midnight", async () => {
  const { marketDayStart } = await import("../lib/financial-policy.ts");
  const delivered = new Date("2026-03-01T18:00:00Z");
  const cutoff = marketDayStart(delivered, 15, "America/Chicago");
  assert.equal(cutoff.toISOString(), "2026-03-16T05:00:00.000Z");
  assert.equal(canRequestReturn(delivered, new Date(cutoff.getTime() - 1), 14, "America/Chicago"), true);
  assert.equal(canRequestReturn(delivered, cutoff, 14, "America/Chicago"), false);
});

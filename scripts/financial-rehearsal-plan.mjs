export const platform = "acct_1SnmMsDGcGBkKPiV";
export const accounts = ["acct_1Un0A0D7dkWOv5rY", "acct_1UpfFeD4pKUBxMnK"];
export const orders = {
  A: { charge: 7200, discount: 800, lines: [
    ["oiab-finance-a-one", 0, 1, 4500, 900],
    ["oiab-finance-a-two", 1, 1, 2700, 540],
  ] },
  B: { charge: 6000, discount: 0, lines: [["oiab-finance-b-two", 1, 2, 6000, 1200]] },
};
export const actions = [
  { name: "a-refund", order: "A", kind: "refund", amount: 4500, commission: 900 },
  { name: "a-transfer", order: "A", kind: "transfer", amount: 2160 },
  { name: "b-transfer", order: "B", kind: "transfer", amount: 4800 },
  { name: "b-refund", order: "B", kind: "refund", amount: 3000, commission: 600 },
  { name: "b-reversal", order: "B", kind: "reversal", amount: 2400 },
];

export function requireMatch(condition, message) {
  if (!condition) throw new Error(message);
}

export function checkTarget(value, direct) {
  const url = new URL(value);
  const host = direct ? "ep-round-morning-av2tlbca" : "ep-round-morning-av2tlbca-pooler";
  const params = [...url.searchParams];
  requireMatch(["postgres:", "postgresql:"].includes(url.protocol) &&
    url.hostname === host + ".c-11.us-east-1.aws.neon.tech" && ["", "5432"].includes(url.port) &&
    url.pathname === "/neondb" && !url.hash && url.username && url.password &&
    url.searchParams.getAll("sslmode").length === 1 && url.searchParams.get("sslmode") === "require" &&
    params.every(([key, val]) => (key === "sslmode" && val === "require") ||
      (key === "channel_binding" && val === "require") || (key === "schema" && val === "public")),
  "Unexpected Preview database target or options.");
}

export function sameRequest(actual, expected) {
  if (typeof expected !== "object" || expected === null) return actual === expected;
  return actual && typeof actual === "object" && Object.keys(actual).length === Object.keys(expected).length &&
    Object.entries(expected).every(([key, value]) => sameRequest(actual[key], value));
}

export function guardedStripe(stripe, slot) {
  const wrap = (kind, write) => async (...args) => {
    requireMatch(slot.kind === kind && !slot.sent && sameRequest(args, slot.args),
      "Financial request escaped the approved scope.");
    slot.sent = true;
    return write(...args);
  };
  return {
    accounts: { retrieve: (...args) => stripe.accounts.retrieve(...args) },
    paymentIntents: { retrieve: (...args) => stripe.paymentIntents.retrieve(...args) },
    charges: { retrieve: (...args) => stripe.charges.retrieve(...args) },
    refunds: {
      list: (...args) => stripe.refunds.list(...args),
      retrieve: (...args) => stripe.refunds.retrieve(...args),
      create: wrap("refund", (...args) => stripe.refunds.create(...args)),
    },
    transfers: {
      list: (...args) => stripe.transfers.list(...args),
      listReversals: (...args) => stripe.transfers.listReversals(...args),
      retrieve: (...args) => stripe.transfers.retrieve(...args),
      create: wrap("transfer", (...args) => stripe.transfers.create(...args)),
      createReversal: wrap("reversal", (...args) => stripe.transfers.createReversal(...args)),
    },
  };
}

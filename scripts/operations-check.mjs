import { pathToFileURL } from "node:url";
import { createInterface } from "node:readline";

// An external scheduler proposal. Nothing in the app registers or invokes these jobs.
export const schedule = [
  ["checkout", 5, 0], ["returns", 5, 1], ["settlement", 15, 2], ["reconciliation", 15, 3], ["notifications", 5, 4],
].map(([job, minutes, offset]) => ({
  job, minutes, cronUTC: Array.from({length: 60 / minutes}, (_, i) => offset + minutes * i).join(",") + " * * * *",
  method: job === "notifications" ? "POST" : "GET", path: "/api/jobs/" + job, enabled: false,
}));

export async function inspectRuns(lines, now) {
  const latest = new Map();
  for await (const line of lines) {
    if (!line.trim()) continue;
    const row = JSON.parse(line);
    if (row?.event !== "marketplace_job") continue;
    const time = Date.parse(row.finishedAt);
    if (!Number.isFinite(time) || typeof row.finishedAt !== "string") throw Error();
    const prev = latest.get(row.job);
    const ok = row.status === 200 && row.attention === false;
    if (!prev || time > prev.time || (time === prev.time && !ok)) latest.set(row.job, { time, ok });
  }
  const checkedAt = now ?? Date.now();
  return schedule.map(({job, minutes}) => {
    const last = latest.get(job);
    if (last && last.time > checkedAt) throw Error();
    const state = !last ? "missing" : checkedAt - last.time >= 2 * minutes * 60000 ? "overdue" :
      last.ok ? "healthy" : "review";
    return { job, state };
  });
}

export const events = {
  webhook: [
    "checkout.session.completed", "checkout.session.expired", "checkout.session.async_payment_failed",
    "checkout.session.async_payment_succeeded", "charge.refunded", "refund.created", "refund.updated",
    "refund.failed", "charge.dispute.created", "charge.dispute.updated", "charge.dispute.closed",
    "transfer.created", "transfer.updated", "transfer.reversed", "review.opened", "review.closed",
  ],
  "connect-webhook": ["account.updated", "capability.updated"],
};

async function readProvider(request, url, key) {
  const response = await request(url, { method: "GET", redirect: "error", signal: AbortSignal.timeout(10000),
    headers: { Authorization: "Bearer " + key } });
  if (!response.ok) throw Error();
  return response.json();
}

export async function inspectStripe(env, request = fetch) {
  const { AUDIT_STRIPE_KEY: key, AUDIT_STRIPE_ACCOUNT: expected, NEXT_PUBLIC_SITE_URL: site } = env;
  if (env.VERCEL_ENV === "preview" || !/^rk_live_[a-zA-Z0-9]+$/.test(key) ||
      !/^acct_[a-zA-Z0-9]+$/.test(expected) || !/^https:\/\/(www\.)?outfitinabag\.com\/?$/.test(site)) throw Error();
  const get = path => readProvider(request, "https://api.stripe.com/v1/" + path, key);
  const account = await get("account");
  if (account.id !== expected) throw Error();
  const issues = [];
  if (account.charges_enabled !== true || account.payouts_enabled !== true || account.details_submitted !== true ||
      account.requirements?.disabled_reason || account.requirements?.currently_due?.length) issues.push("Platform onboarding");
  if ((await get("balance")).livemode !== true) issues.push("Live account mode");
  const list = await get("webhook_endpoints?limit=100");
  if (list.has_more !== false || !Array.isArray(list.data)) throw Error();
  for (const [route, required] of Object.entries(events)) {
    const matches = list.data.filter(row => row.url === new URL("/api/stripe/" + route, site).href &&
      row.status === "enabled" && row.livemode === true);
    if (matches.length !== 1 || !Array.isArray(matches[0].enabled_events) ||
        !required.every(event => matches[0].enabled_events.includes(event) || matches[0].enabled_events.includes("*"))) {
      issues.push(route + " endpoint or subscriptions");
    }
  }
  return issues;
}

export async function inspectEmail(env, request = fetch) {
  const { AUDIT_RESEND_KEY:key, AUDIT_MESSAGE_ID:id, AUDIT_RECIPIENT:recipient, AUDIT_SUBJECT:subject, AUDIT_FROM:from } = env;
  if (!/^re_[\w-]+$/.test(key) || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id) ||
      !recipient?.trim() || !subject?.trim() || !from?.trim()) throw Error();
  const mail = await readProvider(request, "https://api.resend.com/emails/" + id, key);
  if (mail.id !== id || mail.from !== from || mail.subject !== subject || !Array.isArray(mail.to) ||
      mail.to.length !== 1 || mail.to[0] !== recipient || mail.cc?.length || mail.bcc?.length) throw Error();
  return ["delivered", "opened", "clicked"].includes(mail.last_event) ? [] : ["Delivery unconfirmed"];
}

async function main(mode) {
  if (mode === "plan") return console.log(JSON.stringify(schedule, null, 2));
  if (mode === "jobs") {
    const results = await inspectRuns(createInterface({ input: process.stdin }));
    for (const {job, state} of results) console.log(job, state);
    if (results.some(row => row.state !== "healthy")) process.exitCode = 1;
    return;
  }
  if (!["stripe", "email"].includes(mode)) throw Error();
  const issues = await (mode === "stripe" ? inspectStripe : inspectEmail)(process.env);
  if (issues.length) {
    for (const issue of issues) console.log("REVIEW", issue);
    process.exitCode = 1;
  } else console.log(mode === "stripe" ? "Platform and endpoint inventory matched. Live processing remains disabled." :
    "Provider reported delivery for the expected message. Verify inbox placement separately.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv[2]).catch(() => {
    console.error("Unable to verify. Check mode, inputs and read permissions. No provider details logged.");
    process.exitCode = 1;
  });
}

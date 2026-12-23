import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import Stripe from "stripe";

const stripe = new Stripe("sk_test_webhook_signature_verification_only");
const maxBodyBytes = 1024 * 1024;
const platformPath = "/api/stripe/webhook";
const connectPath = "/api/stripe/connect-webhook";

function reply(res, status, message = "") {
  res.writeHead(status, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
  res.end(message);
}

export function createStripeWebhookRelay({ platformSecret, connectSecret, upstreamPort = 3105 }) {
  const valid = (secret) => typeof secret === "string" && /^whsec_[A-Za-z0-9_-]+$/.test(secret);
  if (!valid(platformSecret) || !valid(connectSecret) || platformSecret === connectSecret) {
    throw new Error("Two distinct Stripe webhook signing secrets are required.");
  }

  const secrets = new Map([[platformPath, platformSecret], [connectPath, connectSecret]]);
  return createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, async (req, res) => {
    const secret = secrets.get(req.url);
    if (!secret) return reply(res, 404, "Not found");
    if (req.method !== "POST") {
      res.setHeader("allow", "POST");
      return reply(res, 405, "Method not allowed");
    }
    const signatures = req.headersDistinct["stripe-signature"];
    if (signatures?.length !== 1 || !signatures[0]) return reply(res, 400, "Invalid webhook");
    const signature = signatures[0];

    const chunks = [];
    let bytes = 0;
    try {
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        bytes += chunk.length;
        if (bytes > maxBodyBytes) {
          res.setHeader("connection", "close");
          return reply(res, 413, "Webhook too large");
        }
        chunks.push(chunk);
      }
    } catch {
      return reply(res, 400, "Invalid webhook");
    }
    const body = Buffer.concat(chunks, bytes);

    try {
      const event = stripe.webhooks.constructEvent(body, signature, secret);
      if (event.livemode !== false || Boolean(event.account) !== (req.url === connectPath)) {
        return reply(res, 400, "Invalid webhook");
      }
    } catch {
      return reply(res, 400, "Invalid webhook");
    }

    try {
      const upstream = await fetch(new URL(req.url, `http://127.0.0.1:${upstreamPort}`), {
        method: "POST",
        headers: { "content-type": "application/json", "stripe-signature": signature },
        body,
        redirect: "error",
        signal: AbortSignal.timeout(20_000),
      });
      if (upstream.body) await upstream.body.cancel();
      if (!upstream.ok) return reply(res, 502, "Webhook handler did not accept delivery");
      return reply(res, 200, "Received");
    } catch {
      return reply(res, 502, "Webhook handler unavailable");
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const server = createStripeWebhookRelay({
      platformSecret: process.env.STRIPE_WEBHOOK_SECRET,
      connectSecret: process.env.STRIPE_CONNECT_WEBHOOK_SECRET,
    });
    server.on("error", () => {
      console.error("Could not start the Stripe relay on 127.0.0.1:3106.");
      process.exitCode = 1;
    });
    server.listen(3106, "127.0.0.1", () => console.log("Stripe relay listening on 127.0.0.1:3106."));
  } catch {
    console.error("Set two distinct Stripe webhook signing secrets before starting the relay.");
    process.exitCode = 1;
  }
}

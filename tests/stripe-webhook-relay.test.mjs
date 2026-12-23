import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import Stripe from "stripe";
import { createStripeWebhookRelay } from "../scripts/stripe-webhook-relay.mjs";

const stripe = new Stripe("sk_test_relay_fixture");
const platformSecret = "whsec_test_platform";
const connectSecret = "whsec_test_connect";

async function listen(server, t) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return server.address().port;
}

test("relay requires distinct signing secrets", () => {
  assert.throws(() => createStripeWebhookRelay({ platformSecret, connectSecret: platformSecret }), /distinct/);
});

test("relay forwards only correctly signed sandbox events to their respective handlers", async (t) => {
  const calls = [];
  const upstream = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    calls.push({ route: req.url, signature: req.headers["stripe-signature"], body: Buffer.concat(chunks) });
    res.end("Private handler response");
  });
  const upstreamPort = await listen(upstream, t);
  const port = await listen(createStripeWebhookRelay({ platformSecret, connectSecret, upstreamPort }), t);
  const platform = "/api/stripe/webhook";
  const connect = "/api/stripe/connect-webhook";
  const send = (route, body, signature, method = "POST") =>
    fetch(`http://127.0.0.1:${port}${route}`, {
      method, body, headers: signature ? { "stripe-signature": signature } : {},
    });
  const sign = (payload, secret) => stripe.webhooks.generateTestHeaderString({ payload, secret });

  const platformBody = '{ "type": "checkout.session.expired", "livemode": false }\n';
  const connectBody = '{"type":"account.updated","account":"acct_fixture","livemode":false}';
  const liveBody = '{"type":"checkout.session.expired","livemode":true}';
  const platformSignature = sign(platformBody, platformSecret);
  const connectSignature = sign(connectBody, connectSecret);

  assert.equal((await send("/", platformBody, platformSignature)).status, 404);
  assert.equal((await send(`${platform}?next=/admin`, platformBody, platformSignature)).status, 404);
  assert.equal((await send(platform, undefined, undefined, "GET")).status, 405);
  assert.equal((await send(platform, platformBody)).status, 400);
  assert.equal((await send(connect, connectBody, sign(connectBody, platformSecret))).status, 400);
  assert.equal((await send(connect, platformBody, sign(platformBody, connectSecret))).status, 400);
  assert.equal((await send(platform, liveBody, sign(liveBody, platformSecret))).status, 400);
  assert.equal((await send(platform, platformBody + " ", platformSignature)).status, 400);
  assert.equal((await send(platform, "x".repeat(1024 * 1024 + 1), platformSignature)).status, 413);
  assert.deepEqual(calls, []);

  const accepted = await send(platform, platformBody, platformSignature);
  assert.equal(accepted.status, 200);
  assert.equal(await accepted.text(), "Received");
  assert.equal((await send(connect, connectBody, connectSignature)).status, 200);
  assert.deepEqual(calls, [
    { route: platform, signature: platformSignature, body: Buffer.from(platformBody) },
    { route: connect, signature: connectSignature, body: Buffer.from(connectBody) },
  ]);
});

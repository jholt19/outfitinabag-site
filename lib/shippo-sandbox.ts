export const shippoDeliveredFixture = "SHIPPO_DELIVERED";

export function isShippoSandboxTracking(carrier: string, trackingNumber: string, env = process.env) {
  return env.VERCEL_ENV === "preview" && env.MARKETPLACE_CHECKOUT_SANDBOX === "enabled" &&
    carrier === "shippo" && trackingNumber === shippoDeliveredFixture;
}

export async function checkShippoDeliveredFixture(key: string | undefined) {
  if (!key || !/^shippo_test_[A-Za-z0-9_-]+$/.test(key)) {
    throw new Error("A Shippo test key is required.");
  }

  const response = await fetch("https://api.goshippo.com/tracks/", {
    method: "POST",
    headers: { Authorization: `ShippoToken ${key}` },
    body: new URLSearchParams({ carrier: "shippo", tracking_number: shippoDeliveredFixture }),
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Shippo test tracking returned HTTP ${response.status}.`);

  const result = await response.json();
  if (result.carrier !== "shippo" || result.tracking_number !== shippoDeliveredFixture ||
      result.tracking_status?.status !== "DELIVERED") {
    throw new Error("Shippo did not return the expected delivery fixture.");
  }
}

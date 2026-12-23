import { createHash, timingSafeEqual } from "node:crypto";
import { applyShippoSandboxDelivery, shippoPreviewEnabled } from "@/lib/shippo-delivery";

function digest(value: string) {
  return createHash("sha256").update(value).digest();
}

export async function POST(req: Request) {
  if (!shippoPreviewEnabled()) {
    return Response.json({ error: "Not found" }, { status: 404 });
  }
  const secret = process.env.CRON_SECRET;
  if (!secret || !timingSafeEqual(digest(req.headers.get("authorization") ?? ""), digest(`Bearer ${secret}`))) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const shipmentId = new URL(req.url).searchParams.get("shipmentId");
  if (!shipmentId || !/^[a-z0-9_-]{1,80}$/i.test(shipmentId)) {
    return Response.json({ error: "Invalid shipment ID" }, { status: 400 });
  }
  const result = await applyShippoSandboxDelivery({ id: shipmentId }, "shippo-sandbox");
  if (result === "not-found") return Response.json({ error: "Sandbox shipment not found" }, { status: 404 });
  if (result === "provider-unavailable") {
    return Response.json({ error: "Shippo sandbox tracking unavailable" }, { status: 502 });
  }
  return Response.json({ applied: result === "verified" });
}

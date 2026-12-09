import { getAdmin } from "@/lib/admin";

export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json({ isAdmin: Boolean(await getAdmin()) });
}

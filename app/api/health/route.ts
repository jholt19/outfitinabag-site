import { NextResponse } from "next/server";

export async function GET() {
  try {
    const { prisma } = await import("../../../lib/prisma");
    await prisma.$queryRaw`SELECT 1`;
    return NextResponse.json({ ok: true, db: "up" }, { status: 200 });
  } catch (error) {
    console.error("Database health check failed:", error);
    return NextResponse.json({ ok: false, db: "down" }, { status: 503 });
  }
}


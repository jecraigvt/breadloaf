import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const filter = request.nextUrl.searchParams.get("filter") || "all";

  const where =
    filter === "wildlife"
      ? { classification: "wildlife" }
      : filter === "activity"
        ? { classification: { in: ["person", "vehicle"] } }
        : {};

  const events = await prisma.cameraEvent.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take: 60,
  });

  return NextResponse.json(events, {
    headers: { "Cache-Control": "private, no-store" },
  });
}

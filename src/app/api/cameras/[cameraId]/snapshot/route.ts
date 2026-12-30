import { NextRequest, NextResponse } from "next/server";
import { getLiveCameraSnapshotWithMeta } from "@/lib/ring-cameras";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ cameraId: string }> }
) {
  const { cameraId } = await params;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(cameraId)) {
    return NextResponse.json({ error: "Invalid camera ID" }, { status: 400 });
  }

  try {
    const forceRefresh = request.nextUrl.searchParams.get("refresh") === "1";
    const result = await getLiveCameraSnapshotWithMeta(cameraId, { forceRefresh });
    return new NextResponse(new Uint8Array(result.buffer), {
      headers: {
        "Content-Type": "image/jpeg",
        "Content-Length": String(result.buffer.length),
        "Cache-Control": "private, no-store, no-cache, must-revalidate",
        "X-Snapshot-Captured-At": new Date(result.capturedAtMs).toISOString(),
        "X-Snapshot-Source": result.source,
      },
    });
  } catch (error) {
    console.error(`[Ring Snapshot Route] camera=${cameraId}:`, error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Snapshot unavailable" },
      { status: 503 }
    );
  }
}

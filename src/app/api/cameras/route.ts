import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  armNextMotionTest,
  captureCompanionSnapshots,
  disarmMotionTest,
  ensureRingMotionWatcher,
  getLiveCameraSnapshot,
  listCamerasStatus,
  saveManualSnapshot,
  simulateCameraMotionTest,
} from "@/lib/ring-cameras";
import { sendTestCameraAlertToSandy } from "@/lib/ring-alerts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  ensureRingMotionWatcher();
  const status = await listCamerasStatus();
  return NextResponse.json(status, {
    headers: { "Cache-Control": "private, no-store" },
  });
}

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as {
      action?: string;
      hours?: number;
      cameraId?: string;
    };

    if (body.action === "snooze") {
      const hoursRaw = Number(body.hours ?? 14);
      const hours = Number.isFinite(hoursRaw)
        ? Math.min(Math.max(hoursRaw, 1), 168)
        : 14;
      const snoozedUntil = new Date(Date.now() + hours * 60 * 60 * 1000);
      await prisma.ringConnection.updateMany({
        where: { id: "default" },
        data: { snoozedUntil },
      });
      return NextResponse.json({ snoozedUntil: snoozedUntil.toISOString() });
    }

    if (body.action === "unsnooze") {
      await prisma.ringConnection.updateMany({
        where: { id: "default" },
        data: { snoozedUntil: null },
      });
      return NextResponse.json({ snoozedUntil: null });
    }

    if (body.action === "save_snapshot") {
      const cameraId = String(body.cameraId || "").trim();
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(cameraId)) {
        return NextResponse.json({ error: "Valid cameraId required" }, { status: 400 });
      }
      const event = await saveManualSnapshot(cameraId);
      return NextResponse.json({ event }, { status: 201 });
    }

    if (body.action === "arm_motion_test") {
      const testArmedUntil = armNextMotionTest(10);
      return NextResponse.json({ testArmedUntil });
    }

    if (body.action === "disarm_motion_test") {
      disarmMotionTest();
      return NextResponse.json({ testArmedUntil: null });
    }

    if (body.action === "simulate_motion") {
      const cameraId = String(body.cameraId || "").trim();
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(cameraId)) {
        return NextResponse.json({ error: "Valid cameraId required" }, { status: 400 });
      }
      const result = await simulateCameraMotionTest(cameraId);
      return NextResponse.json(result);
    }

    if (body.action === "test_alert") {
      const status = await listCamerasStatus();
      const firstCam = status.cameras[0];
      if (!firstCam) {
        return NextResponse.json(
          { error: "No Ring cameras are connected right now." },
          { status: 503 }
        );
      }
      const [snapshotBuffer, companionSnapshots] = await Promise.all([
        getLiveCameraSnapshot(firstCam.id, { forceRefresh: true }),
        captureCompanionSnapshots(firstCam.id),
      ]);
      const result = await sendTestCameraAlertToSandy({
        cameraName: firstCam.name,
        snapshotBuffer,
        companionSnapshots,
      });
      return NextResponse.json(result);
    }

    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Camera action failed" },
      { status: 500 }
    );
  }
}

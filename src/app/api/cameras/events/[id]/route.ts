import { NextRequest, NextResponse } from "next/server";
import { unlink } from "node:fs/promises";
import path from "node:path";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UPLOADS_DIR = path.resolve(process.cwd(), "public", "uploads");

async function removeUpload(publicPath: string | null | undefined) {
  if (!publicPath || !publicPath.startsWith("/uploads/")) return;
  const resolved = path.resolve(process.cwd(), "public", publicPath.replace(/^\/+/, ""));
  if (!resolved.startsWith(UPLOADS_DIR + path.sep)) return;
  await unlink(resolved).catch(() => {});
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const body = (await request.json()) as { pinned?: boolean };

  const existing = await prisma.cameraEvent.findUnique({ where: { id } });
  if (!existing) {
    return NextResponse.json({ error: "Event not found" }, { status: 404 });
  }

  const event = await prisma.cameraEvent.update({
    where: { id },
    data: { pinned: Boolean(body.pinned) },
  });
  return NextResponse.json({ event });
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const existing = await prisma.cameraEvent.findUnique({ where: { id } });
  if (!existing) {
    return NextResponse.json({ error: "Event not found" }, { status: 404 });
  }
  if (existing.pinned) {
    return NextResponse.json(
      { error: "Unpin this item before deleting it." },
      { status: 409 }
    );
  }

  await removeUpload(existing.snapshotPath);
  await removeUpload(existing.clipPath);
  await prisma.cameraEvent.delete({ where: { id } });
  return NextResponse.json({ deleted: true });
}

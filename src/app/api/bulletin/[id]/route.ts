import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { bulletinPatchSchema } from "@/lib/bulletin-input";

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const body = await request.json().catch(() => null);
  const parsed = bulletinPatchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid bulletin update" }, { status: 400 });
  }

  try {
    const message = await prisma.bulletinMessage.update({
      where: { id },
      data: parsed.data,
    });

    return NextResponse.json(message);
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      (error as { code: string }).code === "P2025"
    ) {
      return NextResponse.json({ error: "Bulletin note not found" }, { status: 404 });
    }
    console.error("Bulletin update error:", error);
    return NextResponse.json({ error: "Failed to update note" }, { status: 500 });
  }
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  await prisma.bulletinMessage.delete({ where: { id } });
  return NextResponse.json({ success: true });
}

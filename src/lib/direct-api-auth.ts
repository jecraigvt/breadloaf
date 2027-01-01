import { NextRequest, NextResponse } from "next/server";
import { getDoorFamily } from "@/lib/actor";
import { familyAuthConfigured, siteWriteOriginError } from "@/lib/sign-in-policy";

/**
 * Enforces the same origin and family-door checks as src/middleware.ts for
 * large-upload API routes that bypass Node middleware to avoid Next.js
 * perturbing/locking large multipart request body streams.
 */
export async function requireDirectApiAccess(
  request: NextRequest
): Promise<NextResponse | null> {
  if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) {
    const failure = siteWriteOriginError(request);
    if (failure) {
      return NextResponse.json({ error: failure.error }, { status: failure.status });
    }
  }

  const configured = familyAuthConfigured();
  const local = process.env.NODE_ENV !== "production" && !configured;
  if (!local && !configured) {
    return NextResponse.json(
      { error: "Site authentication is not configured" },
      { status: 503 }
    );
  }

  if (!local) {
    let family: string | null = null;
    try {
      family = await getDoorFamily(request);
    } catch {
      return NextResponse.json(
        { error: "Family access is temporarily unavailable" },
        { status: 503 }
      );
    }
    if (!family) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
  }

  return null;
}

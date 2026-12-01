import { NextRequest, NextResponse } from "next/server";
import { getRequestSession } from "@/lib/auth";
import { verifyCronSecret, type BackupMode } from "@/lib/backup-utils";
import { runFieldCheckinBackupToR2 } from "@/lib/backup";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GET /api/cron/backup
 * Triggered automatically every night by Vercel Cron (`vercel.json`) with
 * `Authorization: Bearer <CRON_SECRET>`, or manually by an authenticated Superadmin.
 *
 * Optional query params:
 * - `?mode=full` (default) | `?mode=incremental` (last 25 hours)
 * - `?includePhotos=0` (omit base64 selfies while keeping `photoSha256` hashes)
 */
export async function GET(request: NextRequest) {
  try {
    const authHeader = request.headers.get("authorization");
    const cronAuthorized = verifyCronSecret(authHeader, process.env.CRON_SECRET);
    const session = cronAuthorized ? null : getRequestSession(request, false);
    const superadminAuthorized = session?.role === "superadmin";

    if (!cronAuthorized && !superadminAuthorized) {
      return NextResponse.json(
        { error: "Unauthorized backup trigger. Valid CRON_SECRET or Superadmin session required." },
        { status: 401 }
      );
    }

    const { searchParams } = new URL(request.url);
    const modeParam = searchParams.get("mode");
    const mode: BackupMode = modeParam === "incremental" ? "incremental" : "full";
    const includePhotos = searchParams.get("includePhotos") !== "0";

    const result = await runFieldCheckinBackupToR2({ mode, includePhotos });

    return NextResponse.json({
      success: true,
      triggeredBy: cronAuthorized ? "vercel-cron" : `superadmin:${session?.username}`,
      ...result,
    });
  } catch (err: any) {
    console.error("GET /api/cron/backup error:", err);
    return NextResponse.json(
      {
        success: false,
        error: err?.message || "Backup execution failed.",
      },
      { status: 500 }
    );
  }
}

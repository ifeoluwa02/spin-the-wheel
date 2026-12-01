import { NextRequest, NextResponse } from "next/server";
import { verifySignedSession } from "@/lib/auth-session";
import { verifyCronSecret, type BackupMode } from "@/lib/backup-utils";
import { runSpinWheelBackupToR2 } from "@/lib/backup";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GET /api/cron/backup
 * Triggered automatically every night by Vercel Cron (`vercel.json`) with
 * `Authorization: Bearer <CRON_SECRET>`, or manually by an authenticated Super Admin.
 *
 * Optional query params:
 * - `?mode=incremental` (default — all campaigns + subcollections + participants from last 25h)
 * - `?mode=full` (complete baseline snapshot including all historical participants)
 */
export async function GET(request: NextRequest) {
  try {
    const authHeader = request.headers.get("authorization");
    const cronAuthorized = verifyCronSecret(authHeader, process.env.CRON_SECRET);

    const superAdminCookie = request.cookies.get("super_admin_session")?.value;
    const superAdminSession = !cronAuthorized && superAdminCookie
      ? verifySignedSession(superAdminCookie)
      : null;
    const superAdminAuthorized = superAdminSession?.role === "super-admin";

    if (!cronAuthorized && !superAdminAuthorized) {
      return NextResponse.json(
        {
          error:
            "Unauthorized backup trigger. Valid CRON_SECRET or Super Admin session required.",
        },
        { status: 401 }
      );
    }

    const { searchParams } = new URL(request.url);
    const modeParam = searchParams.get("mode");
    const mode: BackupMode = modeParam === "full" ? "full" : "incremental";

    const result = await runSpinWheelBackupToR2({ mode });

    return NextResponse.json({
      success: true,
      triggeredBy: cronAuthorized ? "vercel-cron" : "super-admin",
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

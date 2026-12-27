import { NextRequest, NextResponse } from "next/server";
import { verifySignedSession } from "@/lib/auth-session";
import { getCampaign, updateCampaign, invalidateCampaignCache } from "@/lib/campaign";
import {
  buildImportedCredentialsXlsx,
  buildStoreImportTemplateXlsx,
  generateUniqueRandomPin,
  normalizeNigerianState,
  parseCsvRows,
  parseStoreImportRows,
  parseXlsxRows,
  sanitizeStoreCode,
} from "@/lib/store-import";
import type { StoreLocation } from "@/types";

export const dynamic = "force-dynamic";

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB

/**
 * Helper to authenticate request.
 * Allows "admin" (matching campaign) and "super-admin" roles.
 */
function authenticateAdmin(request: NextRequest, targetCampaignId?: string) {
  const campaignCookie = request.cookies.get("campaign_session")?.value;
  const superAdminCookie = request.cookies.get("super_admin_session")?.value;

  const campaignSession = campaignCookie ? verifySignedSession(campaignCookie) : null;
  const superAdminSession = superAdminCookie ? verifySignedSession(superAdminCookie) : null;

  const session = superAdminSession || campaignSession;
  if (!session) {
    return { error: "Unauthorized. Please log in.", status: 401 };
  }

  if (session.role !== "admin" && session.role !== "super-admin") {
    return { error: "Forbidden. Supervisors cannot manage store accounts.", status: 403 };
  }

  if (session.role === "admin" && targetCampaignId && session.campaignId !== targetCampaignId) {
    return { error: "Forbidden. You cannot manage stores for another campaign.", status: 403 };
  }

  return { session };
}

function slugifyFilename(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "campaign"
  );
}

/**
 * GET /api/admin/store/bulk?action=template&c=<campaignId>
 * Downloads a pre-formatted Excel (.xlsx) template for bulk store seeding.
 */
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const action = searchParams.get("action") || "template";
    const campaignId = (searchParams.get("c") || searchParams.get("campaignId") || "").trim();

    if (action !== "template") {
      return NextResponse.json({ error: "Unsupported GET action." }, { status: 400 });
    }

    if (!campaignId) {
      return NextResponse.json({ error: "Missing campaignId." }, { status: 400 });
    }

    const auth = authenticateAdmin(request, campaignId);
    if ("error" in auth) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const campaign = await getCampaign(campaignId, false);
    const campaignName = campaign?.name || campaignId;
    const buffer = buildStoreImportTemplateXlsx(campaignName);
    const filename = `${slugifyFilename(campaignName)}-store-import-template.xlsx`;

    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err: any) {
    console.error("API GET /api/admin/store/bulk error:", err);
    return NextResponse.json(
      { error: err?.message || "Failed to generate Excel template." },
      { status: 500 }
    );
  }
}

/**
 * POST /api/admin/store/bulk
 * - multipart/form-data: dry-run parse of .xlsx / .csv store sheet (ZERO Firestore writes)
 * - JSON { action: "commit", ... }: validates & saves all new stores in one Firestore write
 * - JSON { action: "credentials", ... }: downloads styled .xlsx with Codes, PINs & Links
 */
export async function POST(request: NextRequest) {
  try {
    const contentType = (request.headers.get("content-type") || "").toLowerCase();

    // ── Branch A: Dry-Run Upload Parse (multipart/form-data) ──
    if (contentType.includes("multipart/form-data")) {
      const formData = await request.formData();
      const campaignId = String(formData.get("campaignId") || "").trim();
      const file = formData.get("file");

      if (!campaignId) {
        return NextResponse.json({ error: "Missing campaignId." }, { status: 400 });
      }

      const auth = authenticateAdmin(request, campaignId);
      if ("error" in auth) {
        return NextResponse.json({ error: auth.error }, { status: auth.status });
      }

      if (!file || typeof file === "string") {
        return NextResponse.json({ error: "Please attach an .xlsx or .csv file." }, { status: 400 });
      }

      if (file.size > MAX_UPLOAD_BYTES) {
        return NextResponse.json(
          { error: "File is too large. Maximum allowed size is 5 MB." },
          { status: 400 }
        );
      }

      const lowerName = (file.name || "").toLowerCase();
      const isXlsx = lowerName.endsWith(".xlsx");
      const isCsv =
        lowerName.endsWith(".csv") ||
        lowerName.endsWith(".txt") ||
        lowerName.endsWith(".tsv");

      if (!isXlsx && !isCsv) {
        return NextResponse.json(
          { error: "Unsupported file format. Please upload an Excel (.xlsx) or CSV (.csv) file." },
          { status: 400 }
        );
      }

      const campaign = await getCampaign(campaignId, true);
      if (!campaign) {
        return NextResponse.json({ error: "Campaign not found." }, { status: 404 });
      }

      let rawRows: string[][];
      if (isXlsx) {
        const buffer = Buffer.from(await file.arrayBuffer());
        rawRows = parseXlsxRows(buffer);
      } else {
        const text = await file.text();
        rawRows = parseCsvRows(text);
      }

      const parsed = parseStoreImportRows(rawRows, campaign.stores || []);
      return NextResponse.json({
        success: true,
        filename: file.name,
        ...parsed,
      });
    }

    // ── JSON Actions ("commit" | "credentials") ──
    const body = await request.json();
    const action = String(body?.action || "");
    const campaignId = String(body?.campaignId || "").trim();

    if (!campaignId) {
      return NextResponse.json({ error: "Missing campaignId." }, { status: 400 });
    }

    const auth = authenticateAdmin(request, campaignId);
    if ("error" in auth) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    // ── Branch B: Single-Write Bulk Commit ──
    if (action === "commit") {
      const incoming = Array.isArray(body?.stores) ? body.stores : [];
      if (incoming.length === 0) {
        return NextResponse.json(
          { error: "No stores selected for import." },
          { status: 400 }
        );
      }

      const campaign = await getCampaign(campaignId, true);
      if (!campaign) {
        return NextResponse.json({ error: "Campaign not found." }, { status: 404 });
      }

      const defaultActive = body?.defaultActive !== false;
      const existingStores = campaign.stores || [];
      const existingCodes = new Set<string>();
      const usedPins = new Set<string>();

      for (const s of existingStores) {
        if (s.code) existingCodes.add(s.code.trim().toLowerCase());
        if (s.pin) usedPins.add(s.pin.trim());
      }

      const newStores: StoreLocation[] = [];
      const skippedDuplicates: Array<{ name: string; code: string; reason: string }> = [];
      const batchCodes = new Set<string>();
      const baseTs = Date.now();

      incoming.forEach((raw: any, idx: number) => {
        const name = String(raw?.name || "").trim();
        if (!name) return;

        const city = String(raw?.city || "").trim();
        const state = normalizeNigerianState(String(raw?.state || "").trim());
        const rawCode = String(raw?.code || "").trim();
        const cleanCode =
          sanitizeStoreCode(rawCode || (city ? `${name} ${city}` : name)) ||
          `store-${baseTs.toString(36)}-${idx + 1}`;

        if (existingCodes.has(cleanCode)) {
          skippedDuplicates.push({
            name,
            code: cleanCode,
            reason: "Already exists in campaign",
          });
          return;
        }

        if (batchCodes.has(cleanCode)) {
          skippedDuplicates.push({
            name,
            code: cleanCode,
            reason: "Duplicate code inside upload batch",
          });
          return;
        }

        batchCodes.add(cleanCode);

        const rawPin = String(raw?.pin || "").trim();
        let finalPin = rawPin;
        if (finalPin.length < 4) {
          finalPin = generateUniqueRandomPin(usedPins);
        } else {
          usedPins.add(finalPin);
        }

        newStores.push({
          id: `store-${baseTs}-${idx}`,
          name,
          code: cleanCode,
          city: city || undefined,
          state: state || undefined,
          pin: finalPin,
          active: defaultActive,
          pausedPrizes: [],
        });
      });

      if (newStores.length === 0) {
        return NextResponse.json(
          {
            error: "All selected rows were skipped because their store codes already exist.",
            skippedDuplicates,
          },
          { status: 400 }
        );
      }

      const updatedStores = [...existingStores, ...newStores];
      const updatedCampaign = { ...campaign, stores: updatedStores };

      await updateCampaign(updatedCampaign);
      invalidateCampaignCache(campaignId);

      return NextResponse.json({
        success: true,
        importedCount: newStores.length,
        skippedDuplicates,
        importedStores: newStores,
        stores: updatedStores,
      });
    }

    // ── Branch C: Credentials Excel Export ──
    if (action === "credentials") {
      const storesList: StoreLocation[] = Array.isArray(body?.stores) ? body.stores : [];
      if (storesList.length === 0) {
        return NextResponse.json(
          { error: "No stores provided for credentials export." },
          { status: 400 }
        );
      }

      const campaign = await getCampaign(campaignId, false);
      const campaignName = campaign?.name || campaignId;
      const origin = String(
        body?.origin || request.headers.get("origin") || new URL(request.url).origin
      );

      const buffer = buildImportedCredentialsXlsx({
        campaignId,
        campaignName,
        origin,
        stores: storesList,
      });
      const dateStamp = new Date().toISOString().slice(0, 10);
      const filename = `${slugifyFilename(campaignName)}-imported-store-credentials-${dateStamp}.xlsx`;

      return new NextResponse(new Uint8Array(buffer), {
        status: 200,
        headers: {
          "Content-Type":
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "Content-Disposition": `attachment; filename="${filename}"`,
          "Cache-Control": "no-store",
        },
      });
    }

    return NextResponse.json({ error: "Unsupported POST action." }, { status: 400 });
  } catch (err: any) {
    console.error("API POST /api/admin/store/bulk error:", err);
    return NextResponse.json(
      { error: err?.message || "Bulk store operation failed." },
      { status: 500 }
    );
  }
}

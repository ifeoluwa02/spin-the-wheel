import { NextRequest, NextResponse } from "next/server";
import { getRequestSession } from "@/lib/auth";
import {
  getCampaign,
  getDailyCheckIns,
  getDailySurveys,
  getTodayDateStr,
} from "@/lib/repository";
import {
  buildFieldAnalyticsReportModel,
  buildFieldAnalyticsWorkbookXlsx,
  type FieldAnalyticsReportModel,
} from "@/lib/analytics-xlsx";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function escHtml(val: string | number): string {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderSvgDonut(
  items: Array<{ label: string; count: number; percentage: number; colorHex: string }>,
  total: number
): string {
  const active = items.filter((i) => i.count > 0);
  if (total <= 0 || active.length === 0) {
    return `<div style="padding:28px;text-align:center;color:#94a3b8;font-size:11px;">No data recorded for this filter.</div>`;
  }
  const cx = 85;
  const cy = 85;
  const r = 60;
  const strokeW = 22;
  const circ = 2 * Math.PI * r;
  let offsetAcc = 0;

  const slices = active
    .map((item) => {
      const len = (item.count / total) * circ;
      const dash = `${len.toFixed(2)} ${Math.max(0, circ - len).toFixed(2)}`;
      const offset = -offsetAcc;
      offsetAcc += len;
      return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#${item.colorHex}" stroke-width="${strokeW}" stroke-dasharray="${dash}" stroke-dashoffset="${offset.toFixed(2)}" transform="rotate(-90 ${cx} ${cy})" />`;
    })
    .join("");

  const legend = items
    .slice(0, 8)
    .map(
      (item) => `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:10px;padding:3px 0;border-bottom:1px dashed #e2e8f0;">
        <span style="display:flex;align-items:center;gap:6px;font-weight:600;color:#0f172a;max-width:190px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
          <span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#${item.colorHex};flex-shrink:0;"></span>
          ${escHtml(item.label)}
        </span>
        <span style="font-variant-numeric:tabular-nums;color:#334155;white-space:nowrap;">
          <b>${item.count.toLocaleString()}</b> <span style="color:#64748b;">(${item.percentage.toFixed(1)}%)</span>
        </span>
      </div>`
    )
    .join("");

  return `<div style="display:flex;align-items:center;gap:14px;">
    <svg width="170" height="170" viewBox="0 0 170 170" style="flex-shrink:0;">
      <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#f1f5f9" stroke-width="${strokeW}" />
      ${slices}
      <text x="${cx}" y="${cy - 2}" text-anchor="middle" font-size="18" font-weight="800" fill="#0f172a">${total.toLocaleString()}</text>
      <text x="${cx}" y="${cy + 13}" text-anchor="middle" font-size="9" font-weight="700" fill="#64748b">TOTAL</text>
    </svg>
    <div style="flex:1;min-width:0;">${legend}</div>
  </div>`;
}

function renderExecutivePdfHtml(report: FieldAnalyticsReportModel): string {
  const chartCards = report.charts
    .map((c) => {
      const total = c.data.reduce((a, b) => a + b.count, 0);
      return `<div class="card">
        <div class="card-title">${escHtml(c.title)}</div>
        <div class="card-sub">${escHtml(c.subtitle)}</div>
        ${renderSvgDonut(c.data, total)}
      </div>`;
    })
    .join("");

  const stateRowsHtml = report.states
    .map(
      (s) => `<tr>
        <td class="num">${s.rank}</td>
        <td><b>${escHtml(s.state)}</b></td>
        <td class="num">${s.venuesCount}</td>
        <td class="num">${s.verifiedShifts}</td>
        <td class="num">${s.flaggedShifts}</td>
        <td class="num">${s.totalHours.toFixed(1)}h</td>
        <td class="num"><b>${s.respondents.toLocaleString()}</b></td>
        <td class="num">${s.consentRatePct.toFixed(1)}%</td>
        <td class="num">${s.samplesLogged.toLocaleString()}</td>
      </tr>`
    )
    .join("");

  const venueRowsHtml = report.venues
    .slice(0, 60)
    .map(
      (v) => `<tr>
        <td class="num">${v.rank}</td>
        <td><b>${escHtml(v.venueName)}</b><div style="font-size:9px;color:#64748b;">${escHtml(v.storeCode)}</div></td>
        <td>${escHtml(v.state)}</td>
        <td>${escHtml(v.baName)}</td>
        <td class="num">${v.daysWorked}</td>
        <td class="num">${v.daysFlagged}</td>
        <td class="num">${v.totalHours.toFixed(1)}h</td>
        <td class="num"><b>${v.respondents.toLocaleString()}</b></td>
        <td class="num">${v.consentRatePct.toFixed(1)}%</td>
        <td class="num">${v.samplesLogged.toLocaleString()}</td>
      </tr>`
    )
    .join("");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>${escHtml(report.campaignName)} — Executive Field Report (${escHtml(report.startDate)} to ${escHtml(report.endDate)})</title>
  <style>
    @page { size: A4 landscape; margin: 12mm; }
    * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #0f172a; background: #ffffff; }
    .no-print { background: #0f172a; color: #fff; padding: 10px 20px; display: flex; align-items: center; justify-content: space-between; font-size: 12px; }
    .no-print button { background: #14b8a6; color: #042f2e; border: none; padding: 7px 14px; border-radius: 8px; font-weight: 800; cursor: pointer; font-size: 12px; }
    @media print { .no-print { display: none !important; } }
    .page { padding: 14px 20px; }
    .banner { background: #0f172a; color: #fff; padding: 16px 20px; border-radius: 12px; display: flex; justify-content: space-between; align-items: center; margin-bottom: 14px; }
    .banner h1 { margin: 0; font-size: 18px; letter-spacing: -0.02em; }
    .banner p { margin: 4px 0 0; font-size: 11px; color: #99f6e4; }
    .kpis { display: grid; grid-template-columns: repeat(6, 1fr); gap: 10px; margin-bottom: 14px; }
    .kpi { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px; padding: 10px 12px; }
    .kpi-label { font-size: 9px; font-weight: 700; text-transform: uppercase; color: #64748b; }
    .kpi-val { font-size: 20px; font-weight: 900; color: #0f172a; margin-top: 2px; font-variant-numeric: tabular-nums; }
    .charts-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 12px; margin-bottom: 16px; }
    .card { border: 1px solid #e2e8f0; border-radius: 10px; padding: 12px 14px; break-inside: avoid; background: #fff; }
    .card-title { font-size: 12px; font-weight: 800; color: #0f172a; }
    .card-sub { font-size: 10px; color: #64748b; margin-bottom: 8px; }
    h2 { font-size: 13px; text-transform: uppercase; letter-spacing: 0.04em; color: #0f172a; border-bottom: 2px solid #14b8a6; padding-bottom: 4px; margin: 18px 0 8px; }
    table { width: 100%; border-collapse: collapse; font-size: 10.5px; margin-bottom: 14px; }
    th { background: #0f172a; color: #fff; text-align: left; padding: 6px 8px; font-size: 9.5px; text-transform: uppercase; }
    td { padding: 6px 8px; border-bottom: 1px solid #e2e8f0; }
    tr:nth-child(even) td { background: #f8fafc; }
    .num { text-align: right; font-variant-numeric: tabular-nums; }
    .page-break { page-break-before: always; }
  </style>
</head>
<body>
  <div class="no-print">
    <span><strong>Executive PDF Preview</strong> — Use your browser's Print dialog and choose <strong>Save as PDF</strong> (Landscape).</span>
    <button onclick="window.print()">🖨️ Print / Save as PDF</button>
  </div>
  <div class="page">
    <div class="banner">
      <div>
        <h1>${escHtml(report.campaignName)} — Executive Field Report</h1>
        <p>${escHtml(report.scopeSummary)}</p>
      </div>
      <div style="text-align:right;font-size:10px;color:#cbd5e1;">
        <div><b>${escHtml(report.brandName)}</b></div>
        <div>Generated ${escHtml(report.generatedAtIso.slice(0, 16).replace("T", " "))} UTC</div>
      </div>
    </div>

    <div class="kpis">
      <div class="kpi"><div class="kpi-label">Total Respondents</div><div class="kpi-val">${report.totals.totalRespondents.toLocaleString()}</div></div>
      <div class="kpi"><div class="kpi-label">Consent / Conversion</div><div class="kpi-val" style="color:#059669;">${report.totals.consentRatePct.toFixed(1)}%</div></div>
      <div class="kpi"><div class="kpi-label">Verified Shifts</div><div class="kpi-val">${report.totals.verifiedShifts.toLocaleString()}</div></div>
      <div class="kpi"><div class="kpi-label">Attendance Compliance</div><div class="kpi-val" style="color:#0d9488;">${report.totals.attendanceCompliancePct.toFixed(1)}%</div></div>
      <div class="kpi"><div class="kpi-label">Active Venues</div><div class="kpi-val">${report.totals.activeVenuesCount} / ${report.totals.totalVenues}</div></div>
      <div class="kpi"><div class="kpi-label">Total Samples Logged</div><div class="kpi-val">${report.totals.totalSamplesLogged.toLocaleString()}</div></div>
    </div>

    <div class="charts-grid">${chartCards}</div>

    <div class="page-break"></div>
    <h2>Performance by State &amp; Territory</h2>
    <table>
      <thead>
        <tr>
          <th class="num">#</th>
          <th>State / Territory</th>
          <th class="num">Venues</th>
          <th class="num">Verified</th>
          <th class="num">Flagged</th>
          <th class="num">Hours</th>
          <th class="num">Respondents</th>
          <th class="num">Consent %</th>
          <th class="num">Samples</th>
        </tr>
      </thead>
      <tbody>${stateRowsHtml}</tbody>
    </table>

    <h2>Venue / Hospital &amp; Field Officer Performance (Top ${Math.min(60, report.venues.length)})</h2>
    <table>
      <thead>
        <tr>
          <th class="num">#</th>
          <th>Venue / Hospital</th>
          <th>State</th>
          <th>Field Officer (BA)</th>
          <th class="num">Days</th>
          <th class="num">Flagged</th>
          <th class="num">Hours</th>
          <th class="num">Respondents</th>
          <th class="num">Consent %</th>
          <th class="num">Samples</th>
        </tr>
      </thead>
      <tbody>${venueRowsHtml}</tbody>
    </table>
  </div>
  <script>window.addEventListener("load", function(){ setTimeout(function(){ window.print(); }, 350); });</script>
</body>
</html>`;
}

/**
 * GET /api/analytics/export?campaignId=...&startDate=...&endDate=...&format=xlsx|pdf|json
 * Authenticated Supervisor / Superadmin export endpoint for Native Excel (.xlsx + Editable Charts)
 * and Executive Visual Report (.pdf).
 */
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const campaignId = (searchParams.get("campaignId") || "").trim().toLowerCase();
    if (!campaignId) {
      return NextResponse.json({ error: "campaignId is required." }, { status: 400 });
    }

    const session = getRequestSession(request, false);
    const isAuthorized =
      session &&
      (session.role === "superadmin" ||
        (session.role === "supervisor" && session.campaignId?.toLowerCase() === campaignId));

    if (!isAuthorized) {
      return NextResponse.json(
        { error: "Supervisor or Superadmin authentication required to export reports." },
        { status: 401 }
      );
    }

    const startDate = searchParams.get("startDate") || searchParams.get("date") || getTodayDateStr();
    const endDate = searchParams.get("endDate") || startDate;
    const format = (searchParams.get("format") || "xlsx").trim().toLowerCase();
    const bypassCache = searchParams.get("refresh") === "1";

    const baFilter = searchParams.get("ba") || "all";
    const stateFilter = searchParams.get("state") || "all";
    const searchQuery = searchParams.get("q") || "";
    const selectedBas = (searchParams.get("slicerBas") || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const selectedStores = (searchParams.get("slicerStores") || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const selectedStates = (searchParams.get("slicerStates") || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    const [campaign, checkIns, surveys] = await Promise.all([
      getCampaign(campaignId),
      getDailyCheckIns(campaignId, startDate, endDate, bypassCache, false),
      getDailySurveys(campaignId, startDate, undefined, endDate, bypassCache),
    ]);

    if (!campaign) {
      return NextResponse.json({ error: "Campaign not found." }, { status: 404 });
    }

    const report = buildFieldAnalyticsReportModel({
      campaign,
      checkIns,
      surveys,
      startDate,
      endDate,
      baFilter,
      stateFilter,
      searchQuery,
      selectedBas,
      selectedStores,
      selectedStates,
    });

    const dateSlug = report.startDate === report.endDate ? report.startDate : `${report.startDate}_to_${report.endDate}`;
    const safeCampaignSlug = campaignId.replace(/[^a-z0-9-_]/g, "-");

    if (format === "json") {
      return NextResponse.json({ success: true, report });
    }

    if (format === "pdf") {
      const html = renderExecutivePdfHtml(report);
      return new NextResponse(html, {
        status: 200,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
        },
      });
    }

    const xlsxBuffer = buildFieldAnalyticsWorkbookXlsx(report);
    return new NextResponse(new Uint8Array(xlsxBuffer), {
      status: 200,
      headers: {
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="Field_Executive_Report_${safeCampaignSlug}_${dateSlug}.xlsx"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err: any) {
    console.error("GET /api/analytics/export error:", err);
    return NextResponse.json(
      { error: "Failed to generate analytics export report." },
      { status: 500 }
    );
  }
}

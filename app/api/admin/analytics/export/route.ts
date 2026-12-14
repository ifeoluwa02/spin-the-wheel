import { NextRequest, NextResponse } from "next/server";
import { verifySignedSession } from "@/lib/auth-session";
import {
  getCampaign,
  getFullCampaignStorePrizeMatrix,
} from "@/lib/campaign";
import {
  buildAnalyticsWorkbookXlsx,
  buildCampaignAnalyticsReportModel,
  type CampaignAnalyticsReportModel,
} from "@/lib/analytics-xlsx";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function escHtml(val: string | number): string {
  return String(val)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderSvgDonut(
  prizes: CampaignAnalyticsReportModel["scopePrizes"],
  totalWinners: number
): string {
  const active = prizes.filter((p) => p.count > 0);
  if (totalWinners <= 0 || active.length === 0) {
    return `<div style="padding:40px;text-align:center;color:#94a3b8;font-size:12px;">No winning spins recorded for this filter.</div>`;
  }

  const cx = 105;
  const cy = 105;
  const r = 74;
  const strokeW = 28;
  const circumference = 2 * Math.PI * r;
  let offsetAcc = 0;

  const circles = active
    .map((item) => {
      const frac = item.count / totalWinners;
      const segLen = frac * circumference;
      const dashArray = `${segLen.toFixed(2)} ${Math.max(0, circumference - segLen).toFixed(2)}`;
      const dashOffset = -offsetAcc;
      offsetAcc += segLen;
      return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#${item.colorHex}" stroke-width="${strokeW}" stroke-dasharray="${dashArray}" stroke-dashoffset="${dashOffset.toFixed(2)}" transform="rotate(-90 ${cx} ${cy})" />`;
    })
    .join("");

  const legend = prizes
    .map(
      (p) => `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:10.5px;padding:3px 0;border-bottom:1px dashed #e2e8f0;">
        <span style="display:flex;align-items:center;gap:6px;font-weight:600;color:#0f172a;">
          <span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:#${p.colorHex};"></span>
          ${escHtml(p.label)}
        </span>
        <span style="font-variant-numeric:tabular-nums;color:#334155;">
          <b>${p.count.toLocaleString()}</b> <span style="color:#64748b;">(${p.percentage.toFixed(1)}%)</span>
        </span>
      </div>`
    )
    .join("");

  return `<div style="display:flex;align-items:center;gap:18px;">
    <svg width="210" height="210" viewBox="0 0 210 210" style="flex-shrink:0;">
      <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#f1f5f9" stroke-width="${strokeW}" />
      ${circles}
      <text x="${cx}" y="${cy - 4}" text-anchor="middle" font-size="20" font-weight="800" fill="#0f172a">${totalWinners.toLocaleString()}</text>
      <text x="${cx}" y="${cy + 14}" text-anchor="middle" font-size="8.5" font-weight="700" fill="#64748b" letter-spacing="0.08em">PRIZES WON</text>
    </svg>
    <div style="flex:1;min-width:0;">${legend}</div>
  </div>`;
}

function buildPrintablePdfHtml(report: CampaignAnalyticsReportModel): string {
  const formattedDate = new Date(report.generatedAtIso).toLocaleString("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Africa/Lagos",
  });

  const maxPrizeCount = Math.max(1, ...report.scopePrizes.map((p) => p.count));
  const prizeBarsHtml = report.scopePrizes
    .map((p) => {
      const widthPct = Math.max(1.5, (p.count / maxPrizeCount) * 100);
      return `<div style="margin-bottom:8px;">
        <div style="display:flex;justify-content:space-between;font-size:10.5px;margin-bottom:2px;">
          <span style="font-weight:700;color:#0f172a;">${escHtml(p.label)}</span>
          <span style="font-variant-numeric:tabular-nums;color:#334155;"><b>${p.count.toLocaleString()}</b> (${p.percentage.toFixed(1)}%)</span>
        </div>
        <div style="height:10px;background:#f1f5f9;border-radius:999px;overflow:hidden;">
          <div style="height:100%;width:${widthPct.toFixed(1)}%;background:#${p.colorHex};border-radius:999px;"></div>
        </div>
      </div>`;
    })
    .join("");

  const topStoresSource =
    report.scopeType !== "all" && report.selectedChainBranches.length > 0
      ? report.selectedChainBranches.slice(0, 12).map((b) => ({
          name: b.city !== "—" ? `${b.chainName} — ${b.city}` : b.branchLabel,
          winners: b.totalWinners,
          pct:
            report.totals.totalWinners > 0
              ? (b.totalWinners / report.totals.totalWinners) * 100
              : 0,
        }))
      : report.chains.slice(0, 12).map((c) => ({
          name: `${c.chainName} (${c.branchCount} br.)`,
          winners: c.totalWinners,
          pct: c.sharePct,
        }));

  const maxStoreWinners = Math.max(1, ...topStoresSource.map((s) => s.winners));
  const topStoresBarsHtml = topStoresSource
    .map((s, idx) => {
      const wPct = Math.max(1.5, (s.winners / maxStoreWinners) * 100);
      return `<div style="margin-bottom:7px;">
        <div style="display:flex;justify-content:space-between;font-size:10.5px;margin-bottom:2px;">
          <span style="font-weight:600;color:#0f172a;">#${idx + 1} ${escHtml(s.name)}</span>
          <span style="font-variant-numeric:tabular-nums;color:#334155;"><b>${s.winners.toLocaleString()}</b> (${s.pct.toFixed(1)}%)</span>
        </div>
        <div style="height:8px;background:#f1f5f9;border-radius:999px;overflow:hidden;">
          <div style="height:100%;width:${wPct.toFixed(1)}%;background:#4f46e5;border-radius:999px;"></div>
        </div>
      </div>`;
    })
    .join("");

  const prizeThs = report.prizeColumns
    .map((c) => `<th class="num">${escHtml(c.label)}</th>`)
    .join("");

  const chainsTableRows = report.chains
    .map((c) => {
      const pCells = report.prizeColumns
        .map((col) => `<td class="num">${(c.prizeCounts[col.id] || 0).toLocaleString()}</td>`)
        .join("");
      return `<tr>
        <td class="num">${c.rank}</td>
        <td><b>${escHtml(c.chainName)}</b></td>
        <td class="num">${c.branchCount}</td>
        <td class="num"><b>${c.totalWinners.toLocaleString()}</b></td>
        <td class="num">${c.sharePct.toFixed(1)}%</td>
        ${pCells}
      </tr>`;
    })
    .join("");

  const chainsTotalPrizesCells = report.prizeColumns
    .map((col) => {
      const sum = report.chains.reduce((a, c) => a + (c.prizeCounts[col.id] || 0), 0);
      return `<td class="num">${sum.toLocaleString()}</td>`;
    })
    .join("");

  const allChainsWinnersSum = report.chains.reduce((a, c) => a + c.totalWinners, 0);
  const allChainsBranchesSum = report.chains.reduce((a, c) => a + c.branchCount, 0);

  const branchSectionRows = (
    report.scopeType !== "all" && report.selectedChainBranches.length > 0
      ? report.selectedChainBranches
      : report.branches.slice(0, 40)
  )
    .map((b, idx) => {
      const pCells = report.prizeColumns
        .map((col) => `<td class="num">${(b.prizeCounts[col.id] || 0).toLocaleString()}</td>`)
        .join("");
      return `<tr>
        <td class="num">${idx + 1}</td>
        <td><b>${escHtml(b.chainName)}</b></td>
        <td>${escHtml(b.city !== "—" ? b.city : b.branchLabel)}</td>
        <td>${escHtml(b.state)}</td>
        <td class="num"><b>${b.totalWinners.toLocaleString()}</b></td>
        ${pCells}
      </tr>`;
    })
    .join("");

  const branchHeading =
    report.scopeType !== "all" && report.selectedChainBranches.length > 0
      ? `${report.selectedChain} — All ${report.selectedChainBranches.length} Branch(es) Prize Breakdown`
      : `Top ${Math.min(40, report.branches.length)} Individual Branches Breakdown (of ${report.branches.length})`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<title>${escHtml(report.campaignName)} — Visual Prize Analytics Report</title>
<style>
  @page { size: A4 landscape; margin: 10mm 11mm; }
  * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    background: #f8fafc;
    color: #0f172a;
    margin: 0;
    padding: 16px 20px 32px;
  }
  .toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    background: #0f172a;
    color: #fff;
    padding: 10px 16px;
    border-radius: 10px;
    margin-bottom: 16px;
    box-shadow: 0 4px 14px rgba(15,23,42,0.18);
  }
  .toolbar button {
    background: #f59e0b;
    color: #0f172a;
    border: none;
    padding: 8px 16px;
    border-radius: 8px;
    font-weight: 800;
    font-size: 12px;
    cursor: pointer;
  }
  @media print {
    body { background: #ffffff; padding: 0; }
    .toolbar { display: none !important; }
    .page-break { page-break-before: always; }
  }
  .banner {
    background: linear-gradient(135deg, #0f172a 0%, #1e293b 100%);
    color: #ffffff;
    padding: 16px 20px;
    border-radius: 12px;
    border-bottom: 4px solid #f59e0b;
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 14px;
  }
  .banner h1 { margin: 0; font-size: 19px; font-weight: 800; }
  .banner .sub { color: #fde68a; font-size: 11.5px; margin-top: 3px; font-weight: 600; }
  .banner .meta { text-align: right; font-size: 10.5px; color: #cbd5e1; }
  .kpi-grid {
    display: grid;
    grid-template-columns: repeat(5, 1fr);
    gap: 10px;
    margin-bottom: 14px;
  }
  .kpi {
    background: #ffffff;
    border: 1px solid #e2e8f0;
    border-top: 3px solid #f59e0b;
    border-radius: 10px;
    padding: 10px 12px;
  }
  .kpi .lbl { font-size: 9.5px; font-weight: 700; color: #64748b; text-transform: uppercase; letter-spacing: 0.05em; }
  .kpi .val { font-size: 18px; font-weight: 800; color: #0f172a; margin-top: 3px; font-variant-numeric: tabular-nums; }
  .charts-grid {
    display: grid;
    grid-template-columns: 1.15fr 0.95fr 1fr;
    gap: 12px;
    margin-bottom: 16px;
  }
  .card {
    background: #ffffff;
    border: 1px solid #e2e8f0;
    border-radius: 12px;
    padding: 14px 16px;
  }
  .card h2 {
    margin: 0 0 10px 0;
    font-size: 12.5px;
    font-weight: 800;
    color: #0f172a;
    border-bottom: 1.5px solid #f1f5f9;
    padding-bottom: 6px;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 9.5px;
    background: #ffffff;
  }
  th {
    background: #0f172a;
    color: #ffffff;
    text-align: left;
    padding: 6px 6px;
    font-weight: 700;
  }
  td {
    padding: 5px 6px;
    border-bottom: 1px solid #e2e8f0;
    color: #1e293b;
    font-variant-numeric: tabular-nums;
  }
  tbody tr:nth-child(even) td { background: #f8fafc; }
  th.num, td.num { text-align: right; }
  tr.tot td {
    background: #fef3c7 !important;
    font-weight: 800;
    color: #0f172a;
    border-top: 2px solid #d97706;
    border-bottom: 2px solid #0f172a;
  }
</style>
</head>
<body>
  <div class="toolbar">
    <div style="font-size:12.5px;"><b>${escHtml(report.campaignName)}</b> — Visual PDF Analytics Preview (${escHtml(report.scopeTitle)})</div>
    <button onclick="window.print()">Save as PDF / Print</button>
  </div>

  <div class="banner">
    <div>
      <h1>${escHtml(report.campaignName)} — Store &amp; Prize Analytics Report</h1>
      <div class="sub">${escHtml(report.scopeTitle)}</div>
    </div>
    <div class="meta">
      <div><b>Generated:</b> ${escHtml(formattedDate)} WAT</div>
      <div><b>Source:</b> Verified Participant Ledger</div>
    </div>
  </div>

  <div class="kpi-grid">
    <div class="kpi"><div class="lbl">Total Prizes Won</div><div class="val">${report.totals.totalWinners.toLocaleString()}</div></div>
    <div class="kpi"><div class="lbl">Total Spins</div><div class="val">${report.totals.totalSpins.toLocaleString()}</div></div>
    <div class="kpi"><div class="lbl">Win Rate</div><div class="val">${report.totals.winRatePct.toFixed(1)}%</div></div>
    <div class="kpi"><div class="lbl">Active Coverage</div><div class="val" style="font-size:14px;">${report.totals.activeChainsCount} Chains · ${report.totals.activeBranchesCount} Br.</div></div>
    <div class="kpi"><div class="lbl">Top Winning Prize</div><div class="val" style="font-size:13.5px;color:#b45309;">${escHtml(report.totals.topPrizeLabel)} (${report.totals.topPrizeCount.toLocaleString()})</div></div>
  </div>

  <div class="charts-grid">
    <div class="card">
      <h2>Prize Share Distribution (Donut)</h2>
      ${renderSvgDonut(report.scopePrizes, report.totals.totalWinners)}
    </div>
    <div class="card">
      <h2>Prize Volume Breakdown</h2>
      ${prizeBarsHtml}
    </div>
    <div class="card">
      <h2>${report.scopeType !== "all" ? "Top Branches in Selected Chain" : "Top Store Chains Ranking"}</h2>
      ${topStoresBarsHtml}
    </div>
  </div>

  <div class="card page-break" style="margin-bottom:14px;">
    <h2>Store Chains × Prize Distribution Matrix (All ${report.chains.length} Store Brands)</h2>
    <table>
      <thead>
        <tr>
          <th class="num">#</th>
          <th>Store Chain</th>
          <th class="num">Branches</th>
          <th class="num">Total Won</th>
          <th class="num">Share</th>
          ${prizeThs}
        </tr>
      </thead>
      <tbody>
        ${chainsTableRows}
        <tr class="tot">
          <td class="num">—</td>
          <td>GRAND TOTAL</td>
          <td class="num">${allChainsBranchesSum.toLocaleString()}</td>
          <td class="num">${allChainsWinnersSum.toLocaleString()}</td>
          <td class="num">100.0%</td>
          ${chainsTotalPrizesCells}
        </tr>
      </tbody>
    </table>
  </div>

  <div class="card">
    <h2>${escHtml(branchHeading)}</h2>
    <table>
      <thead>
        <tr>
          <th class="num">#</th>
          <th>Store Chain</th>
          <th>Branch / City</th>
          <th>State</th>
          <th class="num">Total Won</th>
          ${prizeThs}
        </tr>
      </thead>
      <tbody>
        ${branchSectionRows}
      </tbody>
    </table>
  </div>

  <script>
    window.addEventListener("load", function () {
      setTimeout(function () { window.print(); }, 350);
    });
  </script>
</body>
</html>`;
}

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const campaignId =
      searchParams.get("campaignId") || searchParams.get("c") || "";
    const format = (searchParams.get("format") || "xlsx").toLowerCase();
    const selectedChain = (searchParams.get("chain") || "").trim();
    const selectedStoreCode = (searchParams.get("store") || "").trim();
    const forceSync = searchParams.get("sync") === "true";

    if (!campaignId) {
      return NextResponse.json(
        { error: "Campaign ID is required." },
        { status: 400 }
      );
    }

    // Authenticate Admin / Supervisor / Super-Admin session
    const campaignCookie = request.cookies.get("campaign_session")?.value;
    const superAdminCookie = request.cookies.get("super_admin_session")?.value;

    const campaignSession = campaignCookie
      ? verifySignedSession(campaignCookie)
      : null;
    const superAdminSession = superAdminCookie
      ? verifySignedSession(superAdminCookie)
      : null;

    const session = superAdminSession || campaignSession;
    if (!session) {
      return NextResponse.json(
        { error: "Unauthorized. Please log in.", expired: true },
        { status: 401 }
      );
    }

    if (session.role === "admin" || session.role === "supervisor") {
      if (session.campaignId && session.campaignId !== campaignId) {
        return NextResponse.json(
          { error: "Forbidden. You do not have access to this campaign." },
          { status: 403 }
        );
      }
    } else if (session.role !== "super-admin") {
      return NextResponse.json(
        { error: "Forbidden. Insufficient permissions." },
        { status: 403 }
      );
    }

    const [campaign, matrix] = await Promise.all([
      getCampaign(campaignId, true),
      getFullCampaignStorePrizeMatrix(campaignId, forceSync),
    ]);

    if (!campaign) {
      return NextResponse.json(
        { error: "Campaign not found." },
        { status: 404 }
      );
    }

    const report = buildCampaignAnalyticsReportModel({
      campaign,
      matrix,
      selectedChain,
      selectedStoreCode,
    });

    if (format === "json") {
      return NextResponse.json({ success: true, report });
    }

    if (format === "pdf") {
      const html = buildPrintablePdfHtml(report);
      return new NextResponse(html, {
        status: 200,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
        },
      });
    }

    // Default: Native Multi-Sheet Excel Workbook (.xlsx) with embedded Excel charts
    const xlsxBuf = buildAnalyticsWorkbookXlsx(report);
    const dateStamp = report.generatedAtIso.slice(0, 10);
    const scopeSlug =
      selectedStoreCode && selectedStoreCode !== "all"
        ? selectedStoreCode
        : selectedChain && selectedChain !== "all"
        ? selectedChain
        : "all-stores";
    const safeFilename = `${(campaign.name || campaignId)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")}-prize-analytics-${scopeSlug
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")}-${dateStamp}.xlsx`;

    return new NextResponse(new Uint8Array(xlsxBuf), {
      status: 200,
      headers: {
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${safeFilename}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err: any) {
    console.error("GET /api/admin/analytics/export error:", err);
    return NextResponse.json(
      { error: err?.message || "Failed to generate analytics export." },
      { status: 500 }
    );
  }
}

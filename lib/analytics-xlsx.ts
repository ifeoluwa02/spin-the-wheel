import zlib from "node:zlib";
import type { Campaign, Prize, StoreLocation } from "../types";
import type { FullCampaignStorePrizeMatrix } from "./campaign";

const VIBRANT_PALETTE = [
  "#F59E0B", // Gold / Amber
  "#4F46E5", // Indigo
  "#9333EA", // Purple
  "#06B6D4", // Cyan
  "#10B981", // Emerald
  "#22C55E", // Green
  "#EC4899", // Pink
  "#F97316", // Orange
  "#E11D48", // Rose
  "#14B8A6", // Teal
  "#3B82F6", // Sky Blue
  "#A855F7", // Violet
];

export function normalizeHex6(color?: string, fallbackIndex = 0): string {
  const raw = (color || "").trim().replace(/^#/, "");
  if (/^[0-9A-Fa-f]{6}$/.test(raw) && raw !== "000000" && raw.toLowerCase() !== "111827") {
    if (raw.toLowerCase() === "1e3a8a") return "4F46E5";
    if (raw.toLowerCase() === "166534") return "16A34A";
    return raw.toUpperCase();
  }
  return VIBRANT_PALETTE[fallbackIndex % VIBRANT_PALETTE.length].replace(/^#/, "");
}

export interface AnalyticsPrizeRow {
  id: string;
  label: string;
  colorHex: string;
  count: number;
  percentage: number;
}

export interface AnalyticsChainRow {
  rank: number;
  chainName: string;
  branchCount: number;
  totalWinners: number;
  totalSpins: number;
  sharePct: number;
  topPrizeLabel: string;
  prizeCounts: Record<string, number>;
}

export interface AnalyticsBranchRow {
  rank: number;
  chainName: string;
  branchLabel: string;
  city: string;
  state: string;
  storeCode: string;
  totalWinners: number;
  totalSpins: number;
  sharePct: number;
  topPrizeLabel: string;
  prizeCounts: Record<string, number>;
}

export interface CampaignAnalyticsReportModel {
  campaignId: string;
  campaignName: string;
  generatedAtIso: string;
  scopeType: "all" | "chain" | "branch";
  scopeTitle: string;
  selectedChain?: string;
  selectedStoreCode?: string;
  totals: {
    totalWinners: number;
    totalSpins: number;
    winRatePct: number;
    activeChainsCount: number;
    activeBranchesCount: number;
    topPrizeLabel: string;
    topPrizeCount: number;
  };
  /** Winning prizes sorted by count descending for the active scope */
  scopePrizes: AnalyticsPrizeRow[];
  /** Winning prizes in consistent column order for matrix tables */
  prizeColumns: Array<{ id: string; label: string; colorHex: string }>;
  /** All store chains across the campaign, ranked by total winners */
  chains: AnalyticsChainRow[];
  /** All branches across the campaign (or filtered chain in dedicated sheet), ranked by total winners */
  branches: AnalyticsBranchRow[];
  /** Branches belonging specifically to selectedChain when scopeType !== "all" */
  selectedChainBranches: AnalyticsBranchRow[];
}

export function buildCampaignAnalyticsReportModel(params: {
  campaign: Campaign;
  matrix: FullCampaignStorePrizeMatrix;
  selectedChain?: string;
  selectedStoreCode?: string;
}): CampaignAnalyticsReportModel {
  const { campaign, matrix } = params;
  const rawChain = (params.selectedChain || "").trim();
  const rawStoreCode = (params.selectedStoreCode || "").trim().toLowerCase();

  const winningPrizes: Prize[] = (campaign.prizes || []).filter((p) => !p.isLosing);
  const prizeColumns = winningPrizes.map((p, idx) => ({
    id: p.id,
    label: (p.label || "Prize").trim(),
    colorHex: normalizeHex6(p.color, idx),
  }));

  const stores: StoreLocation[] = campaign.stores || [];
  const knownCodes = new Set<string>();

  // Group configured stores by chain name
  const chainMap = new Map<string, StoreLocation[]>();
  for (const s of stores) {
    const chainName = (s.name || "Unknown Store").trim();
    const list = chainMap.get(chainName) || [];
    list.push(s);
    chainMap.set(chainName, list);
    const code = (s.code || s.id || "").trim().toLowerCase();
    if (code) knownCodes.add(code);
  }

  const findTopPrize = (counts: Record<string, number>): string => {
    let bestLabel = "—";
    let bestCount = 0;
    for (const col of prizeColumns) {
      const c = counts[col.id] || 0;
      if (c > bestCount) {
        bestCount = c;
        bestLabel = `${col.label} (${c.toLocaleString()})`;
      }
    }
    return bestLabel;
  };

  // Build branch rows
  const unrankedBranches: Omit<AnalyticsBranchRow, "rank">[] = [];
  for (const [chainName, chainStores] of chainMap.entries()) {
    for (const s of chainStores) {
      const code = (s.code || s.id || "").trim().toLowerCase();
      const stats = (code && matrix.byStoreCode[code]) || {
        spins: 0,
        winners: 0,
        prizeCounts: {},
      };
      const branchLabel = s.city
        ? `${chainName} — ${s.city}`
        : `${chainName} (${s.code || s.id})`;

      unrankedBranches.push({
        chainName,
        branchLabel,
        city: s.city || "—",
        state: s.state || "—",
        storeCode: s.code || s.id || "—",
        totalWinners: stats.winners,
        totalSpins: stats.spins,
        sharePct: matrix.totalWinners > 0 ? (stats.winners / matrix.totalWinners) * 100 : 0,
        topPrizeLabel: findTopPrize(stats.prizeCounts),
        prizeCounts: stats.prizeCounts,
      });
    }
  }

  // Also capture any historical storeCodes present in participants that aren't in campaign.stores
  for (const [code, stats] of Object.entries(matrix.byStoreCode)) {
    if (!knownCodes.has(code) && (stats.winners > 0 || stats.spins > 0)) {
      unrankedBranches.push({
        chainName: "Other / Legacy Stores",
        branchLabel: `Store (${code})`,
        city: "—",
        state: "—",
        storeCode: code,
        totalWinners: stats.winners,
        totalSpins: stats.spins,
        sharePct: matrix.totalWinners > 0 ? (stats.winners / matrix.totalWinners) * 100 : 0,
        topPrizeLabel: findTopPrize(stats.prizeCounts),
        prizeCounts: stats.prizeCounts,
      });
    }
  }

  if (matrix.unassigned.winners > 0 || matrix.unassigned.spins > 0) {
    unrankedBranches.push({
      chainName: "Direct / General Campaign",
      branchLabel: "Direct Link (No Store Tag)",
      city: "—",
      state: "—",
      storeCode: "direct",
      totalWinners: matrix.unassigned.winners,
      totalSpins: matrix.unassigned.spins,
      sharePct:
        matrix.totalWinners > 0
          ? (matrix.unassigned.winners / matrix.totalWinners) * 100
          : 0,
      topPrizeLabel: findTopPrize(matrix.unassigned.prizeCounts),
      prizeCounts: matrix.unassigned.prizeCounts,
    });
  }

  unrankedBranches.sort(
    (a, b) => b.totalWinners - a.totalWinners || a.branchLabel.localeCompare(b.branchLabel)
  );
  const branches: AnalyticsBranchRow[] = unrankedBranches.map((b, i) => ({
    ...b,
    rank: i + 1,
  }));

  // Roll up chains from branches
  const chainAggMap = new Map<
    string,
    {
      branchCount: number;
      totalWinners: number;
      totalSpins: number;
      prizeCounts: Record<string, number>;
    }
  >();

  for (const b of branches) {
    const agg = chainAggMap.get(b.chainName) || {
      branchCount: 0,
      totalWinners: 0,
      totalSpins: 0,
      prizeCounts: {},
    };
    agg.branchCount += 1;
    agg.totalWinners += b.totalWinners;
    agg.totalSpins += b.totalSpins;
    for (const [pid, cnt] of Object.entries(b.prizeCounts)) {
      agg.prizeCounts[pid] = (agg.prizeCounts[pid] || 0) + cnt;
    }
    chainAggMap.set(b.chainName, agg);
  }

  const unrankedChains = Array.from(chainAggMap.entries()).map(([chainName, agg]) => ({
    chainName,
    branchCount: agg.branchCount,
    totalWinners: agg.totalWinners,
    totalSpins: agg.totalSpins,
    sharePct:
      matrix.totalWinners > 0 ? (agg.totalWinners / matrix.totalWinners) * 100 : 0,
    topPrizeLabel: findTopPrize(agg.prizeCounts),
    prizeCounts: agg.prizeCounts,
  }));

  unrankedChains.sort(
    (a, b) => b.totalWinners - a.totalWinners || a.chainName.localeCompare(b.chainName)
  );
  const chains: AnalyticsChainRow[] = unrankedChains.map((c, i) => ({
    ...c,
    rank: i + 1,
  }));

  // Determine active scope totals & prize counts
  let scopeType: "all" | "chain" | "branch" = "all";
  let scopeTitle = `All Stores Aggregate (${branches.length} Branches)`;
  let scopeWinners = matrix.totalWinners;
  let scopeSpins = matrix.totalSpins;
  let scopePrizeCounts: Record<string, number> = matrix.prizeCounts;
  let activeChainsCount = chains.filter((c) => c.totalWinners > 0).length || chains.length;
  let activeBranchesCount =
    branches.filter((b) => b.totalWinners > 0).length || branches.length;
  let selectedChainBranches: AnalyticsBranchRow[] = [];

  if (rawStoreCode && rawStoreCode !== "all") {
    const matchedBranch = branches.find(
      (b) => b.storeCode.toLowerCase() === rawStoreCode
    );
    if (matchedBranch) {
      scopeType = "branch";
      scopeTitle = `Branch Focus: ${matchedBranch.branchLabel}`;
      scopeWinners = matchedBranch.totalWinners;
      scopeSpins = matchedBranch.totalSpins;
      scopePrizeCounts = matchedBranch.prizeCounts;
      activeChainsCount = 1;
      activeBranchesCount = 1;
      selectedChainBranches = branches
        .filter((b) => b.chainName === matchedBranch.chainName)
        .map((b, idx) => ({ ...b, rank: idx + 1 }));
    }
  } else if (rawChain && rawChain !== "all") {
    const matchedChain = chains.find(
      (c) => c.chainName.toLowerCase() === rawChain.toLowerCase()
    );
    if (matchedChain) {
      scopeType = "chain";
      scopeTitle = `Store Chain Focus: ${matchedChain.chainName} (${matchedChain.branchCount} Branches)`;
      scopeWinners = matchedChain.totalWinners;
      scopeSpins = matchedChain.totalSpins;
      scopePrizeCounts = matchedChain.prizeCounts;
      activeChainsCount = 1;
      selectedChainBranches = branches
        .filter((b) => b.chainName === matchedChain.chainName)
        .map((b, idx) => ({ ...b, rank: idx + 1 }));
      activeBranchesCount = selectedChainBranches.length;
    }
  }

  const scopePrizes: AnalyticsPrizeRow[] = prizeColumns
    .map((col) => {
      const count = scopePrizeCounts[col.id] || 0;
      return {
        id: col.id,
        label: col.label,
        colorHex: col.colorHex,
        count,
        percentage: scopeWinners > 0 ? (count / scopeWinners) * 100 : 0,
      };
    })
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));

  const topScopePrize = scopePrizes[0];

  return {
    campaignId: campaign.id,
    campaignName: campaign.name || "Spin-the-Wheel Campaign",
    generatedAtIso: new Date().toISOString(),
    scopeType,
    scopeTitle,
    selectedChain: rawChain || undefined,
    selectedStoreCode: rawStoreCode || undefined,
    totals: {
      totalWinners: scopeWinners,
      totalSpins: scopeSpins,
      winRatePct: scopeSpins > 0 ? (scopeWinners / scopeSpins) * 100 : 0,
      activeChainsCount,
      activeBranchesCount,
      topPrizeLabel:
        topScopePrize && topScopePrize.count > 0 ? topScopePrize.label : "—",
      topPrizeCount: topScopePrize ? topScopePrize.count : 0,
    },
    scopePrizes,
    prizeColumns,
    chains,
    branches,
    selectedChainBranches,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Pure-Node Minimal ZIP Writer (for .xlsx OpenXML packaging, zero dependencies)
// ─────────────────────────────────────────────────────────────────────────────
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function createZipBuffer(entries: Array<{ name: string; content: string | Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const rawBuf = Buffer.isBuffer(entry.content)
      ? entry.content
      : Buffer.from(entry.content, "utf8");
    const compressed = zlib.deflateRawSync(rawBuf, { level: 6 });
    const crc = crc32(rawBuf);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // Local file header signature
    localHeader.writeUInt16LE(20, 4); // Version needed (2.0)
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(8, 8); // Deflate compression
    localHeader.writeUInt16LE(0, 10); // Mod time
    localHeader.writeUInt16LE(0x5821, 12); // Mod date
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // Central directory signature
    centralHeader.writeUInt16LE(20, 4); // Version made by
    centralHeader.writeUInt16LE(20, 6); // Version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 flag
    centralHeader.writeUInt16LE(8, 10); // Deflate
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0x5821, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(rawBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

// ─────────────────────────────────────────────────────────────────────────────
// OpenXML SpreadsheetML + Native DrawingML Charts (.xlsx) Builder
// ─────────────────────────────────────────────────────────────────────────────
function xmlEsc(val: string | number): string {
  return String(val)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Converts 1-based column index (1 -> A, 27 -> AA) */
export function colLetter(col1Based: number): string {
  let n = col1Based;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

type CellSpec =
  | { type: "str"; val: string; style?: number }
  | { type: "num"; val: number; style?: number }
  | { type: "formula"; formula: string; cached?: number; style?: number }
  | { type: "empty"; style?: number };

// Style IDs in xl/styles.xml:
// 0 = Default
// 1 = Banner Title (White 15pt Bold on Deep Navy #0F172A)
// 2 = Banner Subtitle (Amber #FDE68A 10pt on Deep Navy #0F172A)
// 3 = KPI Label (Muted Slate 9pt Bold on Soft Slate #F8FAFC, bordered)
// 4 = KPI Value Integer (Navy 14pt Bold #,##0 on Soft Slate #F8FAFC, bordered)
// 5 = KPI Value Percent (Navy 14pt Bold 0.0% on Soft Slate #F8FAFC, bordered)
// 6 = KPI Value Text (Amber-Dark 12pt Bold on Soft Slate #F8FAFC, bordered)
// 7 = Section Heading (Navy 11pt Bold, bottom accent border)
// 8 = Table Header Left (White 10pt Bold on Navy #0F172A)
// 9 = Table Header Right (White 10pt Bold on Navy #0F172A, right-aligned)
// 10 = Data Text Left (bordered)
// 11 = Data Text Left Bold (bordered)
// 12 = Data Integer #,##0 (bordered, right-aligned)
// 13 = Data Integer Bold #,##0 (bordered, right-aligned)
// 14 = Data Percent 0.0% (bordered, right-aligned)
// 15 = Data Bar Monospace Amber (bordered, left-aligned)
// 16 = Total Row Label (Navy Bold on Soft Amber #FEF3C7, top/bottom border)
// 17 = Total Row Integer #,##0 (Navy Bold on Soft Amber #FEF3C7)
// 18 = Total Row Percent 0.0% (Navy Bold on Soft Amber #FEF3C7)

function buildStylesXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="2">
    <numFmt numFmtId="164" formatCode="#,##0"/>
    <numFmt numFmtId="165" formatCode="0.0%"/>
  </numFmts>
  <fonts count="10">
    <font><sz val="10"/><color rgb="FF1E293B"/><name val="Calibri"/></font>
    <font><b/><sz val="15"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
    <font><sz val="10"/><color rgb="FFFDE68A"/><name val="Calibri"/></font>
    <font><b/><sz val="9"/><color rgb="FF64748B"/><name val="Calibri"/></font>
    <font><b/><sz val="13"/><color rgb="FF0F172A"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><color rgb="FFB45309"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><color rgb="FF0F172A"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FF0F172A"/><name val="Calibri"/></font>
    <font><sz val="9"/><color rgb="FFD97706"/><name val="Consolas"/></font>
  </fonts>
  <fills count="6">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF0F172A"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFF8FAFC"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFFEF3C7"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFFFFFFF"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="4">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFE2E8F0"/></left>
      <right style="thin"><color rgb="FFE2E8F0"/></right>
      <top style="thin"><color rgb="FFE2E8F0"/></top>
      <bottom style="thin"><color rgb="FFE2E8F0"/></bottom>
      <diagonal/>
    </border>
    <border>
      <left/><right/><top/>
      <bottom style="medium"><color rgb="FFF59E0B"/></bottom>
      <diagonal/>
    </border>
    <border>
      <left style="thin"><color rgb="FFF59E0B"/></left>
      <right style="thin"><color rgb="FFF59E0B"/></right>
      <top style="medium"><color rgb="FFD97706"/></top>
      <bottom style="double"><color rgb="FF0F172A"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
  </cellStyleXfs>
  <cellXfs count="19">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="0" fontId="2" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="0" fontId="3" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="164" fontId="4" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
    <xf numFmtId="165" fontId="4" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
    <xf numFmtId="0" fontId="5" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
    <xf numFmtId="0" fontId="6" fillId="0" borderId="2" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="0" fontId="7" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
    <xf numFmtId="0" fontId="7" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="5" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
    <xf numFmtId="0" fontId="8" fillId="5" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
    <xf numFmtId="164" fontId="0" fillId="5" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="164" fontId="8" fillId="5" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="165" fontId="0" fillId="5" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="0" fontId="9" fillId="5" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
    <xf numFmtId="0" fontId="8" fillId="4" borderId="3" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
    <xf numFmtId="164" fontId="8" fillId="4" borderId="3" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="165" fontId="8" fillId="4" borderId="3" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
  </cellXfs>
  <cellStyles count="1">
    <cellStyle name="Normal" xfId="0" builtinId="0"/>
  </cellStyles>
</styleSheet>`;
}

class SharedStrings {
  private map = new Map<string, number>();
  private list: string[] = [];

  idx(s: string): number {
    const existing = this.map.get(s);
    if (existing !== undefined) return existing;
    const id = this.list.length;
    this.list.push(s);
    this.map.set(s, id);
    return id;
  }

  toXml(): string {
    const items = this.list
      .map((s) => `<si><t xml:space="preserve">${xmlEsc(s)}</t></si>`)
      .join("");
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${this.list.length}" uniqueCount="${this.list.length}">${items}</sst>`;
  }
}

interface SheetBuildInput {
  rows: Array<{ r: number; ht?: number; cells: Array<{ c: number; spec: CellSpec }> }>;
  colWidths: number[];
  merges?: string[];
  autoFilterRef?: string;
  freezeRow?: number;
  drawingRelId?: string;
}

function buildWorksheetXml(input: SheetBuildInput, sst: SharedStrings): string {
  const paneXml = input.freezeRow
    ? `<sheetViews><sheetView workbookViewId="0"><pane ySplit="${input.freezeRow}" topLeftCell="A${input.freezeRow + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`
    : `<sheetViews><sheetView workbookViewId="0" showGridLines="1"/></sheetViews>`;

  const colsXml =
    input.colWidths.length > 0
      ? `<cols>${input.colWidths
          .map(
            (w, idx) =>
              `<col min="${idx + 1}" max="${idx + 1}" width="${w}" customWidth="1"/>`
          )
          .join("")}</cols>`
      : "";

  const sortedRows = [...input.rows].sort((a, b) => a.r - b.r);
  const rowsXml = sortedRows
    .map((row) => {
      const htAttr = row.ht ? ` ht="${row.ht}" customHeight="1"` : "";
      const sortedCells = [...row.cells].sort((a, b) => a.c - b.c);
      const cellsXml = sortedCells
        .map(({ c, spec }) => {
          const ref = `${colLetter(c)}${row.r}`;
          const sAttr = spec.style !== undefined ? ` s="${spec.style}"` : "";
          if (spec.type === "str") {
            const id = sst.idx(spec.val);
            return `<c r="${ref}"${sAttr} t="s"><v>${id}</v></c>`;
          }
          if (spec.type === "num") {
            const safe = Number.isFinite(spec.val) ? spec.val : 0;
            return `<c r="${ref}"${sAttr}><v>${safe}</v></c>`;
          }
          if (spec.type === "formula") {
            const cachedVal =
              spec.cached !== undefined && Number.isFinite(spec.cached)
                ? `<v>${spec.cached}</v>`
                : "";
            return `<c r="${ref}"${sAttr}><f>${xmlEsc(spec.formula)}</f>${cachedVal}</c>`;
          }
          return `<c r="${ref}"${sAttr}/>`;
        })
        .join("");
      return `<row r="${row.r}"${htAttr}>${cellsXml}</row>`;
    })
    .join("");

  const autoFilterXml = input.autoFilterRef
    ? `<autoFilter ref="${input.autoFilterRef}"/>`
    : "";
  const mergesXml =
    input.merges && input.merges.length > 0
      ? `<mergeCells count="${input.merges.length}">${input.merges
          .map((m) => `<mergeCell ref="${m}"/>`)
          .join("")}</mergeCells>`
      : "";
  const drawingXml = input.drawingRelId
    ? `<drawing r:id="${input.drawingRelId}"/>`
    : "";

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  ${paneXml}
  <sheetFormatPr defaultRowHeight="20"/>
  ${colsXml}
  <sheetData>${rowsXml}</sheetData>
  ${autoFilterXml}
  ${mergesXml}
  <pageMargins left="0.5" right="0.5" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>
  ${drawingXml}
</worksheet>`;
}

function buildDoughnutChartXml(opts: {
  title: string;
  catFormula: string;
  valFormula: string;
  items: Array<{ label: string; value: number; colorHex: string }>;
}): string {
  const dPts = opts.items
    .map(
      (item, idx) => `<c:dPt>
          <c:idx val="${idx}"/>
          <c:bubble3D val="0"/>
          <c:spPr><a:solidFill><a:srgbClr val="${item.colorHex}"/></a:solidFill></c:spPr>
        </c:dPt>`
    )
    .join("");

  const strPts = opts.items
    .map((item, idx) => `<c:pt idx="${idx}"><c:v>${xmlEsc(item.label)}</c:v></c:pt>`)
    .join("");

  const numPts = opts.items
    .map((item, idx) => `<c:pt idx="${idx}"><c:v>${item.value}</c:v></c:pt>`)
    .join("");

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <c:roundedCorners val="0"/>
  <c:chart>
    <c:title>
      <c:tx>
        <c:rich>
          <a:bodyPr/>
          <a:lstStyle/>
          <a:p>
            <a:pPr><a:defRPr sz="1200" b="1"><a:solidFill><a:srgbClr val="0F172A"/></a:solidFill></a:defRPr></a:pPr>
            <a:r><a:rPr lang="en-US" sz="1200" b="1"><a:solidFill><a:srgbClr val="0F172A"/></a:solidFill></a:rPr><a:t>${xmlEsc(opts.title)}</a:t></a:r>
          </a:p>
        </c:rich>
      </c:tx>
      <c:overlay val="0"/>
    </c:title>
    <c:autoTitleDeleted val="0"/>
    <c:plotArea>
      <c:layout/>
      <c:doughnutChart>
        <c:varyColors val="1"/>
        <c:ser>
          <c:idx val="0"/>
          <c:order val="0"/>
          <c:tx><c:v>Prizes Won</c:v></c:tx>
          ${dPts}
          <c:cat>
            <c:strRef>
              <c:f>${xmlEsc(opts.catFormula)}</c:f>
              <c:strCache>
                <c:ptCount val="${opts.items.length}"/>
                ${strPts}
              </c:strCache>
            </c:strRef>
          </c:cat>
          <c:val>
            <c:numRef>
              <c:f>${xmlEsc(opts.valFormula)}</c:f>
              <c:numCache>
                <c:formatCode>#,##0</c:formatCode>
                <c:ptCount val="${opts.items.length}"/>
                ${numPts}
              </c:numCache>
            </c:numRef>
          </c:val>
        </c:ser>
        <c:dLbls>
          <c:showLegendKey val="0"/>
          <c:showVal val="0"/>
          <c:showCatName val="0"/>
          <c:showSerName val="0"/>
          <c:showPercent val="1"/>
          <c:showBubbleSize val="0"/>
        </c:dLbls>
        <c:firstSliceAng val="0"/>
        <c:holeSize val="55"/>
      </c:doughnutChart>
    </c:plotArea>
    <c:legend>
      <c:legendPos val="r"/>
      <c:overlay val="0"/>
    </c:legend>
    <c:plotVisOnly val="1"/>
    <c:dispBlanksAs val="gap"/>
  </c:chart>
  <c:spPr>
    <a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill>
    <a:ln w="9525"><a:solidFill><a:srgbClr val="CBD5E1"/></a:solidFill></a:ln>
  </c:spPr>
</c:chartSpace>`;
}

function buildHorizontalBarChartXml(opts: {
  title: string;
  seriesName: string;
  catFormula: string;
  valFormula: string;
  barColorHex: string;
  axIdBase?: number;
  items: Array<{ label: string; value: number; colorHex?: string }>;
}): string {
  const axCat = opts.axIdBase ?? 1001;
  const axVal = axCat + 1;
  const dPts = opts.items
    .map((item, idx) =>
      item.colorHex
        ? `<c:dPt>
          <c:idx val="${idx}"/>
          <c:bubble3D val="0"/>
          <c:spPr><a:solidFill><a:srgbClr val="${item.colorHex}"/></a:solidFill></c:spPr>
        </c:dPt>`
        : ""
    )
    .join("");

  const strPts = opts.items
    .map((item, idx) => `<c:pt idx="${idx}"><c:v>${xmlEsc(item.label)}</c:v></c:pt>`)
    .join("");

  const numPts = opts.items
    .map((item, idx) => `<c:pt idx="${idx}"><c:v>${item.value}</c:v></c:pt>`)
    .join("");

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <c:roundedCorners val="0"/>
  <c:chart>
    <c:title>
      <c:tx>
        <c:rich>
          <a:bodyPr/>
          <a:lstStyle/>
          <a:p>
            <a:pPr><a:defRPr sz="1200" b="1"><a:solidFill><a:srgbClr val="0F172A"/></a:solidFill></a:defRPr></a:pPr>
            <a:r><a:rPr lang="en-US" sz="1200" b="1"><a:solidFill><a:srgbClr val="0F172A"/></a:solidFill></a:rPr><a:t>${xmlEsc(opts.title)}</a:t></a:r>
          </a:p>
        </c:rich>
      </c:tx>
      <c:overlay val="0"/>
    </c:title>
    <c:autoTitleDeleted val="0"/>
    <c:plotArea>
      <c:layout/>
      <c:barChart>
        <c:barDir val="bar"/>
        <c:grouping val="clustered"/>
        <c:varyColors val="0"/>
        <c:ser>
          <c:idx val="0"/>
          <c:order val="0"/>
          <c:tx><c:v>${xmlEsc(opts.seriesName)}</c:v></c:tx>
          <c:spPr><a:solidFill><a:srgbClr val="${opts.barColorHex}"/></a:solidFill></c:spPr>
          <c:invertIfNegative val="0"/>
          ${dPts}
          <c:cat>
            <c:strRef>
              <c:f>${xmlEsc(opts.catFormula)}</c:f>
              <c:strCache>
                <c:ptCount val="${opts.items.length}"/>
                ${strPts}
              </c:strCache>
            </c:strRef>
          </c:cat>
          <c:val>
            <c:numRef>
              <c:f>${xmlEsc(opts.valFormula)}</c:f>
              <c:numCache>
                <c:formatCode>#,##0</c:formatCode>
                <c:ptCount val="${opts.items.length}"/>
                ${numPts}
              </c:numCache>
            </c:numRef>
          </c:val>
        </c:ser>
        <c:dLbls>
          <c:showLegendKey val="0"/>
          <c:showVal val="1"/>
          <c:showCatName val="0"/>
          <c:showSerName val="0"/>
          <c:showPercent val="0"/>
          <c:showBubbleSize val="0"/>
        </c:dLbls>
        <c:gapWidth val="60"/>
        <c:axId val="${axCat}"/>
        <c:axId val="${axVal}"/>
      </c:barChart>
      <c:catAx>
        <c:axId val="${axCat}"/>
        <c:scaling><c:orientation val="maxMin"/></c:scaling>
        <c:delete val="0"/>
        <c:axPos val="l"/>
        <c:numFmt formatCode="General" sourceLinked="1"/>
        <c:majorTickMark val="none"/>
        <c:minorTickMark val="none"/>
        <c:tickLblPos val="nextTo"/>
        <c:crossAx val="${axVal}"/>
        <c:crosses val="autoZero"/>
        <c:auto val="1"/>
        <c:lblAlgn val="ctr"/>
        <c:lblOffset val="100"/>
      </c:catAx>
      <c:valAx>
        <c:axId val="${axVal}"/>
        <c:scaling><c:orientation val="minMax"/></c:scaling>
        <c:delete val="0"/>
        <c:axPos val="b"/>
        <c:majorGridlines><c:spPr><a:ln w="9525"><a:solidFill><a:srgbClr val="E2E8F0"/></a:solidFill></a:ln></c:spPr></c:majorGridlines>
        <c:numFmt formatCode="#,##0" sourceLinked="0"/>
        <c:majorTickMark val="none"/>
        <c:minorTickMark val="none"/>
        <c:tickLblPos val="nextTo"/>
        <c:crossAx val="${axCat}"/>
        <c:crosses val="max"/>
        <c:crossBetween val="between"/>
      </c:valAx>
    </c:plotArea>
    <c:plotVisOnly val="1"/>
    <c:dispBlanksAs val="gap"/>
  </c:chart>
  <c:spPr>
    <a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill>
    <a:ln w="9525"><a:solidFill><a:srgbClr val="CBD5E1"/></a:solidFill></a:ln>
  </c:spPr>
</c:chartSpace>`;
}

function buildDrawingXml(
  anchors: Array<{
    id: number;
    name: string;
    relId: string;
    fromCol: number;
    fromRow: number;
    toCol: number;
    toRow: number;
  }>
): string {
  const items = anchors
    .map(
      (a) => `<xdr:twoCellAnchor>
    <xdr:from><xdr:col>${a.fromCol}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${a.fromRow}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>
    <xdr:to><xdr:col>${a.toCol}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${a.toRow}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>
    <xdr:graphicFrame macro="">
      <xdr:nvGraphicFramePr>
        <xdr:cNvPr id="${a.id}" name="${xmlEsc(a.name)}"/>
        <xdr:cNvGraphicFramePr/>
      </xdr:nvGraphicFramePr>
      <xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm>
      <a:graphic>
        <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">
          <c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="${a.relId}"/>
        </a:graphicData>
      </a:graphic>
    </xdr:graphicFrame>
    <xdr:clientData/>
  </xdr:twoCellAnchor>`
    )
    .join("");

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  ${items}
</xdr:wsDr>`;
}

function makeVisualBar(pct: number): string {
  const clamped = Math.max(0, Math.min(100, pct));
  const filled = Math.round((clamped / 100) * 16);
  return "█".repeat(filled) + "░".repeat(16 - filled);
}

/**
 * Builds a complete multi-sheet OpenXML (.xlsx) workbook containing:
 * - Sheet 1 ("Executive Charts"): KPI cards, Prize Distribution summary, and 3 native editable Excel charts
 * - Sheet 2 ("Store Chains"): Full Store Chains x Prizes matrix with formulas & AutoFilter
 * - Sheet 3 ("All Branches"): Full Branches x Prizes matrix with formulas & AutoFilter
 * - Sheet 4 (when filtered by chain/branch): Dedicated branch matrix for the selected Store Chain
 */
export function buildAnalyticsWorkbookXlsx(report: CampaignAnalyticsReportModel): Buffer {
  const sst = new SharedStrings();
  const formattedDate = new Date(report.generatedAtIso).toLocaleString("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Africa/Lagos",
  });

  // ── SHEET 1: Executive Charts & Summary ──
  const s1Rows: SheetBuildInput["rows"] = [];
  s1Rows.push({
    r: 1,
    ht: 28,
    cells: [
      { c: 1, spec: { type: "str", val: `${report.campaignName} — Prize Analytics Report`, style: 1 } },
      { c: 2, spec: { type: "empty", style: 1 } },
      { c: 3, spec: { type: "empty", style: 1 } },
      { c: 4, spec: { type: "empty", style: 1 } },
      { c: 5, spec: { type: "empty", style: 1 } },
    ],
  });
  s1Rows.push({
    r: 2,
    ht: 20,
    cells: [
      { c: 1, spec: { type: "str", val: `${report.scopeTitle}   |   Generated: ${formattedDate} WAT`, style: 2 } },
      { c: 2, spec: { type: "empty", style: 2 } },
      { c: 3, spec: { type: "empty", style: 2 } },
      { c: 4, spec: { type: "empty", style: 2 } },
      { c: 5, spec: { type: "empty", style: 2 } },
    ],
  });

  // KPI Header + Values (Rows 4–5)
  s1Rows.push({
    r: 4,
    ht: 18,
    cells: [
      { c: 1, spec: { type: "str", val: "TOTAL PRIZES WON", style: 3 } },
      { c: 2, spec: { type: "str", val: "TOTAL SPINS", style: 3 } },
      { c: 3, spec: { type: "str", val: "WIN RATE", style: 3 } },
      { c: 4, spec: { type: "str", val: "ACTIVE STORES / BRANCHES", style: 3 } },
      { c: 5, spec: { type: "str", val: "TOP WINNING PRIZE", style: 3 } },
    ],
  });
  s1Rows.push({
    r: 5,
    ht: 26,
    cells: [
      { c: 1, spec: { type: "num", val: report.totals.totalWinners, style: 4 } },
      { c: 2, spec: { type: "num", val: report.totals.totalSpins, style: 4 } },
      { c: 3, spec: { type: "num", val: report.totals.winRatePct / 100, style: 5 } },
      {
        c: 4,
        spec: {
          type: "str",
          val: `${report.totals.activeChainsCount} Chains / ${report.totals.activeBranchesCount} Branches`,
          style: 6,
        },
      },
      {
        c: 5,
        spec: {
          type: "str",
          val:
            report.totals.topPrizeCount > 0
              ? `${report.totals.topPrizeLabel} (${report.totals.topPrizeCount.toLocaleString()})`
              : "—",
          style: 6,
        },
      },
    ],
  });

  // Prize Distribution Section Heading (Row 7) & Table Header (Row 8)
  s1Rows.push({
    r: 7,
    ht: 22,
    cells: [
      { c: 1, spec: { type: "str", val: "Prize Distribution Breakdown", style: 7 } },
      { c: 2, spec: { type: "empty", style: 7 } },
      { c: 3, spec: { type: "empty", style: 7 } },
      { c: 4, spec: { type: "empty", style: 7 } },
      { c: 5, spec: { type: "empty", style: 7 } },
    ],
  });
  s1Rows.push({
    r: 8,
    ht: 22,
    cells: [
      { c: 1, spec: { type: "str", val: "Rank", style: 8 } },
      { c: 2, spec: { type: "str", val: "Prize Item", style: 8 } },
      { c: 3, spec: { type: "str", val: "Prizes Won", style: 9 } },
      { c: 4, spec: { type: "str", val: "Share (%)", style: 9 } },
      { c: 5, spec: { type: "str", val: "Visual Share", style: 8 } },
    ],
  });

  const prizeRowsList =
    report.scopePrizes.length > 0
      ? report.scopePrizes
      : [{ id: "none", label: "No Prizes Recorded", colorHex: "94A3B8", count: 0, percentage: 0 }];

  const prizeStartRow = 9;
  prizeRowsList.forEach((p, idx) => {
    const r = prizeStartRow + idx;
    s1Rows.push({
      r,
      ht: 21,
      cells: [
        { c: 1, spec: { type: "num", val: idx + 1, style: 12 } },
        { c: 2, spec: { type: "str", val: p.label, style: 11 } },
        { c: 3, spec: { type: "num", val: p.count, style: 13 } },
        { c: 4, spec: { type: "num", val: p.percentage / 100, style: 14 } },
        { c: 5, spec: { type: "str", val: makeVisualBar(p.percentage), style: 15 } },
      ],
    });
  });

  const prizeEndRow = prizeStartRow + prizeRowsList.length - 1;
  const prizeTotalRow = prizeEndRow + 1;
  const sumCached = prizeRowsList.reduce((acc, p) => acc + p.count, 0);
  s1Rows.push({
    r: prizeTotalRow,
    ht: 23,
    cells: [
      { c: 1, spec: { type: "str", val: "—", style: 16 } },
      { c: 2, spec: { type: "str", val: "TOTAL PRIZES WON", style: 16 } },
      {
        c: 3,
        spec: {
          type: "formula",
          formula: `SUM(C${prizeStartRow}:C${prizeEndRow})`,
          cached: sumCached,
          style: 17,
        },
      },
      { c: 4, spec: { type: "num", val: sumCached > 0 ? 1 : 0, style: 18 } },
      { c: 5, spec: { type: "str", val: makeVisualBar(sumCached > 0 ? 100 : 0), style: 16 } },
    ],
  });

  // Also add Top Store Ranking mini-table on Sheet 1 (Rows prizeTotalRow + 3 ..)
  // so all 3 charts on Sheet 1 reference local or clean ranges seamlessly!
  const rankingList =
    report.scopeType !== "all" && report.selectedChainBranches.length > 0
      ? report.selectedChainBranches.slice(0, 15).map((b) => ({
          name: b.city !== "—" ? b.city : b.branchLabel,
          winners: b.totalWinners,
          spins: b.totalSpins,
          share: report.totals.totalWinners > 0 ? b.totalWinners / report.totals.totalWinners : 0,
        }))
      : report.chains.slice(0, 15).map((c) => ({
          name: c.chainName,
          winners: c.totalWinners,
          spins: c.totalSpins,
          share: c.sharePct / 100,
        }));

  const rankTitle =
    report.scopeType !== "all" && report.selectedChainBranches.length > 0
      ? `Top Branches Ranking (${report.selectedChain || "Selected Store"})`
      : "Top Store Chains Ranking (Campaign-Wide)";

  const rankHeadingRow = prizeTotalRow + 3;
  const rankHeaderRow = rankHeadingRow + 1;
  s1Rows.push({
    r: rankHeadingRow,
    ht: 22,
    cells: [
      { c: 1, spec: { type: "str", val: rankTitle, style: 7 } },
      { c: 2, spec: { type: "empty", style: 7 } },
      { c: 3, spec: { type: "empty", style: 7 } },
      { c: 4, spec: { type: "empty", style: 7 } },
      { c: 5, spec: { type: "empty", style: 7 } },
    ],
  });
  s1Rows.push({
    r: rankHeaderRow,
    ht: 22,
    cells: [
      { c: 1, spec: { type: "str", val: "Rank", style: 8 } },
      { c: 2, spec: { type: "str", val: report.scopeType !== "all" ? "Branch" : "Store Chain", style: 8 } },
      { c: 3, spec: { type: "str", val: "Prizes Won", style: 9 } },
      { c: 4, spec: { type: "str", val: "Share (%)", style: 9 } },
      { c: 5, spec: { type: "str", val: "Total Spins", style: 9 } },
    ],
  });

  const safeRanking =
    rankingList.length > 0
      ? rankingList
      : [{ name: "No Store Data", winners: 0, spins: 0, share: 0 }];

  const rankStartRow = rankHeaderRow + 1;
  safeRanking.forEach((item, idx) => {
    s1Rows.push({
      r: rankStartRow + idx,
      ht: 20,
      cells: [
        { c: 1, spec: { type: "num", val: idx + 1, style: 12 } },
        { c: 2, spec: { type: "str", val: item.name, style: 11 } },
        { c: 3, spec: { type: "num", val: item.winners, style: 13 } },
        { c: 4, spec: { type: "num", val: item.share, style: 14 } },
        { c: 5, spec: { type: "num", val: item.spins, style: 12 } },
      ],
    });
  });
  const rankEndRow = rankStartRow + safeRanking.length - 1;
  const s1Merges: string[] = ["A1:E1", "A2:E2", "A7:E7", `A${rankHeadingRow}:E${rankHeadingRow}`];

  // Dynamic chart collection anchored on Sheet 1 ("Executive Charts")
  const chartEntries: Array<{
    fileName: string;
    relId: string;
    xml: string;
    anchor: {
      id: number;
      name: string;
      relId: string;
      fromCol: number;
      fromRow: number;
      toCol: number;
      toRow: number;
    };
  }> = [];

  const pushChart = (
    name: string,
    xml: string,
    fromRow: number,
    toRow: number
  ) => {
    const num = chartEntries.length + 1;
    const relId = `rId${num}`;
    chartEntries.push({
      fileName: `chart${num}.xml`,
      relId,
      xml,
      anchor: {
        id: num + 1,
        name,
        relId,
        fromCol: 6,
        fromRow,
        toCol: 16,
        toRow,
      },
    });
  };

  pushChart(
    "Prize Share Doughnut Chart",
    buildDoughnutChartXml({
      title: `Prize Distribution Share — ${report.scopeType === "all" ? "All Stores" : report.scopeTitle}`,
      catFormula: `'Executive Charts'!$B$${prizeStartRow}:$B$${prizeEndRow}`,
      valFormula: `'Executive Charts'!$C$${prizeStartRow}:$C$${prizeEndRow}`,
      items: prizeRowsList.map((p) => ({
        label: p.label,
        value: p.count,
        colorHex: p.colorHex,
      })),
    }),
    0,
    17
  );

  const bar1FromRow = 18;
  const bar1ToRow = 35;
  pushChart(
    "Prize Breakdown Bar Chart",
    buildHorizontalBarChartXml({
      title: "Prizes Won Breakdown by Item",
      seriesName: "Prizes Won",
      catFormula: `'Executive Charts'!$B$${prizeStartRow}:$B$${prizeEndRow}`,
      valFormula: `'Executive Charts'!$C$${prizeStartRow}:$C$${prizeEndRow}`,
      barColorHex: "F59E0B",
      axIdBase: 1001,
      items: prizeRowsList.map((p) => ({
        label: p.label,
        value: p.count,
        colorHex: p.colorHex,
      })),
    }),
    bar1FromRow,
    bar1ToRow
  );

  const bar2FromRow = 36;
  const bar2ToRow = 55;
  pushChart(
    "Top Stores Bar Chart",
    buildHorizontalBarChartXml({
      title: rankTitle,
      seriesName: "Prizes Won",
      catFormula: `'Executive Charts'!$B$${rankStartRow}:$B$${rankEndRow}`,
      valFormula: `'Executive Charts'!$C$${rankStartRow}:$C$${rankEndRow}`,
      barColorHex: "4F46E5",
      axIdBase: 1011,
      items: safeRanking.map((r) => ({
        label: r.name,
        value: r.winners,
      })),
    }),
    bar2FromRow,
    bar2ToRow
  );

  // When exporting "All Stores", append EVERY store chain's full prize breakdown,
  // branch breakdown, AND its own native Excel bar chart right onto Sheet 1!
  if (report.scopeType === "all" && report.chains.length > 0) {
    let cursorRow = Math.max(rankEndRow, bar2ToRow + 1) + 3;

    // Master divider heading
    s1Rows.push({
      r: cursorRow,
      ht: 26,
      cells: [
        {
          c: 1,
          spec: {
            type: "str",
            val: `INDIVIDUAL STORE BREAKDOWNS (${report.chains.length} STORE CHAINS)`,
            style: 1,
          },
        },
        { c: 2, spec: { type: "empty", style: 1 } },
        { c: 3, spec: { type: "empty", style: 1 } },
        { c: 4, spec: { type: "empty", style: 1 } },
        { c: 5, spec: { type: "empty", style: 1 } },
      ],
    });
    s1Merges.push(`A${cursorRow}:E${cursorRow}`);
    cursorRow += 2;

    report.chains.forEach((chain, chainIdx) => {
      const blockStartRow = cursorRow;

      // Store Chain Header Banner
      s1Rows.push({
        r: cursorRow,
        ht: 23,
        cells: [
          {
            c: 1,
            spec: {
              type: "str",
              val: `#${chain.rank}  ${chain.chainName}   —   ${chain.totalWinners.toLocaleString()} Prizes Won (${chain.sharePct.toFixed(1)}%)  |  ${chain.branchCount} Branch${chain.branchCount === 1 ? "" : "es"}`,
              style: 7,
            },
          },
          { c: 2, spec: { type: "empty", style: 7 } },
          { c: 3, spec: { type: "empty", style: 7 } },
          { c: 4, spec: { type: "empty", style: 7 } },
          { c: 5, spec: { type: "empty", style: 7 } },
        ],
      });
      s1Merges.push(`A${cursorRow}:E${cursorRow}`);
      cursorRow += 1;

      // Store Prize Table Header
      s1Rows.push({
        r: cursorRow,
        ht: 21,
        cells: [
          { c: 1, spec: { type: "str", val: "Rank", style: 8 } },
          { c: 2, spec: { type: "str", val: "Prize Item", style: 8 } },
          { c: 3, spec: { type: "str", val: "Prizes Won", style: 9 } },
          { c: 4, spec: { type: "str", val: "Share (%)", style: 9 } },
          { c: 5, spec: { type: "str", val: "Visual Share", style: 8 } },
        ],
      });
      cursorRow += 1;

      const storePrizeItems = report.prizeColumns
        .map((col) => {
          const count = chain.prizeCounts[col.id] || 0;
          return {
            label: col.label,
            colorHex: col.colorHex,
            count,
            pct: chain.totalWinners > 0 ? (count / chain.totalWinners) * 100 : 0,
          };
        })
        .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));

      const safeStorePrizes =
        storePrizeItems.length > 0
          ? storePrizeItems
          : [{ label: "No Prizes", colorHex: "94A3B8", count: 0, pct: 0 }];

      const spStartRow = cursorRow;
      safeStorePrizes.forEach((sp, pIdx) => {
        s1Rows.push({
          r: cursorRow,
          ht: 20,
          cells: [
            { c: 1, spec: { type: "num", val: pIdx + 1, style: 12 } },
            { c: 2, spec: { type: "str", val: sp.label, style: 11 } },
            { c: 3, spec: { type: "num", val: sp.count, style: 13 } },
            { c: 4, spec: { type: "num", val: sp.pct / 100, style: 14 } },
            { c: 5, spec: { type: "str", val: makeVisualBar(sp.pct), style: 15 } },
          ],
        });
        cursorRow += 1;
      });
      const spEndRow = cursorRow - 1;

      // Store Prize Total Row
      s1Rows.push({
        r: cursorRow,
        ht: 22,
        cells: [
          { c: 1, spec: { type: "str", val: "—", style: 16 } },
          { c: 2, spec: { type: "str", val: `TOTAL — ${chain.chainName}`, style: 16 } },
          {
            c: 3,
            spec: {
              type: "formula",
              formula: `SUM(C${spStartRow}:C${spEndRow})`,
              cached: chain.totalWinners,
              style: 17,
            },
          },
          { c: 4, spec: { type: "num", val: chain.totalWinners > 0 ? 1 : 0, style: 18 } },
          {
            c: 5,
            spec: {
              type: "str",
              val: `${chain.totalSpins.toLocaleString()} Total Spins`,
              style: 16,
            },
          },
        ],
      });
      const spTotalRow = cursorRow;
      cursorRow += 1;

      // Anchor a dedicated native Excel Bar Chart for this Store Chain right beside its table!
      let chartBottomRow = spTotalRow;
      if (chain.totalWinners > 0) {
        const fromR = blockStartRow - 1;
        const toR = Math.max(spTotalRow, blockStartRow + 13);
        chartBottomRow = toR + 1;
        pushChart(
          `${chain.chainName} Prize Chart`,
          buildHorizontalBarChartXml({
            title: `${chain.chainName} — Prize Distribution (${chain.totalWinners.toLocaleString()} Won)`,
            seriesName: "Prizes Won",
            catFormula: `'Executive Charts'!$B$${spStartRow}:$B$${spEndRow}`,
            valFormula: `'Executive Charts'!$C$${spStartRow}:$C$${spEndRow}`,
            barColorHex: "F59E0B",
            axIdBase: 1100 + chainIdx * 10,
            items: safeStorePrizes.map((sp) => ({
              label: sp.label,
              value: sp.count,
              colorHex: sp.colorHex,
            })),
          }),
          fromR,
          toR
        );
      }

      // If this chain has multiple branches, list its branch breakdown cleanly underneath
      const chainBranches = report.branches.filter((b) => b.chainName === chain.chainName);
      if (chainBranches.length > 1) {
        cursorRow += 1;
        s1Rows.push({
          r: cursorRow,
          ht: 20,
          cells: [
            { c: 1, spec: { type: "str", val: "Branch #", style: 8 } },
            { c: 2, spec: { type: "str", val: `${chain.chainName} Branch / City`, style: 8 } },
            { c: 3, spec: { type: "str", val: "Prizes Won", style: 9 } },
            { c: 4, spec: { type: "str", val: "Chain Share", style: 9 } },
            { c: 5, spec: { type: "str", val: "Top Prize Won", style: 8 } },
          ],
        });
        cursorRow += 1;

        chainBranches.forEach((b, bIdx) => {
          const bShare =
            chain.totalWinners > 0 ? b.totalWinners / chain.totalWinners : 0;
          s1Rows.push({
            r: cursorRow,
            ht: 19,
            cells: [
              { c: 1, spec: { type: "num", val: bIdx + 1, style: 12 } },
              {
                c: 2,
                spec: {
                  type: "str",
                  val: b.city !== "—" ? `${b.city} (${b.state})` : b.branchLabel,
                  style: 10,
                },
              },
              { c: 3, spec: { type: "num", val: b.totalWinners, style: 13 } },
              { c: 4, spec: { type: "num", val: bShare, style: 14 } },
              { c: 5, spec: { type: "str", val: b.topPrizeLabel, style: 10 } },
            ],
          });
          cursorRow += 1;
        });
      }

      cursorRow = Math.max(cursorRow, chartBottomRow) + 2;
    });
  }

  const sheet1Xml = buildWorksheetXml(
    {
      rows: s1Rows,
      colWidths: [16, 30, 16, 26, 26, 4, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12],
      merges: s1Merges,
      drawingRelId: "rId1",
    },
    sst
  );

  const drawing1Xml = buildDrawingXml(chartEntries.map((c) => c.anchor));

  // ── SHEET 2: Store Chains Matrix ──
  const s2TotalCols = 6 + report.prizeColumns.length + 1;
  const s2LastCol = colLetter(s2TotalCols);
  const s2Rows: SheetBuildInput["rows"] = [];

  s2Rows.push({
    r: 1,
    ht: 26,
    cells: [
      { c: 1, spec: { type: "str", val: `${report.campaignName} — Store Chains × Prize Matrix`, style: 1 } },
      ...Array.from({ length: s2TotalCols - 1 }, (_, i) => ({
        c: i + 2,
        spec: { type: "empty" as const, style: 1 },
      })),
    ],
  });
  s2Rows.push({
    r: 2,
    ht: 19,
    cells: [
      {
        c: 1,
        spec: {
          type: "str",
          val: `Complete chain-level prize distribution across ${report.chains.length} store brand(s)   |   Generated: ${formattedDate} WAT`,
          style: 2,
        },
      },
      ...Array.from({ length: s2TotalCols - 1 }, (_, i) => ({
        c: i + 2,
        spec: { type: "empty" as const, style: 2 },
      })),
    ],
  });

  const s2HeaderCells: Array<{ c: number; spec: CellSpec }> = [
    { c: 1, spec: { type: "str", val: "Rank", style: 8 } },
    { c: 2, spec: { type: "str", val: "Store Chain", style: 8 } },
    { c: 3, spec: { type: "str", val: "Branches", style: 9 } },
    { c: 4, spec: { type: "str", val: "Total Prizes Won", style: 9 } },
    { c: 5, spec: { type: "str", val: "Total Spins", style: 9 } },
    { c: 6, spec: { type: "str", val: "Share (%)", style: 9 } },
  ];
  report.prizeColumns.forEach((col, idx) => {
    s2HeaderCells.push({ c: 7 + idx, spec: { type: "str", val: col.label, style: 9 } });
  });
  s2HeaderCells.push({ c: s2TotalCols, spec: { type: "str", val: "Top Prize Won", style: 8 } });
  s2Rows.push({ r: 4, ht: 23, cells: s2HeaderCells });

  const s2Start = 5;
  report.chains.forEach((chain, idx) => {
    const r = s2Start + idx;
    const cells: Array<{ c: number; spec: CellSpec }> = [
      { c: 1, spec: { type: "num", val: chain.rank, style: 12 } },
      { c: 2, spec: { type: "str", val: chain.chainName, style: 11 } },
      { c: 3, spec: { type: "num", val: chain.branchCount, style: 12 } },
      { c: 4, spec: { type: "num", val: chain.totalWinners, style: 13 } },
      { c: 5, spec: { type: "num", val: chain.totalSpins, style: 12 } },
      { c: 6, spec: { type: "num", val: chain.sharePct / 100, style: 14 } },
    ];
    report.prizeColumns.forEach((col, pIdx) => {
      cells.push({
        c: 7 + pIdx,
        spec: { type: "num", val: chain.prizeCounts[col.id] || 0, style: 12 },
      });
    });
    cells.push({ c: s2TotalCols, spec: { type: "str", val: chain.topPrizeLabel, style: 10 } });
    s2Rows.push({ r, ht: 20, cells });
  });

  const s2End = Math.max(s2Start, s2Start + report.chains.length - 1);
  if (report.chains.length === 0) {
    s2Rows.push({
      r: s2Start,
      ht: 20,
      cells: [{ c: 1, spec: { type: "str", val: "No store chains recorded", style: 10 } }],
    });
  } else {
    const s2TotalRow = s2End + 1;
    const totalBranchesSum = report.chains.reduce((a, c) => a + c.branchCount, 0);
    const totalWinnersSum = report.chains.reduce((a, c) => a + c.totalWinners, 0);
    const totalSpinsSum = report.chains.reduce((a, c) => a + c.totalSpins, 0);

    const totalCells: Array<{ c: number; spec: CellSpec }> = [
      { c: 1, spec: { type: "str", val: "—", style: 16 } },
      { c: 2, spec: { type: "str", val: "GRAND TOTAL", style: 16 } },
      {
        c: 3,
        spec: { type: "formula", formula: `SUM(C${s2Start}:C${s2End})`, cached: totalBranchesSum, style: 17 },
      },
      {
        c: 4,
        spec: { type: "formula", formula: `SUM(D${s2Start}:D${s2End})`, cached: totalWinnersSum, style: 17 },
      },
      {
        c: 5,
        spec: { type: "formula", formula: `SUM(E${s2Start}:E${s2End})`, cached: totalSpinsSum, style: 17 },
      },
      { c: 6, spec: { type: "num", val: totalWinnersSum > 0 ? 1 : 0, style: 18 } },
    ];
    report.prizeColumns.forEach((col, pIdx) => {
      const colL = colLetter(7 + pIdx);
      const colSum = report.chains.reduce((a, c) => a + (c.prizeCounts[col.id] || 0), 0);
      totalCells.push({
        c: 7 + pIdx,
        spec: {
          type: "formula",
          formula: `SUM(${colL}${s2Start}:${colL}${s2End})`,
          cached: colSum,
          style: 17,
        },
      });
    });
    totalCells.push({ c: s2TotalCols, spec: { type: "str", val: "100% Reconciled", style: 16 } });
    s2Rows.push({ r: s2TotalRow, ht: 23, cells: totalCells });
  }

  const sheet2Xml = buildWorksheetXml(
    {
      rows: s2Rows,
      colWidths: [
        8,
        26,
        11,
        17,
        14,
        12,
        ...report.prizeColumns.map((c) => Math.max(13, Math.min(20, c.label.length + 4))),
        24,
      ],
      merges: [`A1:${s2LastCol}1`, `A2:${s2LastCol}2`],
      autoFilterRef: report.chains.length > 0 ? `A4:${s2LastCol}${s2End}` : undefined,
      freezeRow: 4,
    },
    sst
  );

  // ── Helper to build Branch Matrix Worksheet (used for Sheet 3 & optional Sheet 4) ──
  const buildBranchesWorksheet = (title: string, subtitle: string, branchRows: AnalyticsBranchRow[]) => {
    const totalCols = 8 + report.prizeColumns.length + 1;
    const lastCol = colLetter(totalCols);
    const rows: SheetBuildInput["rows"] = [];

    rows.push({
      r: 1,
      ht: 26,
      cells: [
        { c: 1, spec: { type: "str", val: title, style: 1 } },
        ...Array.from({ length: totalCols - 1 }, (_, i) => ({
          c: i + 2,
          spec: { type: "empty" as const, style: 1 },
        })),
      ],
    });
    rows.push({
      r: 2,
      ht: 19,
      cells: [
        { c: 1, spec: { type: "str", val: subtitle, style: 2 } },
        ...Array.from({ length: totalCols - 1 }, (_, i) => ({
          c: i + 2,
          spec: { type: "empty" as const, style: 2 },
        })),
      ],
    });

    const hdr: Array<{ c: number; spec: CellSpec }> = [
      { c: 1, spec: { type: "str", val: "Rank", style: 8 } },
      { c: 2, spec: { type: "str", val: "Store Chain", style: 8 } },
      { c: 3, spec: { type: "str", val: "Branch / Location", style: 8 } },
      { c: 4, spec: { type: "str", val: "State", style: 8 } },
      { c: 5, spec: { type: "str", val: "Store Code", style: 8 } },
      { c: 6, spec: { type: "str", val: "Total Prizes Won", style: 9 } },
      { c: 7, spec: { type: "str", val: "Total Spins", style: 9 } },
      { c: 8, spec: { type: "str", val: "Share (%)", style: 9 } },
    ];
    report.prizeColumns.forEach((col, idx) => {
      hdr.push({ c: 9 + idx, spec: { type: "str", val: col.label, style: 9 } });
    });
    hdr.push({ c: totalCols, spec: { type: "str", val: "Top Prize Won", style: 8 } });
    rows.push({ r: 4, ht: 23, cells: hdr });

    const startR = 5;
    const denomWinners = branchRows.reduce((a, b) => a + b.totalWinners, 0);

    branchRows.forEach((b, idx) => {
      const r = startR + idx;
      const pct = denomWinners > 0 ? b.totalWinners / denomWinners : 0;
      const cells: Array<{ c: number; spec: CellSpec }> = [
        { c: 1, spec: { type: "num", val: idx + 1, style: 12 } },
        { c: 2, spec: { type: "str", val: b.chainName, style: 11 } },
        { c: 3, spec: { type: "str", val: b.city !== "—" ? b.city : b.branchLabel, style: 10 } },
        { c: 4, spec: { type: "str", val: b.state, style: 10 } },
        { c: 5, spec: { type: "str", val: b.storeCode, style: 10 } },
        { c: 6, spec: { type: "num", val: b.totalWinners, style: 13 } },
        { c: 7, spec: { type: "num", val: b.totalSpins, style: 12 } },
        { c: 8, spec: { type: "num", val: pct, style: 14 } },
      ];
      report.prizeColumns.forEach((col, pIdx) => {
        cells.push({
          c: 9 + pIdx,
          spec: { type: "num", val: b.prizeCounts[col.id] || 0, style: 12 },
        });
      });
      cells.push({ c: totalCols, spec: { type: "str", val: b.topPrizeLabel, style: 10 } });
      rows.push({ r, ht: 20, cells });
    });

    const endR = Math.max(startR, startR + branchRows.length - 1);
    if (branchRows.length === 0) {
      rows.push({
        r: startR,
        ht: 20,
        cells: [{ c: 1, spec: { type: "str", val: "No branches recorded", style: 10 } }],
      });
    } else {
      const totR = endR + 1;
      const spinsSum = branchRows.reduce((a, b) => a + b.totalSpins, 0);
      const totCells: Array<{ c: number; spec: CellSpec }> = [
        { c: 1, spec: { type: "str", val: "—", style: 16 } },
        { c: 2, spec: { type: "str", val: "TOTAL", style: 16 } },
        { c: 3, spec: { type: "str", val: `${branchRows.length} Branches`, style: 16 } },
        { c: 4, spec: { type: "str", val: "—", style: 16 } },
        { c: 5, spec: { type: "str", val: "—", style: 16 } },
        {
          c: 6,
          spec: { type: "formula", formula: `SUM(F${startR}:F${endR})`, cached: denomWinners, style: 17 },
        },
        {
          c: 7,
          spec: { type: "formula", formula: `SUM(G${startR}:G${endR})`, cached: spinsSum, style: 17 },
        },
        { c: 8, spec: { type: "num", val: denomWinners > 0 ? 1 : 0, style: 18 } },
      ];
      report.prizeColumns.forEach((col, pIdx) => {
        const colL = colLetter(9 + pIdx);
        const colSum = branchRows.reduce((a, b) => a + (b.prizeCounts[col.id] || 0), 0);
        totCells.push({
          c: 9 + pIdx,
          spec: {
            type: "formula",
            formula: `SUM(${colL}${startR}:${colL}${endR})`,
            cached: colSum,
            style: 17,
          },
        });
      });
      totCells.push({ c: totalCols, spec: { type: "str", val: "100% Reconciled", style: 16 } });
      rows.push({ r: totR, ht: 23, cells: totCells });
    }

    return buildWorksheetXml(
      {
        rows,
        colWidths: [
          8,
          22,
          24,
          14,
          18,
          17,
          14,
          12,
          ...report.prizeColumns.map((c) => Math.max(13, Math.min(20, c.label.length + 4))),
          24,
        ],
        merges: [`A1:${lastCol}1`, `A2:${lastCol}2`],
        autoFilterRef: branchRows.length > 0 ? `A4:${lastCol}${endR}` : undefined,
        freezeRow: 4,
      },
      sst
    );
  };

  const sheet3Xml = buildBranchesWorksheet(
    `${report.campaignName} — All Branches × Prize Matrix`,
    `Individual branch performance across ${report.branches.length} location(s)   |   Generated: ${formattedDate} WAT`,
    report.branches
  );

  const hasChainSheet =
    report.scopeType !== "all" && report.selectedChainBranches.length > 0;
  const cleanChainTabName = hasChainSheet
    ? `${(report.selectedChain || "Selected").replace(/[:\\/?*[\]']/g, "").slice(0, 21)} Branches`
    : "";
  const sheet4Xml = hasChainSheet
    ? buildBranchesWorksheet(
        `${report.campaignName} — ${report.selectedChain} Branch Breakdown`,
        `Filtered chain branch matrix (${report.selectedChainBranches.length} branches)   |   Generated: ${formattedDate} WAT`,
        report.selectedChainBranches
      )
    : null;

  // Assemble Workbook & Relationships
  const sheetDefs = [
    { name: "Executive Charts", file: "sheet1.xml", rId: "rId1" },
    ...(sheet4Xml
      ? [
          { name: cleanChainTabName, file: "sheet4.xml", rId: "rId4" },
          { name: "Store Chains", file: "sheet2.xml", rId: "rId2" },
          { name: "All Branches", file: "sheet3.xml", rId: "rId3" },
        ]
      : [
          { name: "Store Chains", file: "sheet2.xml", rId: "rId2" },
          { name: "All Branches", file: "sheet3.xml", rId: "rId3" },
        ]),
  ];

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    ${sheetDefs
      .map(
        (s, idx) =>
          `<sheet name="${xmlEsc(s.name)}" sheetId="${idx + 1}" r:id="${s.rId}"/>`
      )
      .join("")}
  </sheets>
</workbook>`;

  const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/>
  ${
    sheet4Xml
      ? `<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet4.xml"/>`
      : ""
  }
  <Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rIdSst" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>
</Relationships>`;

  const sheet1RelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/>
</Relationships>`;

  const drawing1RelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${chartEntries
    .map(
      (c) =>
        `<Relationship Id="${c.relId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/${c.fileName}"/>`
    )
    .join("\n  ")}
</Relationships>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  <Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet3.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  ${
    sheet4Xml
      ? `<Override PartName="/xl/worksheets/sheet4.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
      : ""
  }
  <Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>
  ${chartEntries
    .map(
      (c) =>
        `<Override PartName="/xl/charts/${c.fileName}" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>`
    )
    .join("\n  ")}
</Types>`;

  const files: Array<{ name: string; content: string | Buffer }> = [
    { name: "[Content_Types].xml", content: contentTypesXml },
    { name: "_rels/.rels", content: rootRelsXml },
    { name: "xl/workbook.xml", content: workbookXml },
    { name: "xl/_rels/workbook.xml.rels", content: workbookRelsXml },
    { name: "xl/styles.xml", content: buildStylesXml() },
    { name: "xl/sharedStrings.xml", content: sst.toXml() },
    { name: "xl/worksheets/sheet1.xml", content: sheet1Xml },
    { name: "xl/worksheets/_rels/sheet1.xml.rels", content: sheet1RelsXml },
    { name: "xl/worksheets/sheet2.xml", content: sheet2Xml },
    { name: "xl/worksheets/sheet3.xml", content: sheet3Xml },
    ...(sheet4Xml ? [{ name: "xl/worksheets/sheet4.xml", content: sheet4Xml }] : []),
    { name: "xl/drawings/drawing1.xml", content: drawing1Xml },
    { name: "xl/drawings/_rels/drawing1.xml.rels", content: drawing1RelsXml },
    ...chartEntries.map((c) => ({ name: `xl/charts/${c.fileName}`, content: c.xml })),
  ];

  return createZipBuffer(files);
}

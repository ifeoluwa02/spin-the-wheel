import zlib from "node:zlib";
import type { Campaign, CheckInRecord, StoreLocation, SurveyRecord } from "./types";
import {
  aggregateSurveyAnalytics,
  enumerateDateRange,
  filterAndPaginateSurveys,
  type ServerAnalyticsChart,
} from "./query-perf";

const VIBRANT_PALETTE = [
  "14B8A6", // Teal
  "F59E0B", // Amber
  "4F46E5", // Indigo
  "10B981", // Emerald
  "EC4899", // Pink
  "06B6D4", // Cyan
  "F97316", // Orange
  "9333EA", // Purple
  "3B82F6", // Sky Blue
  "E11D48", // Rose
  "22C55E", // Green
  "A855F7", // Violet
];

export function getPaletteHex(idx: number): string {
  return VIBRANT_PALETTE[Math.abs(idx) % VIBRANT_PALETTE.length];
}

export interface FieldAnalyticsStateRow {
  rank: number;
  state: string;
  venuesCount: number;
  verifiedShifts: number;
  flaggedShifts: number;
  totalHours: number;
  respondents: number;
  consentRatePct: number;
  samplesLogged: number;
}

export interface FieldAnalyticsVenueRow {
  rank: number;
  storeCode: string;
  venueName: string;
  state: string;
  baName: string;
  daysWorked: number;
  daysFlagged: number;
  daysAbsent: number;
  totalHours: number;
  respondents: number;
  consentRatePct: number;
  samplesLogged: number;
  perDateStatus: Record<string, "1" | "!" | "0">;
}

export interface FieldAnalyticsBaRow {
  rank: number;
  baName: string;
  venuesWorked: number;
  daysWorked: number;
  totalHours: number;
  respondents: number;
  consentRatePct: number;
  samplesLogged: number;
}

export interface FieldAnalyticsReportModel {
  campaignId: string;
  campaignName: string;
  brandName: string;
  startDate: string;
  endDate: string;
  dateColumns: string[];
  generatedAtIso: string;
  scopeSummary: string;
  totals: {
    totalVenues: number;
    activeVenuesCount: number;
    activeBasCount: number;
    verifiedShifts: number;
    flaggedShifts: number;
    attendanceCompliancePct: number;
    totalHoursWorked: number;
    totalRespondents: number;
    consentRatePct: number;
    totalSamplesLogged: number;
  };
  /** Question distribution charts + top venue & BA charts (consistent with Visual Analytics tab) */
  charts: Array<
    Omit<ServerAnalyticsChart, "data"> & {
      data: Array<{ label: string; count: number; percentage: number; colorHex: string }>;
    }
  >;
  states: FieldAnalyticsStateRow[];
  venues: FieldAnalyticsVenueRow[];
  bas: FieldAnalyticsBaRow[];
}

/**
 * Shared authoritative normalizer for Field Check-In Executive Reports.
 * Both the Excel (.xlsx) workbook and Executive Visual Report (.pdf) render from this exact model
 * so every KPI, chart, state matrix, venue matrix, and payroll day cell matches 100%.
 */
export function buildFieldAnalyticsReportModel(params: {
  campaign: Campaign;
  checkIns: CheckInRecord[];
  surveys: SurveyRecord[];
  startDate: string;
  endDate: string;
  baFilter?: string;
  stateFilter?: string;
  searchQuery?: string;
  selectedBas?: string[];
  selectedStores?: string[];
  selectedStates?: string[];
}): FieldAnalyticsReportModel {
  const {
    campaign,
    checkIns,
    surveys,
    startDate,
    endDate,
    baFilter = "all",
    stateFilter = "all",
    searchQuery = "",
    selectedBas = [],
    selectedStores = [],
    selectedStates = [],
  } = params;

  const minDate = startDate <= endDate ? startDate : endDate;
  const maxDate = startDate <= endDate ? endDate : startDate;
  const dateColumns = enumerateDateRange(minDate, maxDate, 31);
  const effectiveDates = dateColumns.length > 0 ? dateColumns : [minDate];

  const stores: StoreLocation[] = campaign.stores || [];
  const storeByCode = new Map<string, StoreLocation>();
  for (const s of stores) {
    const c1 = (s.storeCode || "").trim().toLowerCase();
    const c2 = (s.id || "").trim().toLowerCase();
    const c3 = ((s as any).code || "").trim().toLowerCase();
    if (c1) storeByCode.set(c1, s);
    if (c2) storeByCode.set(c2, s);
    if (c3) storeByCode.set(c3, s);
  }

  // Filter surveys using exact same logic as server-side Visual Analytics
  const { filteredAll: baseSurveys } = filterAndPaginateSurveys({
    surveys,
    stores,
    baFilter,
    stateFilter,
    searchQuery,
    page: 1,
    limit: 1,
  });

  const filteredSurveys = baseSurveys.filter((s) => {
    if (selectedBas.length > 0 && !selectedBas.includes(s.baName)) return false;
    if (selectedStores.length > 0 && !selectedStores.includes(s.storeName)) return false;
    if (selectedStates.length > 0) {
      const st = storeByCode.get((s.storeCode || "").trim().toLowerCase());
      if (!st?.state || !selectedStates.includes(st.state)) return false;
    }
    return true;
  });

  const baLow = baFilter.trim().toLowerCase();
  const stateLow = stateFilter.trim().toLowerCase();
  const qLow = searchQuery.trim().toLowerCase();

  const filteredCheckIns = checkIns.filter((r) => {
    if (baLow && baLow !== "all" && (r.baName || "").toLowerCase() !== baLow) return false;
    const st = storeByCode.get((r.storeCode || "").trim().toLowerCase());
    if (stateLow && stateLow !== "all" && (st?.state || "").toLowerCase() !== stateLow) {
      return false;
    }
    if (selectedBas.length > 0 && !selectedBas.includes(r.baName)) return false;
    if (selectedStores.length > 0 && !selectedStores.includes(r.storeName)) return false;
    if (selectedStates.length > 0 && (!st?.state || !selectedStates.includes(st.state))) {
      return false;
    }
    if (qLow) {
      const matches =
        (r.storeName || "").toLowerCase().includes(qLow) ||
        (r.storeCode || "").toLowerCase().includes(qLow) ||
        (r.baName || "").toLowerCase().includes(qLow);
      if (!matches) return false;
    }
    return true;
  });

  // Aggregate survey charts via our shared engine
  const surveyAgg = aggregateSurveyAnalytics({
    surveys,
    questions: campaign.surveyQuestions,
    activationType: campaign.activationType,
    stores,
    baFilter,
    stateFilter,
    searchQuery,
    selectedBas,
    selectedStores,
    selectedStates,
  });

  const charts = surveyAgg.charts.map((c) => {
    const total = c.data.reduce((acc, d) => acc + d.count, 0);
    return {
      ...c,
      data: c.data.map((d, idx) => ({
        label: d.label,
        count: d.count,
        percentage: total > 0 ? (d.count / total) * 100 : 0,
        colorHex: getPaletteHex(idx),
      })),
    };
  });

  // Build lookup of check-ins by storeCode + shiftDate
  const checkInByStoreDate = new Map<string, CheckInRecord>();
  for (const r of filteredCheckIns) {
    const code = (r.storeCode || "").trim().toLowerCase();
    checkInByStoreDate.set(`${code}__${r.shiftDate}`, r);
  }

  // Group surveys by storeCode
  const surveysByStore = new Map<string, { count: number; consented: number }>();
  for (const s of filteredSurveys) {
    const code = (s.storeCode || "").trim().toLowerCase();
    const cur = surveysByStore.get(code) || { count: 0, consented: 0 };
    cur.count += 1;
    if (s.marketingConsent === true || s.purchasedOnShelf === true) cur.consented += 1;
    surveysByStore.set(code, cur);
  }

  // Build Venue / Hospital rows (covering configured stores + any historical storeCodes in records)
  const seenStoreCodes = new Set<string>();
  const allVenuesList: Array<{ code: string; name: string; state: string; defaultBa: string }> = [];

  for (const s of stores) {
    const code = (s.storeCode || (s as any).code || s.id || "").trim().toLowerCase();
    if (!code || seenStoreCodes.has(code)) continue;
    if (stateLow && stateLow !== "all" && (s.state || "").toLowerCase() !== stateLow) continue;
    if (baLow && baLow !== "all" && (s.baName || "").toLowerCase() !== baLow) {
      // Still include if this venue had check-ins or surveys by this BA
      const hasBaRec = filteredCheckIns.some((r) => (r.storeCode || "").toLowerCase() === code);
      const hasBaSrv = surveysByStore.has(code);
      if (!hasBaRec && !hasBaSrv) continue;
    }
    if (selectedStores.length > 0 && !selectedStores.includes(s.name)) continue;
    if (selectedStates.length > 0 && (!s.state || !selectedStates.includes(s.state))) continue;
    seenStoreCodes.add(code);
    allVenuesList.push({
      code,
      name: s.name || code,
      state: s.state || "Unspecified",
      defaultBa: s.baName || "Unassigned",
    });
  }

  for (const r of filteredCheckIns) {
    const code = (r.storeCode || "").trim().toLowerCase();
    if (code && !seenStoreCodes.has(code)) {
      seenStoreCodes.add(code);
      allVenuesList.push({
        code,
        name: r.storeName || code,
        state: "Unspecified",
        defaultBa: r.baName || "Unassigned",
      });
    }
  }

  const unrankedVenues: Omit<FieldAnalyticsVenueRow, "rank">[] = [];
  for (const v of allVenuesList) {
    let daysWorked = 0;
    let daysFlagged = 0;
    let totalHours = 0;
    let samplesLogged = 0;
    let latestBa = v.defaultBa;
    const perDateStatus: Record<string, "1" | "!" | "0"> = {};

    for (const d of effectiveDates) {
      const rec = checkInByStoreDate.get(`${v.code}__${d}`);
      if (!rec) {
        perDateStatus[d] = "0";
      } else {
        if (rec.baName) latestBa = rec.baName;
        if (rec.status === "verified" || rec.status === "checked_out") {
          daysWorked++;
          perDateStatus[d] = "1";
        } else if (rec.status === "flagged") {
          daysFlagged++;
          perDateStatus[d] = "!";
        } else {
          perDateStatus[d] = "0";
        }
        totalHours += Number(rec.hoursWorked || 0);
        samplesLogged += Number(rec.samplesLogged || 0);
      }
    }

    const daysAbsent = Math.max(0, effectiveDates.length - (daysWorked + daysFlagged));
    const srvStats = surveysByStore.get(v.code) || { count: 0, consented: 0 };
    const effectiveSamples = Math.max(samplesLogged, srvStats.count);

    unrankedVenues.push({
      storeCode: v.code,
      venueName: v.name,
      state: v.state,
      baName: latestBa,
      daysWorked,
      daysFlagged,
      daysAbsent,
      totalHours: Math.round(totalHours * 10) / 10,
      respondents: srvStats.count,
      consentRatePct: srvStats.count > 0 ? (srvStats.consented / srvStats.count) * 100 : 0,
      samplesLogged: effectiveSamples,
      perDateStatus,
    });
  }

  unrankedVenues.sort(
    (a, b) =>
      b.respondents - a.respondents ||
      b.daysWorked - a.daysWorked ||
      a.venueName.localeCompare(b.venueName)
  );
  const venues: FieldAnalyticsVenueRow[] = unrankedVenues.map((v, idx) => ({
    ...v,
    rank: idx + 1,
  }));

  // Group by State / Territory
  const stateMap = new Map<
    string,
    {
      venuesCount: number;
      verifiedShifts: number;
      flaggedShifts: number;
      totalHours: number;
      respondents: number;
      consented: number;
      samplesLogged: number;
    }
  >();
  for (const v of venues) {
    const stName = v.state || "Unspecified";
    const cur = stateMap.get(stName) || {
      venuesCount: 0,
      verifiedShifts: 0,
      flaggedShifts: 0,
      totalHours: 0,
      respondents: 0,
      consented: 0,
      samplesLogged: 0,
    };
    const srvStats = surveysByStore.get(v.storeCode) || { count: 0, consented: 0 };
    cur.venuesCount += 1;
    cur.verifiedShifts += v.daysWorked;
    cur.flaggedShifts += v.daysFlagged;
    cur.totalHours += v.totalHours;
    cur.respondents += v.respondents;
    cur.consented += srvStats.consented;
    cur.samplesLogged += v.samplesLogged;
    stateMap.set(stName, cur);
  }

  const states: FieldAnalyticsStateRow[] = Array.from(stateMap.entries())
    .map(([state, agg]) => ({
      rank: 0,
      state,
      venuesCount: agg.venuesCount,
      verifiedShifts: agg.verifiedShifts,
      flaggedShifts: agg.flaggedShifts,
      totalHours: Math.round(agg.totalHours * 10) / 10,
      respondents: agg.respondents,
      consentRatePct: agg.respondents > 0 ? (agg.consented / agg.respondents) * 100 : 0,
      samplesLogged: agg.samplesLogged,
    }))
    .sort((a, b) => b.respondents - a.respondents || b.verifiedShifts - a.verifiedShifts)
    .map((row, idx) => ({ ...row, rank: idx + 1 }));

  // Group by Field Officer (BA)
  const baMap = new Map<
    string,
    {
      venues: Set<string>;
      daysWorked: number;
      totalHours: number;
      respondents: number;
      consented: number;
      samplesLogged: number;
    }
  >();
  for (const r of filteredCheckIns) {
    const name = (r.baName || "Unassigned").trim();
    const cur = baMap.get(name) || {
      venues: new Set<string>(),
      daysWorked: 0,
      totalHours: 0,
      respondents: 0,
      consented: 0,
      samplesLogged: 0,
    };
    cur.venues.add(r.storeCode);
    if (r.status === "verified" || r.status === "checked_out") cur.daysWorked += 1;
    cur.totalHours += Number(r.hoursWorked || 0);
    cur.samplesLogged += Number(r.samplesLogged || 0);
    baMap.set(name, cur);
  }
  for (const s of filteredSurveys) {
    const name = (s.baName || "Unassigned").trim();
    const cur = baMap.get(name) || {
      venues: new Set<string>(),
      daysWorked: 0,
      totalHours: 0,
      respondents: 0,
      consented: 0,
      samplesLogged: 0,
    };
    cur.venues.add(s.storeCode);
    cur.respondents += 1;
    if (s.marketingConsent === true || s.purchasedOnShelf === true) cur.consented += 1;
    baMap.set(name, cur);
  }

  const bas: FieldAnalyticsBaRow[] = Array.from(baMap.entries())
    .map(([baName, agg]) => ({
      rank: 0,
      baName,
      venuesWorked: agg.venues.size,
      daysWorked: agg.daysWorked,
      totalHours: Math.round(agg.totalHours * 10) / 10,
      respondents: agg.respondents,
      consentRatePct: agg.respondents > 0 ? (agg.consented / agg.respondents) * 100 : 0,
      samplesLogged: Math.max(agg.samplesLogged, agg.respondents),
    }))
    .sort((a, b) => b.respondents - a.respondents || b.daysWorked - a.daysWorked)
    .map((row, idx) => ({ ...row, rank: idx + 1 }));

  const verifiedShifts = filteredCheckIns.filter(
    (r) => r.status === "verified" || r.status === "checked_out"
  ).length;
  const flaggedShifts = filteredCheckIns.filter((r) => r.status === "flagged").length;
  const totalCheckInEvents = verifiedShifts + flaggedShifts;
  const totalHoursWorked =
    Math.round(filteredCheckIns.reduce((acc, r) => acc + Number(r.hoursWorked || 0), 0) * 10) / 10;
  const totalSamplesLogged = Math.max(
    filteredCheckIns.reduce((acc, r) => acc + Number(r.samplesLogged || 0), 0),
    filteredSurveys.length
  );

  const scopeParts: string[] = [
    minDate === maxDate ? `Date: ${minDate}` : `Range: ${minDate} to ${maxDate}`,
  ];
  if (stateFilter !== "all") scopeParts.push(`State: ${stateFilter}`);
  if (baFilter !== "all") scopeParts.push(`BA: ${baFilter}`);
  if (selectedBas.length > 0) scopeParts.push(`Slicer BAs: ${selectedBas.join(", ")}`);
  if (selectedStores.length > 0) scopeParts.push(`Slicer Venues: ${selectedStores.join(", ")}`);

  return {
    campaignId: campaign.id || "campaign",
    campaignName: campaign.name || "Field Activation",
    brandName: campaign.brandName || campaign.name || "Brand",
    startDate: minDate,
    endDate: maxDate,
    dateColumns: effectiveDates,
    generatedAtIso: new Date().toISOString(),
    scopeSummary: scopeParts.join(" · "),
    totals: {
      totalVenues: venues.length,
      activeVenuesCount: venues.filter((v) => v.daysWorked > 0 || v.respondents > 0).length,
      activeBasCount: bas.length,
      verifiedShifts,
      flaggedShifts,
      attendanceCompliancePct:
        totalCheckInEvents > 0 ? (verifiedShifts / totalCheckInEvents) * 100 : 0,
      totalHoursWorked,
      totalRespondents: surveyAgg.totalRespondents,
      consentRatePct: surveyAgg.consentRatePct,
      totalSamplesLogged,
    },
    charts,
    states,
    venues,
    bas,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Pure-Node Minimal ZIP Writer (Zero External Dependencies)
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

export function createZipBuffer(
  entries: Array<{ name: string; content: string | Buffer }>
): Buffer {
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
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(8, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0x5821, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(8, 10);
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
// OpenXML SpreadsheetML + Native DrawingML Charts (.xlsx)
// ─────────────────────────────────────────────────────────────────────────────
function xmlEsc(val: string | number): string {
  return String(val)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function safeCellText(val: string): string {
  const s = String(val ?? "");
  return /^[\s]*[=+\-@]/.test(s) ? `'${s}` : s;
}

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

function unicodeBar(pct: number): string {
  const blocks = Math.max(0, Math.min(12, Math.round((pct / 100) * 12)));
  return "█".repeat(blocks) + "░".repeat(12 - blocks);
}

type CellSpec =
  | { type: "str"; val: string; style?: number }
  | { type: "num"; val: number; style?: number }
  | { type: "formula"; formula: string; cached?: number; style?: number }
  | { type: "empty"; style?: number };

class SharedStrings {
  private map = new Map<string, number>();
  private list: string[] = [];

  idx(raw: string): number {
    const s = safeCellText(raw);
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

function buildStylesXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="3">
    <numFmt numFmtId="164" formatCode="#,##0"/>
    <numFmt numFmtId="165" formatCode="0.0%"/>
    <numFmt numFmtId="166" formatCode="0.0"/>
  </numFmts>
  <fonts count="8">
    <font><sz val="10"/><color rgb="FF0F172A"/><name val="Calibri"/></font>
    <font><b/><sz val="15"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
    <font><sz val="10"/><color rgb="FF99F6E4"/><name val="Calibri"/></font>
    <font><b/><sz val="9"/><color rgb="FF475569"/><name val="Calibri"/></font>
    <font><b/><sz val="14"/><color rgb="FF0F172A"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><color rgb="FF0F172A"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FF0F172A"/><name val="Calibri"/></font>
  </fonts>
  <fills count="7">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF0F172A"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFF8FAFC"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFCCFBF1"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFFEF3C7"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFD1FAE5"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="4">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFE2E8F0"/></left>
      <right style="thin"><color rgb="FFE2E8F0"/></right>
      <top style="thin"><color rgb="FFE2E8F0"/></top>
      <bottom style="thin"><color rgb="FFE2E8F0"/></bottom>
    </border>
    <border>
      <bottom style="medium"><color rgb="FF14B8A6"/></bottom>
    </border>
    <border>
      <top style="thin"><color rgb="FF0F172A"/></top>
      <bottom style="double"><color rgb="FF0F172A"/></bottom>
    </border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="20">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" horizontal="left"/></xf>
    <xf numFmtId="0" fontId="2" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" horizontal="left"/></xf>
    <xf numFmtId="0" fontId="3" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" horizontal="left"/></xf>
    <xf numFmtId="164" fontId="4" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" horizontal="left"/></xf>
    <xf numFmtId="165" fontId="4" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" horizontal="left"/></xf>
    <xf numFmtId="166" fontId="4" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" horizontal="left"/></xf>
    <xf numFmtId="0" fontId="5" fillId="0" borderId="2" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" horizontal="left"/></xf>
    <xf numFmtId="0" fontId="6" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" horizontal="left" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="6" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" horizontal="right" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="center" horizontal="left"/></xf>
    <xf numFmtId="0" fontId="7" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" horizontal="left"/></xf>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" horizontal="right"/></xf>
    <xf numFmtId="164" fontId="7" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" horizontal="right"/></xf>
    <xf numFmtId="165" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" horizontal="right"/></xf>
    <xf numFmtId="166" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" horizontal="right"/></xf>
    <xf numFmtId="0" fontId="7" fillId="4" borderId="3" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" horizontal="left"/></xf>
    <xf numFmtId="164" fontId="7" fillId="4" borderId="3" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" horizontal="right"/></xf>
    <xf numFmtId="165" fontId="7" fillId="4" borderId="3" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" horizontal="right"/></xf>
    <xf numFmtId="0" fontId="7" fillId="6" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" horizontal="center"/></xf>
  </cellXfs>
</styleSheet>`;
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
            return `<c r="${ref}"${sAttr} t="s"><v>${sst.idx(spec.val)}</v></c>`;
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
  seriesName: string;
  catFormula: string;
  valFormula: string;
  items: Array<{ label: string; value: number; colorHex: string }>;
}): string {
  const dPts = opts.items
    .map(
      (item, idx) =>
        `<c:dPt><c:idx val="${idx}"/><c:bubble3D val="0"/><c:spPr><a:solidFill><a:srgbClr val="${item.colorHex}"/></a:solidFill></c:spPr></c:dPt>`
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
      <c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="1150" b="1"><a:solidFill><a:srgbClr val="0F172A"/></a:solidFill></a:defRPr></a:pPr><a:r><a:rPr lang="en-US" sz="1150" b="1"><a:solidFill><a:srgbClr val="0F172A"/></a:solidFill></a:rPr><a:t>${xmlEsc(opts.title.slice(0, 80))}</a:t></a:r></a:p></c:rich></c:tx>
      <c:overlay val="0"/>
    </c:title>
    <c:autoTitleDeleted val="0"/>
    <c:plotArea>
      <c:layout/>
      <c:doughnutChart>
        <c:varyColors val="1"/>
        <c:ser>
          <c:idx val="0"/><c:order val="0"/>
          <c:tx><c:v>${xmlEsc(opts.seriesName)}</c:v></c:tx>
          ${dPts}
          <c:cat><c:strRef><c:f>${xmlEsc(opts.catFormula)}</c:f><c:strCache><c:ptCount val="${opts.items.length}"/>${strPts}</c:strCache></c:strRef></c:cat>
          <c:val><c:numRef><c:f>${xmlEsc(opts.valFormula)}</c:f><c:numCache><c:formatCode>#,##0</c:formatCode><c:ptCount val="${opts.items.length}"/>${numPts}</c:numCache></c:numRef></c:val>
        </c:ser>
        <c:dLbls><c:showLegendKey val="0"/><c:showVal val="0"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="1"/><c:showBubbleSize val="0"/></c:dLbls>
        <c:firstSliceAng val="0"/>
        <c:holeSize val="55"/>
      </c:doughnutChart>
    </c:plotArea>
    <c:legend><c:legendPos val="r"/><c:overlay val="0"/></c:legend>
    <c:plotVisOnly val="1"/>
    <c:dispBlanksAs val="gap"/>
  </c:chart>
  <c:spPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:ln w="9525"><a:solidFill><a:srgbClr val="CBD5E1"/></a:solidFill></a:ln></c:spPr>
</c:chartSpace>`;
}

function buildHorizontalBarChartXml(opts: {
  title: string;
  seriesName: string;
  catFormula: string;
  valFormula: string;
  barColorHex: string;
  axIdBase: number;
  items: Array<{ label: string; value: number; colorHex?: string }>;
}): string {
  const axCat = opts.axIdBase;
  const axVal = axCat + 1;
  const dPts = opts.items
    .map((item, idx) =>
      item.colorHex
        ? `<c:dPt><c:idx val="${idx}"/><c:bubble3D val="0"/><c:spPr><a:solidFill><a:srgbClr val="${item.colorHex}"/></a:solidFill></c:spPr></c:dPt>`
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
      <c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="1150" b="1"><a:solidFill><a:srgbClr val="0F172A"/></a:solidFill></a:defRPr></a:pPr><a:r><a:rPr lang="en-US" sz="1150" b="1"><a:solidFill><a:srgbClr val="0F172A"/></a:solidFill></a:rPr><a:t>${xmlEsc(opts.title.slice(0, 80))}</a:t></a:r></a:p></c:rich></c:tx>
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
          <c:idx val="0"/><c:order val="0"/>
          <c:tx><c:v>${xmlEsc(opts.seriesName)}</c:v></c:tx>
          <c:spPr><a:solidFill><a:srgbClr val="${opts.barColorHex}"/></a:solidFill></c:spPr>
          <c:invertIfNegative val="0"/>
          ${dPts}
          <c:cat><c:strRef><c:f>${xmlEsc(opts.catFormula)}</c:f><c:strCache><c:ptCount val="${opts.items.length}"/>${strPts}</c:strCache></c:strRef></c:cat>
          <c:val><c:numRef><c:f>${xmlEsc(opts.valFormula)}</c:f><c:numCache><c:formatCode>#,##0</c:formatCode><c:ptCount val="${opts.items.length}"/>${numPts}</c:numCache></c:numRef></c:val>
        </c:ser>
        <c:dLbls><c:showLegendKey val="0"/><c:showVal val="1"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="0"/><c:showBubbleSize val="0"/></c:dLbls>
        <c:gapWidth val="80"/>
        <c:axId val="${axCat}"/>
        <c:axId val="${axVal}"/>
      </c:barChart>
      <c:catAx>
        <c:axId val="${axCat}"/>
        <c:scaling><c:orientation val="maxMin"/></c:scaling>
        <c:delete val="0"/>
        <c:axPos val="l"/>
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
        <c:majorGridlines><c:spPr><a:ln w="6350"><a:solidFill><a:srgbClr val="E2E8F0"/></a:solidFill></a:ln></c:spPr></c:majorGridlines>
        <c:numFmt formatCode="#,##0" sourceLinked="0"/>
        <c:majorTickMark val="none"/>
        <c:minorTickMark val="none"/>
        <c:tickLblPos val="nextTo"/>
        <c:crossAx val="${axCat}"/>
        <c:crosses val="autoZero"/>
        <c:crossBetween val="between"/>
      </c:valAx>
    </c:plotArea>
    <c:plotVisOnly val="1"/>
    <c:dispBlanksAs val="gap"/>
  </c:chart>
  <c:spPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:ln w="9525"><a:solidFill><a:srgbClr val="CBD5E1"/></a:solidFill></a:ln></c:spPr>
</c:chartSpace>`;
}

interface ChartAnchorSpec {
  relId: string;
  fileName: string;
  xml: string;
  fromCol: number;
  fromRow: number;
  toCol: number;
  toRow: number;
}

function buildDrawingXml(anchors: ChartAnchorSpec[]): string {
  const body = anchors
    .map(
      (a, idx) => `<xdr:twoCellAnchor>
    <xdr:from><xdr:col>${a.fromCol}</xdr:col><xdr:colOff>152400</xdr:colOff><xdr:row>${a.fromRow}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>
    <xdr:to><xdr:col>${a.toCol}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${a.toRow}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>
    <xdr:graphicFrame macro="">
      <xdr:nvGraphicFramePr>
        <xdr:cNvPr id="${idx + 2}" name="Chart ${idx + 1}"/>
        <xdr:cNvGraphicFramePr/>
      </xdr:nvGraphicFramePr>
      <xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm>
      <a:graphic>
        <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">
          <c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="${a.relId}"/>
        </a:graphicData>
      </a:graphic>
    </xdr:graphicFrame>
    <xdr:clientData/>
  </xdr:twoCellAnchor>`
    )
    .join("");

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  ${body}
</xdr:wsDr>`;
}

/**
 * Generates a 4-tab ECMA-376 OpenXML `.xlsx` Executive Workbook with native editable Excel charts:
 *  - Tab 1: Executive Charts (KPIs + Survey Breakdowns + Native Doughnut & Bar Charts)
 *  - Tab 2: By State & Territory (Aggregated matrix + =SUM formulas)
 *  - Tab 3: All Venues & BAs (Ranked venue/BA matrix + =SUM formulas)
 *  - Tab 4: Attendance Matrix (Day-by-day 1 / ! / 0 payroll matrix + =SUM formulas)
 */
export function buildFieldAnalyticsWorkbookXlsx(report: FieldAnalyticsReportModel): Buffer {
  const sst = new SharedStrings();
  const chartAnchors: ChartAnchorSpec[] = [];

  // ── TAB 1: EXECUTIVE CHARTS ──
  const execRows: SheetBuildInput["rows"] = [];
  const execMerges: string[] = ["A1:L1", "A2:L2"];

  execRows.push({
    r: 1,
    ht: 30,
    cells: [{ c: 1, spec: { type: "str", val: `${report.campaignName} — Executive Field Analytics Report`, style: 1 } }],
  });
  execRows.push({
    r: 2,
    ht: 20,
    cells: [
      {
        c: 1,
        spec: {
          type: "str",
          val: `${report.scopeSummary}  |  Generated: ${report.generatedAtIso.slice(0, 16).replace("T", " ")} UTC`,
          style: 2,
        },
      },
    ],
  });

  // KPI Strip (Rows 4 & 5)
  execRows.push({
    r: 4,
    ht: 18,
    cells: [
      { c: 1, spec: { type: "str", val: "TOTAL RESPONDENTS", style: 3 } },
      { c: 2, spec: { type: "str", val: "CONSENT / CONVERSION", style: 3 } },
      { c: 3, spec: { type: "str", val: "VERIFIED SHIFTS", style: 3 } },
      { c: 4, spec: { type: "str", val: "ATTENDANCE COMPLIANCE", style: 3 } },
      { c: 5, spec: { type: "str", val: "ACTIVE VENUES", style: 3 } },
      { c: 6, spec: { type: "str", val: "TOTAL SAMPLES LOGGED", style: 3 } },
    ],
  });
  execRows.push({
    r: 5,
    ht: 26,
    cells: [
      { c: 1, spec: { type: "num", val: report.totals.totalRespondents, style: 4 } },
      { c: 2, spec: { type: "num", val: report.totals.consentRatePct / 100, style: 5 } },
      { c: 3, spec: { type: "num", val: report.totals.verifiedShifts, style: 4 } },
      { c: 4, spec: { type: "num", val: report.totals.attendanceCompliancePct / 100, style: 5 } },
      { c: 5, spec: { type: "num", val: report.totals.activeVenuesCount, style: 4 } },
      { c: 6, spec: { type: "num", val: report.totals.totalSamplesLogged, style: 4 } },
    ],
  });

  // Stack Survey & Breakdown Tables on Columns A-D with Native Excel Charts anchored on Columns F-L!
  let curRow = 7;
  let chartIdx = 0;

  for (const ch of report.charts) {
    if (!ch.data || ch.data.length === 0) continue;

    execRows.push({
      r: curRow,
      ht: 22,
      cells: [{ c: 1, spec: { type: "str", val: ch.title.toUpperCase(), style: 7 } }],
    });
    execMerges.push(`A${curRow}:D${curRow}`);
    curRow++;

    execRows.push({
      r: curRow,
      ht: 22,
      cells: [
        { c: 1, spec: { type: "str", val: "Category / Option", style: 8 } },
        { c: 2, spec: { type: "str", val: "Responses", style: 9 } },
        { c: 3, spec: { type: "str", val: "Share %", style: 9 } },
        { c: 4, spec: { type: "str", val: "Distribution Bar", style: 8 } },
      ],
    });
    const tableStartRow = curRow + 1;
    curRow++;

    const totalForChart = ch.data.reduce((a, b) => a + b.count, 0);
    for (const item of ch.data) {
      execRows.push({
        r: curRow,
        ht: 20,
        cells: [
          { c: 1, spec: { type: "str", val: item.label, style: 11 } },
          { c: 2, spec: { type: "num", val: item.count, style: 12 } },
          { c: 3, spec: { type: "num", val: item.percentage / 100, style: 14 } },
          { c: 4, spec: { type: "str", val: unicodeBar(item.percentage), style: 10 } },
        ],
      });
      curRow++;
    }
    const tableEndRow = curRow - 1;

    execRows.push({
      r: curRow,
      ht: 22,
      cells: [
        { c: 1, spec: { type: "str", val: "TOTAL", style: 16 } },
        {
          c: 2,
          spec: {
            type: "formula",
            formula: `SUM(B${tableStartRow}:B${tableEndRow})`,
            cached: totalForChart,
            style: 17,
          },
        },
        { c: 3, spec: { type: "num", val: totalForChart > 0 ? 1 : 0, style: 18 } },
        { c: 4, spec: { type: "str", val: "", style: 16 } },
      ],
    });

    // Anchor a native Excel Chart beside this table (Cols F..L -> 0-based col 5..12)
    chartIdx++;
    const relId = `rId${chartIdx}`;
    const fileName = `xl/charts/chart${chartIdx}.xml`;
    const catFormula = `'Executive Charts'!$A$${tableStartRow}:$A$${tableEndRow}`;
    const valFormula = `'Executive Charts'!$B$${tableStartRow}:$B$${tableEndRow}`;
    const chartStartZeroRow = Math.max(0, tableStartRow - 3);
    const chartSpanRows = Math.max(10, ch.data.length + 4);
    const chartEndZeroRow = chartStartZeroRow + chartSpanRows;

    const chartXml =
      chartIdx === 1
        ? buildDoughnutChartXml({
            title: ch.title,
            seriesName: "Responses",
            catFormula,
            valFormula,
            items: ch.data.map((d) => ({ label: d.label, value: d.count, colorHex: d.colorHex })),
          })
        : buildHorizontalBarChartXml({
            title: ch.title,
            seriesName: "Responses",
            catFormula,
            valFormula,
            barColorHex: getPaletteHex(chartIdx - 1),
            axIdBase: 2000 + chartIdx * 10,
            items: ch.data.map((d) => ({ label: d.label, value: d.count, colorHex: d.colorHex })),
          });

    chartAnchors.push({
      relId,
      fileName,
      xml: chartXml,
      fromCol: 5,
      fromRow: chartStartZeroRow,
      toCol: 12,
      toRow: chartEndZeroRow,
    });

    // Ensure next table starts cleanly below the anchored chart so charts never overlap
    curRow = Math.max(curRow + 2, chartEndZeroRow + 2);
  }

  const sheet1Xml = buildWorksheetXml(
    {
      rows: execRows,
      colWidths: [34, 16, 14, 18, 4, 14, 14, 14, 14, 14, 14, 14],
      merges: execMerges,
      drawingRelId: chartAnchors.length > 0 ? "rId1" : undefined,
    },
    sst
  );

  // ── TAB 2: BY STATE & TERRITORY ──
  const stateRows: SheetBuildInput["rows"] = [
    {
      r: 1,
      ht: 26,
      cells: [{ c: 1, spec: { type: "str", val: `${report.campaignName} — Performance by State & Territory`, style: 1 } }],
    },
    {
      r: 2,
      ht: 22,
      cells: [
        { c: 1, spec: { type: "str", val: "Rank", style: 8 } },
        { c: 2, spec: { type: "str", val: "State / Territory", style: 8 } },
        { c: 3, spec: { type: "str", val: "Venues", style: 9 } },
        { c: 4, spec: { type: "str", val: "Verified Shifts", style: 9 } },
        { c: 5, spec: { type: "str", val: "Flagged Shifts", style: 9 } },
        { c: 6, spec: { type: "str", val: "Total Hours", style: 9 } },
        { c: 7, spec: { type: "str", val: "Respondents", style: 9 } },
        { c: 8, spec: { type: "str", val: "Consent %", style: 9 } },
        { c: 9, spec: { type: "str", val: "Samples Logged", style: 9 } },
      ],
    },
  ];
  let stRow = 3;
  for (const s of report.states) {
    stateRows.push({
      r: stRow,
      ht: 20,
      cells: [
        { c: 1, spec: { type: "num", val: s.rank, style: 12 } },
        { c: 2, spec: { type: "str", val: s.state, style: 11 } },
        { c: 3, spec: { type: "num", val: s.venuesCount, style: 12 } },
        { c: 4, spec: { type: "num", val: s.verifiedShifts, style: 12 } },
        { c: 5, spec: { type: "num", val: s.flaggedShifts, style: 12 } },
        { c: 6, spec: { type: "num", val: s.totalHours, style: 15 } },
        { c: 7, spec: { type: "num", val: s.respondents, style: 13 } },
        { c: 8, spec: { type: "num", val: s.consentRatePct / 100, style: 14 } },
        { c: 9, spec: { type: "num", val: s.samplesLogged, style: 12 } },
      ],
    });
    stRow++;
  }
  const stEnd = Math.max(3, stRow - 1);
  stateRows.push({
    r: stRow,
    ht: 22,
    cells: [
      { c: 1, spec: { type: "str", val: "", style: 16 } },
      { c: 2, spec: { type: "str", val: "GRAND TOTAL", style: 16 } },
      { c: 3, spec: { type: "formula", formula: `SUM(C3:C${stEnd})`, cached: report.totals.totalVenues, style: 17 } },
      { c: 4, spec: { type: "formula", formula: `SUM(D3:D${stEnd})`, cached: report.totals.verifiedShifts, style: 17 } },
      { c: 5, spec: { type: "formula", formula: `SUM(E3:E${stEnd})`, cached: report.totals.flaggedShifts, style: 17 } },
      { c: 6, spec: { type: "formula", formula: `SUM(F3:F${stEnd})`, cached: report.totals.totalHoursWorked, style: 17 } },
      { c: 7, spec: { type: "formula", formula: `SUM(G3:G${stEnd})`, cached: report.totals.totalRespondents, style: 17 } },
      { c: 8, spec: { type: "num", val: report.totals.consentRatePct / 100, style: 18 } },
      { c: 9, spec: { type: "formula", formula: `SUM(I3:I${stEnd})`, cached: report.totals.totalSamplesLogged, style: 17 } },
    ],
  });

  const sheet2Xml = buildWorksheetXml(
    {
      rows: stateRows,
      colWidths: [8, 26, 12, 16, 16, 14, 16, 14, 16],
      merges: ["A1:I1"],
      autoFilterRef: `A2:I${stEnd}`,
      freezeRow: 2,
    },
    sst
  );

  // ── TAB 3: ALL VENUES & BAs ──
  const venueRows: SheetBuildInput["rows"] = [
    {
      r: 1,
      ht: 26,
      cells: [{ c: 1, spec: { type: "str", val: `${report.campaignName} — All Venues & Field Officers`, style: 1 } }],
    },
    {
      r: 2,
      ht: 22,
      cells: [
        { c: 1, spec: { type: "str", val: "Rank", style: 8 } },
        { c: 2, spec: { type: "str", val: "Store Code", style: 8 } },
        { c: 3, spec: { type: "str", val: "Venue / Hospital", style: 8 } },
        { c: 4, spec: { type: "str", val: "State", style: 8 } },
        { c: 5, spec: { type: "str", val: "Field Officer (BA)", style: 8 } },
        { c: 6, spec: { type: "str", val: "Days Worked", style: 9 } },
        { c: 7, spec: { type: "str", val: "Days Flagged", style: 9 } },
        { c: 8, spec: { type: "str", val: "Total Hours", style: 9 } },
        { c: 9, spec: { type: "str", val: "Respondents", style: 9 } },
        { c: 10, spec: { type: "str", val: "Consent %", style: 9 } },
        { c: 11, spec: { type: "str", val: "Samples Logged", style: 9 } },
      ],
    },
  ];
  let vRow = 3;
  for (const v of report.venues) {
    venueRows.push({
      r: vRow,
      ht: 20,
      cells: [
        { c: 1, spec: { type: "num", val: v.rank, style: 12 } },
        { c: 2, spec: { type: "str", val: v.storeCode, style: 10 } },
        { c: 3, spec: { type: "str", val: v.venueName, style: 11 } },
        { c: 4, spec: { type: "str", val: v.state, style: 10 } },
        { c: 5, spec: { type: "str", val: v.baName, style: 10 } },
        { c: 6, spec: { type: "num", val: v.daysWorked, style: 12 } },
        { c: 7, spec: { type: "num", val: v.daysFlagged, style: 12 } },
        { c: 8, spec: { type: "num", val: v.totalHours, style: 15 } },
        { c: 9, spec: { type: "num", val: v.respondents, style: 13 } },
        { c: 10, spec: { type: "num", val: v.consentRatePct / 100, style: 14 } },
        { c: 11, spec: { type: "num", val: v.samplesLogged, style: 12 } },
      ],
    });
    vRow++;
  }
  const vEnd = Math.max(3, vRow - 1);
  venueRows.push({
    r: vRow,
    ht: 22,
    cells: [
      { c: 1, spec: { type: "str", val: "", style: 16 } },
      { c: 2, spec: { type: "str", val: "", style: 16 } },
      { c: 3, spec: { type: "str", val: "GRAND TOTAL", style: 16 } },
      { c: 4, spec: { type: "str", val: "", style: 16 } },
      { c: 5, spec: { type: "str", val: `${report.venues.length} Venues`, style: 16 } },
      { c: 6, spec: { type: "formula", formula: `SUM(F3:F${vEnd})`, cached: report.totals.verifiedShifts, style: 17 } },
      { c: 7, spec: { type: "formula", formula: `SUM(G3:G${vEnd})`, cached: report.totals.flaggedShifts, style: 17 } },
      { c: 8, spec: { type: "formula", formula: `SUM(H3:H${vEnd})`, cached: report.totals.totalHoursWorked, style: 17 } },
      { c: 9, spec: { type: "formula", formula: `SUM(I3:I${vEnd})`, cached: report.totals.totalRespondents, style: 17 } },
      { c: 10, spec: { type: "num", val: report.totals.consentRatePct / 100, style: 18 } },
      { c: 11, spec: { type: "formula", formula: `SUM(K3:K${vEnd})`, cached: report.totals.totalSamplesLogged, style: 17 } },
    ],
  });

  const sheet3Xml = buildWorksheetXml(
    {
      rows: venueRows,
      colWidths: [8, 22, 32, 16, 24, 14, 14, 13, 14, 13, 16],
      merges: ["A1:K1"],
      autoFilterRef: `A2:K${vEnd}`,
      freezeRow: 2,
    },
    sst
  );

  // ── TAB 4: ATTENDANCE MATRIX (Day-by-Day 1 / ! / 0 Payroll Grid) ──
  const dateCols = report.dateColumns;
  const totalMatrixCols = 4 + dateCols.length + 5;
  const lastMatrixColLetter = colLetter(totalMatrixCols);
  const matrixHeaderCells: Array<{ c: number; spec: CellSpec }> = [
    { c: 1, spec: { type: "str", val: "Store Code", style: 8 } },
    { c: 2, spec: { type: "str", val: "Venue / Hospital", style: 8 } },
    { c: 3, spec: { type: "str", val: "State", style: 8 } },
    { c: 4, spec: { type: "str", val: "BA Staff Name", style: 8 } },
  ];
  dateCols.forEach((d, idx) => {
    matrixHeaderCells.push({ c: 5 + idx, spec: { type: "str", val: d.slice(5), style: 9 } });
  });
  const sumBaseCol = 5 + dateCols.length;
  matrixHeaderCells.push(
    { c: sumBaseCol, spec: { type: "str", val: "Days Worked", style: 9 } },
    { c: sumBaseCol + 1, spec: { type: "str", val: "Days Flagged", style: 9 } },
    { c: sumBaseCol + 2, spec: { type: "str", val: "Days Absent", style: 9 } },
    { c: sumBaseCol + 3, spec: { type: "str", val: "Total Hours", style: 9 } },
    { c: sumBaseCol + 4, spec: { type: "str", val: "Total Samples", style: 9 } }
  );

  const matrixRows: SheetBuildInput["rows"] = [
    {
      r: 1,
      ht: 26,
      cells: [
        {
          c: 1,
          spec: {
            type: "str",
            val: `${report.campaignName} — Attendance & Payroll Matrix (${report.startDate} to ${report.endDate})  |  1 = Verified, ! = Flagged, 0 = Absent`,
            style: 1,
          },
        },
      ],
    },
    { r: 2, ht: 22, cells: matrixHeaderCells },
  ];

  let mRow = 3;
  for (const v of report.venues) {
    const cells: Array<{ c: number; spec: CellSpec }> = [
      { c: 1, spec: { type: "str", val: v.storeCode, style: 10 } },
      { c: 2, spec: { type: "str", val: v.venueName, style: 11 } },
      { c: 3, spec: { type: "str", val: v.state, style: 10 } },
      { c: 4, spec: { type: "str", val: v.baName, style: 10 } },
    ];
    dateCols.forEach((d, idx) => {
      const code = v.perDateStatus[d] || "0";
      if (code === "1") {
        cells.push({ c: 5 + idx, spec: { type: "num", val: 1, style: 19 } });
      } else if (code === "!") {
        cells.push({ c: 5 + idx, spec: { type: "str", val: "!", style: 10 } });
      } else {
        cells.push({ c: 5 + idx, spec: { type: "num", val: 0, style: 12 } });
      }
    });
    cells.push(
      { c: sumBaseCol, spec: { type: "num", val: v.daysWorked, style: 13 } },
      { c: sumBaseCol + 1, spec: { type: "num", val: v.daysFlagged, style: 12 } },
      { c: sumBaseCol + 2, spec: { type: "num", val: v.daysAbsent, style: 12 } },
      { c: sumBaseCol + 3, spec: { type: "num", val: v.totalHours, style: 15 } },
      { c: sumBaseCol + 4, spec: { type: "num", val: v.samplesLogged, style: 13 } }
    );
    matrixRows.push({ r: mRow, ht: 20, cells });
    mRow++;
  }
  const mEnd = Math.max(3, mRow - 1);
  const wCol = colLetter(sumBaseCol);
  const fCol = colLetter(sumBaseCol + 1);
  const aCol = colLetter(sumBaseCol + 2);
  const hCol = colLetter(sumBaseCol + 3);
  const sCol = colLetter(sumBaseCol + 4);
  const matrixTotalCells: Array<{ c: number; spec: CellSpec }> = [
    { c: 1, spec: { type: "str", val: "", style: 16 } },
    { c: 2, spec: { type: "str", val: "GRAND TOTAL", style: 16 } },
    { c: 3, spec: { type: "str", val: "", style: 16 } },
    { c: 4, spec: { type: "str", val: `${report.venues.length} Venues`, style: 16 } },
  ];
  dateCols.forEach((_, idx) => {
    matrixTotalCells.push({ c: 5 + idx, spec: { type: "str", val: "", style: 16 } });
  });
  matrixTotalCells.push(
    { c: sumBaseCol, spec: { type: "formula", formula: `SUM(${wCol}3:${wCol}${mEnd})`, cached: report.totals.verifiedShifts, style: 17 } },
    { c: sumBaseCol + 1, spec: { type: "formula", formula: `SUM(${fCol}3:${fCol}${mEnd})`, cached: report.totals.flaggedShifts, style: 17 } },
    { c: sumBaseCol + 2, spec: { type: "formula", formula: `SUM(${aCol}3:${aCol}${mEnd})`, style: 17 } },
    { c: sumBaseCol + 3, spec: { type: "formula", formula: `SUM(${hCol}3:${hCol}${mEnd})`, cached: report.totals.totalHoursWorked, style: 17 } },
    { c: sumBaseCol + 4, spec: { type: "formula", formula: `SUM(${sCol}3:${sCol}${mEnd})`, cached: report.totals.totalSamplesLogged, style: 17 } }
  );
  matrixRows.push({ r: mRow, ht: 22, cells: matrixTotalCells });

  const sheet4Xml = buildWorksheetXml(
    {
      rows: matrixRows,
      colWidths: [20, 30, 14, 22, ...dateCols.map(() => 7), 13, 13, 13, 12, 14],
      merges: [`A1:${lastMatrixColLetter}1`],
      autoFilterRef: `A2:${lastMatrixColLetter}${mEnd}`,
      freezeRow: 2,
    },
    sst
  );

  // ── PACKAGE ALL OPENXML PARTS INTO A SINGLE .XLSX ZIP BUFFER ──
  const chartOverrides = chartAnchors
    .map(
      (a) =>
        `<Override PartName="/${a.fileName}" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>`
    )
    .join("");
  const drawingOverride =
    chartAnchors.length > 0
      ? `<Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`
      : "";

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet3.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet4.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  <Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>
  ${drawingOverride}
  ${chartOverrides}
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Executive Charts" sheetId="1" r:id="rId1"/>
    <sheet name="By State &amp; Territory" sheetId="2" r:id="rId2"/>
    <sheet name="All Venues &amp; BAs" sheetId="3" r:id="rId3"/>
    <sheet name="Attendance Matrix" sheetId="4" r:id="rId4"/>
  </sheets>
</workbook>`;

  const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/>
  <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet4.xml"/>
  <Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId6" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>
</Relationships>`;

  const zipEntries: Array<{ name: string; content: string | Buffer }> = [
    { name: "[Content_Types].xml", content: contentTypesXml },
    { name: "_rels/.rels", content: rootRelsXml },
    { name: "xl/workbook.xml", content: workbookXml },
    { name: "xl/_rels/workbook.xml.rels", content: workbookRelsXml },
    { name: "xl/styles.xml", content: buildStylesXml() },
    { name: "xl/sharedStrings.xml", content: sst.toXml() },
    { name: "xl/worksheets/sheet1.xml", content: sheet1Xml },
    { name: "xl/worksheets/sheet2.xml", content: sheet2Xml },
    { name: "xl/worksheets/sheet3.xml", content: sheet3Xml },
    { name: "xl/worksheets/sheet4.xml", content: sheet4Xml },
  ];

  if (chartAnchors.length > 0) {
    const sheet1RelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/>
</Relationships>`;

    const drawingRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${chartAnchors
    .map(
      (a) =>
        `<Relationship Id="${a.relId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../${a.fileName.replace(/^xl\//, "")}"/>`
    )
    .join("")}
</Relationships>`;

    zipEntries.push(
      { name: "xl/worksheets/_rels/sheet1.xml.rels", content: sheet1RelsXml },
      { name: "xl/drawings/drawing1.xml", content: buildDrawingXml(chartAnchors) },
      { name: "xl/drawings/_rels/drawing1.xml.rels", content: drawingRelsXml }
    );
    for (const a of chartAnchors) {
      zipEntries.push({ name: a.fileName, content: a.xml });
    }
  }

  return createZipBuffer(zipEntries);
}

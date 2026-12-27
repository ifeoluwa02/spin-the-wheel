import crypto from "node:crypto";
import zlib from "node:zlib";
import { NIGERIAN_STATES, type StoreLocation } from "../types";
import { colLetter, createZipBuffer } from "./analytics-xlsx";

const WEAK_PINS = new Set([
  "0000",
  "1111",
  "2222",
  "3333",
  "4444",
  "5555",
  "6666",
  "7777",
  "8888",
  "9999",
  "1234",
  "4321",
  "0123",
  "2345",
  "3456",
  "4567",
  "5678",
  "6789",
  "1212",
  "2121",
  "1010",
  "2024",
  "2025",
  "2026",
  "2027",
]);

const STATE_ALIASES: Record<string, string> = {
  abuja: "FCT (Abuja)",
  fct: "FCT (Abuja)",
  "fct abuja": "FCT (Abuja)",
  "fct (abuja)": "FCT (Abuja)",
  "federal capital territory": "FCT (Abuja)",
  ph: "Rivers",
  "port harcourt": "Rivers",
  portharcourt: "Rivers",
  "akwa-ibom": "Akwa Ibom",
  "cross-river": "Cross River",
  nassarawa: "Nasarawa",
};

/** Sanitizes a store code into a clean lowercase URL slug */
export function sanitizeStoreCode(raw: string): string {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Normalizes Nigerian state names (e.g. "ABUJA" -> "FCT (Abuja)", "LAGOS STATE" -> "Lagos") */
export function normalizeNigerianState(raw?: string): string {
  const cleaned = String(raw || "")
    .trim()
    .replace(/\s+/g, " ");
  if (!cleaned) return "";

  const lower = cleaned.toLowerCase().replace(/\s+state$/i, "").trim();
  if (STATE_ALIASES[lower]) return STATE_ALIASES[lower];

  const exact = NIGERIAN_STATES.find((s) => s.toLowerCase() === lower);
  if (exact) return exact;

  const partial = NIGERIAN_STATES.find(
    (s) => s.toLowerCase().includes(lower) || lower.includes(s.toLowerCase())
  );
  if (partial) return partial;

  // Return title-cased fallback if it's a custom/international region
  return cleaned
    .split(" ")
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1).toLowerCase() : ""))
    .join(" ");
}

/** Generates a cryptographically random 4-digit PIN avoiding weak/duplicate PINs */
export function generateUniqueRandomPin(usedPins: Set<string>): string {
  for (let attempt = 0; attempt < 500; attempt++) {
    const n = crypto.randomInt(1000, 10000);
    const pin = String(n);
    if (!WEAK_PINS.has(pin) && !usedPins.has(pin)) {
      usedPins.add(pin);
      return pin;
    }
  }
  const fallback = String(crypto.randomInt(1000, 10000));
  usedPins.add(fallback);
  return fallback;
}

/** Cleans branch/city text when building a store code (e.g. removes duplicate ", Abuja" suffix) */
function buildSuggestedStoreCode(name: string, city: string, state: string): string {
  const cleanName = name.trim();
  let cleanCity = city.trim();

  if (cleanCity && state) {
    const stateKeywords =
      state === "FCT (Abuja)" ? ["abuja", "fct"] : [state.toLowerCase()];
    for (const kw of stateKeywords) {
      const trailingRe = new RegExp(`[,\\s-]+${kw}$`, "i");
      const stripped = cleanCity.replace(trailingRe, "").trim();
      if (stripped.length >= 2) {
        cleanCity = stripped;
      }
    }
  }

  if (cleanCity && cleanName.toLowerCase().includes(cleanCity.toLowerCase())) {
    return sanitizeStoreCode(cleanName);
  }
  return sanitizeStoreCode(cleanCity ? `${cleanName} ${cleanCity}` : cleanName);
}

// ─────────────────────────────────────────────────────────────────────────────
// Pure-Node .xlsx & .csv Readers (handles merged cells & messy client sheets)
// ─────────────────────────────────────────────────────────────────────────────
function readZipEntries(buf: Buffer): Map<string, Buffer> {
  const entries = new Map<string, Buffer>();
  let eocdOffset = -1;
  const minOffset = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error("Invalid .xlsx file (not a valid ZIP archive).");
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  let pos = cdOffset;

  for (let i = 0; i < totalEntries; i++) {
    if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== 0x02014b50) break;
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localOffset = buf.readUInt32LE(pos + 42);
    const name = buf.toString("utf8", pos + 46, pos + 46 + nameLen);
    pos += 46 + nameLen + extraLen + commentLen;

    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) {
      continue;
    }
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const compressedSlice = buf.subarray(dataStart, dataStart + compSize);

    if (method === 0) {
      entries.set(name, Buffer.from(compressedSlice));
    } else if (method === 8) {
      entries.set(name, zlib.inflateRawSync(compressedSlice));
    }
  }

  return entries;
}

function xmlUnescape(str: string): string {
  return str
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)));
}

function colLettersToIndex(letters: string): number {
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

function parseCellRef(ref: string): { row: number; col: number } | null {
  const m = /^([A-Z]+)(\d+)$/i.exec(ref.trim());
  if (!m) return null;
  return {
    col: colLettersToIndex(m[1].toUpperCase()),
    row: parseInt(m[2], 10) - 1,
  };
}

function parseSharedStringsXml(xml: string): string[] {
  const strings: string[] = [];
  const siRegex = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let siMatch: RegExpExecArray | null;
  while ((siMatch = siRegex.exec(xml)) !== null) {
    const inner = siMatch[1];
    const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
    let combined = "";
    let tMatch: RegExpExecArray | null;
    while ((tMatch = tRegex.exec(inner)) !== null) {
      combined += xmlUnescape(tMatch[1]);
    }
    strings.push(combined);
  }
  return strings;
}

/** Parses the first worksheet of an .xlsx buffer into a dense 2D string grid, expanding single-column vertical merges */
export function parseXlsxRows(buffer: Buffer): string[][] {
  const entries = readZipEntries(buffer);

  const sstBuf = entries.get("xl/sharedStrings.xml");
  const sharedStrings = sstBuf ? parseSharedStringsXml(sstBuf.toString("utf8")) : [];

  let sheetPath = "xl/worksheets/sheet1.xml";
  const wbBuf = entries.get("xl/workbook.xml");
  const wbRelsBuf = entries.get("xl/_rels/workbook.xml.rels");
  if (wbBuf && wbRelsBuf) {
    const firstSheetMatch = /<sheet\b[^>]*r:id="([^"]+)"/.exec(wbBuf.toString("utf8"));
    if (firstSheetMatch) {
      const relId = firstSheetMatch[1];
      const relsXml = wbRelsBuf.toString("utf8");
      const relRegex = new RegExp(
        `<Relationship\\b[^>]*Id="${relId}"[^>]*Target="([^"]+)"|<Relationship\\b[^>]*Target="([^"]+)"[^>]*Id="${relId}"`
      );
      const relMatch = relRegex.exec(relsXml);
      const target = relMatch?.[1] || relMatch?.[2];
      if (target) {
        const normalized = target.replace(/^\/+/, "");
        const candidate = normalized.startsWith("xl/") ? normalized : `xl/${normalized}`;
        if (entries.has(candidate)) sheetPath = candidate;
      }
    }
  }

  const sheetBuf = entries.get(sheetPath);
  if (!sheetBuf) {
    throw new Error("Could not locate worksheet data inside the .xlsx file.");
  }

  const xml = sheetBuf.toString("utf8");
  const cellGrid = new Map<string, string>();
  let maxRow = 0;
  let maxCol = 0;

  const cellRegex = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
  let cellMatch: RegExpExecArray | null;
  while ((cellMatch = cellRegex.exec(xml)) !== null) {
    const attrs = cellMatch[1];
    const body = cellMatch[2] || "";

    const refMatch = /\br="([A-Z]+\d+)"/i.exec(attrs);
    if (!refMatch) continue;
    const pos = parseCellRef(refMatch[1]);
    if (!pos) continue;

    const typeMatch = /\bt="([^"]+)"/.exec(attrs);
    const cellType = typeMatch ? typeMatch[1] : "";

    let value = "";
    if (cellType === "s") {
      const vMatch = /<v>([\s\S]*?)<\/v>/.exec(body);
      const idx = vMatch ? parseInt(vMatch[1].trim(), 10) : NaN;
      value = Number.isFinite(idx) && sharedStrings[idx] !== undefined ? sharedStrings[idx] : "";
    } else if (cellType === "inlineStr") {
      const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
      let tMatch: RegExpExecArray | null;
      while ((tMatch = tRegex.exec(body)) !== null) {
        value += xmlUnescape(tMatch[1]);
      }
    } else if (cellType === "str") {
      const vMatch = /<v>([\s\S]*?)<\/v>/.exec(body);
      value = vMatch ? xmlUnescape(vMatch[1]) : "";
    } else if (cellType === "b") {
      const vMatch = /<v>([\s\S]*?)<\/v>/.exec(body);
      value = vMatch && vMatch[1].trim() === "1" ? "TRUE" : "FALSE";
    } else {
      const vMatch = /<v>([\s\S]*?)<\/v>/.exec(body);
      value = vMatch ? xmlUnescape(vMatch[1]) : "";
    }

    const trimmed = value.trim();
    if (trimmed !== "") {
      cellGrid.set(`${pos.row}:${pos.col}`, trimmed);
      if (pos.row > maxRow) maxRow = pos.row;
      if (pos.col > maxCol) maxCol = pos.col;
    }
  }

  // Expand single-column vertical merges (e.g. merged LAGOS/ABUJA State cells)
  const mergeRegex = /<mergeCell\b[^>]*ref="([A-Z]+\d+):([A-Z]+\d+)"/gi;
  let mergeMatch: RegExpExecArray | null;
  while ((mergeMatch = mergeRegex.exec(xml)) !== null) {
    const start = parseCellRef(mergeMatch[1]);
    const end = parseCellRef(mergeMatch[2]);
    if (!start || !end) continue;
    const topLeftVal = cellGrid.get(`${start.row}:${start.col}`);
    if (!topLeftVal) continue;

    if (start.col === end.col && end.row > start.row) {
      for (let r = start.row; r <= end.row; r++) {
        if (!cellGrid.has(`${r}:${start.col}`)) {
          cellGrid.set(`${r}:${start.col}`, topLeftVal);
        }
        if (r > maxRow) maxRow = r;
      }
    }
  }

  if (cellGrid.size === 0) return [];

  const result: string[][] = [];
  for (let r = 0; r <= maxRow; r++) {
    const row: string[] = [];
    for (let c = 0; c <= maxCol; c++) {
      row.push(cellGrid.get(`${r}:${c}`) || "");
    }
    result.push(row);
  }
  return result;
}

/** RFC-4180 CSV/TSV parser supporting quoted commas, newlines, and UTF-8 BOM */
export function parseCsvRows(rawText: string): string[][] {
  const text = rawText.replace(/^\uFEFF/, "");
  const firstLine = text.split(/\r?\n/).find((l) => l.trim().length > 0) || "";
  const delimiter =
    firstLine.includes("\t") && !firstLine.includes(",") ? "\t" : ",";

  const rows: string[][] = [];
  let currentRow: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      currentRow.push(field.trim());
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      currentRow.push(field.trim());
      rows.push(currentRow);
      currentRow = [];
      field = "";
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || currentRow.length > 0) {
    currentRow.push(field.trim());
    rows.push(currentRow);
  }

  return rows;
}

// ─────────────────────────────────────────────────────────────────────────────
// Smart Column Detection & Row Normalization (Template + Raw Client Sheets)
// ─────────────────────────────────────────────────────────────────────────────
export interface ParsedStoreImportRow {
  rowNumber: number;
  name: string;
  city: string;
  state: string;
  code: string;
  pin: string;
  codeAutoGenerated: boolean;
  pinAutoGenerated: boolean;
  status: "ready" | "duplicate" | "warning";
  note?: string;
}

export interface StoreImportParseResult {
  rows: ParsedStoreImportRow[];
  detectedHeaders: {
    headerRowIndex: number;
    stateCol: number;
    nameCol: number;
    cityCol: number;
    codeCol: number;
    pinCol: number;
  };
  warnings: string[];
  summary: {
    totalParsed: number;
    readyCount: number;
    duplicateCount: number;
    warningCount: number;
  };
}

function detectColumns(rows: string[][]) {
  let headerRowIndex = -1;
  let stateCol = -1;
  let nameCol = -1;
  let cityCol = -1;
  let codeCol = -1;
  let pinCol = -1;

  const scanLimit = Math.min(rows.length, 10);
  let nonEmptyRowsSeen = 0;

  for (let r = 0; r < rows.length && nonEmptyRowsSeen < scanLimit; r++) {
    const row = rows[r];
    const nonEmpty = row.filter((c) => c.trim() !== "");
    if (nonEmpty.length === 0) continue;
    nonEmptyRowsSeen++;
    if (nonEmpty.length < 2) continue;

    let candState = -1;
    let candName = -1;
    let candCity = -1;
    let candCode = -1;
    let candPin = -1;
    const locationCols: number[] = [];

    row.forEach((cell, idx) => {
      const h = cell.trim().toLowerCase();
      if (!h) return;

      if (
        /\b(outlet|store\s*name|store\s*\/\s*chain|chain|supermarket|retailer|shop\s*name|ba\s*name|merchant)\b/.test(
          h
        ) ||
        h === "store" ||
        h === "name"
      ) {
        if (candName === -1) candName = idx;
      } else if (/\b(state|region|territory)\b/.test(h)) {
        if (candState === -1) candState = idx;
      } else if (/\b(branch|city|area|address|lga|zone)\b/.test(h)) {
        if (candCity === -1) candCity = idx;
      } else if (/\b(code|slug|store\s*id)\b/.test(h)) {
        if (candCode === -1) candCode = idx;
      } else if (/\b(pin|passcode|password)\b/.test(h)) {
        if (candPin === -1) candPin = idx;
      } else if (/\blocation\b/.test(h)) {
        locationCols.push(idx);
      }
    });

    // Handle raw client sheets where BOTH State and Branch columns are named "Location"
    if (locationCols.length >= 2) {
      if (candState === -1) candState = locationCols[0];
      if (candCity === -1) candCity = locationCols[locationCols.length - 1];
    } else if (locationCols.length === 1) {
      if (candCity === -1 && candState !== -1) {
        candCity = locationCols[0];
      } else if (candState === -1 && candCity !== -1) {
        candState = locationCols[0];
      } else if (candName !== -1) {
        if (locationCols[0] < candName) candState = locationCols[0];
        else candCity = locationCols[0];
      }
    }

    if (candName !== -1 && (candCity !== -1 || candState !== -1)) {
      headerRowIndex = r;
      stateCol = candState;
      nameCol = candName;
      cityCol = candCity;
      codeCol = candCode;
      pinCol = candPin;
      break;
    }
  }

  // Fallback positional mapping if no explicit header row was found
  if (headerRowIndex === -1) {
    stateCol = 0;
    nameCol = 1;
    cityCol = 2;
    codeCol = 3;
    pinCol = 4;
  }

  return { headerRowIndex, stateCol, nameCol, cityCol, codeCol, pinCol };
}

export function parseStoreImportRows(
  rows: string[][],
  existingStores: StoreLocation[] = []
): StoreImportParseResult {
  const detectedHeaders = detectColumns(rows);
  const { headerRowIndex, stateCol, nameCol, cityCol, codeCol, pinCol } = detectedHeaders;

  const existingCodes = new Set<string>();
  const usedPins = new Set<string>();
  for (const s of existingStores) {
    if (s.code) existingCodes.add(s.code.trim().toLowerCase());
    if (s.pin) usedPins.add(s.pin.trim());
  }

  const batchCodes = new Set<string>();
  const parsed: ParsedStoreImportRow[] = [];
  const warnings: string[] = [];

  let lastSeenState = "";
  const startIndex = headerRowIndex >= 0 ? headerRowIndex + 1 : 0;

  for (let r = startIndex; r < rows.length; r++) {
    const row = rows[r] || [];
    const rawState = stateCol >= 0 ? (row[stateCol] || "").trim() : "";
    const rawName = nameCol >= 0 ? (row[nameCol] || "").trim() : "";
    const rawCity = cityCol >= 0 ? (row[cityCol] || "").trim() : "";
    const rawCode = codeCol >= 0 ? (row[codeCol] || "").trim() : "";
    const rawPin = pinCol >= 0 ? (row[pinCol] || "").trim() : "";

    if (!rawState && !rawName && !rawCity) continue;

    // Standalone state divider row (e.g. "ABUJA")
    if (rawState && !rawName && !rawCity) {
      lastSeenState = normalizeNigerianState(rawState);
      continue;
    }

    if (!rawName) continue;

    // Skip repeated header rows inside long sheets
    if (/^(name of outlet|store \/ chain name|store name)$/i.test(rawName)) continue;

    const resolvedState = rawState
      ? normalizeNigerianState(rawState)
      : lastSeenState;
    if (rawState) {
      lastSeenState = resolvedState;
    }

    const codeAutoGenerated = !rawCode;
    let baseCode = rawCode
      ? sanitizeStoreCode(rawCode)
      : buildSuggestedStoreCode(rawName, rawCity, resolvedState);
    if (!baseCode) baseCode = `store-${r + 1}`;

    let finalCode = baseCode;
    let status: "ready" | "duplicate" | "warning" = "ready";
    let note: string | undefined;

    if (existingCodes.has(finalCode)) {
      status = "duplicate";
      note = `Code "${finalCode}" already exists in this campaign`;
    } else if (batchCodes.has(finalCode)) {
      let suffix = 2;
      while (
        batchCodes.has(`${baseCode}-${suffix}`) ||
        existingCodes.has(`${baseCode}-${suffix}`)
      ) {
        suffix++;
      }
      finalCode = `${baseCode}-${suffix}`;
      status = "warning";
      note = `Duplicate branch name in sheet — code adjusted to "${finalCode}"`;
    }

    batchCodes.add(finalCode);

    let pinAutoGenerated = false;
    let finalPin = rawPin;
    if (!finalPin) {
      finalPin = generateUniqueRandomPin(usedPins);
      pinAutoGenerated = true;
    } else {
      usedPins.add(finalPin);
    }

    if (
      status === "ready" &&
      resolvedState &&
      !NIGERIAN_STATES.includes(resolvedState as (typeof NIGERIAN_STATES)[number])
    ) {
      status = "warning";
      note = `Unrecognized state "${resolvedState}" — verify before importing`;
    }

    parsed.push({
      rowNumber: r + 1,
      name: rawName,
      city: rawCity,
      state: resolvedState,
      code: finalCode,
      pin: finalPin,
      codeAutoGenerated,
      pinAutoGenerated,
      status,
      note,
    });
  }

  if (parsed.length === 0) {
    warnings.push(
      "No store rows were found. Make sure your file has columns for State, Store/Outlet Name, and Branch/Location."
    );
  }

  return {
    rows: parsed,
    detectedHeaders,
    warnings,
    summary: {
      totalParsed: parsed.length,
      readyCount: parsed.filter((x) => x.status === "ready").length,
      duplicateCount: parsed.filter((x) => x.status === "duplicate").length,
      warningCount: parsed.filter((x) => x.status === "warning").length,
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Pure-OpenXML .xlsx Generators: Downloadable Template & Credentials Export
// ─────────────────────────────────────────────────────────────────────────────
function xmlEsc(val: string | number): string {
  return String(val)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function buildSimpleXlsx(
  sheets: Array<{
    name: string;
    colWidths: number[];
    merges?: string[];
    freezeRow?: number;
    rows: Array<{ r: number; ht?: number; cells: Array<{ c: number; val: string; style: number }> }>;
  }>
): Buffer {
  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="5">
    <font><sz val="10"/><color rgb="FF1E293B"/><name val="Calibri"/></font>
    <font><b/><sz val="14"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
    <font><sz val="9.5"/><color rgb="FFCCFBF1"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FF0F172A"/><name val="Consolas"/></font>
  </fonts>
  <fills count="5">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF0F172A"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF0D9488"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFF8FAFC"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFCBD5E1"/></left>
      <right style="thin"><color rgb="FFCBD5E1"/></right>
      <top style="thin"><color rgb="FFCBD5E1"/></top>
      <bottom style="thin"><color rgb="FFCBD5E1"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="6">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="0" fontId="2" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="0" fontId="3" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="49" fontId="4" fillId="4" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
  </cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

  const sharedList: string[] = [];
  const sharedMap = new Map<string, number>();
  const getSst = (s: string) => {
    const existing = sharedMap.get(s);
    if (existing !== undefined) return existing;
    const id = sharedList.length;
    sharedList.push(s);
    sharedMap.set(s, id);
    return id;
  };

  const sheetXmls = sheets.map((sheet) => {
    const pane = sheet.freezeRow
      ? `<sheetViews><sheetView workbookViewId="0"><pane ySplit="${sheet.freezeRow}" topLeftCell="A${sheet.freezeRow + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`
      : `<sheetViews><sheetView workbookViewId="0" showGridLines="1"/></sheetViews>`;

    const cols = `<cols>${sheet.colWidths
      .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
      .join("")}</cols>`;

    const rowsXml = sheet.rows
      .map((row) => {
        const ht = row.ht ? ` ht="${row.ht}" customHeight="1"` : "";
        const cells = row.cells
          .map((cell) => {
            const ref = `${colLetter(cell.c)}${row.r}`;
            const idx = getSst(cell.val);
            return `<c r="${ref}" s="${cell.style}" t="s"><v>${idx}</v></c>`;
          })
          .join("");
        return `<row r="${row.r}"${ht}>${cells}</row>`;
      })
      .join("");

    const merges =
      sheet.merges && sheet.merges.length > 0
        ? `<mergeCells count="${sheet.merges.length}">${sheet.merges
            .map((m) => `<mergeCell ref="${m}"/>`)
            .join("")}</mergeCells>`
        : "";

    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  ${pane}
  <sheetFormatPr defaultRowHeight="20"/>
  ${cols}
  <sheetData>${rowsXml}</sheetData>
  ${merges}
  <pageMargins left="0.5" right="0.5" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>
</worksheet>`;
  });

  const sstXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${sharedList.length}" uniqueCount="${sharedList.length}">${sharedList
    .map((s) => `<si><t xml:space="preserve">${xmlEsc(s)}</t></si>`)
    .join("")}</sst>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>${sheets
    .map((s, idx) => `<sheet name="${xmlEsc(s.name)}" sheetId="${idx + 1}" r:id="rId${idx + 1}"/>`)
    .join("")}</sheets>
</workbook>`;

  const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${sheets
    .map(
      (_, idx) =>
        `<Relationship Id="rId${idx + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${idx + 1}.xml"/>`
    )
    .join("")}
  <Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rIdSst" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>
</Relationships>`;

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  <Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>
  ${sheets
    .map(
      (_, idx) =>
        `<Override PartName="/xl/worksheets/sheet${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    )
    .join("")}
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  return createZipBuffer([
    { name: "[Content_Types].xml", content: contentTypesXml },
    { name: "_rels/.rels", content: rootRelsXml },
    { name: "xl/workbook.xml", content: workbookXml },
    { name: "xl/_rels/workbook.xml.rels", content: workbookRelsXml },
    { name: "xl/styles.xml", content: stylesXml },
    { name: "xl/sharedStrings.xml", content: sstXml },
    ...sheetXmls.map((xml, idx) => ({
      name: `xl/worksheets/sheet${idx + 1}.xml`,
      content: xml,
    })),
  ]);
}

/** Generates a clean downloadable .xlsx store seed template */
export function buildStoreImportTemplateXlsx(campaignName: string): Buffer {
  const sampleRows = [
    ["Lagos", "Jendol", "Egbeda", "", ""],
    ["Lagos", "Justrite", "Bariga", "", ""],
    ["FCT (Abuja)", "Next Cash", "Kado-Kuchi", "", ""],
  ];

  return buildSimpleXlsx([
    {
      name: "Stores Template",
      colWidths: [18, 26, 28, 30, 26],
      merges: ["A1:E1", "A2:E2"],
      freezeRow: 4,
      rows: [
        {
          r: 1,
          ht: 26,
          cells: [
            { c: 1, val: `${campaignName || "Campaign"} — Bulk Store Upload Template`, style: 1 },
            { c: 2, val: "", style: 1 },
            { c: 3, val: "", style: 1 },
            { c: 4, val: "", style: 1 },
            { c: 5, val: "", style: 1 },
          ],
        },
        {
          r: 2,
          ht: 20,
          cells: [
            {
              c: 1,
              val: "Leave Store Code & Access PIN blank to auto-generate unique slugs and random 4-digit PINs. Replace the 3 sample rows below.",
              style: 2,
            },
            { c: 2, val: "", style: 2 },
            { c: 3, val: "", style: 2 },
            { c: 4, val: "", style: 2 },
            { c: 5, val: "", style: 2 },
          ],
        },
        {
          r: 4,
          ht: 24,
          cells: [
            { c: 1, val: "State", style: 3 },
            { c: 2, val: "Store / Chain Name", style: 3 },
            { c: 3, val: "Branch / City", style: 3 },
            { c: 4, val: "Store Code (Optional)", style: 3 },
            { c: 5, val: "Access PIN (Optional)", style: 3 },
          ],
        },
        ...sampleRows.map((vals, idx) => ({
          r: 5 + idx,
          ht: 21,
          cells: vals.map((v, cIdx) => ({
            c: cIdx + 1,
            val: v,
            style: cIdx >= 3 ? 5 : 4,
          })),
        })),
      ],
    },
    {
      name: "Valid Nigerian States",
      colWidths: [24],
      freezeRow: 1,
      rows: [
        { r: 1, ht: 22, cells: [{ c: 1, val: "Accepted State Values", style: 3 }] },
        ...NIGERIAN_STATES.map((st, idx) => ({
          r: 2 + idx,
          ht: 19,
          cells: [{ c: 1, val: st, style: 4 }],
        })),
      ],
    },
  ]);
}

/** Generates a styled .xlsx credentials workbook for newly imported stores */
export function buildImportedCredentialsXlsx(params: {
  campaignId: string;
  campaignName: string;
  origin: string;
  stores: StoreLocation[];
}): Buffer {
  const baseUrl = params.origin.replace(/\/+$/, "");
  const formattedDate = new Date().toLocaleString("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Africa/Lagos",
  });

  return buildSimpleXlsx([
    {
      name: "Store Credentials",
      colWidths: [6, 16, 22, 24, 24, 14, 12, 52, 54, 50],
      merges: ["A1:J1", "A2:J2"],
      freezeRow: 4,
      rows: [
        {
          r: 1,
          ht: 26,
          cells: [
            { c: 1, val: `${params.campaignName} — Imported Store Codes, PINs & Links`, style: 1 },
            ...Array.from({ length: 9 }, (_, i) => ({ c: i + 2, val: "", style: 1 })),
          ],
        },
        {
          r: 2,
          ht: 20,
          cells: [
            {
              c: 1,
              val: `${params.stores.length} store(s) imported  |  Generated: ${formattedDate} WAT  |  Confidential Field Access Sheet`,
              style: 2,
            },
            ...Array.from({ length: 9 }, (_, i) => ({ c: i + 2, val: "", style: 2 })),
          ],
        },
        {
          r: 4,
          ht: 24,
          cells: [
            { c: 1, val: "#", style: 3 },
            { c: 2, val: "State", style: 3 },
            { c: 3, val: "Store / Chain", style: 3 },
            { c: 4, val: "Branch / City", style: 3 },
            { c: 5, val: "Store Code", style: 3 },
            { c: 6, val: "Access PIN", style: 3 },
            { c: 7, val: "Status", style: 3 },
            { c: 8, val: "Store Wheel Link", style: 3 },
            { c: 9, val: "BA Kiosk Link", style: 3 },
            { c: 10, val: "TV Display Link", style: 3 },
          ],
        },
        ...params.stores.map((s, idx) => {
          const wheelUrl = `${baseUrl}/?c=${encodeURIComponent(params.campaignId)}&store=${encodeURIComponent(s.code)}`;
          const kioskUrl = `${baseUrl}/kiosk?c=${encodeURIComponent(params.campaignId)}&store=${encodeURIComponent(s.code)}`;
          const tvUrl = `${baseUrl}/tv?c=${encodeURIComponent(params.campaignId)}&store=${encodeURIComponent(s.code)}`;
          return {
            r: 5 + idx,
            ht: 21,
            cells: [
              { c: 1, val: String(idx + 1), style: 4 },
              { c: 2, val: s.state || "—", style: 4 },
              { c: 3, val: s.name, style: 4 },
              { c: 4, val: s.city || "—", style: 4 },
              { c: 5, val: s.code, style: 5 },
              { c: 6, val: s.pin || "", style: 5 },
              { c: 7, val: s.active !== false ? "Active" : "Paused", style: 4 },
              { c: 8, val: wheelUrl, style: 4 },
              { c: 9, val: kioskUrl, style: 4 },
              { c: 10, val: tvUrl, style: 4 },
            ],
          };
        }),
      ],
    },
  ]);
}

#!/usr/bin/env node
/**
 * Unit tests for Bulk Store Excel/CSV Template, Parser & Credentials Export.
 * Compiles TypeScript sources into a temp dir so Node runs cleanly against
 * exact production code (no path-alias hacks or extra deps).
 * Run: node scripts/test-store-import.mjs
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const projectRoot = path.resolve(import.meta.dirname, "..");
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "store-import-test-"));

try {
  const tsconfigPath = path.join(outDir, "tsconfig.json");
  fs.writeFileSync(
    tsconfigPath,
    JSON.stringify({
      compilerOptions: {
        target: "es2020",
        module: "commonjs",
        moduleResolution: "node",
        esModuleInterop: true,
        skipLibCheck: true,
        outDir,
        baseUrl: projectRoot,
        paths: { "@/*": ["./*"] },
        typeRoots: [path.join(projectRoot, "node_modules/@types")],
        types: ["node"],
      },
      files: [path.join(projectRoot, "lib/store-import.ts")],
    })
  );

  execFileSync(
    path.join(projectRoot, "node_modules/.bin/tsc"),
    ["-p", tsconfigPath],
    { cwd: projectRoot, stdio: "inherit" }
  );

  const { createZipBuffer } = require(path.join(outDir, "lib/analytics-xlsx.js"));
  const {
    buildImportedCredentialsXlsx,
    buildStoreImportTemplateXlsx,
    normalizeNigerianState,
    parseCsvRows,
    parseStoreImportRows,
    parseXlsxRows,
  } = require(path.join(outDir, "lib/store-import.js"));

  console.log("1. Testing template .xlsx generation & round-trip parsing...");
  const templateBuf = buildStoreImportTemplateXlsx("Molfix Activation");
  assert.ok(templateBuf.length > 500, "Template buffer should be non-empty");
  const templateRows = parseXlsxRows(templateBuf);
  const templateParsed = parseStoreImportRows(templateRows, []);
  assert.equal(templateParsed.summary.totalParsed, 3, "Template should contain 3 sample rows");
  assert.equal(templateParsed.rows[0].state, "Lagos");
  assert.equal(templateParsed.rows[0].code, "jendol-egbeda");
  assert.equal(templateParsed.rows[2].state, "FCT (Abuja)");
  assert.equal(templateParsed.rows[2].code, "next-cash-kado-kuchi");
  console.log("   ✓ Template .xlsx round-trip passed");

  console.log("2. Testing raw client brief .xlsx (merged State cells, duplicate 'Location' headers, blank spacer row)...");
  const xmlEsc = (v) =>
    String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

  const rawRowsSpec = [
    ["Location", "NAME OF OUTLET", "Location"],
    ["LAGOS", "Jendol", "Egbeda"],
    ["", "Jendol", "Majidun"],
    ["", "Jendol", "Ikorodu"],
    ["", "Jendol", "Ajah"],
    ["", "Jendol", "Ojuore"],
    ["", "Jendol", "Ipaja"],
    ["", "Justrite", "Ikorodu 2"],
    ["", "Justrite", "Bariga"],
    ["", "Justrite", "isolo"],
    ["", "Grand Product", "Ikeja"],
    ["", "Super Saver", "Osapa London, Lekki"],
    ["", "Temple Hill", "Iri-Akari"],
    ["", "Super Saver", "Shangisha"],
    ["", "SPAR", "ILUPEJU"],
    ["", "SPAR", "Festac"],
    ["", "", ""],
    ["ABUJA", "NEXT CASH", "KADO-KUCHI, ABUJA"],
    ["", "DELLAMOND", "FO1, Abuja"],
    ["", "TK MALL", "KUBWA, Abuja"],
    ["", "IKP STORES", "LUGBE, Abuja"],
    ["", "CLASSIC", "KARU, ABUJA"],
    ["", "CLASSIC", "3RD AVENUE, ABUJA"],
    ["", "H-MEDIX", "3RD AVENUE, ABUJA"],
    ["", "BLESSED", "LOKOGOMA, ABUJA"],
  ];

  const sheetRowsXml = rawRowsSpec
    .map((row, rIdx) => {
      const r = rIdx + 1;
      const cols = ["A", "B", "C"];
      const cells = row
        .map((val, cIdx) => {
          if (!val) return "";
          return `<c r="${cols[cIdx]}${r}" t="inlineStr"><is><t>${xmlEsc(val)}</t></is></c>`;
        })
        .join("");
      return `<row r="${r}">${cells}</row>`;
    })
    .join("");

  const rawClientSheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>${sheetRowsXml}</sheetData>
  <mergeCells count="2">
    <mergeCell ref="A2:A16"/>
    <mergeCell ref="A18:A25"/>
  </mergeCells>
</worksheet>`;

  const rawClientXlsx = createZipBuffer([
    {
      name: "xl/workbook.xml",
      content: `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      content: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    },
    { name: "xl/worksheets/sheet1.xml", content: rawClientSheetXml },
  ]);

  const existingStores = [
    { id: "ex1", name: "Justrite", code: "justrite-bariga", city: "Bariga", state: "Lagos", pin: "5821" },
  ];
  const clientGrid = parseXlsxRows(rawClientXlsx);
  const clientParsed = parseStoreImportRows(clientGrid, existingStores);

  assert.equal(clientParsed.summary.totalParsed, 23, "Should parse all 23 outlets (15 Lagos + 8 Abuja)");
  assert.equal(clientParsed.summary.duplicateCount, 1, "Should flag existing justrite-bariga as duplicate");
  assert.equal(clientParsed.summary.readyCount, 22, "Other 22 outlets should be ready");

  const jendolAjah = clientParsed.rows.find((r) => r.code === "jendol-ajah");
  assert.ok(jendolAjah);
  assert.equal(jendolAjah.state, "Lagos");

  const nextCash = clientParsed.rows.find((r) => r.name === "NEXT CASH");
  assert.ok(nextCash);
  assert.equal(nextCash.state, "FCT (Abuja)");
  assert.equal(nextCash.code, "next-cash-kado-kuchi");

  const dupRow = clientParsed.rows.find((r) => r.code === "justrite-bariga");
  assert.equal(dupRow?.status, "duplicate");

  const allPins = new Set(clientParsed.rows.map((r) => r.pin));
  assert.equal(allPins.size, 23, "All auto-generated PINs must be unique");
  assert.ok(!allPins.has("1234"), "Auto-generated PINs must never be 1234");
  assert.ok(!allPins.has("5821"), "Auto-generated PINs must not collide with existing store PINs");
  for (const pin of allPins) {
    assert.match(pin, /^\d{4}$/, `Expected 4-digit PIN, got ${pin}`);
  }
  console.log("   ✓ Raw client brief .xlsx parsing & PIN uniqueness passed");

  console.log("3. Testing CSV quoted commas & forward-filled State + explicit leading-zero PIN...");
  const csvInput = [
    "\uFEFFLocation,NAME OF OUTLET,Location,Code,PIN",
    'LAGOS,Super Saver,"Osapa London, Lekki",,0482',
    ",SPAR,Festac,,",
    "ABUJA,H-MEDIX,3RD AVENUE ABUJA,hmedix-3rd,",
    "ABUJA,CLASSIC,KARU,,",
    "ABUJA,CLASSIC,KARU,,",
  ].join("\n");
  const csvRows = parseCsvRows(csvInput);
  const csvParsed = parseStoreImportRows(csvRows, []);
  assert.equal(csvParsed.summary.totalParsed, 5);
  assert.equal(csvParsed.rows[0].city, "Osapa London, Lekki");
  assert.equal(csvParsed.rows[0].pin, "0482");
  assert.equal(csvParsed.rows[0].pinAutoGenerated, false);
  assert.equal(csvParsed.rows[1].state, "Lagos");
  assert.equal(csvParsed.rows[2].code, "hmedix-3rd");
  assert.equal(csvParsed.rows[2].codeAutoGenerated, false);
  assert.equal(csvParsed.rows[4].code, "classic-karu-2");
  assert.equal(csvParsed.rows[4].status, "warning");
  assert.equal(normalizeNigerianState("Port Harcourt"), "Rivers");
  console.log("   ✓ CSV parsing & collision disambiguation passed");

  console.log("4. Testing credentials .xlsx generation & content...");
  const credsBuf = buildImportedCredentialsXlsx({
    campaignId: "molfix-2026",
    campaignName: "Molfix Activation",
    origin: "https://spin.innovcitytech.com",
    stores: [
      {
        id: "store-1",
        name: "Super Saver",
        code: "super-saver-osapa",
        city: "Osapa London, Lekki",
        state: "Lagos",
        pin: "0482",
        active: true,
      },
    ],
  });
  const credsRows = parseXlsxRows(credsBuf);
  const flatCreds = credsRows.flat().join(" | ");
  assert.ok(flatCreds.includes("0482"), "Should preserve leading-zero PIN");
  assert.ok(flatCreds.includes("https://spin.innovcitytech.com/?c=molfix-2026&store=super-saver-osapa"));
  assert.ok(flatCreds.includes("https://spin.innovcitytech.com/kiosk?c=molfix-2026&store=super-saver-osapa"));
  assert.ok(flatCreds.includes("https://spin.innovcitytech.com/tv?c=molfix-2026&store=super-saver-osapa"));
  console.log("   ✓ Credentials .xlsx generation passed");

  console.log("\nAll Bulk Store Import checks passed!");
} finally {
  fs.rmSync(outDir, { recursive: true, force: true });
}

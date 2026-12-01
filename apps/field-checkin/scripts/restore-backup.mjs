#!/usr/bin/env node
/**
 * Safe CLI Restore Utility for Field Check-In Cloudflare R2 Backups (.json.gz)
 *
 * Usage:
 *   # Preview what will be restored (safe default — makes ZERO Firestore writes):
 *   node scripts/restore-backup.mjs ./field-checkin-full-2026-11-30T01-00-00Z.json.gz --dry-run
 *
 *   # Restore a specific collection only (campaigns | checkins | surveys):
 *   FIREBASE_SERVICE_ACCOUNT_JSON='...' node scripts/restore-backup.mjs ./backup.json.gz --collection campaigns --apply
 *
 *   # Full idempotent merge restore:
 *   FIREBASE_SERVICE_ACCOUNT_JSON='...' node scripts/restore-backup.mjs ./backup.json.gz --apply
 */

import fs from "node:fs";
import zlib from "node:zlib";
import crypto from "node:crypto";

const args = process.argv.slice(2);
const filePath = args.find((a) => !a.startsWith("--"));
const applyMode = args.includes("--apply");
const colFlagIdx = args.indexOf("--collection");
const onlyCollection = colFlagIdx >= 0 ? args[colFlagIdx + 1] : null;
const allowedCollections = ["campaigns", "checkins", "surveys"];

if (!filePath) {
  console.error(
    "Usage: node scripts/restore-backup.mjs <path-to-backup.json.gz> [--collection campaigns|checkins|surveys] [--dry-run | --apply]"
  );
  process.exit(1);
}

if (onlyCollection && !allowedCollections.includes(onlyCollection)) {
  console.error(`Invalid --collection "${onlyCollection}". Must be one of: ${allowedCollections.join(", ")}`);
  process.exit(1);
}

const rawFile = fs.readFileSync(filePath);
const sha256 = crypto.createHash("sha256").update(rawFile).digest("hex");
const jsonBuf = filePath.endsWith(".gz") ? zlib.gunzipSync(rawFile) : rawFile;
const snapshot = JSON.parse(jsonBuf.toString("utf8"));

if (snapshot.app !== "field-checkin" || !snapshot.collections) {
  console.error("Invalid backup file format: expected field-checkin snapshot.");
  process.exit(1);
}

console.log(`Backup Archive: ${filePath}`);
console.log(`SHA-256:        ${sha256}`);
console.log(`Generated At:   ${snapshot.generatedAt} (mode=${snapshot.mode})`);
console.log(
  `Counts:         campaigns=${snapshot.counts?.campaigns ?? 0}, checkins=${snapshot.counts?.checkins ?? 0}, surveys=${snapshot.counts?.surveys ?? 0}`
);

const targetCollections = onlyCollection ? [onlyCollection] : allowedCollections;

if (!applyMode) {
  console.log("\n[DRY-RUN] No documents were written to Firestore. Pass --apply to execute idempotent merge restore.");
  for (const col of targetCollections) {
    const docs = snapshot.collections[col] || [];
    console.log(`  - Would restore ${docs.length} document(s) into "${col}"`);
  }
  process.exit(0);
}

const rawSa =
  process.env.FIREBASE_SERVICE_ACCOUNT_JSON || process.env.FIREBASE_SERVICE_ACCOUNT_BASE64;
if (!rawSa) {
  console.error("Missing FIREBASE_SERVICE_ACCOUNT_JSON (or FIREBASE_SERVICE_ACCOUNT_BASE64) for --apply restore.");
  process.exit(1);
}

let saText = rawSa.trim();
if (!saText.startsWith("{")) {
  saText = Buffer.from(saText, "base64").toString("utf8");
}
const sa = JSON.parse(saText);
sa.private_key = sa.private_key.replace(/\\n/g, "\n");

const { initializeApp, cert } = await import("firebase-admin/app");
const { getFirestore } = await import("firebase-admin/firestore");

const app = initializeApp({
  credential: cert({
    projectId: sa.project_id,
    clientEmail: sa.client_email,
    privateKey: sa.private_key,
  }),
});
const db = getFirestore(app);

for (const col of targetCollections) {
  const docs = snapshot.collections[col] || [];
  console.log(`\nRestoring ${docs.length} document(s) into "${col}" (merge: true)...`);
  const BATCH_SIZE = 400;
  for (let i = 0; i < docs.length; i += BATCH_SIZE) {
    const chunk = docs.slice(i, i + BATCH_SIZE);
    const batch = db.batch();
    for (const item of chunk) {
      const { _docId, ...docData } = item;
      const docId = _docId || docData.id;
      if (!docId) continue;
      batch.set(db.collection(col).doc(String(docId)), docData, { merge: true });
    }
    await batch.commit();
    console.log(`  Committed ${Math.min(i + BATCH_SIZE, docs.length)}/${docs.length}`);
  }
}

console.log("\nRestore complete!");

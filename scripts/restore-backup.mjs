#!/usr/bin/env node
/**
 * Safe CLI Restore Utility for Spin-the-Wheel Cloudflare R2 Backups (.json.gz)
 *
 * Usage:
 *   # Preview what will be restored (safe default — makes ZERO Firestore writes):
 *   node scripts/restore-backup.mjs ./spin-the-wheel-incremental-2026-12-01T01-00-00Z.json.gz --dry-run
 *
 *   # Restore a specific target only (campaigns | participants | subcollections):
 *   FIREBASE_SERVICE_ACCOUNT_JSON='...' node scripts/restore-backup.mjs ./backup.json.gz --collection campaigns --apply
 *
 *   # Full idempotent merge restore (campaigns + subcollections + participants):
 *   FIREBASE_SERVICE_ACCOUNT_JSON='...' node scripts/restore-backup.mjs ./backup.json.gz --apply
 */

import fs from "node:fs";
import zlib from "node:zlib";
import crypto from "node:crypto";

const args = process.argv.slice(2);
const filePath = args.find((a) => !a.startsWith("--"));
const applyMode = args.includes("--apply");
const colFlagIdx = args.indexOf("--collection");
const onlyTarget = colFlagIdx >= 0 ? args[colFlagIdx + 1] : null;
const allowedTargets = ["campaigns", "participants", "subcollections"];

if (!filePath) {
  console.error(
    "Usage: node scripts/restore-backup.mjs <path-to-backup.json.gz> [--collection campaigns|participants|subcollections] [--dry-run | --apply]"
  );
  process.exit(1);
}

if (onlyTarget && !allowedTargets.includes(onlyTarget)) {
  console.error(
    `Invalid --collection "${onlyTarget}". Must be one of: ${allowedTargets.join(", ")}`
  );
  process.exit(1);
}

const rawFile = fs.readFileSync(filePath);
const sha256 = crypto.createHash("sha256").update(rawFile).digest("hex");
const jsonBuf = filePath.endsWith(".gz") ? zlib.gunzipSync(rawFile) : rawFile;
const snapshot = JSON.parse(jsonBuf.toString("utf8"));

if (snapshot.app !== "spin-the-wheel" || !snapshot.collections) {
  console.error("Invalid backup file format: expected spin-the-wheel snapshot.");
  process.exit(1);
}

const campaigns = snapshot.collections.campaigns || [];
const participants = snapshot.collections.participants || [];
const subcollectionsMap = snapshot.collections.campaignSubcollections || {};

let totalSubDocs = 0;
for (const cid of Object.keys(subcollectionsMap)) {
  const subs = subcollectionsMap[cid] || {};
  totalSubDocs +=
    (subs.prizeCounts?.length || 0) +
    (subs.storeInventory?.length || 0) +
    (subs.analytics?.length || 0);
}

console.log(`Backup Archive: ${filePath}`);
console.log(`SHA-256:        ${sha256}`);
console.log(`Generated At:   ${snapshot.generatedAt} (mode=${snapshot.mode})`);
console.log(
  `Counts:         campaigns=${campaigns.length}, participants=${participants.length}, subcollectionDocs=${totalSubDocs}`
);

const targets = onlyTarget ? [onlyTarget] : allowedTargets;

if (!applyMode) {
  console.log(
    "\n[DRY-RUN] No documents were written to Firestore. Pass --apply to execute idempotent merge restore."
  );
  if (targets.includes("campaigns")) {
    console.log(`  - Would restore ${campaigns.length} document(s) into "campaigns"`);
  }
  if (targets.includes("subcollections")) {
    console.log(
      `  - Would restore ${totalSubDocs} subcollection document(s) across ${Object.keys(subcollectionsMap).length} campaign(s) (prizeCounts, storeInventory, analytics)`
    );
  }
  if (targets.includes("participants")) {
    console.log(`  - Would restore ${participants.length} document(s) into "participants"`);
  }
  process.exit(0);
}

const rawSa =
  process.env.FIREBASE_SERVICE_ACCOUNT_JSON || process.env.FIREBASE_SERVICE_ACCOUNT_BASE64;
if (!rawSa) {
  console.error(
    "Missing FIREBASE_SERVICE_ACCOUNT_JSON (or FIREBASE_SERVICE_ACCOUNT_BASE64) for --apply restore."
  );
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

async function writeBatched(colPath, docs) {
  const BATCH_SIZE = 400;
  for (let i = 0; i < docs.length; i += BATCH_SIZE) {
    const chunk = docs.slice(i, i + BATCH_SIZE);
    const batch = db.batch();
    for (const item of chunk) {
      const { _docId, ...docData } = item;
      const docId = _docId || docData.id;
      if (!docId) continue;
      batch.set(db.collection(colPath).doc(String(docId)), docData, { merge: true });
    }
    await batch.commit();
    console.log(`  [${colPath}] Committed ${Math.min(i + BATCH_SIZE, docs.length)}/${docs.length}`);
  }
}

if (targets.includes("campaigns")) {
  console.log(`\nRestoring ${campaigns.length} document(s) into "campaigns" (merge: true)...`);
  await writeBatched("campaigns", campaigns);
}

if (targets.includes("subcollections")) {
  console.log(`\nRestoring ${totalSubDocs} campaign subcollection document(s) (merge: true)...`);
  for (const [cid, subs] of Object.entries(subcollectionsMap)) {
    for (const subName of ["prizeCounts", "storeInventory", "analytics"]) {
      const subDocs = subs?.[subName] || [];
      if (subDocs.length > 0) {
        await writeBatched(`campaigns/${cid}/${subName}`, subDocs);
      }
    }
  }
}

if (targets.includes("participants")) {
  console.log(
    `\nRestoring ${participants.length} document(s) into "participants" (merge: true)...`
  );
  await writeBatched("participants", participants);
}

console.log("\nRestore complete!");

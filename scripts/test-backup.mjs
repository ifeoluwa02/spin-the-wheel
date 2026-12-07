#!/usr/bin/env node
/**
 * Unit & CLI dry-run verification for Spin-the-Wheel Cloudflare R2 Backup utilities.
 * Run with: node scripts/test-backup.mjs
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";

import {
  buildBackupObjectKey,
  serializeAndCompressBackup,
  verifyCronSecret,
  parseServiceAccountJson,
} from "../lib/backup-utils.ts";

console.log("1. Testing backup key, compression, cron secret & service account parsing...");
const fixedDate = new Date("2026-12-01T01:00:00.000Z");
const keyRes = buildBackupObjectKey({
  app: "spin-the-wheel",
  mode: "incremental",
  date: fixedDate,
});
assert.equal(
  keyRes.objectKey,
  "backups/spin-the-wheel/2026-12-01/spin-the-wheel-incremental-2026-12-01T01-00-00Z.json.gz"
);
assert.equal(keyRes.manifestKey, "backups/spin-the-wheel/latest.json");

const sampleSnapshot = {
  schemaVersion: 1,
  app: "spin-the-wheel",
  mode: "incremental",
  generatedAt: fixedDate.toISOString(),
  generatedAtMs: fixedDate.getTime(),
  sinceMs: fixedDate.getTime() - 25 * 60 * 60 * 1000,
  counts: {
    campaigns: 1,
    participants: 2,
    prizeCounts: 1,
    storeInventory: 1,
    analytics: 1,
  },
  collections: {
    campaigns: [{ _docId: "golden-morn", id: "golden-morn", name: "Golden Morn" }],
    participants: [
      { _docId: "p1", name: "Ada", phone: "08012345678", won: true },
      { _docId: "p2", name: "Bola", phone: "08087654321", won: false },
    ],
    campaignSubcollections: {
      "golden-morn": {
        prizeCounts: [{ _docId: "1", prizeId: "1", claimedCount: 100 }],
        storeInventory: [{ _docId: "justrite-bariga", storeCode: "justrite-bariga", claimedCounts: { "1": 10 } }],
        analytics: [{ _docId: "summary", totalSpins: 100, totalWinners: 95 }],
      },
    },
  },
};

const compressed = serializeAndCompressBackup(sampleSnapshot);
assert.ok(compressed.gzipBytes > 0 && compressed.gzipBytes < compressed.rawBytes);
const verifySha = crypto.createHash("sha256").update(compressed.gzipped).digest("hex");
assert.equal(compressed.sha256, verifySha);
const roundtrip = JSON.parse(zlib.gunzipSync(compressed.gzipped).toString("utf8"));
assert.deepEqual(roundtrip, sampleSnapshot);

const secret = "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6";
assert.equal(verifyCronSecret(`Bearer ${secret}`, secret), true);
assert.equal(verifyCronSecret(`bearer ${secret}`, secret), true);
assert.equal(verifyCronSecret("Bearer wrong-secret-value-12345", secret), false);
assert.equal(verifyCronSecret("Bearer short", "short"), false);
assert.equal(verifyCronSecret(null, secret), false);

const rawSa = JSON.stringify({
  project_id: "demo-proj",
  client_email: "sa@demo-proj.iam.gserviceaccount.com",
  private_key: "-----BEGIN PRIVATE KEY-----\\nABC\\n-----END PRIVATE KEY-----\\n",
});
const parsedRaw = parseServiceAccountJson(rawSa);
assert.equal(parsedRaw?.project_id, "demo-proj");
assert.ok(parsedRaw?.private_key.includes("\nABC\n"));

const b64Sa = Buffer.from(rawSa, "utf8").toString("base64");
const parsedB64 = parseServiceAccountJson(b64Sa);
assert.equal(parsedB64?.client_email, "sa@demo-proj.iam.gserviceaccount.com");
assert.equal(parseServiceAccountJson("not-json"), null);
console.log("   ✓ Backup utilities passed");

console.log("2. Testing CLI restore script (--dry-run)...");
const tmpFile = path.join(os.tmpdir(), `spin-the-wheel-backup-test-${Date.now()}.json.gz`);
fs.writeFileSync(tmpFile, compressed.gzipped);
try {
  const out = execFileSync(
    process.execPath,
    [path.resolve("scripts/restore-backup.mjs"), tmpFile, "--dry-run"],
    { encoding: "utf8" }
  );
  assert.ok(out.includes("[DRY-RUN]"), "Dry-run marker should be printed");
  assert.ok(out.includes('Would restore 1 document(s) into "campaigns"'));
  assert.ok(out.includes("Would restore 3 subcollection document(s)"));
  assert.ok(out.includes('Would restore 2 document(s) into "participants"'));
  console.log("   ✓ CLI restore --dry-run passed");
} finally {
  fs.unlinkSync(tmpFile);
}

console.log("\nAll R2 backup checks passed!");

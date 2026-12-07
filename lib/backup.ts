import { S3Client, PutObjectCommand } from "@aws-sdk/client-s3";
import { collection, getDocs, query, where } from "firebase/firestore";
import { db } from "@/lib/firebase";
import {
  buildBackupObjectKey,
  parseServiceAccountJson,
  serializeAndCompressBackup,
  type BackupMode,
  type SpinWheelBackupSnapshot,
  type SpinWheelCampaignSubcollections,
} from "./backup-utils";

export interface R2BackupConfig {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucketName: string;
}

export interface BackupRunResult {
  objectKey: string;
  manifestKey: string;
  filename: string;
  mode: BackupMode;
  counts: SpinWheelBackupSnapshot["counts"];
  rawBytes: number;
  gzipBytes: number;
  sha256: string;
  source: "firebase-admin" | "firestore-client";
  durationMs: number;
}

export function getR2ConfigFromEnv(): R2BackupConfig {
  const accountId = (process.env.R2_ACCOUNT_ID || "").trim();
  const accessKeyId = (process.env.R2_ACCESS_KEY_ID || "").trim();
  const secretAccessKey = (process.env.R2_SECRET_ACCESS_KEY || "").trim();
  const bucketName = (process.env.R2_BUCKET_NAME || "").trim();

  const missing: string[] = [];
  if (!accountId) missing.push("R2_ACCOUNT_ID");
  if (!accessKeyId) missing.push("R2_ACCESS_KEY_ID");
  if (!secretAccessKey) missing.push("R2_SECRET_ACCESS_KEY");
  if (!bucketName) missing.push("R2_BUCKET_NAME");

  if (missing.length > 0) {
    throw new Error(`Missing Cloudflare R2 environment variable(s): ${missing.join(", ")}`);
  }

  return { accountId, accessKeyId, secretAccessKey, bucketName };
}

async function getAdminFirestoreOrNull() {
  const rawSa =
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON || process.env.FIREBASE_SERVICE_ACCOUNT_BASE64;
  const serviceAccount = parseServiceAccountJson(rawSa);
  if (!serviceAccount) return null;

  const adminApp = await import("firebase-admin/app");
  const adminFirestore = await import("firebase-admin/firestore");
  const appName = "spin-the-wheel-backup-readonly";
  const existing = adminApp.getApps().find((a) => a.name === appName);
  const app =
    existing ||
    adminApp.initializeApp(
      {
        credential: adminApp.cert({
          projectId: serviceAccount.project_id,
          clientEmail: serviceAccount.client_email,
          privateKey: serviceAccount.private_key,
        }),
      },
      appName
    );

  return adminFirestore.getFirestore(app);
}

/**
 * Strictly READ-ONLY Firestore collection reader.
 * Uses `firebase-admin` when FIREBASE_SERVICE_ACCOUNT_JSON (or _BASE64) is configured,
 * falling back to the server Firestore SDK instance otherwise.
 */
async function readCollectionReadOnly(
  adminDb: any | null,
  pathSegments: string[],
  sinceField?: string,
  sinceMs?: number
): Promise<Array<Record<string, any>>> {
  if (adminDb) {
    const colRef = adminDb.collection(pathSegments.join("/"));
    const snap =
      sinceField && typeof sinceMs === "number"
        ? await colRef.where(sinceField, ">=", sinceMs).get()
        : await colRef.get();
    return snap.docs.map((d: any) => ({ _docId: d.id, ...d.data() }));
  }

  const colRef = collection(db, pathSegments[0], ...pathSegments.slice(1));
  const snap =
    sinceField && typeof sinceMs === "number"
      ? await getDocs(query(colRef, where(sinceField, ">=", sinceMs)))
      : await getDocs(colRef);
  return snap.docs.map((d) => ({ _docId: d.id, ...d.data() }));
}

/**
 * Collects a read-only snapshot of Spin-the-Wheel Firestore data:
 * - `campaigns` (always full; excludes internal `_admin_config_` secret doc)
 * - Per-campaign subcollections: `prizeCounts`, `storeInventory`, `analytics` (always full)
 * - `participants` (`incremental` = last 25 hours via `createdAt >= sinceMs`; `full` = all records)
 */
export async function collectSpinWheelSnapshot(options?: {
  mode?: BackupMode;
  sinceMs?: number;
}): Promise<{
  snapshot: SpinWheelBackupSnapshot;
  source: "firebase-admin" | "firestore-client";
}> {
  const mode: BackupMode = options?.mode === "full" ? "full" : "incremental";
  const nowMs = Date.now();
  const sinceMs =
    mode === "incremental"
      ? options?.sinceMs ?? nowMs - 25 * 60 * 60 * 1000
      : undefined;

  const adminDb = await getAdminFirestoreOrNull();
  const source: "firebase-admin" | "firestore-client" = adminDb
    ? "firebase-admin"
    : "firestore-client";

  const [rawCampaigns, participants] = await Promise.all([
    readCollectionReadOnly(adminDb, ["campaigns"]),
    readCollectionReadOnly(
      adminDb,
      ["participants"],
      mode === "incremental" ? "createdAt" : undefined,
      sinceMs
    ),
  ]);

  // Exclude internal credential config documents from backups
  const campaigns = rawCampaigns.filter((c) => c._docId !== "_admin_config_");

  const campaignSubcollections: Record<string, SpinWheelCampaignSubcollections> = {};
  let totalPrizeCounts = 0;
  let totalStoreInventory = 0;
  let totalAnalytics = 0;

  await Promise.all(
    campaigns.map(async (c) => {
      const cid = String(c._docId || c.id || "").trim();
      if (!cid) return;

      const [prizeCounts, storeInventory, analytics] = await Promise.all([
        readCollectionReadOnly(adminDb, ["campaigns", cid, "prizeCounts"]),
        readCollectionReadOnly(adminDb, ["campaigns", cid, "storeInventory"]),
        readCollectionReadOnly(adminDb, ["campaigns", cid, "analytics"]),
      ]);

      campaignSubcollections[cid] = {
        prizeCounts,
        storeInventory,
        analytics,
      };
      totalPrizeCounts += prizeCounts.length;
      totalStoreInventory += storeInventory.length;
      totalAnalytics += analytics.length;
    })
  );

  const snapshot: SpinWheelBackupSnapshot = {
    schemaVersion: 1,
    app: "spin-the-wheel",
    mode,
    generatedAt: new Date(nowMs).toISOString(),
    generatedAtMs: nowMs,
    sinceMs,
    counts: {
      campaigns: campaigns.length,
      participants: participants.length,
      prizeCounts: totalPrizeCounts,
      storeInventory: totalStoreInventory,
      analytics: totalAnalytics,
    },
    collections: {
      campaigns,
      participants,
      campaignSubcollections,
    },
  };

  return { snapshot, source };
}

/**
 * Runs an incremental or full read-only Firestore backup of `spin-the-wheel`
 * and uploads the gzipped JSON archive + `latest.json` manifest pointer to Cloudflare R2.
 */
export async function runSpinWheelBackupToR2(options?: {
  mode?: BackupMode;
}): Promise<BackupRunResult> {
  const startedAt = Date.now();
  const r2 = getR2ConfigFromEnv();
  const { snapshot, source } = await collectSpinWheelSnapshot(options);
  const { gzipped, rawBytes, gzipBytes, sha256 } = serializeAndCompressBackup(snapshot);
  const keys = buildBackupObjectKey({
    app: "spin-the-wheel",
    mode: snapshot.mode,
    date: new Date(snapshot.generatedAtMs),
  });

  const s3 = new S3Client({
    region: "auto",
    endpoint: `https://${r2.accountId}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: r2.accessKeyId,
      secretAccessKey: r2.secretAccessKey,
    },
  });

  // 1. Upload immutable timestamped backup archive (.json.gz)
  await s3.send(
    new PutObjectCommand({
      Bucket: r2.bucketName,
      Key: keys.objectKey,
      Body: gzipped,
      ContentType: "application/gzip",
      Metadata: {
        app: "spin-the-wheel",
        mode: snapshot.mode,
        sha256,
        campaigns: String(snapshot.counts.campaigns),
        participants: String(snapshot.counts.participants),
        prizecounts: String(snapshot.counts.prizeCounts),
        storeinventory: String(snapshot.counts.storeInventory),
        analytics: String(snapshot.counts.analytics),
      },
    })
  );

  // 2. Update lightweight `latest.json` manifest pointer for quick inspection & monitoring
  const manifest = {
    app: "spin-the-wheel",
    latestKey: keys.objectKey,
    filename: keys.filename,
    dateFolder: keys.dateFolder,
    mode: snapshot.mode,
    generatedAt: snapshot.generatedAt,
    counts: snapshot.counts,
    rawBytes,
    gzipBytes,
    sha256,
    source,
  };

  await s3.send(
    new PutObjectCommand({
      Bucket: r2.bucketName,
      Key: keys.manifestKey,
      Body: Buffer.from(JSON.stringify(manifest, null, 2), "utf8"),
      ContentType: "application/json",
    })
  );

  return {
    objectKey: keys.objectKey,
    manifestKey: keys.manifestKey,
    filename: keys.filename,
    mode: snapshot.mode,
    counts: snapshot.counts,
    rawBytes,
    gzipBytes,
    sha256,
    source,
    durationMs: Date.now() - startedAt,
  };
}

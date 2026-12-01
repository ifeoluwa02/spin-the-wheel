import { S3Client, PutObjectCommand } from "@aws-sdk/client-s3";
import { collection, getDocs, query, where } from "firebase/firestore";
import { db } from "@/lib/firebase";
import {
  buildBackupObjectKey,
  parseServiceAccountJson,
  sanitizeCheckInsForBackup,
  serializeAndCompressBackup,
  type BackupMode,
  type FieldCheckinBackupSnapshot,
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
  counts: {
    campaigns: number;
    checkins: number;
    surveys: number;
  };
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

/**
 * Strictly READ-ONLY Firestore collection reader.
 * Uses `firebase-admin` when FIREBASE_SERVICE_ACCOUNT_JSON (or _BASE64) is configured,
 * falling back to the server Firestore SDK instance otherwise.
 * Never mutates, writes, or deletes any document in Firestore.
 */
async function readCollectionReadOnly(
  collectionName: string,
  sinceField?: string,
  sinceMs?: number
): Promise<{ docs: Array<Record<string, any>>; source: "firebase-admin" | "firestore-client" }> {
  const rawSa =
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON || process.env.FIREBASE_SERVICE_ACCOUNT_BASE64;
  const serviceAccount = parseServiceAccountJson(rawSa);

  if (serviceAccount) {
    const adminApp = await import("firebase-admin/app");
    const adminFirestore = await import("firebase-admin/firestore");
    const appName = "field-checkin-backup-readonly";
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

    const adminDb = adminFirestore.getFirestore(app);
    const colRef = adminDb.collection(collectionName);
    const snap =
      sinceField && typeof sinceMs === "number"
        ? await colRef.where(sinceField, ">=", sinceMs).get()
        : await colRef.get();

    return {
      docs: snap.docs.map((d) => ({ _docId: d.id, ...d.data() })),
      source: "firebase-admin",
    };
  }

  // Fallback: read-only query via existing Firestore SDK instance
  const colRef = collection(db, collectionName);
  const snap =
    sinceField && typeof sinceMs === "number"
      ? await getDocs(query(colRef, where(sinceField, ">=", sinceMs)))
      : await getDocs(colRef);

  return {
    docs: snap.docs.map((d) => ({ _docId: d.id, ...d.data() })),
    source: "firestore-client",
  };
}

/**
 * Collects a read-only snapshot of `campaigns`, `checkins`, and `surveys`.
 * In `incremental` mode, reads all `campaigns` (small config docs) and only `checkins`/`surveys`
 * created or updated within the last 25 hours (1h overlap buffer for nightly cron safety).
 */
export async function collectFieldCheckinSnapshot(options?: {
  mode?: BackupMode;
  includePhotos?: boolean;
  sinceMs?: number;
}): Promise<{
  snapshot: FieldCheckinBackupSnapshot;
  source: "firebase-admin" | "firestore-client";
}> {
  const mode: BackupMode = options?.mode === "incremental" ? "incremental" : "full";
  const includePhotos = options?.includePhotos !== false;
  const nowMs = Date.now();
  const sinceMs =
    mode === "incremental"
      ? options?.sinceMs ?? nowMs - 25 * 60 * 60 * 1000
      : undefined;

  const [campaignsRes, checkinsRes, surveysRes] = await Promise.all([
    readCollectionReadOnly("campaigns"),
    readCollectionReadOnly("checkins", mode === "incremental" ? "updatedAt" : undefined, sinceMs),
    readCollectionReadOnly("surveys", mode === "incremental" ? "createdAt" : undefined, sinceMs),
  ]);

  const safeCheckins = sanitizeCheckInsForBackup(checkinsRes.docs, includePhotos);

  const snapshot: FieldCheckinBackupSnapshot = {
    schemaVersion: 1,
    app: "field-checkin",
    mode,
    generatedAt: new Date(nowMs).toISOString(),
    generatedAtMs: nowMs,
    sinceMs,
    includePhotos,
    counts: {
      campaigns: campaignsRes.docs.length,
      checkins: safeCheckins.length,
      surveys: surveysRes.docs.length,
    },
    collections: {
      campaigns: campaignsRes.docs,
      checkins: safeCheckins,
      surveys: surveysRes.docs,
    },
  };

  return {
    snapshot,
    source: campaignsRes.source,
  };
}

/**
 * Runs a full or incremental read-only Firestore backup of `field-checkin` and uploads the
 * gzipped JSON archive + `latest.json` manifest pointer to Cloudflare R2.
 */
export async function runFieldCheckinBackupToR2(options?: {
  mode?: BackupMode;
  includePhotos?: boolean;
}): Promise<BackupRunResult> {
  const startedAt = Date.now();
  const r2 = getR2ConfigFromEnv();
  const { snapshot, source } = await collectFieldCheckinSnapshot(options);
  const { gzipped, rawBytes, gzipBytes, sha256 } = serializeAndCompressBackup(snapshot);
  const keys = buildBackupObjectKey({
    app: "field-checkin",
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
        app: "field-checkin",
        mode: snapshot.mode,
        sha256,
        campaigns: String(snapshot.counts.campaigns),
        checkins: String(snapshot.counts.checkins),
        surveys: String(snapshot.counts.surveys),
      },
    })
  );

  // 2. Update lightweight `latest.json` manifest pointer for quick inspection & monitoring
  const manifest = {
    app: "field-checkin",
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

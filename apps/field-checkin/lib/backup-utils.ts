import crypto from "crypto";
import zlib from "zlib";

export type BackupMode = "full" | "incremental";

export interface FieldCheckinBackupSnapshot {
  schemaVersion: 1;
  app: "field-checkin";
  mode: BackupMode;
  generatedAt: string;
  generatedAtMs: number;
  sinceMs?: number;
  includePhotos: boolean;
  counts: {
    campaigns: number;
    checkins: number;
    surveys: number;
  };
  collections: {
    campaigns: Array<Record<string, any>>;
    checkins: Array<Record<string, any>>;
    surveys: Array<Record<string, any>>;
  };
}

export interface BackupObjectKeyResult {
  objectKey: string;
  manifestKey: string;
  dateFolder: string;
  filename: string;
}

/**
 * Builds deterministic, sortable R2 object keys partitioned by UTC date folder.
 * Example: backups/field-checkin/2026-11-30/field-checkin-full-2026-11-30T01-00-00Z.json.gz
 */
export function buildBackupObjectKey(params: {
  app?: string;
  mode: BackupMode;
  date?: Date;
}): BackupObjectKeyResult {
  const appName = (params.app || "field-checkin")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]/g, "-");
  const now = params.date || new Date();
  const iso = now.toISOString(); // 2026-11-30T01:00:00.000Z
  const dateFolder = iso.slice(0, 10); // YYYY-MM-DD
  const safeTs = iso.replace(/\.\d{3}Z$/, "Z").replace(/:/g, "-"); // 2026-11-30T01-00-00Z
  const filename = `${appName}-${params.mode}-${safeTs}.json.gz`;

  return {
    objectKey: `backups/${appName}/${dateFolder}/${filename}`,
    manifestKey: `backups/${appName}/latest.json`,
    dateFolder,
    filename,
  };
}

/**
 * Serializes a backup snapshot to UTF-8 JSON, gzips it, and computes the SHA-256 checksum
 * of the compressed archive for integrity verification during restores.
 */
export function serializeAndCompressBackup(snapshot: FieldCheckinBackupSnapshot): {
  gzipped: Buffer;
  rawBytes: number;
  gzipBytes: number;
  sha256: string;
} {
  const jsonStr = JSON.stringify(snapshot);
  const rawBuf = Buffer.from(jsonStr, "utf8");
  const gzipped = zlib.gzipSync(rawBuf, { level: 6 });
  const sha256 = crypto.createHash("sha256").update(gzipped).digest("hex");

  return {
    gzipped,
    rawBytes: rawBuf.byteLength,
    gzipBytes: gzipped.byteLength,
    sha256,
  };
}

/**
 * Timing-safe verification for Vercel Cron `Authorization: Bearer <CRON_SECRET>` headers.
 */
export function verifyCronSecret(
  authHeader: string | null | undefined,
  expectedSecret: string | null | undefined
): boolean {
  if (!authHeader || !expectedSecret) return false;
  const cleanExpected = expectedSecret.trim();
  if (cleanExpected.length < 16) return false;
  if (!authHeader.toLowerCase().startsWith("bearer ")) return false;
  const provided = authHeader.slice(7).trim();
  if (!provided) return false;

  const a = Buffer.from(provided);
  const b = Buffer.from(cleanExpected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Parses a Firebase Service Account JSON string (either raw JSON or base64-encoded JSON)
 * and normalizes escaped newlines in `private_key`.
 */
export function parseServiceAccountJson(
  raw?: string | null
): { project_id: string; client_email: string; private_key: string } | null {
  if (!raw || typeof raw !== "string" || !raw.trim()) return null;
  const trimmed = raw.trim();
  let jsonText = trimmed;
  if (!trimmed.startsWith("{")) {
    try {
      jsonText = Buffer.from(trimmed, "base64").toString("utf8");
    } catch {
      return null;
    }
  }
  try {
    const parsed = JSON.parse(jsonText);
    if (
      parsed &&
      typeof parsed.project_id === "string" &&
      typeof parsed.client_email === "string" &&
      typeof parsed.private_key === "string"
    ) {
      return {
        project_id: parsed.project_id,
        client_email: parsed.client_email,
        private_key: parsed.private_key.replace(/\\n/g, "\n"),
      };
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Optionally strips heavy base64 `photoUrl` blobs from check-in records while preserving
 * `photoSha256` integrity hashes when compact backups are requested.
 */
export function sanitizeCheckInsForBackup(
  records: Array<Record<string, any>>,
  includePhotos = true
): Array<Record<string, any>> {
  if (includePhotos) return records;
  return records.map((rec) => {
    if (!rec.photoUrl) return rec;
    const { photoUrl: _omitted, ...rest } = rec;
    return {
      ...rest,
      photoOmittedForSize: true,
    };
  });
}

import {
  collection,
  doc,
  setDoc,
  getDoc,
  getDocs,
  updateDoc,
  runTransaction,
  query,
  where,
  orderBy,
  increment,
} from "firebase/firestore";
import { db } from "@/lib/firebase";
import { calculateDistanceMeters, evaluateGeofence, isValidCoordinates } from "./geo";
import {
  generateRespondentId,
  sanitizeClientRequestId,
} from "./survey-templates";
import { parseServiceAccountJson } from "./backup-utils";
import { InMemoryTtlCache, stripHeavyCheckInFields } from "./query-perf";
import type {
  CheckInRecord,
  CheckOutSubmitPayload,
  Campaign,
  StoreLocation,
  SurveyRecord,
  GpsBreadcrumb,
} from "./types";

const COLLECTION_NAME = "checkins";
const SURVEYS_COLLECTION = "surveys";
const SUPERADMIN_CONFIG_DOC_ID = "_admin_config_";
const QUERY_CACHE_TTL_MS = 30_000; // 30s server-side cache for repeated range pulls

const checkInsRangeCache = new InMemoryTtlCache<CheckInRecord[]>(120);
const surveysRangeCache = new InMemoryTtlCache<SurveyRecord[]>(120);

const CHECKIN_SUMMARY_SELECT_FIELDS = [
  "campaignId",
  "storeCode",
  "storeName",
  "baName",
  "baUsername",
  "baPhone",
  "shiftDate",
  "checkInTime",
  "checkInLat",
  "checkInLng",
  "checkInAccuracy",
  "targetLat",
  "targetLng",
  "distanceMeters",
  "status",
  "photoSha256",
  "isSimulated",
  "spoofRisk",
  "spoofReasons",
  "deviceId",
  "lastHeartbeatAt",
  "lastLat",
  "lastLng",
  "lastDistanceMeters",
  "inFencePingCount",
  "outOfFencePingCount",
  "samplesLogged",
  "notes",
  "checkOutTime",
  "checkOutLat",
  "checkOutLng",
  "checkOutAccuracy",
  "checkOutDistanceMeters",
  "checkOutInsideFence",
  "hoursWorked",
  "reviewStatus",
  "reviewedBy",
  "reviewedAt",
  "reviewNote",
  "createdAt",
  "updatedAt",
];

async function getAdminFirestoreOrNull() {
  const rawSa =
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON || process.env.FIREBASE_SERVICE_ACCOUNT_BASE64;
  const sa = parseServiceAccountJson(rawSa);
  if (!sa) return null;
  try {
    const adminApp = await import("firebase-admin/app");
    const adminFirestore = await import("firebase-admin/firestore");
    const appName = "field-checkin-server-read";
    const existing = adminApp.getApps().find((a) => a.name === appName);
    const app =
      existing ||
      adminApp.initializeApp(
        {
          credential: adminApp.cert({
            projectId: sa.project_id,
            clientEmail: sa.client_email,
            privateKey: sa.private_key,
          }),
        },
        appName
      );
    return adminFirestore.getFirestore(app);
  } catch {
    return null;
  }
}

export function invalidateCampaignQueryCache(campaignId?: string): void {
  if (!campaignId) {
    checkInsRangeCache.clear();
    surveysRangeCache.clear();
    return;
  }
  const prefix = `${campaignId.trim().toLowerCase()}::`;
  checkInsRangeCache.invalidatePrefix(prefix);
  surveysRangeCache.invalidatePrefix(prefix);
}

export interface SuperAdminConfig {
  username: string;
  passwordHash: string;
  setupCompleted: boolean;
  updatedAt: number;
}

export async function getSuperAdminConfig(): Promise<SuperAdminConfig | null> {
  try {
    const snap = await getDoc(doc(db, "campaigns", SUPERADMIN_CONFIG_DOC_ID));
    if (snap.exists()) {
      const data = snap.data();
      if (data.adminUsername && data.adminPassword) {
        return {
          username: String(data.adminUsername).trim().toLowerCase(),
          passwordHash: String(data.adminPassword),
          setupCompleted: true,
          updatedAt: Number(data.updatedAt) || Date.now(),
        };
      }
    }
  } catch (err) {
    console.warn("Could not read Superadmin config from Firestore:", err);
  }
  return null;
}

export async function saveSuperAdminConfig(params: {
  username: string;
  passwordHash: string;
}): Promise<SuperAdminConfig> {
  const now = Date.now();
  const cleanUser = params.username.trim().toLowerCase();
  await setDoc(
    doc(db, "campaigns", SUPERADMIN_CONFIG_DOC_ID),
    {
      id: SUPERADMIN_CONFIG_DOC_ID,
      name: "System Superadmin Configuration",
      adminUsername: cleanUser,
      adminPassword: params.passwordHash,
      active: false,
      createdAt: now,
      updatedAt: now,
    },
    { merge: true }
  );
  return {
    username: cleanUser,
    passwordHash: params.passwordHash,
    setupCompleted: true,
    updatedAt: now,
  };
}

function normalizeSlugKey(val: string): string {
  return String(val || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "-");
}

export function buildDeterministicCheckInId(
  campaignId: string,
  storeCode: string,
  shiftDate: string
): string {
  return `${normalizeSlugKey(campaignId)}__${normalizeSlugKey(storeCode)}__${normalizeSlugKey(shiftDate)}`;
}

/**
 * Retrieves campaign metadata and stores list from Firestore.
 * Only falls back to demo Golden Morn campaign when slug === "golden-morn".
 */
export async function getCampaign(slug: string): Promise<Campaign | null> {
  const cleanSlug = normalizeSlugKey(slug || "golden-morn");
  if (cleanSlug === SUPERADMIN_CONFIG_DOC_ID) return null;
  try {
    const snap = await getDoc(doc(db, "campaigns", cleanSlug));
    if (snap.exists()) {
      return { id: snap.id, ...snap.data() } as Campaign;
    }
  } catch (err) {
    console.warn("Could not fetch campaign from Firestore:", err);
  }

  if (cleanSlug === "golden-morn") {
    return {
      id: "golden-morn",
      name: "Nestlé Golden Morn Activation",
      brandName: "Golden Morn",
      activationType: "retail",
      adminUsername: "goldenmorn",
      adminPin: "2026",
      stores: DEFAULT_DEMO_STORES,
      primaryColor: "#00BFA6",
      secondaryColor: "#FF6B35",
      active: true,
    };
  }

  return null;
}

/**
 * Returns today's date formatted as YYYY-MM-DD in West Africa Time (Africa/Lagos, UTC+1).
 * Uses Intl.DateTimeFormat to avoid local timezone offset bugs.
 */
export function getTodayDateStr(date: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Africa/Lagos",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(date);
  } catch {
    const utc = date.getTime();
    const wat = new Date(utc + 3600000);
    return wat.toISOString().split("T")[0];
  }
}

function stripUndefined(obj: any): any {
  if (Array.isArray(obj)) {
    return obj.map(stripUndefined);
  }
  if (obj && typeof obj === "object") {
    const clean: Record<string, any> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (v !== undefined) {
        clean[k] = stripUndefined(v);
      }
    }
    return clean;
  }
  return obj;
}

/**
 * Creates and records a new on-site check-in in Firestore using a deterministic document ID
 * and a transaction to prevent race-condition duplicate shifts.
 */
export async function recordCheckIn(
  data: Omit<CheckInRecord, "id" | "createdAt" | "updatedAt">
): Promise<{ checkIn: CheckInRecord; alreadyExisted: boolean }> {
  const now = Date.now();
  const initialBreadcrumb: GpsBreadcrumb = {
    timestamp: now,
    lat: data.checkInLat,
    lng: data.checkInLng,
    accuracy: data.checkInAccuracy,
    distanceMeters: data.distanceMeters,
    inside: true,
  };

  const raw = stripUndefined({
    ...data,
    breadcrumbs: data.breadcrumbs || [initialBreadcrumb],
    lastHeartbeatAt: now,
    lastLat: data.checkInLat,
    lastLng: data.checkInLng,
    lastDistanceMeters: data.distanceMeters,
    inFencePingCount: 1,
    outOfFencePingCount: 0,
    createdAt: now,
    updatedAt: now,
  });

  const detId = buildDeterministicCheckInId(data.campaignId, data.storeCode, data.shiftDate);
  const docRef = doc(db, COLLECTION_NAME, detId);

  try {
    const result = await runTransaction(db, async (tx) => {
      const existingSnap = await tx.get(docRef);
      if (existingSnap.exists()) {
        const existingData = existingSnap.data() as CheckInRecord;
        // Idempotent retry: active shift OR exact same selfie SHA-256 hash retried after offline queue delay
        if (
          (existingData.status !== "checked_out" && existingData.status !== "rejected") ||
          (existingData.photoSha256 &&
            data.photoSha256 &&
            existingData.photoSha256 === data.photoSha256)
        ) {
          return {
            checkIn: { ...existingData, id: existingSnap.id },
            alreadyExisted: true,
          };
        }
        // If re-checking in on the same day after an earlier check-out with a new selfie, preserve samplesLogged & history
        const preservedRaw = stripUndefined({
          ...raw,
          samplesLogged: Math.max(Number(existingData.samplesLogged) || 0, Number(raw.samplesLogged) || 0),
          inFencePingCount: (Number(existingData.inFencePingCount) || 0) + 1,
          outOfFencePingCount: Number(existingData.outOfFencePingCount) || 0,
          breadcrumbs: [
            ...(Array.isArray(existingData.breadcrumbs) ? existingData.breadcrumbs.slice(-49) : []),
            initialBreadcrumb,
          ],
          createdAt: existingData.createdAt || now,
        });
        tx.set(docRef, preservedRaw);
        return {
          checkIn: { ...(preservedRaw as CheckInRecord), id: detId },
          alreadyExisted: false,
        };
      }
      tx.set(docRef, raw);
      return {
        checkIn: { ...(raw as CheckInRecord), id: detId },
        alreadyExisted: false,
      };
    });
    return result;
  } catch {
    const existingSnap = await getDoc(docRef);
    if (existingSnap.exists()) {
      const existingData = existingSnap.data() as CheckInRecord;
      if (existingData.status !== "checked_out" && existingData.status !== "rejected") {
        return {
          checkIn: { ...existingData, id: existingSnap.id },
          alreadyExisted: true,
        };
      }
    }
    await setDoc(docRef, raw, { merge: true });
    return {
      checkIn: { ...(raw as CheckInRecord), id: detId },
      alreadyExisted: false,
    };
  }
}

/**
 * Records departure / check-out for an active shift atomically inside a transaction.
 * Idempotent: repeated check-out calls return the original check-out record without mutating timestamps.
 */
export async function recordCheckOut(
  payload: CheckOutSubmitPayload,
  allowedRadius = 200
): Promise<CheckInRecord> {
  const docRef = doc(db, COLLECTION_NAME, payload.checkInId);

  return await runTransaction(db, async (tx) => {
    const snap = await tx.get(docRef);
    if (!snap.exists()) {
      throw new Error("Check-in record not found.");
    }

    const existing = snap.data() as CheckInRecord;
    if (existing.status === "checked_out") {
      return { ...existing, id: snap.id };
    }

    const nowIso = new Date().toISOString();
    const nowTs = Date.now();

    let hoursWorked = 0;
    if (existing.checkInTime) {
      const diffMs = nowTs - new Date(existing.checkInTime).getTime();
      hoursWorked = Math.max(0, Math.round((diffMs / (1000 * 60 * 60)) * 10) / 10);
    }

    const updates: Record<string, any> = {
      checkOutTime: nowIso,
      status: "checked_out",
      hoursWorked,
      updatedAt: nowTs,
    };

    if (isValidCoordinates(payload.latitude, payload.longitude)) {
      updates.checkOutLat = payload.latitude;
      updates.checkOutLng = payload.longitude;
      if (typeof payload.accuracy === "number") {
        updates.checkOutAccuracy = payload.accuracy;
      }
      if (isValidCoordinates(existing.targetLat, existing.targetLng)) {
        const evalOut = evaluateGeofence(
          {
            latitude: payload.latitude!,
            longitude: payload.longitude!,
            accuracy: payload.accuracy,
          },
          { latitude: existing.targetLat, longitude: existing.targetLng },
          allowedRadius
        );
        updates.checkOutDistanceMeters = evalOut.distance >= 0 ? evalOut.distance : undefined;
        updates.checkOutInsideFence = evalOut.inside;
      }
    }

    if (payload.notes !== undefined) {
      updates.notes = String(payload.notes).trim().slice(0, 2000);
    }

    const cleanUpdates = stripUndefined(updates);
    tx.update(docRef, cleanUpdates);

    return {
      ...existing,
      ...cleanUpdates,
      id: snap.id,
    };
  });
}

/**
 * Records a live GPS heartbeat during an active shift (Akida-style continuous presence).
 * Idempotent: deduplicates identical clientRequestId retries or rapid duplicate pings (< 5s apart at same coords)
 * so network retries never double-increment outOfFencePingCount or falsely flag a shift.
 */
export async function recordShiftHeartbeat(params: {
  checkInId: string;
  latitude: number;
  longitude: number;
  accuracy?: number;
  allowedRadius?: number;
  clientRequestId?: string;
}): Promise<{
  checkIn: CheckInRecord;
  inside: boolean;
  distanceMeters: number;
}> {
  const docRef = doc(db, COLLECTION_NAME, params.checkInId);
  const cleanReqId = sanitizeClientRequestId(params.clientRequestId);

  return await runTransaction(db, async (tx) => {
    const snap = await tx.get(docRef);
    if (!snap.exists()) {
      throw new Error("Active shift record not found.");
    }

    const existing = snap.data() as CheckInRecord & { lastHeartbeatRequestId?: string };
    if (existing.status === "checked_out") {
      throw new Error("Shift is already checked out.");
    }

    const evalPing = evaluateGeofence(
      {
        latitude: params.latitude,
        longitude: params.longitude,
        accuracy: params.accuracy,
      },
      { latitude: existing.targetLat, longitude: existing.targetLng },
      params.allowedRadius || 200
    );

    const now = Date.now();
    const dist = evalPing.distance >= 0 ? evalPing.distance : 0;

    const isSameRequestId = Boolean(cleanReqId && existing.lastHeartbeatRequestId === cleanReqId);
    const isRapidDuplicatePing = Boolean(
      existing.lastHeartbeatAt &&
        now - existing.lastHeartbeatAt < 5000 &&
        typeof existing.lastLat === "number" &&
        typeof existing.lastLng === "number" &&
        Math.abs(existing.lastLat - params.latitude) < 0.00002 &&
        Math.abs(existing.lastLng - params.longitude) < 0.00002
    );

    if (isSameRequestId || isRapidDuplicatePing) {
      return {
        checkIn: { ...existing, id: snap.id },
        inside: evalPing.inside,
        distanceMeters: dist,
      };
    }

    const crumb: GpsBreadcrumb = stripUndefined({
      timestamp: now,
      lat: params.latitude,
      lng: params.longitude,
      accuracy: params.accuracy,
      distanceMeters: dist,
      inside: evalPing.inside,
    });

    const prevCrumbs = Array.isArray(existing.breadcrumbs) ? existing.breadcrumbs : [];
    const nextCrumbs = [...prevCrumbs.slice(-49), crumb];
    const inCount = (existing.inFencePingCount || 0) + (evalPing.inside ? 1 : 0);
    const outCount = (existing.outOfFencePingCount || 0) + (evalPing.inside ? 0 : 1);

    // If BA has accumulated 2+ distinct out-of-fence pings while active, auto-flag shift for supervisor review
    const nextStatus =
      !evalPing.inside && outCount >= 2 && existing.status === "verified"
        ? "flagged"
        : existing.status;

    const updates = stripUndefined({
      breadcrumbs: nextCrumbs,
      lastHeartbeatAt: now,
      lastHeartbeatRequestId: cleanReqId,
      lastLat: params.latitude,
      lastLng: params.longitude,
      lastDistanceMeters: dist,
      inFencePingCount: inCount,
      outOfFencePingCount: outCount,
      status: nextStatus,
      updatedAt: now,
    });

    tx.update(docRef, updates);

    return {
      checkIn: { ...existing, ...updates, id: snap.id },
      inside: evalPing.inside,
      distanceMeters: dist,
    };
  });
}

/**
 * Supervisor review action: approves or rejects a flagged check-in record atomically.
 * Idempotent: repeated identical review decisions return existing record without mutating reviewedAt.
 */
export async function reviewCheckInRecord(params: {
  checkInId: string;
  decision: "approved" | "rejected";
  reviewedBy: string;
  reviewNote?: string;
}): Promise<CheckInRecord> {
  const docRef = doc(db, COLLECTION_NAME, params.checkInId);
  const cleanNote = params.reviewNote ? params.reviewNote.trim().slice(0, 1000) : undefined;

  return await runTransaction(db, async (tx) => {
    const snap = await tx.get(docRef);
    if (!snap.exists()) {
      throw new Error("Check-in record not found.");
    }

    const existing = snap.data() as CheckInRecord;
    const nextStatus =
      existing.status === "checked_out"
        ? "checked_out"
        : params.decision === "approved"
        ? "verified"
        : "rejected";

    if (
      existing.reviewStatus === params.decision &&
      existing.status === nextStatus &&
      (existing.reviewNote || undefined) === cleanNote
    ) {
      return { ...existing, id: snap.id };
    }

    const now = Date.now();
    const updates = stripUndefined({
      status: nextStatus,
      reviewStatus: params.decision,
      reviewedBy: params.reviewedBy.slice(0, 120),
      reviewedAt: now,
      reviewNote: cleanNote,
      updatedAt: now,
    });

    tx.update(docRef, updates);
    return { ...existing, ...updates, id: snap.id };
  });
}

/**
 * Retrieves today's check-in record for a specific store if one exists.
 * Prioritizes active shifts over checked-out shifts.
 */
export async function getStoreTodayCheckIn(
  campaignId: string,
  storeCode: string,
  dateStr?: string
): Promise<CheckInRecord | null> {
  const targetDate = dateStr || getTodayDateStr();
  const cleanCode = storeCode.trim().toLowerCase();

  try {
    // 1. Check deterministic ID first
    const detId = buildDeterministicCheckInId(campaignId, cleanCode, targetDate);
    const detSnap = await getDoc(doc(db, COLLECTION_NAME, detId));
    if (detSnap.exists()) {
      return { ...(detSnap.data() as CheckInRecord), id: detSnap.id };
    }

    // 2. Fallback query for legacy auto-ID records
    const q = query(
      collection(db, COLLECTION_NAME),
      where("campaignId", "==", campaignId),
      where("shiftDate", "==", targetDate)
    );

    const snap = await getDocs(q);
    let fallbackMatch: CheckInRecord | null = null;
    for (const d of snap.docs) {
      const data = d.data() as CheckInRecord;
      if (data.storeCode && data.storeCode.trim().toLowerCase() === cleanCode) {
        const rec = { ...data, id: d.id };
        if (rec.status !== "checked_out" && rec.status !== "rejected") {
          return rec;
        }
        fallbackMatch = rec;
      }
    }
    return fallbackMatch;
  } catch (err) {
    console.warn("Could not query store today check-in:", err);
  }

  return null;
}

export async function getCheckInById(checkInId: string): Promise<CheckInRecord | null> {
  try {
    const snap = await getDoc(doc(db, COLLECTION_NAME, checkInId));
    if (snap.exists()) {
      return { ...(snap.data() as CheckInRecord), id: snap.id };
    }
  } catch (err) {
    console.warn("Could not fetch check-in by id:", err);
  }
  return null;
}

/**
 * Fetches ONLY `photoUrl` for a targeted page of check-in IDs (max 20 per call) scoped to `campaignId`.
 * Used by the 12-per-page Audit Attendance Photos wall so each page stays small and loads rapidly.
 */
export async function getCheckInPhotosByIds(
  campaignId: string,
  checkInIds: string[]
): Promise<Record<string, string>> {
  const cleanCampaign = campaignId.trim().toLowerCase();
  const uniqueIds = Array.from(
    new Set(
      checkInIds
        .map((id) => String(id || "").trim())
        .filter((id) => id.length > 0 && id.length <= 160 && !id.includes("/"))
    )
  ).slice(0, 20);

  if (uniqueIds.length === 0) return {};
  const photos: Record<string, string> = {};

  const adminDb = await getAdminFirestoreOrNull();
  if (adminDb) {
    try {
      const refs = uniqueIds.map((id) => adminDb.collection(COLLECTION_NAME).doc(id));
      const snaps = await adminDb.getAll(...refs, {
        fieldMask: ["campaignId", "photoUrl"],
      });
      for (const snap of snaps) {
        if (!snap.exists) continue;
        const data = snap.data() as { campaignId?: string; photoUrl?: string } | undefined;
        if (
          data?.photoUrl &&
          (!data.campaignId || data.campaignId.trim().toLowerCase() === cleanCampaign)
        ) {
          photos[snap.id] = data.photoUrl;
        }
      }
      return photos;
    } catch (err) {
      console.warn("Admin getCheckInPhotosByIds failed, falling back to client SDK:", err);
    }
  }

  const snaps = await Promise.all(
    uniqueIds.map((id) => getDoc(doc(db, COLLECTION_NAME, id)).catch(() => null))
  );
  for (const snap of snaps) {
    if (!snap || !snap.exists()) continue;
    const data = snap.data() as { campaignId?: string; photoUrl?: string };
    if (
      data?.photoUrl &&
      (!data.campaignId || data.campaignId.trim().toLowerCase() === cleanCampaign)
    ) {
      photos[snap.id] = data.photoUrl;
    }
  }
  return photos;
}

/**
 * Retrieves all check-in records for a campaign on a given date or date range.
 * Optimization:
 * 1. Checks 30s server-side TTL cache (unless `bypassCache` is true).
 * 2. When `firebase-admin` is configured, uses native server gRPC + `.select(...)` field projection
 *    when `includePhotos === false` so heavy 150-300 KB base64 selfies are NEVER downloaded from Firestore.
 * 3. Avoids concurrent Web SDK fanout (which stalls WebChannel in Node.js serverless): tries indexed
 *    range query first and falls back to a single `campaignId` query filtered in memory.
 */
export async function getDailyCheckIns(
  campaignId: string,
  dateStr?: string,
  endDateStr?: string,
  bypassCache = false,
  includePhotos = false
): Promise<CheckInRecord[]> {
  const cleanCampaign = campaignId.trim().toLowerCase();
  const targetDate = dateStr || getTodayDateStr();
  const isRange = Boolean(endDateStr && endDateStr !== targetDate);
  const minDate = isRange && endDateStr! < targetDate ? endDateStr! : targetDate;
  const maxDate = isRange && endDateStr! > targetDate ? endDateStr! : targetDate;

  const cacheKey = `${cleanCampaign}::${minDate}::${maxDate}::${includePhotos ? "full" : "lite"}`;
  if (!bypassCache) {
    const cached = checkInsRangeCache.get(cacheKey);
    if (cached) return cached;
  }

  let result: CheckInRecord[] = [];
  const adminDb = await getAdminFirestoreOrNull();

  if (adminDb) {
    try {
      const colRef = adminDb.collection(COLLECTION_NAME);
      let baseQuery: any = isRange
        ? colRef
            .where("campaignId", "==", cleanCampaign)
            .where("shiftDate", ">=", minDate)
            .where("shiftDate", "<=", maxDate)
        : colRef
            .where("campaignId", "==", cleanCampaign)
            .where("shiftDate", "==", targetDate);

      if (!includePhotos) {
        baseQuery = baseQuery.select(...CHECKIN_SUMMARY_SELECT_FIELDS);
      }

      const snap = await baseQuery.get();
      result = snap.docs
        .map((d: any) => {
          const rec = { ...(d.data() as CheckInRecord), id: d.id };
          return includePhotos
            ? rec
            : { ...rec, hasPhoto: Boolean(rec.photoSha256 || rec.photoUrl || rec.hasPhoto) };
        })
        .sort((a: CheckInRecord, b: CheckInRecord) =>
          (b.checkInTime || "").localeCompare(a.checkInTime || "")
        );

      checkInsRangeCache.set(cacheKey, result, QUERY_CACHE_TTL_MS);
      return result;
    } catch {
      // Fall back to single campaignId admin query (still uses .select() so zero selfies transferred!)
      try {
        let qAll: any = adminDb
          .collection(COLLECTION_NAME)
          .where("campaignId", "==", cleanCampaign);
        if (!includePhotos) {
          qAll = qAll.select(...CHECKIN_SUMMARY_SELECT_FIELDS);
        }
        const snap = await qAll.get();
        result = snap.docs
          .map((d: any) => {
            const rec = { ...(d.data() as CheckInRecord), id: d.id };
            return includePhotos
              ? rec
              : { ...rec, hasPhoto: Boolean(rec.photoSha256 || rec.photoUrl || rec.hasPhoto) };
          })
          .filter((r: CheckInRecord) =>
            isRange ? r.shiftDate >= minDate && r.shiftDate <= maxDate : r.shiftDate === targetDate
          )
          .sort((a: CheckInRecord, b: CheckInRecord) =>
            (b.checkInTime || "").localeCompare(a.checkInTime || "")
          );
        checkInsRangeCache.set(cacheKey, result, QUERY_CACHE_TTL_MS);
        return result;
      } catch (adminErr) {
        console.warn("Admin Firestore getDailyCheckIns failed, falling back to client SDK:", adminErr);
      }
    }
  }

  // Web SDK fallback (1 single query — never fan out 7-31 parallel WebChannel streams in Node.js)
  if (isRange) {
    try {
      const qIndexedRange = query(
        collection(db, COLLECTION_NAME),
        where("campaignId", "==", cleanCampaign),
        where("shiftDate", ">=", minDate),
        where("shiftDate", "<=", maxDate)
      );
      const snap = await getDocs(qIndexedRange);
      result = snap.docs
        .map((d) => {
          const rec = { ...(d.data() as CheckInRecord), id: d.id };
          return includePhotos ? rec : stripHeavyCheckInFields(rec);
        })
        .sort((a, b) => (b.checkInTime || "").localeCompare(a.checkInTime || ""));
    } catch {
      try {
        const qRange = query(
          collection(db, COLLECTION_NAME),
          where("campaignId", "==", cleanCampaign)
        );
        const snap = await getDocs(qRange);
        result = snap.docs
          .map((d) => {
            const rec = { ...(d.data() as CheckInRecord), id: d.id };
            return includePhotos ? rec : stripHeavyCheckInFields(rec);
          })
          .filter((r) => r.shiftDate >= minDate && r.shiftDate <= maxDate)
          .sort((a, b) => (b.checkInTime || "").localeCompare(a.checkInTime || ""));
      } catch (errRange) {
        console.error("Failed to fetch range checkins:", errRange);
        return [];
      }
    }

    checkInsRangeCache.set(cacheKey, result, QUERY_CACHE_TTL_MS);
    return result;
  }

  try {
    const q = query(
      collection(db, COLLECTION_NAME),
      where("campaignId", "==", cleanCampaign),
      where("shiftDate", "==", targetDate)
    );
    const snap = await getDocs(q);
    result = snap.docs
      .map((d) => {
        const rec = { ...(d.data() as CheckInRecord), id: d.id };
        return includePhotos ? rec : stripHeavyCheckInFields(rec);
      })
      .sort((a, b) => (b.checkInTime || "").localeCompare(a.checkInTime || ""));
  } catch (err2) {
    console.error("Failed to fetch daily checkins:", err2);
    return [];
  }

  checkInsRangeCache.set(cacheKey, result, QUERY_CACHE_TTL_MS);
  return result;
}

/**
 * Atomically increments or decrements the shift sample/engagement counter (+1/-1 sample).
 * Supports optional clientRequestId to prevent duplicate increments on network retry.
 */
export async function updateShiftSampleCounter(
  checkInId: string,
  delta: number,
  clientRequestId?: string
): Promise<number> {
  const safeDelta = delta < 0 ? -1 : 1;
  const cleanReqId = sanitizeClientRequestId(clientRequestId);
  const docRef = doc(db, COLLECTION_NAME, checkInId);

  try {
    return await runTransaction(db, async (tx) => {
      const currentSnap = await tx.get(docRef);
      if (!currentSnap.exists()) {
        throw new Error("Check-in record not found.");
      }
      const data = currentSnap.data();
      const currentCount = (data?.samplesLogged as number) || 0;
      if (cleanReqId && data?.lastCounterRequestId === cleanReqId) {
        return currentCount;
      }
      if (safeDelta < 0 && currentCount <= 0) {
        return 0;
      }
      const nextCount = Math.max(0, currentCount + safeDelta);
      const updates: Record<string, any> = {
        samplesLogged: increment(safeDelta),
        updatedAt: Date.now(),
      };
      if (cleanReqId) {
        updates.lastCounterRequestId = cleanReqId;
      }
      tx.update(docRef, updates);
      return nextCount;
    });
  } catch (err) {
    const currentSnap = await getDoc(docRef);
    if (!currentSnap.exists()) {
      throw new Error("Check-in record not found.");
    }
    const data = currentSnap.data();
    const currentCount = (data?.samplesLogged as number) || 0;
    if (cleanReqId && data?.lastCounterRequestId === cleanReqId) {
      return currentCount;
    }
    if (safeDelta < 0 && currentCount <= 0) return 0;
    const updates: Record<string, any> = {
      samplesLogged: increment(safeDelta),
      updatedAt: Date.now(),
    };
    if (cleanReqId) {
      updates.lastCounterRequestId = cleanReqId;
    }
    await updateDoc(docRef, updates);
    return Math.max(0, currentCount + safeDelta);
  }
}

/**
 * Records a consumer / mother survey response in Firestore "surveys" collection
 * using a brand-prefixed Respondent ID (e.g. "MOLFIX-849201", "PZ-394012") and an
 * atomic transaction that guarantees idempotency and prevents duplicate shift counter increments.
 */
export async function recordSurvey(
  data: Omit<SurveyRecord, "id" | "createdAt"> & {
    respondentId?: string;
    clientRequestId?: string;
  },
  campaignMeta?: { brandName?: string; name?: string; id?: string } | null
): Promise<{ survey: SurveyRecord; samplesLogged: number; alreadyExisted: boolean }> {
  const now = Date.now();
  const cleanReqId = sanitizeClientRequestId(data.clientRequestId);
  const resolvedCampaign =
    campaignMeta || (await getCampaign(data.campaignId)) || { id: data.campaignId };

  const candidateId = generateRespondentId(
    resolvedCampaign,
    data.respondentId,
    cleanReqId
  );

  const { respondentId: _omitRespondentId, ...restData } = data;

  const primarySurveyRef = doc(db, SURVEYS_COLLECTION, candidateId);
  const checkInRef = data.checkInId ? doc(db, COLLECTION_NAME, data.checkInId) : null;

  return await runTransaction(db, async (tx) => {
    const [existingSurveySnap, checkInSnap] = await Promise.all([
      tx.get(primarySurveyRef),
      checkInRef ? tx.get(checkInRef) : Promise.resolve(null),
    ]);

    const currentSamples = Number(checkInSnap?.data()?.samplesLogged) || 0;

    let finalSurveyId = candidateId;
    let targetSurveyRef = primarySurveyRef;

    if (existingSurveySnap.exists()) {
      const existing = existingSurveySnap.data() as SurveyRecord;
      const isSameRetry =
        existing.campaignId === data.campaignId &&
        existing.checkInId === data.checkInId &&
        ((cleanReqId && existing.clientRequestId === cleanReqId) ||
          (!cleanReqId &&
            (existing.respondentName || "").trim().toLowerCase() ===
              (data.respondentName || "").trim().toLowerCase() &&
            (existing.respondentPhone || "").trim() ===
              (data.respondentPhone || "").trim()));

      if (isSameRetry) {
        return {
          survey: { ...existing, id: existingSurveySnap.id },
          samplesLogged: currentSamples,
          alreadyExisted: true,
        };
      }

      // Collision defense: another survey already owns this 6-digit ID -> assign a fresh cryptographic Respondent ID
      finalSurveyId = generateRespondentId(resolvedCampaign);
      targetSurveyRef = doc(db, SURVEYS_COLLECTION, finalSurveyId);
    }

    const cleanData = stripUndefined({
      ...restData,
      id: finalSurveyId,
      clientRequestId: cleanReqId,
      createdAt: now,
    }) as SurveyRecord;

    tx.set(targetSurveyRef, cleanData);

    let nextSamplesLogged = currentSamples;
    if (checkInRef && checkInSnap && checkInSnap.exists()) {
      nextSamplesLogged = currentSamples + 1;
      tx.update(checkInRef, {
        samplesLogged: increment(1),
        updatedAt: now,
      });
    }

    return {
      survey: cleanData,
      samplesLogged: nextSamplesLogged,
      alreadyExisted: false,
    };
  });
}

/**
 * Retrieves survey submissions for a campaign on a given date or date range.
 * Optimization:
 * 1. Checks 30s server-side TTL cache (unless `bypassCache` is true).
 * 2. Uses `firebase-admin` native server gRPC when configured (zero WebChannel stalls).
 * 3. Tries indexed range query (`campaignId` + `shiftDate >= min && <= max`) first, and
 *    falls back cleanly to 1 single `campaignId` query (never 7-31 parallel WebChannel streams).
 */
export async function getDailySurveys(
  campaignId: string,
  dateStr?: string,
  checkInId?: string,
  endDateStr?: string,
  bypassCache = false
): Promise<SurveyRecord[]> {
  const cleanCampaign = campaignId.trim().toLowerCase();
  const targetDate = dateStr || getTodayDateStr();
  const isRange = Boolean(endDateStr && endDateStr !== targetDate);
  const minDate = isRange && endDateStr! < targetDate ? endDateStr! : targetDate;
  const maxDate = isRange && endDateStr! > targetDate ? endDateStr! : targetDate;

  const cacheKey = `${cleanCampaign}::${minDate}::${maxDate}`;
  if (!bypassCache && !checkInId) {
    const cached = surveysRangeCache.get(cacheKey);
    if (cached) return cached;
  }

  const adminDb = await getAdminFirestoreOrNull();
  if (adminDb) {
    try {
      const colRef = adminDb.collection(SURVEYS_COLLECTION);
      if (checkInId) {
        const snap = await colRef.where("checkInId", "==", checkInId).get();
        return snap.docs
          .map((d) => ({ ...(d.data() as SurveyRecord), id: d.id }))
          .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      }

      let snap;
      try {
        const qAdmin = isRange
          ? colRef
              .where("campaignId", "==", cleanCampaign)
              .where("shiftDate", ">=", minDate)
              .where("shiftDate", "<=", maxDate)
          : colRef
              .where("campaignId", "==", cleanCampaign)
              .where("shiftDate", "==", targetDate);
        snap = await qAdmin.get();
      } catch {
        snap = await colRef.where("campaignId", "==", cleanCampaign).get();
      }

      const adminList = snap.docs
        .map((d) => ({ ...(d.data() as SurveyRecord), id: d.id }))
        .filter((s) =>
          isRange ? s.shiftDate >= minDate && s.shiftDate <= maxDate : s.shiftDate === targetDate
        )
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

      surveysRangeCache.set(cacheKey, adminList, QUERY_CACHE_TTL_MS);
      return adminList;
    } catch (adminErr) {
      console.warn("Admin Firestore getDailySurveys failed, falling back to client SDK:", adminErr);
    }
  }

  let list: SurveyRecord[] = [];

  if (checkInId) {
    try {
      const qShift = query(
        collection(db, SURVEYS_COLLECTION),
        where("checkInId", "==", checkInId)
      );
      const snap = await getDocs(qShift);
      return snap.docs
        .map((d) => ({
          ...(d.data() as SurveyRecord),
          id: d.id,
        }))
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    } catch {
      // Fall through to campaign+date query below
    }
  }

  if (isRange) {
    try {
      const qIndexedRange = query(
        collection(db, SURVEYS_COLLECTION),
        where("campaignId", "==", cleanCampaign),
        where("shiftDate", ">=", minDate),
        where("shiftDate", "<=", maxDate)
      );
      const snap = await getDocs(qIndexedRange);
      list = snap.docs
        .map((d) => ({
          ...(d.data() as SurveyRecord),
          id: d.id,
        }))
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    } catch {
      try {
        const qAll = query(
          collection(db, SURVEYS_COLLECTION),
          where("campaignId", "==", cleanCampaign)
        );
        const snap = await getDocs(qAll);
        list = snap.docs
          .map((d) => ({
            ...(d.data() as SurveyRecord),
            id: d.id,
          }))
          .filter((s) => s.shiftDate >= minDate && s.shiftDate <= maxDate)
          .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      } catch (errRange) {
        console.error("Failed to fetch range surveys:", errRange);
        return [];
      }
    }
  } else {
    try {
      const qSingle = query(
        collection(db, SURVEYS_COLLECTION),
        where("campaignId", "==", cleanCampaign),
        where("shiftDate", "==", targetDate)
      );
      const snap = await getDocs(qSingle);
      list = snap.docs
        .map((d) => ({
          ...(d.data() as SurveyRecord),
          id: d.id,
        }))
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    } catch (errSingle) {
      console.error("Failed to fetch daily surveys:", errSingle);
      return [];
    }
  }

  if (!checkInId) {
    surveysRangeCache.set(cacheKey, list, QUERY_CACHE_TTL_MS);
    return list;
  }

  return list.filter((s) => s.checkInId === checkInId);
}

export async function getAllCampaigns(): Promise<Campaign[]> {
  try {
    const snap = await getDocs(collection(db, "campaigns"));
    const list = snap.docs
      .filter((d) => d.id !== SUPERADMIN_CONFIG_DOC_ID)
      .map((d) => ({
        id: d.id,
        ...(d.data() as Campaign),
      }));
    if (list.length > 0) {
      return list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    }
  } catch (err) {
    console.warn("Could not list campaigns from Firestore:", err);
  }
  return [
    {
      id: "golden-morn",
      name: "Nestlé Golden Morn Activation",
      brandName: "Golden Morn",
      activationType: "retail",
      adminUsername: "goldenmorn",
      adminPin: "2026",
      stores: DEFAULT_DEMO_STORES,
      primaryColor: "#00BFA6",
      secondaryColor: "#FF6B35",
      active: true,
    },
  ];
}

export async function saveCampaign(campaign: Campaign): Promise<Campaign> {
  const slug = (campaign.id || "golden-morn").trim().toLowerCase().replace(/[^a-z0-9-_]/g, "-");
  const docRef = doc(db, "campaigns", slug);
  const now = Date.now();
  const payload = stripUndefined({
    ...campaign,
    id: slug,
    updatedAt: now,
    createdAt: campaign.createdAt || now,
  });
  await setDoc(docRef, payload, { merge: true });
  return payload as Campaign;
}

/**
 * Ground-truthing: updates the lat/lng coordinates for a store in a campaign using a transaction.
 */
export async function updateStoreCoordinates(
  campaignId: string,
  storeCode: string,
  lat: number,
  lng: number
): Promise<boolean> {
  if (!isValidCoordinates(lat, lng)) return false;
  try {
    const docRef = doc(db, "campaigns", campaignId);
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(docRef);
      if (!snap.exists()) throw new Error("Campaign not found");
      const campaign = snap.data() as Campaign;
      const stores = (campaign.stores || []).map((s) => {
        const code = s.storeCode || (s as any).code || s.id;
        if (code === storeCode) {
          return { ...s, lat, lng };
        }
        return s;
      });
      tx.update(docRef, { stores, updatedAt: Date.now() });
    });
    return true;
  } catch (err) {
    console.error("Failed to update store coordinates:", err);
    return false;
  }
}

/**
 * Pre-configured realistic Nigerian stores with GPS geofence coordinates.
 */
export const DEFAULT_DEMO_STORES: StoreLocation[] = [
  {
    id: "magboro-island-estate",
    name: "Field Ops Hub - Island Estate",
    storeCode: "magboro-island-estate",
    state: "Ogun",
    address: "10 Balegi Avenue, Island Estate, Magboro, Ogun State",
    pin: "1234",
    baName: "Ifeoluwa Olawoore",
    baPhone: "08030001234",
    isActive: true,
    lat: 6.7148,
    lng: 3.4025,
    geofenceRadius: 200,
  },
  {
    id: "exp-marketing-ikeja",
    name: "EXP Marketing HQ",
    storeCode: "exp-marketing-ikeja",
    state: "Lagos",
    address: "10 Adekunle Fajuyi Way, GRA Ikeja, Lagos",
    pin: "1234",
    baName: "Ifeoluwa Olawoore",
    baPhone: "08030001234",
    isActive: true,
    lat: 6.5702,
    lng: 3.3496,
    geofenceRadius: 200,
  },
  {
    id: "spar-ilupeju",
    name: "Spar Supermarket Ilupeju",
    storeCode: "spar-ilupeju",
    state: "Lagos",
    address: "31/33 Town Planning Way, Ilupeju, Lagos",
    pin: "1234",
    baName: "Chidinma Okafor",
    baPhone: "08031234567",
    isActive: true,
    lat: 6.5492,
    lng: 3.3644,
    geofenceRadius: 100,
  },
  {
    id: "justrite-bariga",
    name: "Justrite Superstore Bariga",
    storeCode: "justrite-bariga",
    state: "Lagos",
    address: "24 Jagunmolu Street, Bariga, Lagos",
    pin: "2345",
    baName: "Tunde Adebayo",
    baPhone: "08029876543",
    isActive: true,
    lat: 6.5385,
    lng: 3.3892,
    geofenceRadius: 100,
  },
  {
    id: "hubmart-vi",
    name: "Hubmart Stores Victoria Island",
    storeCode: "hubmart-vi",
    state: "Lagos",
    address: "35 Adeola Odeku St, Victoria Island, Lagos",
    pin: "3456",
    baName: "Amina Bello",
    baPhone: "08181122334",
    isActive: true,
    lat: 6.4312,
    lng: 3.4248,
    geofenceRadius: 80,
  },
  {
    id: "health-trust-wuse",
    name: "Health Trust Pharmacy Wuse 2",
    storeCode: "health-trust-wuse",
    state: "FCT - Abuja",
    address: "Aminu Kano Crescent, Wuse 2, Abuja",
    pin: "4567",
    baName: "Ibrahim Sani",
    baPhone: "08095566778",
    isActive: true,
    lat: 9.0765,
    lng: 7.4812,
    geofenceRadius: 100,
  },
];

/**
 * Seeds the campaign with realistic pre-configured geotagged stores.
 */
export async function seedDemoStores(campaignId = "golden-morn"): Promise<StoreLocation[]> {
  const docRef = doc(db, "campaigns", campaignId);
  const snap = await getDoc(docRef);

  const existingData = snap.exists() ? (snap.data() as Campaign) : null;
  const campaignData: Campaign = {
    id: campaignId,
    name: existingData?.name || "Nestlé Golden Morn Activation",
    brandName: existingData?.brandName || "Golden Morn",
    stores: DEFAULT_DEMO_STORES,
    primaryColor: existingData?.primaryColor || "#00BFA6",
    secondaryColor: existingData?.secondaryColor || "#FF6B35",
    active: true,
  };

  await setDoc(docRef, campaignData, { merge: true });
  return DEFAULT_DEMO_STORES;
}

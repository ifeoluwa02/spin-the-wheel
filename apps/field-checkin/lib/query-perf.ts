import type { CheckInRecord, StoreLocation, SurveyQuestion, SurveyRecord } from "./types";
import { DEFAULT_HOSPITAL_QUESTIONS } from "./survey-templates";

/**
 * Enumerates every YYYY-MM-DD date string inclusively between `minDate` and `maxDate`
 * using UTC calendar math (zero local-timezone drift).
 * Returns an empty array if inputs are malformed or exceed `maxDays`.
 */
export function enumerateDateRange(
  minDate: string,
  maxDate: string,
  maxDays = 31
): string[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(minDate) || !/^\d{4}-\d{2}-\d{2}$/.test(maxDate)) {
    return [];
  }
  const start = new Date(`${minDate}T00:00:00Z`);
  const end = new Date(`${maxDate}T00:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) {
    return [];
  }
  const diffDays = Math.round((end.getTime() - start.getTime()) / (24 * 60 * 60 * 1000)) + 1;
  if (diffDays <= 0 || diffDays > maxDays) {
    return [];
  }

  const dates: string[] = [];
  for (let i = 0; i < diffDays; i++) {
    const d = new Date(start.getTime() + i * 24 * 60 * 60 * 1000);
    dates.push(d.toISOString().slice(0, 10));
  }
  return dates;
}

/**
 * Strips heavy base64 selfie blobs (`photoUrl`, typically 100-300 KB each) and large
 * breadcrumb arrays from bulk check-in list responses while preserving `hasPhoto` so the
 * Supervisor Dashboard can lazy-load photos on demand (95%+ payload reduction).
 */
export function stripHeavyCheckInFields(record: CheckInRecord): CheckInRecord {
  const { photoUrl, breadcrumbs, ...rest } = record;
  return {
    ...rest,
    hasPhoto: Boolean(photoUrl || record.hasPhoto),
  };
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

/**
 * Lightweight bounded in-memory TTL cache for server-side dashboard range queries.
 * Automatically evicts expired entries and supports prefix invalidation on writes.
 */
export class InMemoryTtlCache<T> {
  private store = new Map<string, CacheEntry<T>>();
  private readonly maxEntries: number;

  constructor(maxEntries = 150) {
    this.maxEntries = maxEntries;
  }

  get(key: string): T | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }
    return entry.value;
  }

  set(key: string, value: T, ttlMs = 30_000): void {
    if (this.store.size >= this.maxEntries && !this.store.has(key)) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }
    this.store.set(key, { value, expiresAt: Date.now() + ttlMs });
  }

  invalidatePrefix(prefix: string): void {
    for (const key of this.store.keys()) {
      if (key.startsWith(prefix)) {
        this.store.delete(key);
      }
    }
  }

  clear(): void {
    this.store.clear();
  }
}

export interface ServerAnalyticsChart {
  id: string;
  title: string;
  subtitle: string;
  data: Array<{ label: string; count: number; color?: string }>;
}

export interface ServerSurveyAnalytics {
  totalRespondents: number;
  activeLocationsCount: number;
  activeBasCount: number;
  consentRatePct: number;
  availableBas: string[];
  availableStores: string[];
  charts: ServerAnalyticsChart[];
}

export function resolveSurveyQuestionAnswer(s: SurveyRecord, q: SurveyQuestion): string {
  if (s.surveyAnswers && s.surveyAnswers[q.id] !== undefined && s.surveyAnswers[q.id] !== "") {
    return String(s.surveyAnswers[q.id]);
  }
  const idLow = q.id.toLowerCase();
  if (idLow.includes("mother_name") || (idLow.includes("name") && !idLow.includes("hospital"))) {
    return s.respondentName || "—";
  }
  if (q.type === "tel" || idLow.includes("phone")) {
    return s.respondentPhone || "—";
  }
  if (idLow.includes("clinic")) {
    return s.clinicType || "—";
  }
  if (q.autoFillStoreName || idLow.includes("hospital")) {
    return s.hospitalName || s.storeName || "—";
  }
  if (q.type === "radio_consent" || idLow.includes("consent")) {
    if (s.marketingConsentLabel) return s.marketingConsentLabel;
    if (typeof s.marketingConsent === "boolean") {
      return s.marketingConsent ? "Yes (Consented)" : "No (Opted Out)";
    }
    return "—";
  }
  return "—";
}

function buildStoreMap(stores: StoreLocation[]): Map<string, StoreLocation> {
  const map = new Map<string, StoreLocation>();
  for (const s of stores) {
    const c1 = (s.storeCode || "").trim().toLowerCase();
    const c2 = (s.id || "").trim().toLowerCase();
    const c3 = ((s as any).code || "").trim().toLowerCase();
    if (c1) map.set(c1, s);
    if (c2) map.set(c2, s);
    if (c3) map.set(c3, s);
  }
  return map;
}

/**
 * Filters surveys on the server by BA, State, and search query, then returns only the requested page.
 */
export function filterAndPaginateSurveys(params: {
  surveys: SurveyRecord[];
  stores?: StoreLocation[];
  baFilter?: string;
  stateFilter?: string;
  searchQuery?: string;
  page?: number;
  limit?: number;
}): {
  items: SurveyRecord[];
  totalCount: number;
  page: number;
  totalPages: number;
  limit: number;
  filteredAll: SurveyRecord[];
} {
  const {
    surveys,
    stores = [],
    baFilter = "all",
    stateFilter = "all",
    searchQuery = "",
  } = params;
  const storeMap = buildStoreMap(stores);
  const q = searchQuery.trim().toLowerCase();
  const baLow = baFilter.trim().toLowerCase();
  const stateLow = stateFilter.trim().toLowerCase();

  const filteredAll = surveys.filter((s) => {
    if (baLow && baLow !== "all" && (s.baName || "").toLowerCase() !== baLow) {
      return false;
    }
    if (stateLow && stateLow !== "all") {
      const st = storeMap.get((s.storeCode || "").trim().toLowerCase());
      if (st?.state?.toLowerCase() !== stateLow) {
        return false;
      }
    }
    if (!q) return true;
    return (
      (s.respondentName || "").toLowerCase().includes(q) ||
      Boolean(s.respondentPhone && s.respondentPhone.includes(q)) ||
      (s.storeName || "").toLowerCase().includes(q) ||
      (s.storeCode || "").toLowerCase().includes(q) ||
      (s.baName || "").toLowerCase().includes(q) ||
      (s.id || "").toLowerCase().includes(q)
    );
  });

  const safeLimit = Math.min(200, Math.max(10, Math.round(params.limit || 100)));
  const totalCount = filteredAll.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / safeLimit));
  const safePage = Math.min(totalPages, Math.max(1, Math.round(params.page || 1)));
  const startIdx = (safePage - 1) * safeLimit;

  return {
    items: filteredAll.slice(startIdx, startIdx + safeLimit),
    totalCount,
    page: safePage,
    totalPages,
    limit: safeLimit,
    filteredAll,
  };
}

/**
 * Server-side aggregation for the Visual Analytics tab.
 * Produces a lightweight (~2-4 KB) summary payload instead of sending thousands of raw survey rows.
 */
export function aggregateSurveyAnalytics(params: {
  surveys: SurveyRecord[];
  questions?: SurveyQuestion[];
  activationType?: string;
  stores?: StoreLocation[];
  baFilter?: string;
  stateFilter?: string;
  searchQuery?: string;
  selectedBas?: string[];
  selectedStores?: string[];
  selectedStates?: string[];
}): ServerSurveyAnalytics {
  const {
    surveys,
    stores = [],
    baFilter = "all",
    stateFilter = "all",
    searchQuery = "",
    selectedBas = [],
    selectedStores = [],
    selectedStates = [],
  } = params;

  const { filteredAll: baseFiltered } = filterAndPaginateSurveys({
    surveys,
    stores,
    baFilter,
    stateFilter,
    searchQuery,
    page: 1,
    limit: 1,
  });

  const storeMap = buildStoreMap(stores);

  const availableBasSet = new Set<string>();
  const availableStoresSet = new Set<string>();
  for (const s of baseFiltered) {
    if (s.baName?.trim()) availableBasSet.add(s.baName.trim());
    if (s.storeName?.trim()) availableStoresSet.add(s.storeName.trim());
  }

  const sliced = baseFiltered.filter((s) => {
    if (selectedBas.length > 0 && !selectedBas.includes(s.baName)) return false;
    if (selectedStores.length > 0 && !selectedStores.includes(s.storeName)) return false;
    if (selectedStates.length > 0) {
      const st = storeMap.get((s.storeCode || "").trim().toLowerCase());
      if (!st?.state || !selectedStates.includes(st.state)) return false;
    }
    return true;
  });

  const activeQuestions: SurveyQuestion[] =
    params.questions && params.questions.length > 0
      ? params.questions
      : params.activationType === "hospital" || sliced.some((s) => s.surveyType === "hospital")
      ? DEFAULT_HOSPITAL_QUESTIONS
      : [];

  const charts: ServerAnalyticsChart[] = [];

  for (const q of activeQuestions) {
    if (q.type === "select" || q.type === "checkbox" || q.type === "radio_consent") {
      const counts = new Map<string, number>();
      for (const s of sliced) {
        const raw = resolveSurveyQuestionAnswer(s, q);
        if (q.type === "checkbox") {
          const parts = raw
            .split(",")
            .map((p) => p.trim())
            .filter((p) => p && p !== "—");
          for (const part of parts) {
            counts.set(part, (counts.get(part) || 0) + 1);
          }
        } else if (q.type === "radio_consent") {
          const label = raw.toLowerCase().startsWith("yes")
            ? "Yes — Consented"
            : raw.toLowerCase().startsWith("no")
            ? "No — Opted Out"
            : "Unspecified";
          counts.set(label, (counts.get(label) || 0) + 1);
        } else {
          const label = raw && raw !== "—" ? raw : "Unspecified";
          counts.set(label, (counts.get(label) || 0) + 1);
        }
      }
      charts.push({
        id: q.id,
        title: q.label,
        subtitle: "Response distribution",
        data: Array.from(counts.entries())
          .map(([label, count]) => ({ label, count }))
          .sort((a, b) => b.count - a.count),
      });
    }
  }

  const byStore = new Map<string, number>();
  const byBa = new Map<string, number>();
  const storeCodesSet = new Set<string>();
  const baNamesSet = new Set<string>();
  let consentCount = 0;

  for (const s of sliced) {
    const storeLabel = s.storeName || s.storeCode || "Unknown";
    const baLabel = s.baName || "Unknown";
    byStore.set(storeLabel, (byStore.get(storeLabel) || 0) + 1);
    byBa.set(baLabel, (byBa.get(baLabel) || 0) + 1);
    if (s.storeCode) storeCodesSet.add(s.storeCode);
    if (s.baName) baNamesSet.add(s.baName);
    if (s.marketingConsent === true || s.purchasedOnShelf === true) {
      consentCount++;
    }
  }

  charts.push({
    id: "_by_store",
    title: "Submissions by Venue / Hospital",
    subtitle: "Share of respondents captured per location",
    data: Array.from(byStore.entries())
      .map(([label, count]) => ({ label, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 8),
  });

  charts.push({
    id: "_by_ba",
    title: "Submissions by Field Officer (BA)",
    subtitle: "Productivity breakdown by Brand Ambassador",
    data: Array.from(byBa.entries())
      .map(([label, count]) => ({ label, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 8),
  });

  const totalRespondents = sliced.length;
  return {
    totalRespondents,
    activeLocationsCount: storeCodesSet.size,
    activeBasCount: baNamesSet.size,
    consentRatePct:
      totalRespondents > 0 ? Math.round((consentCount / totalRespondents) * 100) : 0,
    availableBas: Array.from(availableBasSet).sort((a, b) => a.localeCompare(b)),
    availableStores: Array.from(availableStoresSet).sort((a, b) => a.localeCompare(b)),
    charts,
  };
}

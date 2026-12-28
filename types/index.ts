export interface Prize {
  id: string;
  label: string;
  color: string;
  /** Relative weight used for probability calculations (e.g. 2, 5, 20, 10, 60, 3) */
  weight: number;
  /** If true, this segment represents a non-winning outcome ("Try Again"). */
  isLosing?: boolean;
  /** Custom voucher prefix or custom message (optional) */
  voucherPrefix?: string;
  /** Total gift inventory pool allocated for this item (undefined/null = unlimited) */
  quantity?: number;
  /** Number of times this prize item has been won and claimed so far */
  claimedCount?: number;
  /**
   * When true, this prize is excluded from ALL stores' wheels globally.
   * Only Campaign Admin (PM) can toggle this.
   */
  globallyPaused?: boolean;
}

export interface StoreLocation {
  id: string;
  name: string; // e.g. "Shoprite Ikeja" or "BA - Mary Johnson"
  code: string; // e.g. "shoprite-ikeja" or "ba-mary"
  pin?: string; // Optional access PIN for this store/BA
  hasPin?: boolean; // Indicates if this store/BA is protected by a PIN or campaign master PIN
  city?: string;
  /** State/region this store belongs to — used to scope supervisors by state */
  state?: string;
  /**
   * When false, the store is fully deactivated — spins are rejected at the API level
   * and the store wheel shows a "not yet active" message.
   * Defaults to true (active) when not set.
   */
  active?: boolean;
  /**
   * Array of prize IDs paused at this specific store.
   * Supervisors can toggle these; Admin can also manage them.
   */
  pausedPrizes?: string[];
  /**
   * Optional custom stock allocations per prizeId: { [prizeId]: number }
   * If not specified, stock is divided equally across all stores: floor(prize.quantity / totalStores)
   */
  customAllocations?: Record<string, number>;
  /** Timestamp when the store PIN was last rotated */
  pinRotatedAt?: number;
}

export interface StoreInventoryRecord {
  storeCode: string;
  claimedCounts: Record<string, number>;
  updatedAt?: number;
}


/**
 * A Supervisor is a field team member who can:
 * - Pause/unpause prizes at their assigned stores
 * - View and download participants data for their stores
 * They cannot edit campaign settings, branding, or prize configurations.
 */
export interface Supervisor {
  id: string;
  name: string;
  email: string;
  password?: string;
  /**
   * "state" = supervisor manages ALL stores whose `state` field matches `state`.
   * "stores" = supervisor manages only the specific stores listed in `storeIds`.
   */
  scopeType: "state" | "stores";
  /** Used when scopeType === "state" */
  state?: string;
  /** Used when scopeType === "stores" — array of StoreLocation.id values */
  storeIds?: string[];
}

/**
 * A Campaign Admin (Project Manager / Brand Admin) who has full access to the campaign:
 * - Brand & theme styling
 * - Prize inventory & probabilities
 * - Stores & BAs
 * - Team & Supervisors
 * - Real-time analytics & participant exports
 */
export interface CampaignAdmin {
  id: string;
  name?: string;
  email: string;
  password?: string;
  createdAt?: number;
}

export type StandardFieldKey = "name" | "phone" | "ageRange" | "gender" | "email";
export type NameMode = "full" | "split";

export type CustomQuestionType = "text" | "number" | "select" | "yes_no";

export interface CustomFormQuestion {
  id: string;
  label: string;
  type: CustomQuestionType;
  required: boolean;
  placeholder?: string;
  options?: string[];
}

export interface CampaignFormConfig {
  nameMode?: NameMode;
  firstNameLabel?: string;
  surnameLabel?: string;
  fieldOrder?: StandardFieldKey[];
  collectAgeRange?: boolean;
  requireAgeRange?: boolean;
  ageRangeLabel?: string;
  collectGender?: boolean;
  requireGender?: boolean;
  collectEmail?: boolean;
  requireEmail?: boolean;
  customQuestions?: CustomFormQuestion[];
}

export interface Campaign {
  id: string;
  name: string;
  subTitle?: string; // e.g. "GOLDEN MORN" or "Dettol Hygiene Challenge"
  logoUrl?: string;
  primaryColor: string;
  secondaryColor: string;
  backgroundColor: string;
  gradientStart?: string;
  gradientEnd?: string;
  welcomeMessage: string;
  prizes: Prize[];
  oneSpinPerPhone: boolean;
  active: boolean;
  adminPin?: string;        // Legacy fallback — superseded by adminEmail + adminPassword
  adminEmail?: string;     // Primary/Legacy login email assigned to the brand admin by Super Admin
  adminPassword?: string;  // Primary/Legacy login password assigned to the brand admin by Super Admin
  /** Multiple Brand Admins / Project Managers assigned to this campaign by Super Admin */
  admins?: CampaignAdmin[];
  stores?: StoreLocation[]; // Field activation locations / Brand Ambassador accounts
  /** Supervisors created and managed by the Campaign Admin (PM) */
  supervisors?: Supervisor[];
  /** Optional per-campaign registration form fields & custom questions */
  formConfig?: CampaignFormConfig;
}

/** Stored in Firestore config/superAdmin — set once during first-run setup */
export interface SuperAdminConfig {
  email: string;
  password: string;
}

export const NIGERIAN_STATES = [
  "Abia",
  "Adamawa",
  "Akwa Ibom",
  "Anambra",
  "Bauchi",
  "Bayelsa",
  "Benue",
  "Borno",
  "Cross River",
  "Delta",
  "Ebonyi",
  "Edo",
  "Ekiti",
  "Enugu",
  "FCT (Abuja)",
  "Gombe",
  "Imo",
  "Jigawa",
  "Kaduna",
  "Kano",
  "Katsina",
  "Kebbi",
  "Kogi",
  "Kwara",
  "Lagos",
  "Nasarawa",
  "Niger",
  "Ogun",
  "Ondo",
  "Osun",
  "Oyo",
  "Plateau",
  "Rivers",
  "Sokoto",
  "Taraba",
  "Yobe",
  "Zamfara",
] as const;

export type NigerianState = typeof NIGERIAN_STATES[number];

export const AGE_RANGES = [
  "0 - 12",
  "13 - 17",
  "18 - 25",
  "26 - 35",
  "36 - 45",
  "46 - 60",
  "60+",
] as const;

export type AgeRange = typeof AGE_RANGES[number];

export const GENDERS = [
  "Male",
  "Female",
  "Prefer not to say",
] as const;

export type Gender = typeof GENDERS[number];

export interface Participant {
  id?: string;
  name: string;
  firstName?: string;
  surname?: string;
  phone: string;
  email?: string;
  ageRange?: string;
  gender?: string;
  campaignId: string;
  prizeId: string;
  prizeLabel: string;
  voucherCode?: string;
  won: boolean;
  createdAt: number;
  storeCode?: string; // Track which Store or BA generated the spin
  storeName?: string; // Display name of the Store or BA
  customAnswers?: Record<string, string>; // Answers to campaign-specific custom questions
}

/** Role of an authenticated session inside /admin */
export type AdminRole = "admin" | "supervisor";


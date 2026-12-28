import type {
  CampaignFormConfig,
  CustomFormQuestion,
  NameMode,
  StandardFieldKey,
} from "../types";

export const DEFAULT_FIELD_ORDER: readonly StandardFieldKey[] = [
  "name",
  "phone",
  "ageRange",
  "gender",
  "email",
];

const VALID_FIELD_KEYS = new Set<StandardFieldKey>(DEFAULT_FIELD_ORDER);

export interface ResolvedFormConfig {
  nameMode: NameMode;
  firstNameLabel: string;
  surnameLabel: string;
  fieldOrder: StandardFieldKey[];
  collectAgeRange: boolean;
  requireAgeRange: boolean;
  ageRangeLabel: string;
  collectGender: boolean;
  requireGender: boolean;
  collectEmail: boolean;
  requireEmail: boolean;
  customQuestions: CustomFormQuestion[];
}

const INJECTION_CHAR_RE = /[<>{}\[\]\\\/;`$#%^*+=~|]/;
const PHP_TAG_RE = /<\?php/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const NUMBER_RE = /^-?\d+(\.\d+)?$/;

/**
 * Resolves a campaign's optional `formConfig` into strict defaults matching
 * existing production behavior (Golden Morn etc.) when unset.
 */
export function resolveFormConfig(raw?: CampaignFormConfig): ResolvedFormConfig {
  const nameMode: NameMode = raw?.nameMode === "split" ? "split" : "full";
  const firstNameLabel = (raw?.firstNameLabel || "").trim() || "First Name";
  const surnameLabel = (raw?.surnameLabel || "").trim() || "Surname";

  const fieldOrder: StandardFieldKey[] = [];
  if (Array.isArray(raw?.fieldOrder)) {
    for (const key of raw!.fieldOrder) {
      if (VALID_FIELD_KEYS.has(key) && !fieldOrder.includes(key)) {
        fieldOrder.push(key);
      }
    }
  }
  for (const key of DEFAULT_FIELD_ORDER) {
    if (!fieldOrder.includes(key)) {
      fieldOrder.push(key);
    }
  }

  const collectAgeRange = raw?.collectAgeRange !== false;
  const requireAgeRange = collectAgeRange ? raw?.requireAgeRange !== false : false;
  const ageRangeLabel = (raw?.ageRangeLabel || "").trim() || "Age Range";

  const collectGender = raw?.collectGender !== false;
  const requireGender = collectGender ? raw?.requireGender !== false : false;

  const collectEmail = raw?.collectEmail !== false;
  const requireEmail = collectEmail ? Boolean(raw?.requireEmail) : false;

  const customQuestions: CustomFormQuestion[] = Array.isArray(raw?.customQuestions)
    ? raw!.customQuestions
        .filter(
          (q): q is CustomFormQuestion =>
            Boolean(q) &&
            typeof q.id === "string" &&
            q.id.trim().length > 0 &&
            typeof q.label === "string" &&
            q.label.trim().length > 0
        )
        .map((q) => ({
          id: q.id.trim(),
          label: q.label.trim(),
          type:
            q.type === "number" || q.type === "select" || q.type === "yes_no"
              ? q.type
              : "text",
          required: Boolean(q.required),
          placeholder: typeof q.placeholder === "string" ? q.placeholder.trim() : undefined,
          options: Array.isArray(q.options)
            ? q.options.map((opt) => String(opt || "").trim()).filter(Boolean)
            : undefined,
        }))
    : [];

  return {
    nameMode,
    firstNameLabel,
    surnameLabel,
    fieldOrder,
    collectAgeRange,
    requireAgeRange,
    ageRangeLabel,
    collectGender,
    requireGender,
    collectEmail,
    requireEmail,
    customQuestions,
  };
}

/**
 * Returns normalized `{ firstName, surname }` for a participant record.
 * Prefers explicit `firstName`/`surname` fields, otherwise splits `name` on the first space.
 */
export function getParticipantNameParts(p: {
  name?: string;
  firstName?: string;
  surname?: string;
}): { firstName: string; surname: string } {
  const explicitFirst = (p.firstName || "").trim();
  const explicitSurname = (p.surname || "").trim();
  if (explicitFirst || explicitSurname) {
    return {
      firstName: explicitFirst,
      surname: explicitSurname,
    };
  }
  const normalized = (p.name || "").trim().replace(/\s+/g, " ");
  if (!normalized) {
    return { firstName: "", surname: "" };
  }
  const spaceIdx = normalized.indexOf(" ");
  if (spaceIdx === -1) {
    return { firstName: normalized, surname: "" };
  }
  return {
    firstName: normalized.slice(0, spaceIdx),
    surname: normalized.slice(spaceIdx + 1),
  };
}

export type NameValidationResult =
  | {
      ok: true;
      name: string;
      firstName: string;
      surname: string;
    }
  | {
      ok: false;
      error: string;
    };

/**
 * Validates and sanitizes participant name(s) according to `formConfig.nameMode`.
 * In `"split"` mode, combines `${firstName} ${surname}` into `name` (<= 59 chars)
 * so Firestore rules enforcing `name` length 2–60 remain satisfied.
 */
export function validateAndSanitizeName(
  input: {
    name?: unknown;
    firstName?: unknown;
    surname?: unknown;
  },
  rawConfig?: CampaignFormConfig
): NameValidationResult {
  const cfg = resolveFormConfig(rawConfig);

  if (cfg.nameMode === "split") {
    const firstName =
      typeof input.firstName === "string"
        ? input.firstName.trim().replace(/\s+/g, " ")
        : "";
    const surname =
      typeof input.surname === "string"
        ? input.surname.trim().replace(/\s+/g, " ")
        : "";

    if (!firstName || firstName.length < 2 || firstName.length > 29) {
      return {
        ok: false,
        error: `Please enter your ${cfg.firstNameLabel} (2–29 characters).`,
      };
    }
    if (/\d/.test(firstName)) {
      return {
        ok: false,
        error: `${cfg.firstNameLabel} must not contain numbers.`,
      };
    }
    if (hasUnsafeChars(firstName)) {
      return {
        ok: false,
        error: `${cfg.firstNameLabel} contains invalid special or executable characters.`,
      };
    }

    if (!surname || surname.length < 2 || surname.length > 29) {
      return {
        ok: false,
        error: `Please enter your ${cfg.surnameLabel} (2–29 characters).`,
      };
    }
    if (/\d/.test(surname)) {
      return {
        ok: false,
        error: `${cfg.surnameLabel} must not contain numbers.`,
      };
    }
    if (hasUnsafeChars(surname)) {
      return {
        ok: false,
        error: `${cfg.surnameLabel} contains invalid special or executable characters.`,
      };
    }

    return {
      ok: true,
      name: `${firstName} ${surname}`,
      firstName,
      surname,
    };
  }

  const rawName =
    typeof input.name === "string"
      ? input.name.trim().replace(/\s+/g, " ")
      : "";
  if (!rawName || rawName.length < 2 || rawName.length > 60) {
    return {
      ok: false,
      error: "Please enter a valid full name between 2 and 60 characters.",
    };
  }
  if (/\d/.test(rawName)) {
    return { ok: false, error: "Name must not contain numbers." };
  }
  if (hasUnsafeChars(rawName)) {
    return {
      ok: false,
      error: "Name contains invalid special or executable characters.",
    };
  }

  return {
    ok: true,
    name: rawName,
    firstName: "",
    surname: "",
  };
}

/** Generates a clean unique snake_case question key (e.g. `child_age`, `child_age_2`). */
export function createQuestionId(label: string, existingIds: Set<string>): string {
  const base =
    label
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 40) || "question";

  if (!existingIds.has(base)) {
    return base;
  }

  let suffix = 2;
  while (existingIds.has(`${base}_${suffix}`)) {
    suffix++;
  }
  return `${base}_${suffix}`;
}

export type FormValidationResult =
  | {
      ok: true;
      email: string;
      ageRange: string;
      gender: string;
      customAnswers: Record<string, string>;
    }
  | {
      ok: false;
      error: string;
    };

function hasUnsafeChars(val: string): boolean {
  return INJECTION_CHAR_RE.test(val) || PHP_TAG_RE.test(val);
}

/**
 * Validates and sanitizes standard optional/configurable fields plus
 * campaign-specific custom question answers on the server (and client).
 */
export function validateAndSanitizeFormSubmission(
  input: {
    email?: unknown;
    ageRange?: unknown;
    gender?: unknown;
    customAnswers?: unknown;
  },
  rawConfig?: CampaignFormConfig
): FormValidationResult {
  const cfg = resolveFormConfig(rawConfig);

  // Standard: Age Range
  const ageRange = cfg.collectAgeRange
    ? String(input.ageRange ?? "").trim().slice(0, 30)
    : "";
  if (cfg.collectAgeRange && cfg.requireAgeRange && !ageRange) {
    return { ok: false, error: `Please select ${cfg.ageRangeLabel}.` };
  }
  if (ageRange && hasUnsafeChars(ageRange)) {
    return { ok: false, error: `${cfg.ageRangeLabel} contains invalid characters.` };
  }

  // Standard: Gender
  const gender = cfg.collectGender
    ? String(input.gender ?? "").trim().slice(0, 30)
    : "";
  if (cfg.collectGender && cfg.requireGender && !gender) {
    return { ok: false, error: "Please select gender." };
  }
  if (gender && hasUnsafeChars(gender)) {
    return { ok: false, error: "Gender contains invalid characters." };
  }

  // Standard: Email
  const email = cfg.collectEmail
    ? String(input.email ?? "").trim().slice(0, 120)
    : "";
  if (cfg.collectEmail && cfg.requireEmail && !email) {
    return { ok: false, error: "Please enter your email address." };
  }
  if (email && (!EMAIL_RE.test(email) || hasUnsafeChars(email))) {
    return { ok: false, error: "Please enter a valid email address." };
  }

  // Custom Questions
  const rawAnswers =
    input.customAnswers && typeof input.customAnswers === "object" && !Array.isArray(input.customAnswers)
      ? (input.customAnswers as Record<string, unknown>)
      : {};

  const customAnswers: Record<string, string> = {};

  for (const q of cfg.customQuestions) {
    const rawVal = rawAnswers[q.id];
    const trimmed = typeof rawVal === "string" || typeof rawVal === "number"
      ? String(rawVal).trim()
      : "";

    if (trimmed.length > 120) {
      return {
        ok: false,
        error: `"${q.label}" must be 120 characters or less.`,
      };
    }

    if (q.required && !trimmed) {
      return {
        ok: false,
        error: `Please answer "${q.label}".`,
      };
    }

    if (!trimmed) continue;

    if (hasUnsafeChars(trimmed)) {
      return {
        ok: false,
        error: `"${q.label}" contains invalid special or executable characters.`,
      };
    }

    if (q.type === "yes_no") {
      if (trimmed !== "Yes" && trimmed !== "No") {
        return {
          ok: false,
          error: `Please select Yes or No for "${q.label}".`,
        };
      }
    } else if (q.type === "select" && q.options && q.options.length > 0) {
      if (!q.options.includes(trimmed)) {
        return {
          ok: false,
          error: `Please select a valid option for "${q.label}".`,
        };
      }
    } else if (q.type === "number") {
      if (!NUMBER_RE.test(trimmed)) {
        return {
          ok: false,
          error: `Please enter a valid number for "${q.label}".`,
        };
      }
    }

    customAnswers[q.id] = trimmed.replace(/\s+/g, " ");
  }

  return {
    ok: true,
    email,
    ageRange,
    gender,
    customAnswers,
  };
}

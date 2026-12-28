import { useState, FormEvent, type ReactNode } from "react";
import { User, Phone, Mail, ArrowRight, AlertCircle, Loader2 } from "lucide-react";
import { isValidNigerianPhone, normalizeNigerianPhone } from "@/lib/phone";
import { getGradientContrastColor } from "@/lib/colors";
import { resolveFormConfig } from "@/lib/form-config";
import {
  AGE_RANGES,
  GENDERS,
  type CampaignFormConfig,
  type StandardFieldKey,
} from "@/types";

export interface RegistrationValues {
  name: string;
  firstName?: string;
  surname?: string;
  phone: string;
  email?: string;
  ageRange?: string;
  gender?: string;
  customAnswers?: Record<string, string>;
}

interface RegistrationFormProps {
  onSubmit: (values: RegistrationValues) => void;
  submitting: boolean;
  error?: string | null;
  accentColor: string;
  secondaryColor?: string;
  formConfig?: CampaignFormConfig;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const NUMBER_RE = /^-?\d+(\.\d+)?$/;
const UNSAFE_CHARS_RE = /[<>{}\[\]\\\/;`$#%^*+=~|]/;

export default function RegistrationForm({
  onSubmit,
  submitting,
  error,
  accentColor,
  secondaryColor,
  formConfig,
}: RegistrationFormProps) {
  const cfg = resolveFormConfig(formConfig);

  const [name, setName] = useState("");
  const [firstName, setFirstName] = useState("");
  const [surname, setSurname] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [ageRange, setAgeRange] = useState<string>("");
  const [gender, setGender] = useState<string>("");
  const [customAnswers, setCustomAnswers] = useState<Record<string, string>>({});
  const [touched, setTouched] = useState(false);

  const btnTextColor = getGradientContrastColor(accentColor, secondaryColor || accentColor);

  const isSplitName = cfg.nameMode === "split";

  const nameTrimmed = name.trim().replace(/\s+/g, " ");
  const hasNoNumbers = !/\d/.test(nameTrimmed);
  const hasNoInjectionChars = !UNSAFE_CHARS_RE.test(nameTrimmed);
  const fullNameValid =
    nameTrimmed.length >= 2 &&
    nameTrimmed.length <= 60 &&
    hasNoNumbers &&
    hasNoInjectionChars;

  const firstNameTrimmed = firstName.trim().replace(/\s+/g, " ");
  const firstNameHasNoNumbers = !/\d/.test(firstNameTrimmed);
  const firstNameHasNoInjectionChars = !UNSAFE_CHARS_RE.test(firstNameTrimmed);
  const firstNameValid =
    firstNameTrimmed.length >= 2 &&
    firstNameTrimmed.length <= 29 &&
    firstNameHasNoNumbers &&
    firstNameHasNoInjectionChars;

  const surnameTrimmed = surname.trim().replace(/\s+/g, " ");
  const surnameHasNoNumbers = !/\d/.test(surnameTrimmed);
  const surnameHasNoInjectionChars = !UNSAFE_CHARS_RE.test(surnameTrimmed);
  const surnameValid =
    surnameTrimmed.length >= 2 &&
    surnameTrimmed.length <= 29 &&
    surnameHasNoNumbers &&
    surnameHasNoInjectionChars;

  const nameValid = isSplitName ? firstNameValid && surnameValid : fullNameValid;

  const phoneValid = isValidNigerianPhone(phone);
  const ageValid = !cfg.collectAgeRange || !cfg.requireAgeRange || Boolean(ageRange);
  const genderValid = !cfg.collectGender || !cfg.requireGender || Boolean(gender);

  const emailTrimmed = email.trim();
  const emailValid = !cfg.collectEmail
    ? true
    : cfg.requireEmail
    ? Boolean(emailTrimmed) && EMAIL_RE.test(emailTrimmed)
    : !emailTrimmed || EMAIL_RE.test(emailTrimmed);

  const customFieldErrors: Record<string, string> = {};
  for (const q of cfg.customQuestions) {
    const val = (customAnswers[q.id] || "").trim();
    if (q.required && !val) {
      customFieldErrors[q.id] =
        q.type === "select" || q.type === "yes_no"
          ? "Please make a selection."
          : "This field is required.";
    } else if (val.length > 120) {
      customFieldErrors[q.id] = "Must be 120 characters or less.";
    } else if (val && UNSAFE_CHARS_RE.test(val)) {
      customFieldErrors[q.id] = "Contains invalid special characters.";
    } else if (val && q.type === "number" && !NUMBER_RE.test(val)) {
      customFieldErrors[q.id] = "Please enter a valid number.";
    }
  }
  const customValid = Object.keys(customFieldErrors).length === 0;

  const canSubmit =
    nameValid && phoneValid && ageValid && genderValid && emailValid && customValid && !submitting;

  function setCustomAnswer(id: string, value: string) {
    setCustomAnswers((prev) => ({ ...prev, [id]: value }));
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setTouched(true);
    const normalizedPhone = normalizeNigerianPhone(phone);
    if (!canSubmit || !normalizedPhone) return;

    const cleanedCustomAnswers: Record<string, string> = {};
    for (const q of cfg.customQuestions) {
      const val = (customAnswers[q.id] || "").trim().replace(/\s+/g, " ");
      if (val) {
        cleanedCustomAnswers[q.id] = val;
      }
    }

    if (isSplitName) {
      onSubmit({
        name: `${firstNameTrimmed} ${surnameTrimmed}`,
        firstName: firstNameTrimmed,
        surname: surnameTrimmed,
        phone: normalizedPhone,
        email: cfg.collectEmail ? emailTrimmed || undefined : undefined,
        ageRange: cfg.collectAgeRange ? ageRange || undefined : undefined,
        gender: cfg.collectGender ? gender || undefined : undefined,
        customAnswers:
          Object.keys(cleanedCustomAnswers).length > 0 ? cleanedCustomAnswers : undefined,
      });
      return;
    }

    onSubmit({
      name: nameTrimmed,
      phone: normalizedPhone,
      email: cfg.collectEmail ? emailTrimmed || undefined : undefined,
      ageRange: cfg.collectAgeRange ? ageRange || undefined : undefined,
      gender: cfg.collectGender ? gender || undefined : undefined,
      customAnswers:
        Object.keys(cleanedCustomAnswers).length > 0 ? cleanedCustomAnswers : undefined,
    });
  }

  const visibleStandardKeys: StandardFieldKey[] = cfg.fieldOrder.filter((key) => {
    if (key === "name" || key === "phone") return true;
    if (key === "ageRange") return cfg.collectAgeRange;
    if (key === "gender") return cfg.collectGender;
    if (key === "email") return cfg.collectEmail;
    return false;
  });

  function renderStandardField(key: StandardFieldKey) {
    if (key === "name") {
      if (isSplitName) {
        return (
          <div key="name" className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {/* First Name */}
            <div className="space-y-1">
              <label
                htmlFor="firstName"
                className="flex items-center justify-between text-xs font-bold uppercase tracking-widest"
                style={{ color: "rgba(255,255,255,0.45)" }}
              >
                <span>{cfg.firstNameLabel} *</span>
                <span className="text-[10px] font-medium normal-case tracking-normal text-white/30">
                  Letters only
                </span>
              </label>
              <div className="relative">
                <div
                  className="absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                  style={{
                    color:
                      touched && !firstNameValid
                        ? "rgba(248,113,113,0.7)"
                        : "rgba(255,255,255,0.25)",
                  }}
                >
                  <User className="w-4 h-4" />
                </div>
                <input
                  id="firstName"
                  type="text"
                  value={firstName}
                  maxLength={29}
                  onChange={(e) => setFirstName(e.target.value)}
                  placeholder="e.g. Akin"
                  autoComplete="given-name"
                  required
                  className="w-full pl-10 pr-4 py-3 rounded-xl text-sm text-white placeholder:text-white/20 outline-none transition-all"
                  style={{
                    background: "rgba(255,255,255,0.06)",
                    border:
                      touched && !firstNameValid
                        ? "1.5px solid rgba(248,113,113,0.5)"
                        : "1.5px solid rgba(255,255,255,0.08)",
                  }}
                  onFocus={(e) => {
                    e.currentTarget.style.borderColor = `${accentColor}80`;
                    e.currentTarget.style.background = "rgba(255,255,255,0.08)";
                  }}
                  onBlur={(e) => {
                    e.currentTarget.style.borderColor =
                      touched && !firstNameValid
                        ? "1.5px solid rgba(248,113,113,0.5)"
                        : "1.5px solid rgba(255,255,255,0.08)";
                    e.currentTarget.style.background = "rgba(255,255,255,0.06)";
                  }}
                />
              </div>
              {touched && !firstNameValid && (
                <p className="flex items-center gap-1.5 text-[11px] font-semibold text-red-400">
                  <AlertCircle className="w-3 h-3 flex-shrink-0" />
                  {firstNameTrimmed.length < 2
                    ? `Enter ${cfg.firstNameLabel.toLowerCase()} (min 2 chars).`
                    : !firstNameHasNoNumbers
                    ? "Must not contain numbers."
                    : !firstNameHasNoInjectionChars
                    ? "Invalid special characters."
                    : "29 characters max."}
                </p>
              )}
            </div>

            {/* Surname */}
            <div className="space-y-1">
              <label
                htmlFor="surname"
                className="flex items-center justify-between text-xs font-bold uppercase tracking-widest"
                style={{ color: "rgba(255,255,255,0.45)" }}
              >
                <span>{cfg.surnameLabel} *</span>
                <span className="text-[10px] font-medium normal-case tracking-normal text-white/30">
                  Letters only
                </span>
              </label>
              <div className="relative">
                <div
                  className="absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                  style={{
                    color:
                      touched && !surnameValid
                        ? "rgba(248,113,113,0.7)"
                        : "rgba(255,255,255,0.25)",
                  }}
                >
                  <User className="w-4 h-4" />
                </div>
                <input
                  id="surname"
                  type="text"
                  value={surname}
                  maxLength={29}
                  onChange={(e) => setSurname(e.target.value)}
                  placeholder="e.g. Omisakin"
                  autoComplete="family-name"
                  required
                  className="w-full pl-10 pr-4 py-3 rounded-xl text-sm text-white placeholder:text-white/20 outline-none transition-all"
                  style={{
                    background: "rgba(255,255,255,0.06)",
                    border:
                      touched && !surnameValid
                        ? "1.5px solid rgba(248,113,113,0.5)"
                        : "1.5px solid rgba(255,255,255,0.08)",
                  }}
                  onFocus={(e) => {
                    e.currentTarget.style.borderColor = `${accentColor}80`;
                    e.currentTarget.style.background = "rgba(255,255,255,0.08)";
                  }}
                  onBlur={(e) => {
                    e.currentTarget.style.borderColor =
                      touched && !surnameValid
                        ? "1.5px solid rgba(248,113,113,0.5)"
                        : "1.5px solid rgba(255,255,255,0.08)";
                    e.currentTarget.style.background = "rgba(255,255,255,0.06)";
                  }}
                />
              </div>
              {touched && !surnameValid && (
                <p className="flex items-center gap-1.5 text-[11px] font-semibold text-red-400">
                  <AlertCircle className="w-3 h-3 flex-shrink-0" />
                  {surnameTrimmed.length < 2
                    ? `Enter ${cfg.surnameLabel.toLowerCase()} (min 2 chars).`
                    : !surnameHasNoNumbers
                    ? "Must not contain numbers."
                    : !surnameHasNoInjectionChars
                    ? "Invalid special characters."
                    : "29 characters max."}
                </p>
              )}
            </div>
          </div>
        );
      }

      return (
        <div key="name" className="space-y-1">
          <label
            htmlFor="name"
            className="flex items-center justify-between text-xs font-bold uppercase tracking-widest"
            style={{ color: "rgba(255,255,255,0.45)" }}
          >
            <span>Full Name *</span>
            <span className="text-[10px] font-medium normal-case tracking-normal text-white/30">
              Letters only (2–60 chars)
            </span>
          </label>
          <div className="relative">
            <div
              className="absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              style={{
                color:
                  touched && !nameValid
                    ? "rgba(248,113,113,0.7)"
                    : "rgba(255,255,255,0.25)",
              }}
            >
              <User className="w-4 h-4" />
            </div>
            <input
              id="name"
              type="text"
              value={name}
              maxLength={60}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Akin Omisakin"
              autoComplete="name"
              required
              className="w-full pl-10 pr-4 py-3 rounded-xl text-sm text-white placeholder:text-white/20 outline-none transition-all"
              style={{
                background: "rgba(255,255,255,0.06)",
                border:
                  touched && !nameValid
                    ? "1.5px solid rgba(248,113,113,0.5)"
                    : "1.5px solid rgba(255,255,255,0.08)",
              }}
              onFocus={(e) => {
                e.currentTarget.style.borderColor = `${accentColor}80`;
                e.currentTarget.style.background = "rgba(255,255,255,0.08)";
              }}
              onBlur={(e) => {
                e.currentTarget.style.borderColor =
                  touched && !nameValid
                    ? "1.5px solid rgba(248,113,113,0.5)"
                    : "1.5px solid rgba(255,255,255,0.08)";
                e.currentTarget.style.background = "rgba(255,255,255,0.06)";
              }}
            />
          </div>
          {touched && !nameValid && (
            <p className="flex items-center gap-1.5 text-[11px] font-semibold text-red-400">
              <AlertCircle className="w-3 h-3 flex-shrink-0" />
              {nameTrimmed.length < 2
                ? "Please enter your full name (at least 2 characters)."
                : /\d/.test(nameTrimmed)
                ? "Name must not contain numbers."
                : !hasNoInjectionChars
                ? "Name contains invalid special characters."
                : "Name must be 60 characters or less."}
            </p>
          )}
        </div>
      );
    }

    if (key === "phone") {
      return (
        <div key="phone" className="space-y-1">
          <label
            htmlFor="phone"
            className="flex items-center justify-between text-xs font-bold uppercase tracking-widest"
            style={{ color: "rgba(255,255,255,0.45)" }}
          >
            <span>Phone Number *</span>
            <span className="text-[10px] font-medium normal-case tracking-normal text-white/30">
              Nigerian 11-digit
            </span>
          </label>
          <div className="relative">
            <div
              className="absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              style={{
                color:
                  touched && !phoneValid
                    ? "rgba(248,113,113,0.7)"
                    : "rgba(255,255,255,0.25)",
              }}
            >
              <Phone className="w-4 h-4" />
            </div>
            <input
              id="phone"
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="e.g. 0803 123 4567"
              autoComplete="tel"
              required
              className="w-full pl-10 pr-4 py-3 rounded-xl text-sm text-white placeholder:text-white/20 outline-none transition-all font-mono"
              style={{
                background: "rgba(255,255,255,0.06)",
                border:
                  touched && !phoneValid
                    ? "1.5px solid rgba(248,113,113,0.5)"
                    : "1.5px solid rgba(255,255,255,0.08)",
              }}
              onFocus={(e) => {
                e.currentTarget.style.borderColor = `${accentColor}80`;
                e.currentTarget.style.background = "rgba(255,255,255,0.08)";
              }}
              onBlur={(e) => {
                e.currentTarget.style.borderColor =
                  touched && !phoneValid
                    ? "1.5px solid rgba(248,113,113,0.5)"
                    : "1.5px solid rgba(255,255,255,0.08)";
                e.currentTarget.style.background = "rgba(255,255,255,0.06)";
              }}
            />
          </div>
          {touched && !phoneValid && (
            <p className="flex items-center gap-1.5 text-[11px] font-semibold text-red-400">
              <AlertCircle className="w-3 h-3 flex-shrink-0" />
              Enter a valid 11-digit number (e.g. 080..., 090..., 081..., 070..., 091...).
            </p>
          )}
        </div>
      );
    }

    if (key === "ageRange") {
      return (
        <div key="ageRange" className="space-y-1">
          <label
            htmlFor="ageRange"
            className="flex items-center gap-1 text-xs font-bold uppercase tracking-widest"
            style={{ color: "rgba(255,255,255,0.45)" }}
          >
            <span>
              {cfg.ageRangeLabel}
              {cfg.requireAgeRange ? " *" : ""}
            </span>
            {!cfg.requireAgeRange && (
              <span className="text-[10px] font-medium normal-case tracking-normal text-white/25">
                (opt.)
              </span>
            )}
          </label>
          <div className="relative">
            <select
              id="ageRange"
              value={ageRange}
              onChange={(e) => setAgeRange(e.target.value)}
              required={cfg.requireAgeRange}
              className="w-full px-3 py-3 rounded-xl text-xs sm:text-sm text-white outline-none transition-all appearance-none cursor-pointer"
              style={{
                background: "rgba(10, 18, 30, 0.9)",
                border:
                  touched && !ageValid
                    ? "1.5px solid rgba(248,113,113,0.5)"
                    : "1.5px solid rgba(255,255,255,0.12)",
                color: ageRange ? "#ffffff" : "rgba(255,255,255,0.35)",
              }}
              onFocus={(e) => {
                e.currentTarget.style.borderColor = `${accentColor}80`;
              }}
              onBlur={(e) => {
                e.currentTarget.style.borderColor =
                  touched && !ageValid
                    ? "1.5px solid rgba(248,113,113,0.5)"
                    : "1.5px solid rgba(255,255,255,0.12)";
              }}
            >
              <option
                value=""
                disabled={cfg.requireAgeRange}
                className="bg-[#0b131e] text-white/40"
              >
                Select Age
              </option>
              {AGE_RANGES.map((range) => (
                <option key={range} value={range} className="bg-[#0b131e] text-white py-1">
                  {range} yrs
                </option>
              ))}
            </select>
            <div className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none text-white/30 text-[10px]">
              ▼
            </div>
          </div>
          {touched && !ageValid && (
            <p className="text-[10px] font-semibold text-red-400">
              Select {cfg.ageRangeLabel.toLowerCase()}
            </p>
          )}
        </div>
      );
    }

    if (key === "gender") {
      return (
        <div key="gender" className="space-y-1">
          <label
            htmlFor="gender"
            className="flex items-center gap-1 text-xs font-bold uppercase tracking-widest"
            style={{ color: "rgba(255,255,255,0.45)" }}
          >
            <span>Gender{cfg.requireGender ? " *" : ""}</span>
            {!cfg.requireGender && (
              <span className="text-[10px] font-medium normal-case tracking-normal text-white/25">
                (opt.)
              </span>
            )}
          </label>
          <div className="relative">
            <select
              id="gender"
              value={gender}
              onChange={(e) => setGender(e.target.value)}
              required={cfg.requireGender}
              className="w-full px-3 py-3 rounded-xl text-xs sm:text-sm text-white outline-none transition-all appearance-none cursor-pointer"
              style={{
                background: "rgba(10, 18, 30, 0.9)",
                border:
                  touched && !genderValid
                    ? "1.5px solid rgba(248,113,113,0.5)"
                    : "1.5px solid rgba(255,255,255,0.12)",
                color: gender ? "#ffffff" : "rgba(255,255,255,0.35)",
              }}
              onFocus={(e) => {
                e.currentTarget.style.borderColor = `${accentColor}80`;
              }}
              onBlur={(e) => {
                e.currentTarget.style.borderColor =
                  touched && !genderValid
                    ? "1.5px solid rgba(248,113,113,0.5)"
                    : "1.5px solid rgba(255,255,255,0.12)";
              }}
            >
              <option
                value=""
                disabled={cfg.requireGender}
                className="bg-[#0b131e] text-white/40"
              >
                Select Gender
              </option>
              {GENDERS.map((g) => (
                <option key={g} value={g} className="bg-[#0b131e] text-white py-1">
                  {g}
                </option>
              ))}
            </select>
            <div className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none text-white/30 text-[10px]">
              ▼
            </div>
          </div>
          {touched && !genderValid && (
            <p className="text-[10px] font-semibold text-red-400">Select gender</p>
          )}
        </div>
      );
    }

    return (
      <div key="email" className="space-y-1">
        <label
          htmlFor="email"
          className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-widest"
          style={{ color: "rgba(255,255,255,0.45)" }}
        >
          <span>Email Address{cfg.requireEmail ? " *" : ""}</span>
          {!cfg.requireEmail && (
            <span className="text-[10px] font-medium normal-case tracking-normal text-white/25">
              (optional)
            </span>
          )}
        </label>
        <div className="relative">
          <div
            className="absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
            style={{
              color:
                touched && !emailValid
                  ? "rgba(248,113,113,0.7)"
                  : "rgba(255,255,255,0.25)",
            }}
          >
            <Mail className="w-4 h-4" />
          </div>
          <input
            id="email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            autoComplete="email"
            required={cfg.requireEmail}
            className="w-full pl-10 pr-4 py-3 rounded-xl text-sm text-white placeholder:text-white/20 outline-none transition-all"
            style={{
              background: "rgba(255,255,255,0.06)",
              border:
                touched && !emailValid
                  ? "1.5px solid rgba(248,113,113,0.5)"
                  : "1.5px solid rgba(255,255,255,0.08)",
            }}
            onFocus={(e) => {
              e.currentTarget.style.borderColor = `${accentColor}80`;
              e.currentTarget.style.background = "rgba(255,255,255,0.08)";
            }}
            onBlur={(e) => {
              e.currentTarget.style.borderColor =
                touched && !emailValid
                  ? "1.5px solid rgba(248,113,113,0.5)"
                  : "1.5px solid rgba(255,255,255,0.08)";
              e.currentTarget.style.background = "rgba(255,255,255,0.06)";
            }}
          />
        </div>
        {touched && !emailValid && (
          <p className="flex items-center gap-1.5 text-[11px] font-semibold text-red-400">
            <AlertCircle className="w-3 h-3 flex-shrink-0" />
            Please enter a valid email address.
          </p>
        )}
      </div>
    );
  }

  const orderedStandardNodes: ReactNode[] = [];
  for (let i = 0; i < visibleStandardKeys.length; ) {
    const key = visibleStandardKeys[i];
    const next = visibleStandardKeys[i + 1];
    if (
      (key === "ageRange" && next === "gender") ||
      (key === "gender" && next === "ageRange")
    ) {
      orderedStandardNodes.push(
        <div key={`${key}-${next}`} className="grid grid-cols-2 gap-2.5">
          {renderStandardField(key)}
          {renderStandardField(next)}
        </div>
      );
      i += 2;
      continue;
    }
    orderedStandardNodes.push(renderStandardField(key));
    i += 1;
  }

  return (
    <form onSubmit={handleSubmit} noValidate className="w-full space-y-3.5">
      {orderedStandardNodes}

      {/* Campaign Custom Questions */}
      {cfg.customQuestions.map((q) => {
        const val = customAnswers[q.id] || "";
        const fieldErr = touched ? customFieldErrors[q.id] : undefined;
        const inputId = `custom_${q.id}`;

        return (
          <div key={q.id} className="space-y-1">
            <label
              htmlFor={inputId}
              className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-widest"
              style={{ color: "rgba(255,255,255,0.45)" }}
            >
              <span>
                {q.label}
                {q.required ? " *" : ""}
              </span>
              {!q.required && (
                <span className="text-[10px] font-medium normal-case tracking-normal text-white/25">
                  (optional)
                </span>
              )}
            </label>

            {q.type === "select" ? (
              <div className="relative">
                <select
                  id={inputId}
                  value={val}
                  onChange={(e) => setCustomAnswer(q.id, e.target.value)}
                  required={q.required}
                  className="w-full px-3.5 py-3 rounded-xl text-xs sm:text-sm text-white outline-none transition-all appearance-none cursor-pointer"
                  style={{
                    background: "rgba(10, 18, 30, 0.9)",
                    border: fieldErr
                      ? "1.5px solid rgba(248,113,113,0.5)"
                      : "1.5px solid rgba(255,255,255,0.12)",
                    color: val ? "#ffffff" : "rgba(255,255,255,0.35)",
                  }}
                  onFocus={(e) => {
                    e.currentTarget.style.borderColor = `${accentColor}80`;
                  }}
                  onBlur={(e) => {
                    e.currentTarget.style.borderColor = fieldErr
                      ? "1.5px solid rgba(248,113,113,0.5)"
                      : "1.5px solid rgba(255,255,255,0.12)";
                  }}
                >
                  <option value="" disabled={q.required} className="bg-[#0b131e] text-white/40">
                    {q.placeholder || "Select an option"}
                  </option>
                  {(q.options || []).map((opt) => (
                    <option key={opt} value={opt} className="bg-[#0b131e] text-white py-1">
                      {opt}
                    </option>
                  ))}
                </select>
                <div className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none text-white/30 text-[10px]">
                  ▼
                </div>
              </div>
            ) : q.type === "yes_no" ? (
              <div className="grid grid-cols-2 gap-2.5">
                {(["Yes", "No"] as const).map((choice) => {
                  const selected = val === choice;
                  return (
                    <button
                      key={choice}
                      type="button"
                      onClick={() => setCustomAnswer(q.id, selected && !q.required ? "" : choice)}
                      className="py-2.5 rounded-xl text-xs sm:text-sm font-bold transition-all cursor-pointer"
                      style={{
                        background: selected ? accentColor : "rgba(255,255,255,0.05)",
                        color: selected
                          ? getGradientContrastColor(accentColor, accentColor)
                          : "rgba(255,255,255,0.7)",
                        border: selected
                          ? `1.5px solid ${accentColor}`
                          : fieldErr
                          ? "1.5px solid rgba(248,113,113,0.5)"
                          : "1.5px solid rgba(255,255,255,0.1)",
                      }}
                    >
                      {choice}
                    </button>
                  );
                })}
              </div>
            ) : (
              <input
                id={inputId}
                type={q.type === "number" ? "number" : "text"}
                inputMode={q.type === "number" ? "numeric" : undefined}
                value={val}
                maxLength={120}
                onChange={(e) => setCustomAnswer(q.id, e.target.value)}
                placeholder={
                  q.placeholder || (q.type === "number" ? "Enter a number" : "Type your answer")
                }
                required={q.required}
                className="w-full px-3.5 py-3 rounded-xl text-sm text-white placeholder:text-white/20 outline-none transition-all"
                style={{
                  background: "rgba(255,255,255,0.06)",
                  border: fieldErr
                    ? "1.5px solid rgba(248,113,113,0.5)"
                    : "1.5px solid rgba(255,255,255,0.08)",
                }}
                onFocus={(e) => {
                  e.currentTarget.style.borderColor = `${accentColor}80`;
                  e.currentTarget.style.background = "rgba(255,255,255,0.08)";
                }}
                onBlur={(e) => {
                  e.currentTarget.style.borderColor = fieldErr
                    ? "1.5px solid rgba(248,113,113,0.5)"
                    : "1.5px solid rgba(255,255,255,0.08)";
                  e.currentTarget.style.background = "rgba(255,255,255,0.06)";
                }}
              />
            )}

            {fieldErr && (
              <p className="flex items-center gap-1.5 text-[10px] font-semibold text-red-400">
                <AlertCircle className="w-3 h-3 flex-shrink-0" />
                {fieldErr}
              </p>
            )}
          </div>
        );
      })}

      {error && (
        <div
          className="flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold text-red-400"
          style={{
            background: "rgba(239,68,68,0.08)",
            border: "1px solid rgba(239,68,68,0.2)",
          }}
        >
          <AlertCircle className="w-4 h-4 flex-shrink-0" />
          {error}
        </div>
      )}

      <button
        type="submit"
        disabled={!canSubmit}
        className="w-full flex items-center justify-center gap-2.5 py-3.5 rounded-xl font-black text-base transition-all disabled:opacity-40 hover:opacity-90 active:scale-[0.98] group cursor-pointer mt-1"
        style={{
          background: `linear-gradient(135deg, ${accentColor}, ${secondaryColor || accentColor})`,
          color: btnTextColor,
          boxShadow: `0 8px 24px ${accentColor}40`,
          fontFamily: "Rubik, sans-serif",
        }}
      >
        {submitting ? (
          <>
            <Loader2 className="w-5 h-5 animate-spin" />
            <span>Registering…</span>
          </>
        ) : (
          <>
            <span>Proceed to Spin</span>
            <ArrowRight className="w-4 h-4 group-hover:translate-x-1 transition-transform" />
          </>
        )}
      </button>
    </form>
  );
}

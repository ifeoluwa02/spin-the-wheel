"use client";

import React from "react";
import {
  ArrowDown,
  ArrowUp,
  ClipboardList,
  Lock,
  Plus,
  Save,
  Trash2,
} from "lucide-react";
import { createQuestionId, resolveFormConfig } from "@/lib/form-config";
import type {
  CampaignFormConfig,
  CustomFormQuestion,
  CustomQuestionType,
  NameMode,
  StandardFieldKey,
} from "@/types";

interface RegistrationFormEditorProps {
  formConfig?: CampaignFormConfig;
  onChange: (next: CampaignFormConfig) => void;
  onSave: () => void;
  saving: boolean;
}

const QUESTION_TYPES: Array<{ value: CustomQuestionType; label: string }> = [
  { value: "text", label: "Short Text" },
  { value: "number", label: "Number" },
  { value: "select", label: "Dropdown Choice" },
  { value: "yes_no", label: "Yes / No" },
];

const PRESET_QUESTIONS: Array<Omit<CustomFormQuestion, "id">> = [
  {
    label: "Child's Age",
    type: "select",
    required: true,
    placeholder: "Select child's age",
    options: ["6–12 months", "1–2 years", "2–3 years", "3–5 years", "5+ years"],
  },
  {
    label: "Pack / Variant Bought",
    type: "select",
    required: true,
    placeholder: "Select pack / variant",
    options: ["Single Pack", "Twin Pack", "Carton"],
  },
  {
    label: "Current Brand",
    type: "text",
    required: false,
    placeholder: "e.g. Brand usually bought",
  },
  {
    label: "Receipt / Batch Code",
    type: "text",
    required: false,
    placeholder: "e.g. RCP-1024",
  },
];

function ToggleSwitch({
  checked,
  disabled,
  onChange,
  label,
}: {
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => onChange(!checked)}
      aria-label={label}
      className="relative w-10 h-5 rounded-full transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed shrink-0"
      style={{
        background: checked
          ? "linear-gradient(135deg, #00BFA6, #0D9488)"
          : "rgba(255,255,255,0.12)",
      }}
    >
      <div
        className="absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all"
        style={{ left: checked ? "calc(100% - 18px)" : "2px" }}
      />
    </button>
  );
}

export default function RegistrationFormEditor({
  formConfig,
  onChange,
  onSave,
  saving,
}: RegistrationFormEditorProps) {
  const cfg = resolveFormConfig(formConfig);

  function updateStandard(patch: Partial<CampaignFormConfig>) {
    onChange({
      ...cfg,
      ...patch,
    });
  }

  function updateQuestions(nextQuestions: CustomFormQuestion[]) {
    onChange({
      ...cfg,
      customQuestions: nextQuestions,
    });
  }

  function handleAddQuestion(template?: Omit<CustomFormQuestion, "id">) {
    const existingIds = new Set(cfg.customQuestions.map((q) => q.id));
    const label = template?.label || "New Question";
    const id = createQuestionId(label, existingIds);
    const next: CustomFormQuestion = {
      id,
      label,
      type: template?.type || "text",
      required: template?.required ?? true,
      placeholder: template?.placeholder || "",
      options: template?.options ? [...template.options] : template?.type === "select" ? ["Option 1", "Option 2"] : undefined,
    };
    updateQuestions([...cfg.customQuestions, next]);
  }

  function handleUpdateQuestion(idx: number, patch: Partial<CustomFormQuestion>) {
    const next = cfg.customQuestions.map((q, i) => {
      if (i !== idx) return q;
      const merged: CustomFormQuestion = { ...q, ...patch };
      if (patch.type === "select" && (!merged.options || merged.options.length === 0)) {
        merged.options = ["Option 1", "Option 2"];
      }
      if (patch.type && patch.type !== "select") {
        delete merged.options;
      }
      return merged;
    });
    updateQuestions(next);
  }

  function handleMoveStandardField(idx: number, delta: -1 | 1) {
    const target = idx + delta;
    if (target < 0 || target >= cfg.fieldOrder.length) return;
    const next = [...cfg.fieldOrder];
    const [item] = next.splice(idx, 1);
    next.splice(target, 0, item);
    updateStandard({ fieldOrder: next });
  }

  function handleMoveQuestion(idx: number, delta: -1 | 1) {
    const target = idx + delta;
    if (target < 0 || target >= cfg.customQuestions.length) return;
    const next = [...cfg.customQuestions];
    const [item] = next.splice(idx, 1);
    next.splice(target, 0, item);
    updateQuestions(next);
  }

  function handleDeleteQuestion(idx: number) {
    updateQuestions(cfg.customQuestions.filter((_, i) => i !== idx));
  }

  const previewFields: Array<{ label: string; required: boolean; meta: string }> = [];
  for (const key of cfg.fieldOrder) {
    if (key === "name") {
      if (cfg.nameMode === "split") {
        previewFields.push({ label: cfg.firstNameLabel, required: true, meta: "Text" });
        previewFields.push({ label: cfg.surnameLabel, required: true, meta: "Text" });
      } else {
        previewFields.push({ label: "Full Name", required: true, meta: "Text" });
      }
    } else if (key === "phone") {
      previewFields.push({ label: "Phone Number", required: true, meta: "11-digit NG" });
    } else if (key === "ageRange" && cfg.collectAgeRange) {
      previewFields.push({
        label: cfg.ageRangeLabel,
        required: cfg.requireAgeRange,
        meta: "Age Dropdown",
      });
    } else if (key === "gender" && cfg.collectGender) {
      previewFields.push({
        label: "Gender",
        required: cfg.requireGender,
        meta: "Dropdown",
      });
    } else if (key === "email" && cfg.collectEmail) {
      previewFields.push({
        label: "Email Address",
        required: cfg.requireEmail,
        meta: "Email",
      });
    }
  }
  for (const q of cfg.customQuestions) {
    previewFields.push({
      label: q.label,
      required: q.required,
      meta:
        q.type === "yes_no"
          ? "Yes / No"
          : q.type === "select"
          ? `Dropdown (${q.options?.length || 0})`
          : q.type === "number"
          ? "Number"
          : "Short Text",
    });
  }

  function renderOrderControls(idx: number, total: number, label: string) {
    return (
      <div className="flex items-center gap-1 shrink-0">
        <button
          type="button"
          disabled={idx === 0}
          onClick={() => handleMoveStandardField(idx, -1)}
          className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-white/60 hover:text-white disabled:opacity-25 cursor-pointer"
          title={`Move ${label} Up`}
          aria-label={`Move ${label} Up`}
        >
          <ArrowUp className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          disabled={idx === total - 1}
          onClick={() => handleMoveStandardField(idx, 1)}
          className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-white/60 hover:text-white disabled:opacity-25 cursor-pointer"
          title={`Move ${label} Down`}
          aria-label={`Move ${label} Down`}
        >
          <ArrowDown className="w-3.5 h-3.5" />
        </button>
      </div>
    );
  }

  function renderStandardFieldCard(key: StandardFieldKey, idx: number, total: number) {
    const posBadge = (
      <span className="w-5 h-5 rounded-md bg-white/5 border border-white/10 text-[10px] font-mono font-bold text-white/55 flex items-center justify-center shrink-0">
        {idx + 1}
      </span>
    );

    if (key === "name") {
      const modeOptions: Array<{ value: NameMode; label: string }> = [
        { value: "full", label: "Full Name" },
        { value: "split", label: "First Name + Surname" },
      ];
      return (
        <div
          key="name"
          className="p-3.5 rounded-xl bg-white/[0.03] border border-white/10 space-y-3"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              {posBadge}
              <Lock className="w-3.5 h-3.5 text-white/35 shrink-0" />
              <div>
                <p className="text-xs font-bold text-white">Participant Name</p>
                <p className="text-[10px] text-white/40">
                  Always required for winner vouchers — choose single or split inputs
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2.5 flex-wrap sm:flex-nowrap">
              <div className="inline-flex rounded-lg p-0.5 bg-black/40 border border-white/10">
                {modeOptions.map((opt) => {
                  const active = cfg.nameMode === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => updateStandard({ nameMode: opt.value })}
                      className="px-2.5 py-1 rounded-md text-[10px] font-bold transition-all cursor-pointer whitespace-nowrap"
                      style={{
                        background: active
                          ? "linear-gradient(135deg, #00BFA6, #0D9488)"
                          : "transparent",
                        color: active ? "#ffffff" : "rgba(255,255,255,0.55)",
                      }}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-teal-500/15 text-teal-300 border border-teal-500/30 shrink-0">
                Required
              </span>
              {renderOrderControls(idx, total, "Name")}
            </div>
          </div>

          {cfg.nameMode === "split" && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2 border-t border-white/10">
              <div>
                <label className="block text-[10px] font-bold uppercase tracking-wider text-white/40 mb-1">
                  First Name Label
                </label>
                <input
                  type="text"
                  value={cfg.firstNameLabel}
                  onChange={(e) => updateStandard({ firstNameLabel: e.target.value })}
                  placeholder="First Name"
                  className="w-full rounded-lg px-3 py-1.5 text-xs text-white outline-none focus:border-teal-400"
                  style={{
                    background: "rgba(0,0,0,0.35)",
                    border: "1px solid rgba(255,255,255,0.1)",
                  }}
                />
              </div>
              <div>
                <label className="block text-[10px] font-bold uppercase tracking-wider text-white/40 mb-1">
                  Surname Label
                </label>
                <input
                  type="text"
                  value={cfg.surnameLabel}
                  onChange={(e) => updateStandard({ surnameLabel: e.target.value })}
                  placeholder="Surname"
                  className="w-full rounded-lg px-3 py-1.5 text-xs text-white outline-none focus:border-teal-400"
                  style={{
                    background: "rgba(0,0,0,0.35)",
                    border: "1px solid rgba(255,255,255,0.1)",
                  }}
                />
              </div>
            </div>
          )}
        </div>
      );
    }

    if (key === "phone") {
      return (
        <div
          key="phone"
          className="p-3.5 rounded-xl bg-white/[0.02] border border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2.5">
            {posBadge}
            <Lock className="w-3.5 h-3.5 text-white/35 shrink-0" />
            <div>
              <p className="text-xs font-bold text-white">Phone Number</p>
              <p className="text-[10px] text-white/40">Always required for 1-spin-per-phone check</p>
            </div>
          </div>
          <div className="flex items-center gap-2.5">
            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-teal-500/15 text-teal-300 border border-teal-500/30">
              Required
            </span>
            {renderOrderControls(idx, total, "Phone Number")}
          </div>
        </div>
      );
    }

    if (key === "ageRange") {
      return (
        <div
          key="ageRange"
          className="p-3.5 rounded-xl bg-white/[0.03] border border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        >
          <div className="flex items-start gap-2.5 flex-1">
            {posBadge}
            <div className="flex-1 space-y-1.5">
              <p className="text-xs font-bold text-white">Age Range Dropdown</p>
              <input
                type="text"
                value={cfg.ageRangeLabel}
                disabled={!cfg.collectAgeRange}
                onChange={(e) => updateStandard({ ageRangeLabel: e.target.value })}
                placeholder="Label (e.g. Parent Age Range)"
                className="w-full sm:max-w-xs rounded-lg px-3 py-1.5 text-xs text-white outline-none disabled:opacity-40"
                style={{
                  background: "rgba(0,0,0,0.35)",
                  border: "1px solid rgba(255,255,255,0.1)",
                }}
              />
            </div>
          </div>
          <div className="flex items-center gap-4 flex-wrap">
            <label className="flex items-center gap-2 text-xs text-white/70 font-semibold">
              <ToggleSwitch
                checked={cfg.collectAgeRange}
                onChange={(v) =>
                  updateStandard({
                    collectAgeRange: v,
                    requireAgeRange: v ? cfg.requireAgeRange : false,
                  })
                }
                label="Show Age Range"
              />
              Show
            </label>
            <label className="flex items-center gap-2 text-xs text-white/70 font-semibold">
              <ToggleSwitch
                checked={cfg.requireAgeRange}
                disabled={!cfg.collectAgeRange}
                onChange={(v) => updateStandard({ requireAgeRange: v })}
                label="Require Age Range"
              />
              Required
            </label>
            {renderOrderControls(idx, total, "Age Range")}
          </div>
        </div>
      );
    }

    if (key === "gender") {
      return (
        <div
          key="gender"
          className="p-3.5 rounded-xl bg-white/[0.03] border border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2.5">
            {posBadge}
            <div>
              <p className="text-xs font-bold text-white">Gender</p>
              <p className="text-[10px] text-white/40">Male / Female / Prefer not to say</p>
            </div>
          </div>
          <div className="flex items-center gap-4 flex-wrap">
            <label className="flex items-center gap-2 text-xs text-white/70 font-semibold">
              <ToggleSwitch
                checked={cfg.collectGender}
                onChange={(v) =>
                  updateStandard({
                    collectGender: v,
                    requireGender: v ? cfg.requireGender : false,
                  })
                }
                label="Show Gender"
              />
              Show
            </label>
            <label className="flex items-center gap-2 text-xs text-white/70 font-semibold">
              <ToggleSwitch
                checked={cfg.requireGender}
                disabled={!cfg.collectGender}
                onChange={(v) => updateStandard({ requireGender: v })}
                label="Require Gender"
              />
              Required
            </label>
            {renderOrderControls(idx, total, "Gender")}
          </div>
        </div>
      );
    }

    return (
      <div
        key="email"
        className="p-3.5 rounded-xl bg-white/[0.03] border border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
      >
        <div className="flex items-center gap-2.5">
          {posBadge}
          <div>
            <p className="text-xs font-bold text-white">Email Address</p>
            <p className="text-[10px] text-white/40">Hide to make kiosk registration faster</p>
          </div>
        </div>
        <div className="flex items-center gap-4 flex-wrap">
          <label className="flex items-center gap-2 text-xs text-white/70 font-semibold">
            <ToggleSwitch
              checked={cfg.collectEmail}
              onChange={(v) =>
                updateStandard({
                  collectEmail: v,
                  requireEmail: v ? cfg.requireEmail : false,
                })
              }
              label="Show Email"
            />
            Show
          </label>
          <label className="flex items-center gap-2 text-xs text-white/70 font-semibold">
            <ToggleSwitch
              checked={cfg.requireEmail}
              disabled={!cfg.collectEmail}
              onChange={(v) => updateStandard({ requireEmail: v })}
              label="Require Email"
            />
            Required
          </label>
          {renderOrderControls(idx, total, "Email Address")}
        </div>
      </div>
    );
  }

  return (
    <div
      className="lg:col-span-2 rounded-2xl p-6 space-y-6"
      style={{
        background: "rgba(255,255,255,0.03)",
        border: "1px solid rgba(255,255,255,0.06)",
      }}
    >
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-white/10">
        <div>
          <h3
            className="font-black text-white text-sm flex items-center gap-2"
            style={{ fontFamily: "Rubik, sans-serif" }}
          >
            <ClipboardList className="w-4 h-4 text-teal-400" />
            Registration Form &amp; Questions
          </h3>
          <p className="text-xs mt-0.5" style={{ color: "rgba(255,255,255,0.4)" }}>
            Customize what information is asked before spinning. Changes apply to both the public wheel and BA kiosk — and export automatically to CSV.
          </p>
        </div>

        <button
          type="button"
          onClick={onSave}
          disabled={saving}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-black text-white disabled:opacity-50 transition-all hover:opacity-90 cursor-pointer shrink-0"
          style={{
            background: "linear-gradient(135deg, #00BFA6, #0D9488)",
            boxShadow: "0 4px 12px rgba(0,191,166,0.25)",
            fontFamily: "Rubik, sans-serif",
          }}
        >
          <Save className="w-3.5 h-3.5" />
          {saving ? "Saving…" : "Save Form Settings"}
        </button>
      </div>

      {/* Standard Fields */}
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-[11px] font-bold uppercase tracking-wider text-white/45">
            Standard Fields (use arrows to reorder)
          </h4>
        </div>
        <div className="space-y-2.5">
          {cfg.fieldOrder.map((key, idx) =>
            renderStandardFieldCard(key, idx, cfg.fieldOrder.length)
          )}
        </div>
      </div>

      {/* Custom Questions */}
      <div className="space-y-3 pt-2 border-t border-white/10">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <h4 className="text-[11px] font-bold uppercase tracking-wider text-white/45">
            Custom Questions ({cfg.customQuestions.length})
          </h4>
          <div className="flex flex-wrap items-center gap-1.5">
            {PRESET_QUESTIONS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                onClick={() => handleAddQuestion(preset)}
                className="px-2.5 py-1 rounded-lg text-[10px] font-bold bg-white/5 hover:bg-white/10 border border-white/10 text-white/75 hover:text-white transition-all cursor-pointer"
              >
                + {preset.label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => handleAddQuestion()}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-[11px] font-black bg-teal-500/20 hover:bg-teal-500/30 border border-teal-500/40 text-teal-300 transition-all cursor-pointer"
            >
              <Plus className="w-3 h-3" />
              Add Custom Question
            </button>
          </div>
        </div>

        {cfg.customQuestions.length === 0 ? (
          <div className="rounded-xl p-5 text-center border border-dashed border-white/15 bg-white/[0.015]">
            <p className="text-xs text-white/45">
              No custom questions added yet. Click a preset above or <span className="text-teal-300 font-bold">+ Add Custom Question</span> to capture extra campaign insights.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {cfg.customQuestions.map((q, idx) => (
              <div
                key={q.id}
                className="rounded-xl p-4 bg-white/[0.03] border border-white/10 space-y-3"
              >
                <div className="flex flex-col lg:flex-row lg:items-end gap-3">
                  {/* Label */}
                  <div className="flex-1 min-w-[200px]">
                    <label className="block text-[10px] font-bold uppercase tracking-wider text-white/40 mb-1">
                      Question Label *
                    </label>
                    <input
                      type="text"
                      value={q.label}
                      onChange={(e) => handleUpdateQuestion(idx, { label: e.target.value })}
                      placeholder="e.g. Child's Age"
                      className="w-full rounded-lg px-3 py-2 text-xs text-white outline-none focus:border-teal-400"
                      style={{
                        background: "rgba(0,0,0,0.35)",
                        border: "1px solid rgba(255,255,255,0.1)",
                      }}
                    />
                  </div>

                  {/* Type */}
                  <div className="w-full lg:w-44">
                    <label className="block text-[10px] font-bold uppercase tracking-wider text-white/40 mb-1">
                      Answer Type
                    </label>
                    <select
                      value={q.type}
                      onChange={(e) =>
                        handleUpdateQuestion(idx, {
                          type: e.target.value as CustomQuestionType,
                        })
                      }
                      className="w-full rounded-lg px-3 py-2 text-xs text-white outline-none cursor-pointer"
                      style={{
                        background: "rgba(0,0,0,0.45)",
                        border: "1px solid rgba(255,255,255,0.1)",
                      }}
                    >
                      {QUESTION_TYPES.map((t) => (
                        <option key={t.value} value={t.value} style={{ background: "#0b1320" }}>
                          {t.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* Required + Actions */}
                  <div className="flex items-center justify-between lg:justify-end gap-3 pb-1">
                    <label className="flex items-center gap-2 text-xs text-white/75 font-semibold">
                      <ToggleSwitch
                        checked={q.required}
                        onChange={(v) => handleUpdateQuestion(idx, { required: v })}
                        label={`Require ${q.label}`}
                      />
                      Required
                    </label>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => handleMoveQuestion(idx, -1)}
                        className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-white/60 hover:text-white disabled:opacity-25 cursor-pointer"
                        title="Move Up"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === cfg.customQuestions.length - 1}
                        onClick={() => handleMoveQuestion(idx, 1)}
                        className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-white/60 hover:text-white disabled:opacity-25 cursor-pointer"
                        title="Move Down"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteQuestion(idx)}
                        className="p-1.5 rounded-lg bg-red-500/10 hover:bg-red-500/20 text-red-400 cursor-pointer"
                        title="Delete Question"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>

                {/* Extra inputs per type */}
                {q.type === "select" && (
                  <div>
                    <label className="block text-[10px] font-bold uppercase tracking-wider text-white/40 mb-1">
                      Dropdown Options (comma-separated)
                    </label>
                    <input
                      type="text"
                      value={(q.options || []).join(", ")}
                      onChange={(e) => {
                        const opts = e.target.value
                          .split(",")
                          .map((s) => s.trim())
                          .filter(Boolean);
                        handleUpdateQuestion(idx, { options: opts });
                      }}
                      placeholder="e.g. 6–12 months, 1–2 years, 3+ years"
                      className="w-full rounded-lg px-3 py-2 text-xs text-white outline-none focus:border-teal-400"
                      style={{
                        background: "rgba(0,0,0,0.35)",
                        border: "1px solid rgba(255,255,255,0.1)",
                      }}
                    />
                  </div>
                )}

                {(q.type === "text" || q.type === "number") && (
                  <div>
                    <label className="block text-[10px] font-bold uppercase tracking-wider text-white/40 mb-1">
                      Placeholder Hint (Optional)
                    </label>
                    <input
                      type="text"
                      value={q.placeholder || ""}
                      onChange={(e) => handleUpdateQuestion(idx, { placeholder: e.target.value })}
                      placeholder="Short hint shown inside the input"
                      className="w-full sm:max-w-md rounded-lg px-3 py-2 text-xs text-white outline-none focus:border-teal-400"
                      style={{
                        background: "rgba(0,0,0,0.35)",
                        border: "1px solid rgba(255,255,255,0.1)",
                      }}
                    />
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Compact Live Order Preview */}
      <div className="pt-3 border-t border-white/10 space-y-2">
        <p className="text-[10px] font-bold uppercase tracking-wider text-white/40">
          Live Form Field Order Preview ({previewFields.length} fields)
        </p>
        <div className="flex flex-wrap gap-2">
          {previewFields.map((f, i) => (
            <span
              key={`${f.label}-${i}`}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-white/[0.04] border border-white/10 text-white/85"
            >
              <span className="text-white/35 font-mono">{i + 1}.</span>
              <span>{f.label}</span>
              {f.required && <span className="text-amber-400 font-black">*</span>}
              <span className="text-[9px] uppercase tracking-wider text-teal-300/80 ml-0.5">
                {f.meta}
              </span>
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

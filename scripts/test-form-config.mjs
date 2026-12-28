#!/usr/bin/env node
/**
 * Unit tests for Per-Campaign Registration Form Config & Validation.
 * Run: node scripts/test-form-config.mjs
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const projectRoot = path.resolve(import.meta.dirname, "..");
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "form-config-test-"));

try {
  const tsconfigPath = path.join(outDir, "tsconfig.json");
  fs.writeFileSync(
    tsconfigPath,
    JSON.stringify({
      compilerOptions: {
        target: "es2020",
        module: "commonjs",
        moduleResolution: "node",
        esModuleInterop: true,
        skipLibCheck: true,
        outDir,
        baseUrl: projectRoot,
        paths: { "@/*": ["./*"] },
        typeRoots: [path.join(projectRoot, "node_modules/@types")],
        types: ["node"],
      },
      files: [path.join(projectRoot, "lib/form-config.ts")],
    })
  );

  execFileSync(
    path.join(projectRoot, "node_modules/.bin/tsc"),
    ["-p", tsconfigPath],
    { cwd: projectRoot, stdio: "inherit" }
  );

  const {
    createQuestionId,
    DEFAULT_FIELD_ORDER,
    getParticipantNameParts,
    resolveFormConfig,
    validateAndSanitizeFormSubmission,
    validateAndSanitizeName,
  } = require(path.join(outDir, "lib/form-config.js"));

  console.log("1. Testing legacy default resolution (Golden Morn compatibility)...");
  const def = resolveFormConfig(undefined);
  assert.equal(def.nameMode, "full");
  assert.equal(def.firstNameLabel, "First Name");
  assert.equal(def.surnameLabel, "Surname");
  assert.deepEqual(def.fieldOrder, [...DEFAULT_FIELD_ORDER]);
  assert.equal(def.collectAgeRange, true);
  assert.equal(def.requireAgeRange, true);
  assert.equal(def.ageRangeLabel, "Age Range");
  assert.equal(def.collectGender, true);
  assert.equal(def.requireGender, true);
  assert.equal(def.collectEmail, true);
  assert.equal(def.requireEmail, false);
  assert.deepEqual(def.customQuestions, []);

  const legacyMissing = validateAndSanitizeFormSubmission({ ageRange: "", gender: "Female" }, undefined);
  assert.equal(legacyMissing.ok, false);

  const legacyValid = validateAndSanitizeFormSubmission(
    { ageRange: "26 - 35", gender: "Female", email: "" },
    undefined
  );
  assert.equal(legacyValid.ok, true);
  if (legacyValid.ok) {
    assert.equal(legacyValid.ageRange, "26 - 35");
    assert.equal(legacyValid.gender, "Female");
    assert.equal(legacyValid.email, "");
    assert.deepEqual(legacyValid.customAnswers, {});
  }
  console.log("   ✓ Legacy defaults passed");

  console.log("2. Testing Cerelac Junior custom form config...");
  const cerelacConfig = {
    collectAgeRange: true,
    requireAgeRange: false,
    ageRangeLabel: "Parent Age",
    collectGender: false,
    requireGender: false,
    collectEmail: false,
    requireEmail: false,
    customQuestions: [
      {
        id: "child_age",
        label: "Child's Age",
        type: "select",
        required: true,
        options: ["6–12 months", "1–2 years", "2–3 years", "3–5 years"],
      },
      {
        id: "first_time",
        label: "First time buying Cerelac?",
        type: "yes_no",
        required: true,
      },
      {
        id: "pack_size",
        label: "Pack Size",
        type: "text",
        required: false,
      },
      {
        id: "packs_bought",
        label: "Number of Packs",
        type: "number",
        required: false,
      },
    ],
  };

  // Hidden fields (email/gender) ignored & blank optional values omitted
  const valid = validateAndSanitizeFormSubmission(
    {
      email: "ignored@example.com",
      gender: "Male",
      ageRange: "",
      customAnswers: {
        child_age: "1–2 years",
        first_time: "Yes",
        pack_size: "   ",
        packs_bought: "2",
      },
    },
    cerelacConfig
  );
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.email, "");
    assert.equal(valid.gender, "");
    assert.equal(valid.ageRange, "");
    assert.deepEqual(valid.customAnswers, {
      child_age: "1–2 years",
      first_time: "Yes",
      packs_bought: "2",
    });
  }

  // Missing required custom question
  const missingReq = validateAndSanitizeFormSubmission(
    { customAnswers: { first_time: "Yes" } },
    cerelacConfig
  );
  assert.equal(missingReq.ok, false);

  // Invalid select option
  const badOption = validateAndSanitizeFormSubmission(
    { customAnswers: { child_age: "99 years", first_time: "Yes" } },
    cerelacConfig
  );
  assert.equal(badOption.ok, false);

  // Invalid yes/no
  const badYesNo = validateAndSanitizeFormSubmission(
    { customAnswers: { child_age: "1–2 years", first_time: "Maybe" } },
    cerelacConfig
  );
  assert.equal(badYesNo.ok, false);

  // Injection attempt
  const injected = validateAndSanitizeFormSubmission(
    {
      customAnswers: {
        child_age: "1–2 years",
        first_time: "Yes",
        pack_size: "<script>alert(1)</script>",
      },
    },
    cerelacConfig
  );
  assert.equal(injected.ok, false);

  // Invalid number
  const badNum = validateAndSanitizeFormSubmission(
    {
      customAnswers: {
        child_age: "1–2 years",
        first_time: "No",
        packs_bought: "two",
      },
    },
    cerelacConfig
  );
  assert.equal(badNum.ok, false);

  console.log("   ✓ Cerelac custom validation passed");

  console.log("3. Testing createQuestionId collision handling...");
  const ids = new Set(["child_age", "child_age_2"]);
  assert.equal(createQuestionId("Child's Age", ids), "child_s_age");
  assert.equal(createQuestionId("Child Age", ids), "child_age_3");
  console.log("   ✓ Question ID generation passed");

  console.log("4. Testing fieldOrder normalization...");
  const ordered = resolveFormConfig({
    nameMode: "split",
    firstNameLabel: "Given Name",
    surnameLabel: "Last Name",
    fieldOrder: ["phone", "phone", "invalidKey", "name"],
  });
  assert.equal(ordered.nameMode, "split");
  assert.equal(ordered.firstNameLabel, "Given Name");
  assert.equal(ordered.surnameLabel, "Last Name");
  assert.deepEqual(ordered.fieldOrder, ["phone", "name", "ageRange", "gender", "email"]);
  console.log("   ✓ fieldOrder normalization passed");

  console.log("5. Testing validateAndSanitizeName (full & split modes)...");
  const fullOk = validateAndSanitizeName({ name: "  Akin   Omisakin  " }, undefined);
  assert.equal(fullOk.ok, true);
  if (fullOk.ok) {
    assert.equal(fullOk.name, "Akin Omisakin");
    assert.equal(fullOk.firstName, "");
    assert.equal(fullOk.surname, "");
  }
  assert.equal(validateAndSanitizeName({ name: "A" }, undefined).ok, false);
  assert.equal(validateAndSanitizeName({ name: "Akin123" }, undefined).ok, false);
  assert.equal(validateAndSanitizeName({ name: "<script>" }, undefined).ok, false);

  const splitCfg = { nameMode: "split", firstNameLabel: "First Name", surnameLabel: "Surname" };
  const splitOk = validateAndSanitizeName(
    { firstName: "  Ada ", surname: "  Okafor  " },
    splitCfg
  );
  assert.equal(splitOk.ok, true);
  if (splitOk.ok) {
    assert.equal(splitOk.name, "Ada Okafor");
    assert.equal(splitOk.firstName, "Ada");
    assert.equal(splitOk.surname, "Okafor");
    assert.ok(splitOk.name.length <= 60);
  }
  assert.equal(validateAndSanitizeName({ firstName: "Ada", surname: "" }, splitCfg).ok, false);
  assert.equal(validateAndSanitizeName({ firstName: "", surname: "Okafor" }, splitCfg).ok, false);
  assert.equal(validateAndSanitizeName({ firstName: "A", surname: "Okafor" }, splitCfg).ok, false);
  assert.equal(validateAndSanitizeName({ firstName: "A".repeat(30), surname: "Okafor" }, splitCfg).ok, false);
  assert.equal(validateAndSanitizeName({ firstName: "Ada2", surname: "Okafor" }, splitCfg).ok, false);
  assert.equal(validateAndSanitizeName({ firstName: "Ada", surname: "Oka<for>" }, splitCfg).ok, false);
  const maxSplit = validateAndSanitizeName(
    { firstName: "A".repeat(29), surname: "B".repeat(29) },
    splitCfg
  );
  assert.equal(maxSplit.ok, true);
  if (maxSplit.ok) {
    assert.equal(maxSplit.name.length, 59);
  }
  console.log("   ✓ Name validation passed");

  console.log("6. Testing getParticipantNameParts...");
  assert.deepEqual(
    getParticipantNameParts({ name: "Ada Okafor", firstName: "Ada", surname: "Okafor" }),
    { firstName: "Ada", surname: "Okafor" }
  );
  assert.deepEqual(
    getParticipantNameParts({ name: "  Chidi   Emeka Obi  " }),
    { firstName: "Chidi", surname: "Emeka Obi" }
  );
  assert.deepEqual(getParticipantNameParts({ name: "Cher" }), {
    firstName: "Cher",
    surname: "",
  });
  assert.deepEqual(getParticipantNameParts({}), { firstName: "", surname: "" });
  console.log("   ✓ getParticipantNameParts passed");

  console.log("\nAll Registration Form Config checks passed!");
} finally {
  fs.rmSync(outDir, { recursive: true, force: true });
}

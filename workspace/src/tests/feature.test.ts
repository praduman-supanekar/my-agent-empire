import test from "node:test";
import assert from "node:assert/strict";
import { executeFeature } from "../core/module.ts";
import { validateInput } from "../core/debuggerPatch.ts";

test("workspace feature & validation baseline", () => {
  assert.equal(executeFeature("empire"), "Processed: empire");
  assert.equal(validateInput("ok"), true);
  assert.equal(validateInput(""), false);
});

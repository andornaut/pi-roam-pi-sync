import assert from "node:assert/strict";
import { it } from "node:test";

import {
  BACKGROUND_TARGET_TOKENS,
  BLOCKING_TARGET_TOKENS,
} from "@andornaut/pi-roam-context-autocompact/policy";

import { mergedSettings, type RoamSnapshot, updatedText } from "../settings.ts";

const LARGE = {
  provider: "mistral",
  model: "large",
  contextWindow: 1_048_576,
};
const SMALL = { provider: "llama.cpp", model: "small", contextWindow: 32_768 };
const ROAM: RoamSnapshot = {
  defaultModel: { provider: "mistral", model: "large", thinking: "medium" },
  models: [LARGE, SMALL],
  visible: [LARGE],
  thresholds: {
    backgroundTargetTokens: BACKGROUND_TARGET_TOKENS,
    blockingTargetTokens: BLOCKING_TARGET_TOKENS,
  },
};

it("writes the default model, the visible models and the point where background compaction starts", () => {
  assert.deepEqual(mergedSettings({}, ROAM), {
    defaultProvider: "mistral",
    defaultModel: "large",
    defaultThinkingLevel: "medium",
    enabledModels: ["mistral/large"],
    compaction: {
      modelOverrides: {
        // 70% of a small window; 512 KiB of a large one.
        "llama.cpp/small": { reserveTokens: 9831, keepRecentTokens: 1638 },
        "mistral/large": { reserveTokens: 524_288, keepRecentTokens: 20_000 },
      },
    },
  });
});

it("keeps every key it does not own", () => {
  const next = mergedSettings(
    {
      theme: "dark",
      compaction: { enabled: false, modelOverrides: { a: {} } },
    },
    ROAM,
  );
  assert.equal(next.theme, "dark");
  const compaction = next.compaction as Record<string, object>;
  assert.equal(compaction.enabled, false);
  assert.deepEqual(Object.keys(compaction.modelOverrides!), [
    "llama.cpp/small",
    "mistral/large",
  ]);
});

it("keeps Pi's own values for the parts Pi Roam does not say, and for an empty model list", () => {
  const current = {
    defaultModel: "own",
    enabledModels: ["own/*"],
    compaction: { reserveTokens: 1 },
  };
  assert.deepEqual(mergedSettings(current, { models: [] }), current);
  assert.deepEqual(
    mergedSettings(current, { models: [], visible: [] }),
    current,
  );
});

it("lists a model that two accounts offer once", () => {
  assert.deepEqual(
    mergedSettings({}, { models: [], visible: [LARGE, LARGE] }).enabledModels,
    ["mistral/large"],
  );
});

it("answers no text when nothing changes, and refuses a file that is no JSON object", () => {
  const text = updatedText("{}", ROAM);
  assert.ok(text !== undefined && text.endsWith("}\n"));
  assert.equal(updatedText(text, ROAM), undefined);
  assert.throws(() => updatedText("[]", ROAM), /JSON object/);
  assert.throws(() => updatedText("{", ROAM), SyntaxError);
});

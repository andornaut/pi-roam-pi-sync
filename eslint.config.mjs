import { fixupPluginRules } from "@eslint/compat";
import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import { createNodeResolver } from "eslint-plugin-import-x/node-resolver";
import noCycle from "eslint-plugin-import-x/rules/no-cycle";
import jsxA11y from "eslint-plugin-jsx-a11y";
import react from "eslint-plugin-react";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import ts from "typescript-eslint";

import { plugins, sourceRules, toolingRules } from "./eslint.config.base.mjs";

// WORKAROUND: typescript-eslint needs the TypeScript 6 API, which TypeScript 7 does not ship
// (https://github.com/typescript-eslint/typescript-eslint/issues/10940). `typescript` aliases
// @typescript/typescript6 for it, and the type checks run tsc from the `typescript-7` alias.

// WORKAROUND: eslint-plugin-react calls context methods that ESLint 10 removed, which
// fixupPluginRules restores (https://github.com/jsx-eslint/eslint-plugin-react/issues/3977).
// It and eslint-plugin-jsx-a11y (https://github.com/jsx-eslint/eslint-plugin-jsx-a11y/issues/1075)
// also omit ESLint 10 from their peer ranges, which `overrides` in package.json corrects.

const TS_FILES = ["**/*.ts", "**/*.tsx"];
const TOOLING_FILES = ["**/*.mjs", "test/**/*.ts", "test/**/*.tsx"];
const TEST_FILES = ["test/**/*.ts", "test/**/*.tsx"];

const reactPlugins = {
  ...plugins,
  react: fixupPluginRules(react),
  "react-hooks": reactHooks,
  "jsx-a11y": jsxA11y,
};

export default defineConfig(
  {
    ignores: [".git/", ".worktrees/", "coverage/", "dist/", "node_modules/"],
  },
  js.configs.recommended,
  ts.configs.recommended,
  {
    files: TS_FILES,
    languageOptions: {
      globals: { ...globals.node, ...globals.browser },
      parserOptions: {
        ecmaFeatures: { jsx: true },
        sourceType: "module",
      },
    },
    plugins: reactPlugins,
    rules: {
      ...react.configs.recommended.rules,
      ...react.configs["jsx-runtime"].rules,
      ...reactHooks.configs.recommended.rules,
      ...jsxA11y.configs.recommended.rules,
      ...sourceRules,
      "@typescript-eslint/no-import-type-side-effects": "error",
      "react-hooks/exhaustive-deps": "error",
      "react/display-name": "off",
      "react/jsx-no-target-blank": "error",
      "react/no-unescaped-entities": "off",
      "react/prop-types": "off",
      "jsx-a11y/anchor-ambiguous-text": "error",
      "jsx-a11y/no-aria-hidden-on-focusable": "error",
      "jsx-a11y/prefer-tag-over-role": "error",
      "jsx-a11y/lang": "error",
      "react/button-has-type": "error",
      "react/jsx-no-useless-fragment": "error",
      "react/no-namespace": "error",
      "react/void-dom-elements-no-children": "error",
      "react/no-danger": "error",
      "react/jsx-no-script-url": "error",
      "react/no-array-index-key": "error",
      "react-hooks/component-hook-factories": "error",
      "@typescript-eslint/no-extraneous-class": "error",
      "@typescript-eslint/no-useless-constructor": "error",
      "@typescript-eslint/no-useless-empty-export": "error",
      "@typescript-eslint/consistent-type-imports": "error",
      "@typescript-eslint/prefer-literal-enum-member": "error",
      "@typescript-eslint/prefer-function-type": "error",
      "@typescript-eslint/no-invalid-void-type": "error",
      "@typescript-eslint/adjacent-overload-signatures": "error",
      "@typescript-eslint/no-use-before-define": [
        "error",
        { functions: false, classes: false, variables: false, typedefs: false },
      ],
      "no-sequences": "error",
      "no-extra-label": "error",
      "no-lone-blocks": "error",
      "no-unneeded-ternary": "error",
      "no-undef-init": "error",
      "prefer-numeric-literals": "error",
      "prefer-regex-literals": "error",
      "no-inner-declarations": "error",
      "no-eval": "error",
      "no-script-url": "error",
      "prefer-exponentiation-operator": "error",
      "no-labels": "error",
      "no-label-var": "error",
      "no-octal-escape": "error",
      "no-proto": "error",
      "no-restricted-globals": [
        "error",
        { name: "isFinite", message: "Use Number.isFinite instead." },
      ],
      // Schema declarations, contracts and printed reports give these keys meaning.
      "sort-keys": "off",
    },
    settings: {
      react: { version: "detect" },
    },
  },
  {
    files: ["**/*.ts", "**/*.tsx", "**/*.mjs"],
    plugins: { "import-x": { rules: { "no-cycle": noCycle } } },
    rules: { "import-x/no-cycle": "error" },
    settings: {
      "import-x/extensions": [".ts", ".tsx", ".mjs", ".js"],
      "import-x/resolver-next": [
        createNodeResolver({ extensions: [".ts", ".tsx", ".mjs", ".js"] }),
      ],
    },
  },
  {
    files: TOOLING_FILES,
    languageOptions: {
      globals: { ...globals.node },
      sourceType: "module",
    },
    plugins,
    rules: toolingRules,
  },
  {
    files: TEST_FILES,
    rules: { "@typescript-eslint/no-explicit-any": "off" },
  },
);

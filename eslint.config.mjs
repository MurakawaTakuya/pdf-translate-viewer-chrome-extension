import js from "@eslint/js";
import globals from "globals";
import prettier from "eslint-config-prettier/flat";

export default [
  {
    ignores: [
      "src/lib/**",
      "src/fonts/**",
      "src/icons/**",
      "LICENSES/**",
      "reports/**",
      "node_modules/**",
      "dist/**",
    ],
  },
  js.configs.recommended,
  {
    files: [
      "src/**/*.js",
      "scripts/evaluation/formats/*.js",
      "scripts/evaluation/translation-bench/*.js",
    ],
    languageOptions: {
      globals: { ...globals.browser, chrome: "readonly", pdfjsLib: "readonly" },
    },
  },
  {
    files: ["**/*.mjs"],
    languageOptions: { globals: globals.node },
  },
  { rules: { "no-unused-vars": ["error", { ignoreRestSiblings: true }] } },
  prettier,
];

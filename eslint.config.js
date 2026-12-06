import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config({
  files: ["**/*.ts"],
  extends: [js.configs.recommended, ...tseslint.configs.recommendedTypeChecked],
  languageOptions: {
    parserOptions: {
      projectService: true,
      tsconfigRootDir: import.meta.dirname,
    },
  },
  rules: {
    // Seven call sites are Pi contracts that are async by declaration: pi.on
    // event handlers and registerTool execute methods. One more is an async
    // test double. The rule cannot be satisfied there without changing those
    // signatures, so it is off for the whole project.
    "@typescript-eslint/require-await": "off",
    "@typescript-eslint/consistent-type-imports": "error",
    "@typescript-eslint/no-unnecessary-condition": "error",
    "@typescript-eslint/no-unused-vars": [
      "error",
      { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
    ],
    "@typescript-eslint/switch-exhaustiveness-check": "error",
  },
});

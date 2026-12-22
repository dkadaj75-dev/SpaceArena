// @ts-check
import js from "@eslint/js";
import tseslint from "typescript-eslint";
import eslintConfigPrettier from "eslint-config-prettier";

const playtestGlobals = Object.fromEntries(
  [
    // Node
    "console", "performance", "process", "setTimeout",
    // Browser
    "document", "Event", "getComputedStyle", "innerHeight", "innerWidth", "KeyboardEvent",
    "localStorage", "matchMedia", "MouseEvent", "PointerEvent", "requestAnimationFrame", "window",
  ].map((name) => [name, "readonly"]),
);

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "**/node_modules/**",
      "**/*.d.ts",
      // Playwright run output (HTML report, traces, screenshots) — generated.
      "playwright-report/**",
      "test-results/**",
      "blob-report/**",
      // Agent scratch: settings, and worktrees holding checkouts of this very
      // repo — linting those double-counts every finding against a stale copy.
      ".claude/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "warn",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
    },
  },
  {
    // Playtest drivers: Node scripts whose `page.evaluate` bodies run in a browser,
    // so both sets of names are in scope. Listed rather than pulled from the
    // `globals` package, which this repo does not depend on directly.
    files: ["playtest/**/*.mjs"],
    languageOptions: { globals: playtestGlobals },
  },
  eslintConfigPrettier,
);

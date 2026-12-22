import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist/", "node_modules/", "vendor/", "plugins/", "sources/"] },
  {
    files: ["src/**/*.ts"],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: { parserOptions: { project: "./tsconfig.json", tsconfigRootDir: import.meta.dirname } },
    rules: {
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "error",
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrors: "none", ignoreRestSiblings: true }],
      // Parsed JSON and Lua cross a few boundaries as `any`; control characters are what those path and Lua checks look for.
      "@typescript-eslint/no-explicit-any": "off",
      "no-control-regex": "off",
      // stdout is the MCP protocol; index.ts prints only in its command-line modes.
      "no-console": ["error", { allow: ["error", "warn"] }],
    },
  },
  { files: ["src/index.ts"], rules: { "no-console": "off" } }
);

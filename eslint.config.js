// Root ESLint flat config for the app sources (components, lib, hooks, src).
// Pragmatic on purpose: typescript-eslint's recommended set plus the two
// classic React hooks rules. rules-of-hooks is an error (a broken hook order
// is a real bug); exhaustive-deps is a warning, since many effects in
// TerrainViewer.tsx leave dependencies out on purpose. The noisiest
// recommended rules are warnings so `pnpm lint` reports them without failing.
// docs/ has its own config (Next.js); slides/, video/, theme-editor/,
// desktop/, tile-server/ and the generated folders are not linted here.
import js from "@eslint/js"
import tseslint from "typescript-eslint"
import reactHooks from "eslint-plugin-react-hooks"
import globals from "globals"

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/.cache/**",
      "**/generated/**",
      "docs/**",
      "slides/**",
      "video/**",
      "desktop/**",
      "tile-server/**",
      "theme-editor/**",
      "mcp/**",
      "qgis-plugin/**",
      "scripts/**",
      "public/**",
      "**/*.min.js",
    ],
  },
  {
    files: ["components/**/*.{ts,tsx}", "lib/**/*.{ts,tsx}", "hooks/**/*.{ts,tsx}", "src/**/*.{ts,tsx}", "packages/**/*.{ts,tsx}"],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: {
      ecmaVersion: 2022,
      globals: { ...globals.browser, ...globals.worker },
    },
    plugins: { "react-hooks": reactHooks },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
      "@typescript-eslint/no-explicit-any": "warn",
      "@typescript-eslint/no-unused-vars": ["warn", { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrors: "none" }],
      "@typescript-eslint/ban-ts-comment": "warn",
      // `on ? set.add(id) : set.delete(id)` statements are a house idiom.
      "@typescript-eslint/no-unused-expressions": ["warn", { allowTernary: true, allowShortCircuit: true }],
      "@typescript-eslint/prefer-as-const": "warn",
      "no-useless-escape": "warn",
      // Binary sniffing (image metadata, file names) matches control bytes on purpose.
      "no-control-regex": "off",
      "no-empty": ["warn", { allowEmptyCatch: true }],
      "prefer-const": "warn",
    },
  },
)

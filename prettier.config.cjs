/**
 * Root Prettier config — applies to the whole monorepo.
 *
 * endOfLine is locked to "lf" so repo-wide formatting is deterministic
 * regardless of whether a developer is on Windows, macOS, or Linux.
 */
module.exports = {
  semi: true,
  singleQuote: false,
  trailingComma: "es5",
  printWidth: 100,
  tabWidth: 2,
  useTabs: false,
  arrowParens: "always",
  endOfLine: "lf",
  bracketSpacing: true,
  overrides: [
    {
      files: ["*.md", "*.mdx"],
      options: {
        printWidth: 80,
        proseWrap: "preserve",
      },
    },
    {
      files: ["*.json", "*.jsonc"],
      options: {
        printWidth: 120,
      },
    },
  ],
};

/** Jest config for unit-testing the pure parser functions in index.ts. */
module.exports = {
  testEnvironment: "node",
  roots: ["<rootDir>/datatable"],
  testMatch: ["**/__tests__/**/*.test.ts"],
  // Transpile-only (no type-checking) so jest globals and PCF ambient types don't need to be
  // wired into the compile — we're exercising runtime behaviour, not types.
  transform: {
    "^.+\\.ts$": ["ts-jest", { isolatedModules: true, diagnostics: false }],
  },
  // index.ts pulls in react / the React component / xlsx / generated manifest types; none are
  // used by the parser code under test, so map them to a no-op stub.
  moduleNameMapper: {
    "^react$": "<rootDir>/test/stub.js",
    "^\\./datatable$": "<rootDir>/test/stub.js",
    "^\\./xlsx$": "<rootDir>/test/stub.js",
    "^\\./generated/ManifestTypes$": "<rootDir>/test/stub.js",
  },
};

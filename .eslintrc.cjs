/**
 * Encodes RFC IMPLEMENTATION_SPEC_FINAL.md §2.3 / MANIFEST §2 dependency table.
 * Table is an ALLOW-list per module: anything not named for a row is blocked —
 * both sibling src/ folders and external packages. Generated from one table
 * instead of hand-duplicated per-folder lists so the two can't drift apart.
 */
const ALL_INTERNAL = ['sim', 'timeMachine', 'chaos', 'engine', 'render', 'state', 'ui'];
const ALL_EXTERNAL = ['react', 'react-dom', 'three', '@react-three/fiber', '@react-three/drei', 'zustand'];

// module -> { internal: [...allowed sibling folders], external: [...allowed packages], typeOnlyInternal: [...] }
const TABLE = {
  sim: { internal: [], external: [] },
  timeMachine: { internal: ['sim'], external: [] },
  chaos: { internal: ['sim'], external: [] },
  engine: { internal: ['sim', 'timeMachine', 'chaos', 'state'], external: [] },
  render: { internal: ['engine', 'state'], external: ['react', 'three', '@react-three/fiber', '@react-three/drei'] },
  state: { internal: ['sim'], external: ['zustand'], typeOnlyInternal: ['engine'] },
  ui: { internal: ['state'], external: ['react'] },
};

function overrideFor(module, { internal, external, typeOnlyInternal = [] }) {
  const blockedInternal = ALL_INTERNAL.filter((m) => m !== module && !internal.includes(m) && !typeOnlyInternal.includes(m));
  const blockedExternal = ALL_EXTERNAL.filter((p) => !external.includes(p));
  const patterns = blockedInternal.map((m) => `../${m}/**`);

  if (typeOnlyInternal.length === 0) {
    return {
      files: [`src/${module}/**/*.{ts,tsx}`],
      rules: {
        'no-restricted-imports': ['error', { paths: blockedExternal, patterns }],
      },
    };
  }

  // Some siblings are allowed as `import type` only (never a value import) — the
  // core rule can't tell the two apart, so this row needs the TS-aware version.
  return {
    files: [`src/${module}/**/*.{ts,tsx}`],
    rules: {
      'no-restricted-imports': 'off',
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          paths: blockedExternal.map((name) => ({ name })),
          patterns: [
            ...typeOnlyInternal.map((m) => ({ group: [`../${m}/**`], allowTypeImports: true })),
            ...(patterns.length ? [{ group: patterns }] : []),
          ],
        },
      ],
    },
  };
}

module.exports = {
  root: true,
  parser: '@typescript-eslint/parser',
  parserOptions: {
    sourceType: 'module',
    ecmaVersion: 'latest',
    ecmaFeatures: { jsx: true },
  },
  plugins: ['@typescript-eslint'],
  extends: ['eslint:recommended', 'plugin:@typescript-eslint/recommended'],
  env: { browser: true, es2022: true, node: true },
  ignorePatterns: ['dist', 'node_modules'],
  overrides: Object.entries(TABLE).map(([module, rules]) => overrideFor(module, rules)),
};

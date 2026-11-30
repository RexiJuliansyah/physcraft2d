import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';

/** Headless simulation core (Layers 1–2). */
const CORE = [
  'src/engine/**/*.ts',
  'src/rules/**/*.ts',
  'src/obstacles/**/*.ts',
  'src/camera/**/*.ts',
  'src/hunter/DramaScorer.ts',
  'src/timeline/ScrubCache.ts',
];

const coreMsg = 'Headless core (engine/rules/obstacles/camera) must not import UI, renderer, or store libraries.';

export default tseslint.config(
  { ignores: ['dist', 'node_modules', 'coverage', '*.config.js'] },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
      '@typescript-eslint/no-unnecessary-condition': 'off',
    },
  },

  // ---- Layer 1–2: Headless core guardrails ----
  {
    files: CORE,
    languageOptions: { globals: { ...globals.es2022 } },
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: ['react', 'react-dom', 'pixi.js', 'zustand'].map((name) => ({ name, message: coreMsg })),
          patterns: [
            { group: ['react/*', 'react-dom/*', 'pixi.js/*', '@pixi/*', 'zustand/*'], message: coreMsg },
            {
              group: ['**/render/**', '**/ui/**', '**/store/**', '**/controller/**', '**/audio/**', '**/export/**'],
              message: 'Reverse layer import (Layer 1–2 → Layer 3–4) is forbidden.',
            },
          ],
        },
      ],
      'no-restricted-globals': [
        'error',
        'window',
        'document',
        'navigator',
        'requestAnimationFrame',
        'cancelAnimationFrame',
        'performance',
        'localStorage',
        'setTimeout',
        'setInterval',
      ],
      'no-restricted-properties': [
        'error',
        { object: 'Math', property: 'random', message: 'Use the seeded PRNG (Mulberry32).' },
        { object: 'Date', property: 'now', message: 'Use simTime / tick instead of wall-clock time.' },
        { object: 'performance', property: 'now', message: 'Wall-clock timing is non-deterministic in core.' },
      ],
      'no-restricted-syntax': [
        'error',
        { selector: "NewExpression[callee.name='Date']", message: 'No wall-clock Date in headless core.' },
      ],
    },
  },

  // ---- Layer 3: Renderer reads engine snapshots only ----
  {
    files: ['src/render/**/*.ts'],
    languageOptions: { globals: { ...globals.browser } },
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'react', message: 'Renderer must stay framework-agnostic.' },
            { name: 'zustand', message: 'Renderer must not read the store directly; the controller passes settings in.' },
          ],
          patterns: [{ group: ['**/ui/**', '**/store/**'], message: 'Renderer must not depend on UI/store.' }],
        },
      ],
    },
  },

  // ---- Layer 4: UI talks only via store + controller facade ----
  {
    files: ['src/ui/**/*.{ts,tsx}', 'src/App.tsx', 'src/main.tsx'],
    languageOptions: { globals: { ...globals.browser } },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'no-restricted-imports': [
        'error',
        {
          paths: [{ name: '@dimforge/rapier2d-compat', message: 'UI must never touch Rapier directly.' }],
          patterns: [
            { group: ['**/engine/SimulationEngine*', '**/render/**'], message: 'UI must use studioStore + StudioController.' },
          ],
        },
      ],
    },
  },

  // ---- Layer 3: Audio engine stays decoupled from UI/renderer/store ----
  {
    files: ['src/audio/**/*.ts'],
    languageOptions: { globals: { ...globals.browser } },
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'react', message: 'Audio engine must stay framework-agnostic.' },
            { name: 'pixi.js', message: 'Audio engine must not depend on PixiJS.' },
            { name: 'zustand', message: 'Audio engine must not read the store directly.' },
          ],
          patterns: [{ group: ['**/ui/**', '**/store/**', '**/render/**'], message: 'Audio must not depend on UI/store/render.' }],
        },
      ],
    },
  },

  // ---- Layer 4: Export pipeline stays decoupled from React UI and Zustand ----
  {
    files: ['src/export/**/*.ts'],
    languageOptions: { globals: { ...globals.browser } },
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'react', message: 'Export pipeline must stay framework-agnostic.' },
            { name: 'zustand', message: 'Export pipeline must not read the store directly.' },
          ],
          patterns: [{ group: ['**/ui/**', '**/store/**'], message: 'Export must not depend on UI/store.' }],
        },
      ],
    },
  },

  // ---- Batch Seed Hunter Web Worker (worker globals only, decoupled from UI/renderer/store) ----
  {
    files: ['src/hunter/**/*.worker.ts'],
    languageOptions: { globals: { ...globals.worker } },
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'react', message: 'Seed Hunter worker must stay framework-agnostic.' },
            { name: 'pixi.js', message: 'Seed Hunter worker must not import PixiJS.' },
            { name: 'zustand', message: 'Seed Hunter worker must not read the store directly.' },
          ],
          patterns: [
            { group: ['**/ui/**', '**/store/**', '**/render/**'], message: 'Seed Hunter worker must not depend on UI/store/render.' },
          ],
        },
      ],
    },
  },

  // ---- Batch Seed Hunter Pool Coordinator (browser globals, decoupled from UI/renderer/store) ----
  {
    files: ['src/hunter/BatchSeedHunter.ts'],
    languageOptions: { globals: { ...globals.browser } },
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'react', message: 'BatchSeedHunter must stay framework-agnostic.' },
            { name: 'pixi.js', message: 'BatchSeedHunter must not import PixiJS.' },
            { name: 'zustand', message: 'BatchSeedHunter must not read the store directly.' },
          ],
          patterns: [
            { group: ['**/ui/**', '**/store/**', '**/render/**'], message: 'BatchSeedHunter must not depend on UI/store/render.' },
          ],
        },
      ],
    },
  },

  // ---- Timeline Pre-Bake Web Worker (worker globals only, decoupled from UI/renderer/store) ----
  {
    files: ['src/timeline/**/*.worker.ts'],
    languageOptions: { globals: { ...globals.worker } },
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'react', message: 'Timeline pre-bake worker must stay framework-agnostic.' },
            { name: 'pixi.js', message: 'Timeline pre-bake worker must not import PixiJS.' },
            { name: 'zustand', message: 'Timeline pre-bake worker must not read the store directly.' },
          ],
          patterns: [
            {
              group: ['**/ui/**', '**/store/**', '**/render/**'],
              message: 'Timeline pre-bake worker must not depend on UI/store/render.',
            },
          ],
        },
      ],
    },
  },

  // ---- Timeline Pre-Bake Coordinator (browser globals, decoupled from UI/renderer/store) ----
  {
    files: ['src/timeline/TimelinePrebaker.ts'],
    languageOptions: { globals: { ...globals.browser } },
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'react', message: 'TimelinePrebaker must stay framework-agnostic.' },
            { name: 'pixi.js', message: 'TimelinePrebaker must not import PixiJS.' },
            { name: 'zustand', message: 'TimelinePrebaker must not read the store directly.' },
          ],
          patterns: [
            {
              group: ['**/ui/**', '**/store/**', '**/render/**'],
              message: 'TimelinePrebaker must not depend on UI/store/render.',
            },
          ],
        },
      ],
    },
  },

  {
    files: ['src/controller/**/*.ts', 'src/store/**/*.ts'],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    files: ['tests/**/*.ts', '*.config.ts'],
    languageOptions: { globals: { ...globals.node } },
  },
);

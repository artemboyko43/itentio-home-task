// @ts-check
import eslint from '@eslint/js';
import eslintPluginPrettierRecommended from 'eslint-plugin-prettier/recommended';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: ['eslint.config.mjs'],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  eslintPluginPrettierRecommended,
  {
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.jest,
      },
      sourceType: 'commonjs',
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  ...layerRules(),
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-floating-promises': 'warn',
      '@typescript-eslint/no-unsafe-argument': 'warn',
      "prettier/prettier": ["error", { endOfLine: "auto" }],
    },
  },
);

// Dependencies point inwards: interfaces and infrastructure may use
// application and domain; application uses only domain; domain uses nothing.
// The core (domain and application) stays free of every framework and driver.
// Tests are wiring code and may reach across, so specs are left out.
function layerRules() {
  const frameworks = {
    regex:
      '^(@nestjs/|@prisma/|kafkajs$|zod$|class-validator$|class-transformer$|passport|prom-client$|nestjs-pino$|express$|dotenv$)',
    message: 'The core stays free of frameworks and drivers. Add a port.',
  };
  const into = (layers, message) => ({
    regex: `(^|/)(${layers.join('|')})(/|$)`,
    message,
  });
  const layer = (files, patterns) => ({
    files,
    ignores: ['**/*.spec.ts', '**/testing/**'],
    rules: { 'no-restricted-imports': ['error', { patterns }] },
  });
  return [
    layer(
      ['src/domain/**/*.ts'],
      [
        frameworks,
        into(
          ['application', 'infrastructure', 'interfaces', 'bootstrap', 'config'],
          'The domain depends on nothing outside itself.',
        ),
      ],
    ),
    layer(
      ['src/application/**/*.ts'],
      [
        frameworks,
        into(
          ['infrastructure', 'interfaces', 'bootstrap', 'config'],
          'Use cases reach the outside only through ports.',
        ),
      ],
    ),
    layer(
      ['src/infrastructure/**/*.ts'],
      [
        into(
          ['interfaces', 'bootstrap'],
          'An adapter implements a port; it does not call the HTTP or Kafka side.',
        ),
      ],
    ),
    layer(
      ['src/interfaces/**/*.ts'],
      [
        into(
          ['infrastructure', 'bootstrap'],
          'Controllers and consumers call use cases and ports, not adapters.',
        ),
      ],
    ),
  ];
}

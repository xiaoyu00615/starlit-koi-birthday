import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import tseslint from 'typescript-eslint';

// ESLint 扁平配置（ESLint 10 只支持 flat config）。
// 规则只做真实约束：TS 推荐集 + React Hooks 规则 + 组件文件只导出组件。
export default tseslint.config(
  {
    ignores: [
      'dist',
      'node_modules',
      'coverage',
      'playwright-report',
      'test-results',
      'blob-report',
    ],
  },
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: {
        ...globals.browser,
        ...globals.node,
      },
    },
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'react-refresh/only-export-components': [
        'warn',
        { allowConstantExport: true },
      ],
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],
    },
  },
  {
    files: ['tests/e2e/**/*.ts', '**/*.config.ts'],
    languageOptions: {
      globals: {
        ...globals.node,
      },
    },
  },
  {
    // 分层边界的机器化守门：engine/ 只能向下依赖 shared/，
    // 不得反向引用装配层、页面、业务能力或通用视图。
    files: ['src/engine/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@/app', '@/app/**', '../app/**', '../../app/**'],
              message: 'engine/ 不得依赖 app/：偏好、路由与上下文由装配层以属性传入。',
            },
            {
              group: ['@/pages/**', '@/features/**', '@/components/**'],
              message: 'engine/ 只能依赖 shared/：引擎不得感知页面、业务与视图层。',
            },
          ],
        },
      ],
    },
  },
);

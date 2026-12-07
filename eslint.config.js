import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import tseslint from 'typescript-eslint';

// ESLint 扁平配置（ESLint 10 只支持 flat config）。
// 规则只做真实约束：TS 推荐集 + React Hooks 规则 + 组件文件只导出组件。
//
// engine/ 的分层边界（见 docs/ARCHITECTURE.md §1.1）由两组规则共同守门：
//   1. no-restricted-imports —— 静态 import 与 `export ... from`
//   2. no-restricted-syntax  —— 动态 import()（core 的 no-restricted-imports 不管它）
// 两条都覆盖「@/ 别名」与「任意层级相对路径穿越」两种写法。

const ENGINE_LAYERS = ['app', 'pages', 'features', 'components'];

// 别名写法：@/app、@/app/**、@/pages/** …
const engineAliasPatterns = ENGINE_LAYERS.flatMap((layer) => [`@/${layer}`, `@/${layer}/**`]);

// 相对路径穿越：../../app/**、../../../components/** …
// `**/../<layer>` 由 ESPree 风格的路径匹配处理，`**` 可吃掉任意层 `../`。
const engineTraversalPatterns = ENGINE_LAYERS.flatMap((layer) => [
  `**/../${layer}`,
  `**/../${layer}/**`,
]);

const ENGINE_LAYER_GROUP = `(?:${ENGINE_LAYERS.join('|')})`;

const ENGINE_BOUNDARY_MESSAGE =
  'engine/ 只能依赖 shared/ 与第三方包：不得引用 app/、pages/、features/、components/。';

export default tseslint.config(
  {
    ignores: [
      'dist',
      'node_modules',
      'coverage',
      'playwright-report',
      'test-results',
      'blob-report',
      // 证据构建的临时产物（`scripts/m01camera-footage.mjs` 生成）：
      // 里面是压缩后的 bundle，lint 它没有意义，只会把报告刷成 8000 条噪声。
      'artifacts',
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
    // features/ 不得把渲染引擎接进业务层：三维场景只由 app/stage 的装配点接线。
    // `app/router/paths` 是唯一例外——路径常量本来就是全站共享的唯一来源。
    // 这里用 no-restricted-syntax 的正则而不是 patterns.group：
    // `no-restricted-imports` 的 `!` 否定在 group 里不生效，无法表达「除 paths 之外」。
    files: ['src/features/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: String.raw`ImportDeclaration[source.value=/^@\/(engine|pages)(\/|$)/]`,
          message:
            'features/ 不得依赖 engine/ 或 pages/：引擎由 app/stage 接线，页面之间互不引用。',
        },
        {
          selector: String.raw`ImportDeclaration[source.value=/^@\/app\/(?!router\/paths$)/]`,
          message:
            'features/ 只允许从 app/ 取 router/paths：其余装配层能力（Provider / 布局 / 舞台）应由页面或布局注入。',
        },
        {
          selector: String.raw`ImportExpression[source.value=/^@\/(engine|pages|app)(\/|$)/]`,
          message: 'features/ 不得动态导入 engine/、pages/ 或 app/。',
        },
      ],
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
              group: engineAliasPatterns,
              message: ENGINE_BOUNDARY_MESSAGE,
            },
            {
              group: engineTraversalPatterns,
              message: ENGINE_BOUNDARY_MESSAGE,
            },
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          // import('@/pages/...')
          selector: String.raw`ImportExpression[source.value=/^@\/${ENGINE_LAYER_GROUP}(?:\/|$)/]`,
          message: `${ENGINE_BOUNDARY_MESSAGE}（动态 import 同样禁止）`,
        },
        {
          // import('../../app/...')
          selector: String.raw`ImportExpression[source.value=/^(?:\.\.\/)+${ENGINE_LAYER_GROUP}(?:\/|$)/]`,
          message: `${ENGINE_BOUNDARY_MESSAGE}（动态 import 同样禁止）`,
        },
      ],
    },
  },
);

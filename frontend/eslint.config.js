import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import globals from 'globals';

export default tseslint.config(
  /*
   * `**\/*.d.ts` 里由 wasm-bindgen / tsc 自动生成的声明文件带
   * `/* eslint-disable *\/`，且不受项目规范约束 —— 一并忽略，
   * 否则每次都会报「Unused eslint-disable directive」。
   */
  { ignores: ['dist', 'node_modules', '**/*.d.ts'] },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      ecmaVersion: 2022,
      globals: globals.browser,
    },
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
      /*
       * 原生 <button> 与 ui/button 混用：前者没有 focus ring、disabled/loading
       * 与键盘处理，是对比度和可达性问题的主要来源。这里只报 warning，
       * 强迫每次写原生按钮时想一下是否该换成组件。
       */
      'no-restricted-syntax': [
        'warn',
        {
          selector: 'JSXOpeningElement[name.name="button"]',
          message:
            '优先使用 @/components/ui/button：自带 focus ring、disabled/loading 与键盘处理；确需原生 button 时请补齐这些行为',
        },
      ],
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
          ignoreRestSiblings: true,
        },
      ],
    },
  }
);

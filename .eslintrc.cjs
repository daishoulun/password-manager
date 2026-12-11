module.exports = {
  root: true,
  env: {
    browser: true,
    es2021: true,
    node: true,
  },
  parser: '@typescript-eslint/parser',
  parserOptions: {
    ecmaVersion: 'latest',
    sourceType: 'module',
    ecmaFeatures: { jsx: true },
  },
  plugins: ['@typescript-eslint'],
  extends: ['eslint:recommended', 'plugin:@typescript-eslint/recommended'],
  ignorePatterns: ['dist', 'node_modules', '*.config.js', '*.config.ts', '.eslintrc.cjs'],
  rules: {
    'no-restricted-globals': [
      'error',
      { name: 'fetch', message: '禁止任何网络请求：本项目必须保持零联网。' },
      { name: 'XMLHttpRequest', message: '禁止任何网络请求：本项目必须保持零联网。' },
      { name: 'WebSocket', message: '禁止任何网络请求：本项目必须保持零联网。' },
      { name: 'eval', message: '禁止动态代码执行。' },
    ],
    'no-restricted-syntax': [
      'error',
      {
        selector: "NewExpression[callee.name='Function']",
        message: '禁止动态代码执行。',
      },
      {
        selector: "CallExpression[callee.property.name='sendBeacon']",
        message: '禁止任何网络请求：本项目必须保持零联网。',
      },
    ],
    '@typescript-eslint/no-explicit-any': 'off',
    '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_' }],
  },
};

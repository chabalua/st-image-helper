import js from '@eslint/js';
import globals from 'globals';

export default [
    {
        ignores: [
            '**/node_modules/**',
            '**/.git/**',
            '**/.ua/**',
            '**/.codebase-memory/**',
            '**/*.min.js',
            'tests/**',
        ],
    },
    js.configs.recommended,
    {
        files: ['index.js', 'lib/**/*.js', 'ui/**/*.js', 'scripts/**/*.js'],
        languageOptions: {
            ecmaVersion: 'latest',
            sourceType: 'module',
            globals: {
                ...globals.browser,
                ...globals.jquery,
                globalThis: 'readonly',
                Node: 'readonly',
                SillyTavern: 'readonly',
                toastr: 'readonly',
            },
        },
        rules: {
            'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none' }],
            'no-control-regex': 'off',
            'no-constant-condition': ['error', { checkLoops: false }],
            'require-yield': 'off',
            'quotes': ['error', 'single'],
            'semi': ['error', 'always'],
            'indent': ['error', 4, { SwitchCase: 1, FunctionDeclaration: { parameters: 'first' } }],
            'comma-dangle': ['error', 'always-multiline'],
            'eol-last': ['error', 'always'],
            'no-trailing-spaces': 'error',
            'object-curly-spacing': ['error', 'always'],
            'space-infix-ops': 'error',
            'no-unused-expressions': ['error', { allowShortCircuit: true, allowTernary: true }],
            'no-cond-assign': 'error',
            'no-unneeded-ternary': 'error',
            'no-irregular-whitespace': ['error', { skipStrings: true, skipTemplates: true }],
            'no-async-promise-executor': 'off',
            'no-inner-declarations': 'off',
            'no-useless-assignment': 'off',
            'preserve-caught-error': 'off',
        },
    },
    {
        files: ['scripts/**/*.js'],
        languageOptions: {
            globals: globals.node,
        },
    },
];

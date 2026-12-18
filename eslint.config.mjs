/* 极小 ESLint：只抓真错误（未定义引用/重复声明/不可达/this 未定义），
   不做风格。全部 2026-10 存量即绿——lint 不用于追溯旧账，仅防新增低级错误
   进入门禁链。新增目录时在此登记 patterns；bundles（alongside-pm/-host/-md）
   是 esbuild 产物，永远排除。 */
import js from '@eslint/js';

export default [
  {
    ignores: [
      'alongside-pm.js', 'alongside-host.js', 'alongside-md.js', // 构建产物
      'node_modules/**', 'dist/**', 'out/**', 'tmp/**', 'desktop-dist/**', 'desktop-dist-tauri/**',
      'test/e2e/**', // 视口自动化夹具，非门禁对象
    ],
  },
  {
    files: ['alongside-*.js', 'src/**/*.js', 'src/**/*.jsx', 'scripts/**/*.{js,cjs}', 'test/**/*.js'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'commonjs',
      // 全局环境白名单：node + electron 渲染/主进程注入 + 浏览器 + playwright 页面上下文
      globals: {
        require: 'readonly', module: 'readonly', exports: 'readonly', process: 'readonly',
        Buffer: 'readonly', __dirname: 'readonly', __filename: 'readonly',
        console: 'readonly', setTimeout: 'readonly', clearTimeout: 'readonly',
        setInterval: 'readonly', clearInterval: 'readonly', queueMicrotask: 'readonly',
        URL: 'readonly', URLSearchParams: 'readonly', TextEncoder: 'readonly', TextDecoder: 'readonly',
        fetch: 'readonly', AbortController: 'readonly', AbortSignal: 'readonly', performance: 'readonly',
        globalThis: 'readonly', global: 'readonly', Intl: 'readonly',
        // electron（主/渲染注入）
        electron: 'writable', ipcRenderer: 'writable', alongApi: 'writable',
        // 浏览器
        window: 'writable', document: 'writable', navigator: 'readonly', location: 'writable',
        localStorage: 'writable', sessionStorage: 'writable', history: 'writable',
        CustomEvent: 'readonly', Event: 'readonly', MutationObserver: 'readonly',
        ResizeObserver: 'readonly', IntersectionObserver: 'readonly',
        requestAnimationFrame: 'readonly', cancelAnimationFrame: 'readonly',
        getComputedStyle: 'readonly', matchMedia: 'readonly',
        CSS: 'readonly', Highlight: 'readonly', CSSHighlightRegistry: 'readonly',
        speechSynthesis: 'readonly', webkitAudioContext: 'readonly', AudioContext: 'readonly',
        File: 'readonly', FileReader: 'readonly', Blob: 'readonly', FormData: 'readonly',
        Image: 'readonly', HTMLElement: 'readonly', Element: 'readonly', Node: 'readonly',
        DOMParser: 'readonly', XMLSerializer: 'readonly', WebAssembly: 'readonly',
        structuredClone: 'readonly', crypto: 'readonly', btoa: 'readonly', atob: 'readonly',
        Option: 'readonly', NodeFilter: 'readonly', XMLHttpRequest: 'readonly',
        innerWidth: 'writable', innerHeight: 'writable', getSelection: 'readonly',
        Audio: 'readonly', AudioWorkletNode: 'readonly', SpeechSynthesisUtterance: 'readonly',
        DecompressionStream: 'readonly', createImageBitmap: 'readonly',
        // HTML script 注入的页面级全局（UMD 底座与 host 模块暴露；host 模块禁止 import 编辑器岛内部，依赖门禁约束）
        AlongsideCore: 'writable', mdToNoteHTMLSafe: 'writable',
        __alongsidePM: 'writable', __alongsideBN: 'writable',
        escT: 'writable', inlineMD: 'writable', diffRevisionText: 'writable',
        // playwright page.evaluate 上下文（测试用）
        callRealAPI: 'writable', state: 'writable', toolSaveNote: 'writable',
        // UMD root
        root: 'writable', define: 'readonly',
      },
    },
    rules: {
      ...js.configs.recommended.rules,
      // 存量告警按批清零；新模块在下方单独设为 error（棘轮）。
      'no-unused-vars': ['warn', { args: 'after-used', argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }],
      'no-constant-condition': ['error', { checkLoops: 'none' }], // while(1)+break 是本仓惯用
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-prototype-builtins': 'off',
      'no-useless-escape': 'off',
      'no-control-regex': 'off',
      'no-async-promise-executor': 'off',
      'no-misleading-character-class': 'off',
      'no-irregular-whitespace': 'off',
      'no-fallthrough': 'off',
      'no-inner-declarations': 'off',
      // ESLint 10.x 新默认开启的存量风格规则：本仓不追这批旧账（修复在按需进行，非门禁项）
      'preserve-caught-error': 'off',
      'no-useless-assignment': 'warn',
    },
  },
  {
    // 新模块从第一天起按严格规则门禁；旧模块仍有大量存量告警，按批迁移后再收紧。
    files: [
      'alongside-llm.js', 'alongside-secrets.js', 'alongside-search-index.js',
      'test/unit/llm-adapter.test.js', 'test/unit/secrets.test.js', 'test/unit/note-search-index.test.js', 'test/integration/services.js',
    ],
    rules: {
      'no-unused-vars': ['error', { args: 'after-used', argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }],
      'no-useless-assignment': 'error',
    },
  },
  {
    // src/ 是 ESM（esbuild 打包源）
    files: ['src/**/*.js', 'src/**/*.jsx'],
    languageOptions: { sourceType: 'module' },
  },
  {
    // 测试：page.evaluate 内的页面侧标识符不可静态枚举（运行时即暴露），
    // 静态 no-undef 只产生约千条噪音；其余真错误检查（语法/重复声明/不可达）照常。
    files: ['test/**/*.js'],
    rules: { 'no-undef': 'off' },
  },
  {
    // 这些单测是 ESM（Node 22 语法检测自动识别）；其余测试仍是 CJS
    files: ['test/unit/advanced-blocks.test.js', 'test/unit/ai-protocol.test.js', 'test/unit/diagram-theme.test.js', 'test/unit/persistence-core.test.js', 'test/unit/block-id-hint.test.js', 'test/unit/context-params.test.js'],
    languageOptions: { sourceType: 'module' },
  },
];

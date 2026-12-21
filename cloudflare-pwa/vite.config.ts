import { defineConfig, type Plugin } from 'vite';
import { execSync } from 'node:child_process';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';

/**
 * M12 (v1.8.14): after the build, inject into dist/web/sw.js
 *  - `self.__PRECACHE_MANIFEST__`: the app shell ('/') plus every emitted file (hashed JS / CSS) and public asset;
 *  - `__BUILD_HASH__`: a hash of all those files' contents, which becomes the cache name.
 * Any change to any shipped file therefore produces a new Service Worker and a new cache — no manual
 * CACHE_VERSION bumps.
 */
function swPrecachePlugin(): Plugin {
  const EXCLUDE = new Set(['sw.js', '_headers', 'index.html']);
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const full = resolve(dir, name);
      return statSync(full).isDirectory() ? walk(full) : [full];
    });
  return {
    name: 'sw-precache',
    apply: 'build',
    closeBundle() {
      const outDir = resolve(__dirname, 'dist/web');
      const files = walk(outDir)
        .map((f) => relative(outDir, f).split('\\').join('/'))
        // v2.20.0: other pet partners (web/public/pet/<skin>/) are optional — the app preloads the chosen one's
        // sprites, which the Service Worker caches at runtime, so pug-only users don't download them all.
        // v2.48.0: optional App icons (icons/app/) and their manifests are only fetched when chosen.
        // v2.77.0 (Pkg LS2): iOS startup images and their config JSON are never precached.
        .filter((f) =>
          !EXCLUDE.has(f) &&
          !f.endsWith('.map') &&
          !/^pet\/[^/]+\//.test(f) &&
          !/^icons\/app\//.test(f) &&
          !/^ios-startup\//.test(f) &&
          f !== 'ios-startup.json' &&
          !/^manifest-.+\.webmanifest$/.test(f)
        )
        .sort();
      const hash = createHash('sha256');
      for (const f of [...files, 'index.html']) {
        hash.update(f);
        hash.update(readFileSync(resolve(outDir, f)));
      }
      const buildHash = hash.digest('hex').slice(0, 16);
      const manifest = ['/', ...files.map((f) => `/${f}`)];
      const swPath = resolve(outDir, 'sw.js');
      const source = readFileSync(swPath, 'utf8');
      if (!source.includes("'__BUILD_HASH__'")) throw new Error('sw.js: __BUILD_HASH__ placeholder not found');
      const built =
        `self.__PRECACHE_MANIFEST__ = ${JSON.stringify(manifest)};\n` +
        source.replace("'__BUILD_HASH__'", JSON.stringify(buildHash));
      writeFileSync(swPath, built);
    },
  };
}

function bundleAnalysisPlugin(): Plugin {
  return {
    name: 'bundle-analysis',
    apply: 'build',
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        const chunks = Object.values(bundle).filter((output) => output.type === 'chunk');
        const startup = new Set<string>();
        const visit = (name: string) => {
          const output = bundle[name];
          if (startup.has(name) || !output || output.type !== 'chunk') return;
          startup.add(name);
          output.imports.forEach(visit);
        };
        chunks.filter((chunk) => chunk.isEntry).forEach((chunk) => visit(chunk.fileName));
        let startupBytes = 0;
        let startupGzip = 0;
        for (const chunk of chunks) {
          const bytes = Buffer.byteLength(chunk.code);
          const gzip = gzipSync(chunk.code).length;
          if (startup.has(chunk.fileName)) {
            startupBytes += bytes;
            startupGzip += gzip;
          }
          console.log(`\n${chunk.fileName}  ${bytes} B  gzip ${gzip} B${startup.has(chunk.fileName) ? '  startup' : ''}`);
          for (const [module, info] of Object.entries(chunk.modules).sort((a, b) => b[1].renderedLength - a[1].renderedLength)) {
            if (info.renderedLength) console.log(`  ${info.renderedLength} B  ${relative(__dirname, module.replace(/^\0/, 'virtual:'))}`);
          }
        }
        console.log(`\nStartup JavaScript: ${startupBytes} B (gzip ${startupGzip} B) across ${startup.size} chunks\n`);
      },
    },
  };
}

const LAZY_CHUNKS: Record<string, string[]> = {
  'chunk-stocks': ['stocksTab', 'stockCharts', 'dividendCalendarUi', 'rebalanceUi'],
  'chunk-tools-extra': ['utilityTab', 'utilitySheetImage', 'cashSplitUi', 'memoUi', 'monthlyWrappedImage', 'imageExport'],
  'chunk-ai-modals': ['aiAskUi', 'aiHealthUi', 'aiMeterUi', 'aiAffordabilityUi', 'aiStockTxUi', 'aiWarrantyUi'],
};

function readAppVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(resolve(__dirname, 'package.json'), 'utf8')) as { version?: string };
    return pkg.version || '1.4.0';
  } catch {
    return '1.4.0';
  }
}

function readGitShortHash(): string {
  try {
    return execSync('git rev-parse --short HEAD', { cwd: __dirname, stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
  } catch {
    return 'local';
  }
}

function formatBuildTime(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

export default defineConfig(({ mode }) => ({
  root: resolve(__dirname, 'web'),
  publicDir: resolve(__dirname, 'web/public'),
  define: {
    __APP_VERSION__: JSON.stringify(readAppVersion()),
    __BUILD_COMMIT__: JSON.stringify(readGitShortHash()),
    __BUILD_TIME__: JSON.stringify(formatBuildTime()),
  },
  plugins: [swPrecachePlugin(), ...(mode === 'analyze' ? [bundleAnalysisPlugin()] : [])],
  build: {
    outDir: resolve(__dirname, 'dist/web'),
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2022',
    rollupOptions: {
      output: {
        onlyExplicitManualChunks: true,
        manualChunks(id) {
          // Pkg K（SDD_stocks_tab_split.md §1 第 4 點）：持股頁拆出的子模組與只給持股頁用的試算，一律留在 chunk-stocks
          if (/\/web\/src\/ui\/stocks\/[^/]+\.ts$/.test(id) || /\/shared\/stockForms\.ts$/.test(id)) return 'chunk-stocks';
          const name = /\/web\/src\/ui\/([^/]+)\.ts$/.exec(id)?.[1];
          return Object.keys(LAZY_CHUNKS).find((chunk) => name && LAZY_CHUNKS[chunk].includes(name));
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: true,
      },
    },
  },
}));

import * as esbuild from 'esbuild';
import { emitPdfjsVendor } from './scripts/vendor-pdfjs.mjs';
import fs from 'node:fs';
import path from 'node:path';

const watch = process.argv.includes('--watch');
const minify = process.argv.includes('--minify');

/**
 * 清理本次构建不再产出的旧文件。
 *
 * Hashed chunk names keep unchanged chunks stable across builds, so a rebuild
 * can reuse existing `dist` files and only prune stale ones (changed hashes or
 * files from the other build flavour). Stale files are moved under
 * `node_modules/.cache` before deletion so generated output is permanently
 * removed instead of filling the system recycle bin; `--watch` never prunes.
 */
function pruneStaleDist(keep) {
  if (!fs.existsSync('dist')) return;
  const stale = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (!keep.has(path.normalize(full))) stale.push(full);
    }
  };
  walk('dist');
  if (stale.length === 0) return;
  const cacheRoot = path.join('node_modules', '.cache');
  const staleDir = path.join(cacheRoot, `mdman-dist-stale-${process.pid}`);
  fs.mkdirSync(staleDir, { recursive: true });
  for (const file of stale) {
    const target = path.join(staleDir, path.relative('dist', file));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.renameSync(file, target);
  }
  fs.rmSync(staleDir, { recursive: true, force: true });
  console.log(`清理旧构建文件 → ${stale.length} 个`);
}

/**
 * DOCX 导出管线（resources/document-pipeline/scripts/render-mermaid.mjs）在无头 Chrome 里
 * 用 <script src> 注入 mermaid，需要一份挂全局的 IIFE 产物；webview 侧则由 esbuild
 * 直接从 node_modules/mermaid 打包。两边都从同一个 npm 包派生：这里把包里的
 * mermaid.min.js 复制成构建产物 resources/document-pipeline/vendor/（已 gitignore），
 * 每次构建重新生成。版本只由 node_modules 里装的那个包决定，不存在两份副本分叉的可能。
 * 包内 vendor 随 resources/ 一起进 vsix，运行时由 render-mermaid 按包内路径优先查找。
 */
function emitMermaidVendor() {
  const pkgDir = path.join('node_modules', 'mermaid');
  const version = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8')).version;
  const src = path.join(pkgDir, 'dist', 'mermaid.min.js');
  if (!fs.existsSync(src)) throw new Error(`mermaid@${version} 缺少 dist/mermaid.min.js`);
  const code = fs.readFileSync(src);
  // render-mermaid 靠 <script src> 取全局 mermaid；上游若改成纯 ESM、不再挂全局，这里就拦住。
  if (!code.includes('globalThis["mermaid"]')) {
    throw new Error('mermaid.min.js 不再暴露全局 mermaid，render-mermaid 的注入方式需要跟着改');
  }
  const vendorDir = path.join('resources', 'document-pipeline', 'vendor');
  fs.mkdirSync(vendorDir, { recursive: true });
  fs.writeFileSync(path.join(vendorDir, 'mermaid.min.js'), code);
  fs.writeFileSync(
    path.join(vendorDir, 'VERSION'),
    [
      `mermaid ${version}`,
      'file: package/dist/mermaid.min.js',
      `source: https://registry.npmjs.org/mermaid/-/mermaid-${version}.tgz`,
      '',
    ].join('\n'),
  );
  console.log(`mermaid vendor → ${version}（构建产物，供 DOCX 导出）`);
}
emitMermaidVendor();

/**
 * Copy the bundled PlantUML engine into resources/document-pipeline/vendor/.
 *
 * The same source (`@plantuml/core` in node_modules) feeds both the webview
 * preview and the Word-export renderer; the copied files are build artifacts
 * (gitignored) that ship inside the VSIX so the pipeline works without
 * node_modules.
 */
function emitPlantumlVendor() {
  const pkgDir = path.join('node_modules', '@plantuml', 'core');
  const engine = path.join(pkgDir, 'plantuml.js');
  const themes = path.join(pkgDir, 'themes.js');
  if (!fs.existsSync(engine) || !fs.existsSync(themes)) {
    throw new Error('node_modules/@plantuml/core 缺少 plantuml.js / themes.js');
  }
  const version = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8')).version;
  const vendorDir = path.join('resources', 'document-pipeline', 'vendor');
  fs.mkdirSync(vendorDir, { recursive: true });
  fs.copyFileSync(engine, path.join(vendorDir, 'plantuml.js'));
  fs.copyFileSync(themes, path.join(vendorDir, 'plantuml-themes.js'));
  fs.writeFileSync(path.join(vendorDir, 'PLANTUML_VERSION'), `@plantuml/core ${version}\n`);
  console.log(`plantuml vendor → ${version}（构建产物，供 DOCX 导出）`);
}
emitPlantumlVendor();
emitPdfjsVendor();

const base = {
  bundle: true,
  outdir: 'dist',
  sourcemap: !minify,
  minify,
  logLevel: 'info',
  // 字体只剩 woff2：KaTeX 的 CSS 里每套字体写了 woff2/woff/ttf 三份 src，woff/ttf 是给
  // IE 和老 Safari 的退路；webview 只跑在 Chromium 上，woff2 从 Chrome 36 就支持。
  // 三种都收会让 dist 多出 40 个文件、约 0.87MB（见 katexWoff2Only 插件）。
  loader: { '.woff2': 'file' },
  // 输出清单用来区分「本次构建产物」与旧构建残留；meta.json 只从 webview 那份写。
  metafile: true,
};

/**
 * 裁掉 katex.min.css 里 woff/ttf 的 @font-face src，只留 woff2。
 * 用 onLoad 改 CSS 源文本，esbuild 随后只会看到 woff2 的 url() 并只复制那 20 个文件；
 * 若上游改了 @font-face 写法导致规则没匹配上，直接报错而不是悄悄退回三格式。
 */
const katexWoff2Only = {
  name: 'katex-woff2-only',
  setup(build) {
    build.onLoad({ filter: /[\\/]katex[\\/]dist[\\/]katex\.min\.css$/ }, async (args) => {
      const css = await fs.promises.readFile(args.path, 'utf8');
      const stripped = css.replace(
        /,\s*url\(fonts\/[^)]+\.woff\)\s*format\("woff"\),\s*url\(fonts\/[^)]+\.ttf\)\s*format\("truetype"\)/g,
        '',
      );
      if (/\.(woff|ttf)\)/.test(stripped)) {
        throw new Error('katex.min.css 的 @font-face 结构与预期不符，katexWoff2Only 规则需要更新');
      }
      return { contents: stripped, loader: 'css', resolveDir: path.dirname(args.path) };
    });
  },
};

/** Extension host: Node 20, CommonJS, `vscode` stays external. */
const extensionBuild = {
  ...base,
  entryPoints: ['src/extension/index.ts'],
  entryNames: 'extension',
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: ['vscode'],
};

/**
 * Webview: one self-contained ESM bundle. No CDN anywhere - the CSP only
 * allows cspSource, so a remote script would silently break offline and in
 * Remote-SSH sessions.
 *
 * **代码分割（splitting）是性能要求，不是可选优化。** 首次加载（冷启动）要解析
 * 并执行入口脚本；不拆时它是 9.3MB，实测约 930ms，而正文渲染只要 45–300ms。
 * webview 每次重建都拿新 origin，V8 编译缓存命中不了，这份成本必须省。
 * 四块重依赖改成动态 import，按需加载：
 *   - mermaid（含 elkjs/cytoscape，约 5MB）：文档里出现 mermaid 块才拉；
 *   - 拼写词典（约 3.3MB）：开启拼写检查才拉（默认关）；
 *   - KaTeX（约 485KB）：文档里出现公式才拉；
 *   - lowlight / highlight.js（约 1.4MB）：出现代码块才拉。
 * 入口因此保持在 ~630KB（minify） 。
 *
 * ⚠️ splitting 要求 `format: 'esm'`（已是）且输出必须带 hash 文件名 ——
 * 不加 hash 时两个 chunk 同名会互相覆盖。VS Code 的 webview 按 CSP 加载同源
 * 相对路径的 chunk，实测可用（见 scripts/tmp/perf/probe-csp-dynamic-import.mjs）。
 */
const webviewBuild = {
  ...base,
  entryPoints: ['src/webview/main.ts'],
  entryNames: 'webview',
  chunkNames: 'chunk-[name]-[hash]',
  splitting: true,
  platform: 'browser',
  format: 'esm',
  target: 'chrome132',
  // @plantuml/core 的 TeaVM 输出带标签语句，esbuild 的语法压缩会把它压成非法 JS
  // （动态导入时报 Undefined label）。白空格与标识符压缩保留，只关语法改写。
  minify: false,
  minifySyntax: false,
  minifyWhitespace: minify,
  minifyIdentifiers: minify,
  plugins: [katexWoff2Only],
  // 供 scripts/check-dist.mjs 检查有没有同一依赖的两个版本同时打进包里。
  metafile: true,
};

/** Pure sync layer, also emitted so `node --test` can exercise it directly. */
const syncBuild = {
  ...base,
  entryPoints: ['src/extension/sync/index.ts'],
  entryNames: 'sync',
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: ['vscode'],
};

const builds = [extensionBuild, webviewBuild, syncBuild];

if (watch) {
  const contexts = await Promise.all(builds.map(config => esbuild.context(config)));
  await Promise.all(contexts.map(context => context.watch()));
  console.log('watching…');
} else {
  const results = await Promise.all(builds.map(config => esbuild.build(config)));
  // 只给 webview 写 metafile（重依赖都在它那边）；它不进 vsix，见 .vscodeignore。
  const webviewResult = results[builds.indexOf(webviewBuild)];
  if (webviewResult.metafile) {
    const meta = typeof webviewResult.metafile === 'string'
      ? webviewResult.metafile
      : JSON.stringify(webviewResult.metafile);
    fs.writeFileSync('dist/meta.json', meta);
  }
  const keep = new Set([path.normalize('dist/meta.json')]);
  for (const result of results) {
    for (const output of Object.keys(result.metafile?.outputs ?? {})) {
      keep.add(path.normalize(output));
    }
  }
  pruneStaleDist(keep);
}

/**
 * Build every test-only bundle ONCE, sequentially.
 *
 * Each test file used to run its own esbuild; with four of them doing 13 MB
 * TipTap/Mermaid bundles concurrently the suite stopped finishing. Node's test
 * runner starts files in parallel, so the build has to live outside them.
 */
import * as esbuild from 'esbuild';
import { emitPdfjsVendor } from './vendor-pdfjs.mjs';
import path from 'node:path';

emitPdfjsVendor();

const shared = {
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  logLevel: 'silent',
  external: ['jsdom', 'vscode'],
};

const builds = [
  { ...shared, entryPoints: ['src/extension/sync/index.ts'], outfile: 'dist/test/sync.js' },
  { ...shared, entryPoints: ['src/webview/presentationState.ts'], outfile: 'dist/test/presentationState.js' },
  { ...shared, entryPoints: ['src/webview/slashMenu.ts'], outfile: 'dist/test/slashMenu.js' },
  { ...shared, entryPoints: ['src/webview/frontmatter.ts'], outfile: 'dist/test/frontmatter.js' },
  // 真实编辑器（含 mermaid NodeView），用于诊断渲染问题
  { ...shared, entryPoints: ['src/webview/editor.ts'], outfile: 'dist/test/realEditor.js' },
  { ...shared, entryPoints: ['src/webview/externalContent.ts'], outfile: 'dist/test/externalContent.js' },
  { ...shared, entryPoints: ['src/webview/externalUpdate.ts'], outfile: 'dist/test/externalUpdate.js' },
  { ...shared, entryPoints: ['src/webview/extensions/headingFold.ts'], outfile: 'dist/test/headingFold.js' },
  { ...shared, entryPoints: ['src/webview/tableCsv.ts'], outfile: 'dist/test/tableCsv.js' },
  { ...shared, entryPoints: ['src/webview/lint.ts'], outfile: 'dist/test/lint.js' },
  { ...shared, entryPoints: ['src/webview/frontmatterForm.ts'], outfile: 'dist/test/frontmatterForm.js' },
  { ...shared, entryPoints: ['src/webview/shortcuts.ts'], outfile: 'dist/test/shortcuts.js' },
  { ...shared, entryPoints: ['src/webview/pasteNormalize.ts'], outfile: 'dist/test/pasteNormalize.js' },
  { ...shared, entryPoints: ['src/webview/selection.ts'], outfile: 'dist/test/selection.js' },
  { ...shared, entryPoints: ['src/webview/contextMenu.ts'], outfile: 'dist/test/contextMenu.js' },
  { ...shared, entryPoints: ['src/webview/anchoredPrompt.ts'], outfile: 'dist/test/anchoredPrompt.js' },
  { ...shared, entryPoints: ['src/webview/exportDialog.ts'], outfile: 'dist/test/exportDialog.js' },
  { ...shared, entryPoints: ['src/extension/docxCore.ts'], outfile: 'dist/test/docxCore.js' },
  { ...shared, entryPoints: ['src/extension/pdfCore.ts'], outfile: 'dist/test/pdfCore.js' },
  { ...shared, entryPoints: ['src/extension/webExportCore.ts'], outfile: 'dist/test/webExportCore.js' },
  { ...shared, entryPoints: ['src/extension/templateLocations.ts'], outfile: 'dist/test/templateLocations.js' },
  { ...shared, entryPoints: ['src/extension/openExternal.ts'], outfile: 'dist/test/openExternal.js' },
  { ...shared, entryPoints: ['src/extension/assetIndex.ts'], outfile: 'dist/test/assetIndex.js' },
  { ...shared, entryPoints: ['src/extension/anchors.ts'], outfile: 'dist/test/anchors.js' },
  { ...shared, entryPoints: ['src/extension/reviewStore.ts'], outfile: 'dist/test/reviewStore.js' },
  // outline.ts 依赖 vscode 的 TreeItem/EventEmitter。**不能**标成 external：
  // 那会让 ESM 在运行时去找真实包（测试进程里没有）。alias 到一个桩文件，
  // import 在打包期就被解析掉。
  {
    ...shared,
    external: ['jsdom'],
    alias: { vscode: path.resolve('test/fixtures/vscode-stub.mjs') },
    entryPoints: ['src/extension/outline.ts'],
    outfile: 'dist/test/outline.js',
  },
  { ...shared, entryPoints: ['src/webview/extensions/footnotes.ts'], outfile: 'dist/test/footnotes.js' },
  { ...shared, entryPoints: ['src/extension/numbering.ts'], outfile: 'dist/test/numbering.js' },
  {
    ...shared,
    external: ['jsdom'],
    alias: { vscode: path.resolve('test/fixtures/vscode-stub.mjs') },
    entryPoints: ['src/extension/figures.ts'],
    outfile: 'dist/test/figures.js',
  },
  {
    ...shared,
    external: ['jsdom'],
    alias: { vscode: path.resolve('test/fixtures/vscode-stub.mjs') },
    entryPoints: ['src/extension/assetProvider.ts'],
    outfile: 'dist/test/assetProvider.js',
  },
  { ...shared, entryPoints: ['src/webview/toolbar.ts'], outfile: 'dist/test/toolbar.js' },
  { ...shared, entryPoints: ['src/webview/toolbarWiring.ts'], outfile: 'dist/test/toolbarWiring.js' },
  { ...shared, entryPoints: ['src/webview/messageWiring.ts'], outfile: 'dist/test/messageWiring.js' },
  { ...shared, entryPoints: ['src/webview/zoom.ts'], outfile: 'dist/test/zoom.js' },
  { ...shared, entryPoints: ['src/webview/sourceAnchor.ts'], outfile: 'dist/test/sourceAnchor.js' },
  { ...shared, entryPoints: ['src/webview/extensions/svgSanitize.ts'], outfile: 'dist/test/svgSanitize.js' },
  { ...shared, entryPoints: ['src/extension/imageNames.ts'], outfile: 'dist/test/imageNames.js' },
  { ...shared, entryPoints: ['src/webview/undoAnchor.ts'], outfile: 'dist/test/undoAnchor.js' },
  { ...shared, entryPoints: ['src/webview/undoHighlight.ts'], outfile: 'dist/test/undoHighlight.js' },
  // prosemirror-history 的直出，供测试驱动撤销而不用模拟键盘。
  // 它是 `@tiptap/pm` 内部的依赖，产品代码通过 `@tiptap/pm/history` 引入，
  // 测试里不能 `import '@tiptap/pm/...'`（那是 tiptap 的裸模块名，node 解析不到）。
  { ...shared, entryPoints: ['node_modules/prosemirror-history/dist/index.js'], outfile: 'dist/test/history-shim.js' },
  { ...shared, entryPoints: ['src/webview/extensions/diagramViewer.ts'], outfile: 'dist/test/diagramViewer.js' },
  // 图形查看层的「复制图片」：纯工具函数，可在 jsdom 下注入 env 测状态机。
  { ...shared, entryPoints: ['src/webview/extensions/diagramCopy.ts'], outfile: 'dist/test/diagramCopy.js' },
  { ...shared, entryPoints: ['src/webview/extensions/diagramLanguage.ts'], outfile: 'dist/test/diagramLanguage.js' },
  { ...shared, entryPoints: ['src/webview/extensions/diagramEditor.ts'], outfile: 'dist/test/diagramEditor.js' },
  { ...shared, entryPoints: ['src/webview/extensions/deferredLowlight.ts'], outfile: 'dist/test/deferredLowlight.js' },
  { ...shared, entryPoints: ['src/webview/tableBarPlacement.ts'], outfile: 'dist/test/tableBarPlacement.js' },
  { ...shared, entryPoints: ['src/webview/extensions/tableControls.ts'], outfile: 'dist/test/tableControls.js' },
  { ...shared, entryPoints: ['src/webview/codeBlockToggle.ts'], outfile: 'dist/test/codeBlockToggle.js' },
  { ...shared, entryPoints: ['src/webview/searchQuery.ts'], outfile: 'dist/test/searchQuery.js' },
  { ...shared, entryPoints: ['src/webview/searchIndex.ts'], outfile: 'dist/test/searchIndex.js' },
  { ...shared, entryPoints: ['src/webview/sourceIndent.ts'], outfile: 'dist/test/sourceIndent.js' },
  { ...shared, entryPoints: ['src/webview/searchPanel.ts'], outfile: 'dist/test/searchPanel.js' },
  { ...shared, entryPoints: ['src/webview/syncController.ts'], outfile: 'dist/test/syncController.js' },
  { ...shared, entryPoints: ['src/webview/scrollBlockToCenter.ts'], outfile: 'dist/test/scrollBlockToCenter.js' },
  { ...shared, entryPoints: ['src/webview/revealFeedback.ts'], outfile: 'dist/test/revealFeedback.js' },
  { ...shared, entryPoints: ['src/webview/extensions/sourceEdit.ts'], outfile: 'dist/test/sourceEdit.js' },
  { ...shared, entryPoints: ['src/extension/pandocProbe.ts'], outfile: 'dist/test/pandocProbe.js' },
  { ...shared, entryPoints: ['src/extension/fileAssociation.ts'], outfile: 'dist/test/fileAssociation.js' },
  { ...shared, entryPoints: ['src/shared/textStats.ts'], outfile: 'dist/test/textStats.js' },
  { ...shared, entryPoints: ['src/webview/wordCount.ts'], outfile: 'dist/test/wordCount.js' },
  { ...shared, entryPoints: ['src/webview/plainPaste.ts'], outfile: 'dist/test/plainPaste.js' },
  { ...shared, entryPoints: ['src/webview/columnEdit.ts'], outfile: 'dist/test/columnEdit.js' },
  { ...shared, entryPoints: ['src/webview/shortcutDialog.ts'], outfile: 'dist/test/shortcutDialog.js' },
  // 平铺显示：开关状态读取 + 宿主类切换（CSS 规则体由 fillWidth.test 按 theme.css 断言）。
  { ...shared, entryPoints: ['src/webview/fillWidth.ts'], outfile: 'dist/test/fillWidth.js' },
];

for (const build of builds) {
  await esbuild.build(build);
  console.log('built', build.outfile);
}

/**
 * `spellcheck.js` 与 `roundtripHarness.js` 必须**共享同一份** spellcheck 模块实例。
 *
 * 2026-11-29 拆 chunk 后出现的坑：`installDictionary()` 改的是「模块里的一个变量」，
 * 而两个产物各自内联了一份 spellcheck.ts —— 测试调的是 A 那份，编辑器插件用的是 B
 * 那份，于是「注入了词典却查不到任何词」。生产里不存在这个问题（webview 只有一个
 * 入口），只有测试产物会把同一模块打两遍。
 *
 * 解法：这两个产物改成 splitting，共享 dist/test/shared/*.js 里的同一份模块。
 * 其他产物之间没有这种「跨 bundle 共享可变状态」的关系，各自独立打包更快。
 */
await esbuild.build({
  ...shared,
  splitting: true,
  outbase: 'src/webview',
  entryNames: '[name]',
  chunkNames: 'chunk-[hash]',
  outdir: 'dist/test',
  entryPoints: ['src/webview/extensions/spellcheck.ts', 'src/webview/roundtripHarness.ts'],
});
console.log('built dist/test/(spellcheck|roundtripHarness).js（共享 chunk）');

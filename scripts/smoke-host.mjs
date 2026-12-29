/**
 * Host-side smoke test: load the built extension bundle with a stubbed `vscode`
 * module and assert that activation registers the custom editor. Catches the
 * class of failure that only shows up as "extension failed to activate".
 *
 *   node scripts/smoke-host.mjs
 */
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import Module from 'node:module';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const entry = path.join(here, '..', 'dist', 'extension.js');

const registered = [];
const commands = [];
const output = [];
const trees = [];
const statusItems = [];
const handlers = new Map();
const executed = [];
/** Every `viewport.watch` the host posted, collected across `posted` resets. */
const watchPosts = [];
/** 直接可写的 globalState，用来模拟“上次导出用过哪个模板”。 */
const globalStore = new Map();

/**
 * Hermetic template library.
 *
 * `getWorkspaceFolder` is stubbed to undefined, so the default project
 * templateFolder would resolve to nowhere - and it used to land in
 * `os.tmpdir()/.mdman/templates`, which real end-to-end runs leave files in.
 * That made this smoke depend on whatever a previous session happened to
 * create. Pin the GLOBAL library (where new templates go by default) to a
 * directory this file owns.
 */
const SMOKE_TEMPLATES = path.join(os.tmpdir(), 'mdman-smoke-templates');

const Uri = {
  joinPath: (base, ...parts) => ({ ...base, path: `${base.path}/${parts.join('/')}`, toString: () => `file://${base.path}` }),
  file: p => ({ path: p, fsPath: p, scheme: 'file', toString: () => `file://${p}` }),
  parse: s => ({ toString: () => s }),
};

const revealedItems = [];
const vscodeStub = {
  Uri,
  window: {
    registerCustomEditorProvider: (viewType, provider, options) => {
      registered.push({ viewType, provider, options });
      return { dispose() {} };
    },
    createTreeView: (id, options) => {
      const tree = {
        id,
        options,
        // The outline is one of the three panes the viewport reporting serves,
        // so activation reads `visible` and subscribes to its changes. A stub
        // missing either would fail as a TypeError rather than a test result.
        visible: true,
        reveal: (element, opts) => {
          revealedItems.push({ element, opts });
          return Promise.resolve();
        },
        onDidChangeVisibility: () => ({ dispose() {} }),
      };
      trees.push(tree);
      return tree;
    },
    tabGroups: {
      all: [],
      onDidChangeTabs: listener => {
        (vscodeStub.window.__tabsListeners ??= []).push(listener);
        return { dispose() {} };
      },
      onDidChangeTabGroups: () => ({ dispose() {} }),
    },
    onDidChangeActiveTextEditor: () => ({ dispose() {} }),
    createStatusBarItem: (alignment, priority) => {
      const item = {
        alignment,
        priority,
        text: '',
        tooltip: '',
        command: '',
        name: '',
        visible: false,
        show() { this.visible = true; },
        hide() { this.visible = false; },
        dispose() { this.disposed = true; },
      };
      statusItems.push(item);
      return item;
    },
    showWarningMessage: (message, ...items) => {
      output.push(['warning', message]);
      // 真实 API 返回 Thenable；桩件必须同形，否则 `.then()` 会假崩。
      return Promise.resolve(items[0]);
    },
    showErrorMessage: (message, ...items) => {
      output.push(['error', message]);
      return Promise.resolve(items[0]);
    },
    showInformationMessage: (message, ...items) => {
      output.push(['info', message]);
      return Promise.resolve(items[0]);
    },
    activeTextEditor: undefined,
    // 导出/建模板流程会弹原生对话框与进度条。桩件缺任何一个都会
    // TypeError，而不是“测试通过”，但缺字段本身就是跟真机不同形。
    showOpenDialog: async () => undefined,
    showSaveDialog: async () => undefined,
    showInputBox: async () => undefined,
    // Source mode opens the raw pane beside the rich view and follows it. Both
    // APIs exist in every real VS Code; the stub needs them or source.open dies
    // on a TypeError instead of exercising the aligned-open path.
    showTextDocument: async (doc, options) => ({
      document: doc,
      viewColumn: options?.viewColumn ?? 1,
      revealRange() {},
    }),
    get visibleTextEditors() { return vscodeStub.window.__visible ?? []; },
    set visibleTextEditors(value) { vscodeStub.window.__visible = value; },
    onDidChangeVisibleTextEditors: () => ({ dispose() {} }),
    // The OTHER direction of the pane sync: the raw pane's own scrolling moves
    // the rich view. `__emitVisibleRanges` lets a test fire it, so the two-way
    // path is exercised instead of merely existing.
    onDidChangeTextEditorVisibleRanges: listener => {
      vscodeStub.window.__emitVisibleRanges = event => listener(event);
      return { dispose() {} };
    },
    withProgress: async (_options, task) => task({ report() {} }),
    createOutputChannel: () => ({ appendLine() {}, append() {}, show() {}, dispose() {} }),
  },
  workspace: {
    getConfiguration: () => ({
      get: (key, fallback) =>
        key === 'globalTemplateFolder' ? SMOKE_TEMPLATES : key === 'templateFolder' ? '.mdman/templates' : fallback,
    }),
    onDidChangeTextDocument: listener => {
      (vscodeStub.workspace.__docChangeListeners ??= []).push(listener);
      return { dispose() {} };
    },
    // 文档关闭时清空大纲（2026-12-16）。缺这个桩，activate() 会抛 TypeError。
    onDidCloseTextDocument: listener => {
      (vscodeStub.workspace.__docCloseListeners ??= []).push(listener);
      return { dispose() {} };
    },
    onDidSaveTextDocument: () => ({ dispose() {} }),
    createFileSystemWatcher: () => ({ onDidChange: () => ({ dispose() {} }), onDidCreate: () => ({ dispose() {} }), onDidDelete: () => ({ dispose() {} }), dispose() {} }),
    onDidChangeConfiguration: () => ({ dispose() {} }),
    workspaceFolders: [],
    textDocuments: [],
    fs: { stat: async () => { throw new Error('ENOENT'); }, writeFile: async () => {}, createDirectory: async () => {} },
    applyEdit: async () => true,
    getWorkspaceFolder: () => undefined,
  },
  commands: {
    registerCommand: (id, handler) => {
      commands.push(id);
      handlers.set(id, handler);
      return { dispose() {} };
    },
    /**
     * 真实 `executeCommand` 会跑已注册的命令。之前桩件只记录不执行，
     * 于是“host.request -> 执行导出命令 -> 推对话框”这条链在测试里
     * 永远是断的，而且断得很安静。
     */
    executeCommand: async (id, ...args) => {
      executed.push([id, args]);
      const handler = handlers.get(id);
      return handler ? handler(...args) : undefined;
    },
    __run: (id, ...args) => handlers.get(id)?.(...args),
  },
  env: { openExternal: async () => true, clipboard: { writeText: async () => {} } },
  ProgressLocation: { SourceControl: 1, Window: 10, Notification: 15 },
  Disposable: { from: (...items) => ({ dispose: () => items.forEach(i => i.dispose?.()) }) },
  ViewColumn: { Active: -1, Beside: -2, One: 1, Two: 2, Three: 3, Four: 4, Five: 5, Six: 6, Seven: 7, Eight: 8, Nine: 9 },
  // 模板库命令会构造 Separator 项；桩件缺这个字段就会在模板库非空时直接抛
  // TypeError，而真实 VS Code 一直有。又一个“桩件与真机不同形”。
  QuickPickItemKind: { Separator: -1, Default: 0 },
  StatusBarAlignment: { Right: 2 },
  FileType: { Directory: 2, File: 1 },
  Range: class { constructor(a, b) { this.a = a; this.b = b; } },
  TextEditorRevealType: { Default: 0, InCenter: 1, InCenterIfOutsideViewport: 2, AtTop: 3 },
  Selection: class { constructor(anchor, active) { this.anchor = anchor; this.active = active; } },
  Position: class { constructor(line, character) { this.line = line; this.character = character; } },
  WorkspaceEdit: class {
    constructor() { this.edits = []; }
    replace(uri, range, text) { this.edits.push({ uri, range, text }); }
    get size() { return this.edits.length; }
  },
  l10n: { t: value => value },
  // The outline tree view is loaded at module scope, so these must exist even
  // in a stub host - otherwise `class HeadingItem extends vscode.TreeItem`
  // throws before activate() is ever reached.
  TreeItem: class {
    constructor(label, state) {
      this.label = label;
      this.collapsibleState = state;
    }
  },
  TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
  ThemeIcon: class {
    constructor(id) {
      this.id = id;
    }
  },
  EventEmitter: class {
    constructor() {
      this.listeners = [];
      this.event = listener => {
        this.listeners.push(listener);
        return { dispose: () => {} };
      };
    }
    fire(value) {
      for (const listener of this.listeners) listener(value);
    }
    dispose() {}
  },
};

// Intercept `require('vscode')` before the bundle loads it.
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') return vscodeStub;
  return originalLoad.call(this, request, parent, isMain);
};

const extension = require(entry);
const subscriptions = [];
const api = extension.activate({
  // 指向项目根：resources/docx-pipeline 就放在这里，smoke 才能验证"独立安装"
  // 的默认路径（无外部 skill 也工作）。旧值是 /tmp/fake-extension，找不到
  // 包内管线会静默回退 .pi/agent，等于没测到独立安装这条关键路径。
  extensionUri: Uri.file(path.join(here, '..')),
  // 真实 ExtensionContext 一直有 globalState；桩件缺字段会让“只有真机才能
  // 暴露”的错在测试里规避开。同 showWarningMessage 必须返回 Thenable 一个道理。
  globalState: {
    store: globalStore,
    get(key, fallback) {
      return this.store.has(key) ? this.store.get(key) : fallback;
    },
    async update(key, value) {
      if (value === undefined) this.store.delete(key);
      else this.store.set(key, value);
    },
    keys: () => [],
    setKeysForSync() {},
  },
  workspaceState: { get: () => undefined, update: async () => {}, keys: () => [] },
  subscriptions: { push: (...items) => { for (const item of items) subscriptions.push(item); } },
});

assert.equal(registered.length, 1, 'exactly one custom editor must be registered');
assert.equal(registered[0].viewType, 'mdman.editor');
assert.equal(typeof registered[0].provider.resolveCustomTextEditor, 'function');
assert.deepEqual(commands.sort(), [
  'mdman.asset.deleteUnused',
  'mdman.asset.localizeRemote',
  'mdman.asset.open',
  'mdman.asset.relink',
  'mdman.asset.removeRef',
  'mdman.asset.rename',
  'mdman.diagnostics',
  'mdman.docx.createTemplate',
  'mdman.docx.export',
  'mdman.docx.exportAgain',
  'mdman.docx.importFolder',
  'mdman.docx.importMarkdown',
  'mdman.docx.manageTemplates',
  'mdman.export.epub',
  'mdman.export.html',
  'mdman.export.pdf',
  'mdman.history.blocks',
  'mdman.history.diff',
  'mdman.history.list',
  'mdman.history.restore',
  'mdman.lint',
  'mdman.openSource',
  'mdman.openWith',
  'mdman.quickFixSpelling',
  'mdman.revealFigure',
  'mdman.revealHeading',
  'mdman.review.delete',
  'mdman.review.exportReport',
  'mdman.review.open',
  'mdman.review.reply',
  'mdman.review.resolve',
  'mdman.wordCountDetails',
]);
// DOCX 导出依赖技能脚本，四个命令必须注册，否则用户根本找不到入口。
for (const need of ['mdman.docx.export', 'mdman.docx.exportAgain', 'mdman.docx.createTemplate', 'mdman.docx.manageTemplates', 'mdman.docx.importMarkdown', 'mdman.docx.importFolder']) {
  assert.ok(commands.includes(need), `缺命令 ${need}`);
}
assert.equal(trees.length, 3, 'outline, figure and asset tree views must be registered');
assert.ok(trees.some(tree => tree.id === 'mdman.outline'), '缺少大纲视图');
assert.ok(trees.some(tree => tree.id === 'mdman.figures'), '缺少图表索引视图');
for (const tree of trees) {
  assert.equal(typeof tree.options.treeDataProvider.getTreeItem, 'function');
}
// `reveal` needs `getParent` to walk up to the root; without it VS Code shows
// the element without a path and the highlight silently does nothing.
assert.equal(
  typeof trees[0].options.treeDataProvider.getParent,
  'function',
  'the outline must implement getParent or TreeView.reveal cannot work'
);
assert.equal(typeof api.diagnosticsFor, 'function', 'activate must return the public API');
console.log('subscriptions:', subscriptions.length);
assert.ok(subscriptions.length >= 4, 'listeners and commands must be owned by the context');

// The provider must survive a resolve() with a minimal fake panel/document.
const text = '# 标题\n\n正文\n';
const document = {
  uri: Uri.file('/tmp/doc.md'),
  fileName: '/tmp/doc.md',
  languageId: 'markdown',
  version: 1,
  isDirty: false,
  getText: () => text,
  lineCount: 42,
  positionAt: offset => ({ line: 0, character: offset }),
};
let posted = [];
const panel = {
  webview: {
    options: {},
    html: '',
    cspSource: 'vscode-webview:',
    asWebviewUri: uri => ({ toString: () => `https://vscode-webview/${uri.path}` }),
    postMessage: message => {
      posted.push(message);
      if (message?.type === 'viewport.watch') watchPosts.push(message);
      return Promise.resolve(true);
    },
    onDidReceiveMessage: handler => { panel._handler = handler; return { dispose() {} }; },
  },
  onDidDispose: () => ({ dispose() {} }),
  // Retained webviews re-sync content when the panel becomes visible again;
  // every real WebviewPanel has this event, the stub must too or resolve() dies
  // before any of the interesting paths run.
  onDidChangeViewState: () => ({ dispose() {} }),
  visible: true,
};
posted = [];
registered[0].provider.resolveCustomTextEditor(document, panel, { isCancellationRequested: false });
assert.ok(panel.webview.html.includes('nonce-'), 'CSP nonce must be present');
assert.ok(panel.webview.html.includes('dist/webview.js'), 'webview bundle must be referenced');
// 代码分割的两个前提（2026-11-29 性能改造）。丢了任何一条，webview 会**完全
// 不启动**或**静默加载不到 chunk**——两者都不是会自己报错的失败。
assert.ok(
  panel.webview.html.includes('type="module"'),
  'webview 入口必须是 type="module"：拆分后的 bundle 带顶层 import，普通 script 会 SyntaxError'
);
assert.ok(
  /script-src 'nonce-[^']+' \S+/.test(panel.webview.html),
  'CSP 的 script-src 必须额外放行 cspSource，否则动态 import 的 chunk（mermaid / 词典）被拦'
);
assert.ok(/default-src 'none'/.test(panel.webview.html), 'CSP 必须保持 default-src none');
assert.ok(/object-src 'none'/.test(panel.webview.html), 'CSP 必须禁止插件/对象嵌入');
assert.ok(/frame-src 'none'/.test(panel.webview.html), 'CSP 必须禁止 iframe');
assert.ok(/base-uri 'none'/.test(panel.webview.html), 'CSP 必须锁定 base-uri');
assert.ok(/form-action 'none'/.test(panel.webview.html), 'CSP 必须禁止表单提交');

await panel._handler({ type: 'ready', protocolVersion: 1, viewGeneration: 'gen-1' });
assert.equal(posted[0]?.type, 'init');
assert.equal(posted[0].content, text);

/**
 * 渲染层开始上报**之前**，必须已经拿到「文件自己的字节」当锚点底本。
 *
 * 这条链的背景：渲染层的「块 → 源码行」映射以前拿 `editor.getMarkdown()` 当搜索
 * 底本，而那个文本不是源码区显示的东西（序列化器每张表格前后各多插一个空行）。
 * 后果是源码区被停到离读者很远的地方 —— 实测 README 平均偏 13 行，一个 99 张表的
 * 规范偏 109 行（`npm run probe:precision`）。
 *
 * 底本可以由 `init` 顺带送达（它的 `content` 就是文件字节），也可以由 `anchor.basis`
 * 单独送 —— 两者送到的是同一份文本，断言的是**顺序**：打开 watch 会让渲染层立刻
 * 上报一次行号，那一刻底本若还没到，报出来的就是旧底本算出来的错行。
 */
{
  const init = posted.find(message => message.type === 'init');
  const basis = posted.find(message => message.type === 'anchor.basis');
  assert.ok(init, 'ready 必须先发 init');
  assert.equal(init.content, text, 'init 的 content 必须是文件字节本身');
  if (basis) assert.equal(basis.content, text, 'anchor.basis 送的也必须是文件字节本身');
  const watchAt = posted.findIndex(message => message.type === 'viewport.watch');
  const basisAt = basis
    ? posted.findIndex(message => message.type === 'anchor.basis')
    : posted.findIndex(message => message.type === 'init');
  assert.ok(watchAt < 0 || basisAt < watchAt, '底本必须先于 viewport.watch：否则首次上报用的是旧底本');
}

// A cosmetic re-serialization must NOT touch the file.
posted = [];
let applied = 0;
let lastEdit = null;
vscodeStub.workspace.applyEdit = async edit => {
  applied += edit.size;
  lastEdit = edit;
  return true;
};
await panel._handler({
  type: 'edit',
  protocolVersion: 1,
  editId: 'e1',
  viewGeneration: 'gen-1',
  localRevision: 1,
  baseDocumentVersion: 1,
  content: '# 标题\n\n正文\n',
  editReason: 'typing',
});
assert.equal(applied, 0, 'an identical serialization must not create a WorkspaceEdit');

// Block stitching must absorb a bullet-marker swap plus blank-line churn.
await panel._handler({
  type: 'edit',
  protocolVersion: 1,
  editId: 'e2',
  viewGeneration: 'gen-1',
  localRevision: 2,
  baseDocumentVersion: 1,
  content: '# 标题\n\n\n正文\n\n\n',
  editReason: 'typing',
});
assert.equal(applied, 0, 'blank-line-only churn must be stitched away, not written');

// A real edit must produce exactly one small range, not a whole-document replace.
const longText = `# 标题\n\n${'正文段落。\n\n'.repeat(40)}\n| a | b |\n|---|---|\n| 1 | 2 |\n`;
document.getText = () => longText;
document.positionAt = offset => {
  const before = longText.slice(0, offset).split('\n');
  return { line: before.length - 1, character: before[before.length - 1].length };
};
const edited = longText.replace('| 1 | 2 |', '| 1 | 3 |');
applied = 0;
await panel._handler({
  type: 'edit',
  protocolVersion: 1,
  editId: 'e3',
  viewGeneration: 'gen-1',
  localRevision: 3,
  baseDocumentVersion: 1,
  content: edited,
  editReason: 'typing',
});
assert.equal(applied, 1, 'a real edit must create exactly one replacement');
assert.ok(lastEdit, 'an edit must have been recorded');
const [record] = lastEdit.edits ?? [];
assert.ok(record, 'the WorkspaceEdit must carry a replacement');
const replacedLength = record.range.a.line === record.range.b.line ? record.range.b.character - record.range.a.character : 999;
assert.ok(
  record.range.a.line !== record.range.b.line || replacedLength < 40,
  `replacement should be local, was ${replacedLength} chars on one line`
);

// 写完盘之后，渲染层必须拿到**文件的新字节**当锚点底本 —— 它是唯一知道文件真
// 内容的一方，而渲染层这一刻手里的还是写盘前的文本。这条消息不能走 `sync`：
// `sync` 会重建文档、销毁所有 NodeView，正好是打字路径上最不能做的事。
{
  const basis = posted.filter(message => message.type === 'anchor.basis').at(-1);
  assert.ok(basis, `写盘后必须刷新锚点底本，实际推送：${JSON.stringify(posted.map(m => m.type))}`);
  assert.equal(basis.content, longText, '底本必须是写盘后的文件字节');
}
// 宿主替渲染器保存之前，必须先把它防抖里还没发出的字节要出来。
// 这条链是新加的 `save.flush` / `save.flushed`：不发就等 = 存的是 400 ms 前的字节；
// 发了不等 = 存的是还没落进 TextDocument 的旧内容。两种都是「看起来保存成功」。
{
  posted = [];
  const flushed = registered[0].provider.flush(document.uri);
  const ask = posted.find(message => message.type === 'save.flush');
  assert.ok(ask, `宿主 flush 必须先向渲染层要字节：${JSON.stringify(posted.map(m => m.type))}`);
  assert.equal(typeof ask.requestId, 'string', 'flush 必须带 requestId 才能对上 ack');
  // 没收到 ack 之前不能当作已排空 —— 用一个永远不会 resolve 的 ack 试探：
  // `flushed` 此刻不该已经完成。
  let settled = false;
  void flushed.then(() => { settled = true; });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(settled, false, '没等到 save.flushed 就放行了，等于保存旧字节');
  // 迟到的、requestId 对不上的 ack 不能顶替这一条。
  await panel._handler({ type: 'save.flushed', requestId: 'flush-stale' });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(settled, false, 'requestId 对不上的 ack 被当成答案了');
  await panel._handler({ type: 'save.flushed', requestId: ask.requestId });
  await flushed;
  assert.equal(settled, true, 'ack 到达后 flush 必须结束');

  // 隐藏的 webview 收不到消息：等它只会烧掉超时，而它本来就什么都没攒着。
  posted = [];
  panel.visible = false;
  await registered[0].provider.flush(document.uri);
  panel.visible = true;
  assert.equal(
    posted.filter(message => message.type === 'save.flush').length,
    0,
    '对隐藏的 webview 不该发 save.flush'
  );
}

// 没人在跟随视口时一个字节都不推；即使有人在跟，**同一份字节也不重复推**。
// 后者是常态：打字的突发常常收敛到已经推过的内容上，整篇文档白推一遍正是
// `viewport.watch` 这个开关要避免的代价。
{
  posted = [];
  await panel._handler({
    type: 'edit',
    protocolVersion: 1,
    editId: 'e4',
    viewGeneration: 'gen-1',
    localRevision: 4,
    baseDocumentVersion: 2,
    content: longText, // 与当前文件字节相同 → 被判定为外观往返、不写盘
    editReason: 'typing',
  });
  assert.equal(
    posted.filter(message => message.type === 'anchor.basis').length,
    0,
    `字节没变就不该重推底本（空转，实际推送：${JSON.stringify(posted.map(m => m.type))}）`
  );
}

// The loss report must reach the renderer.
posted = [];
await panel._handler({ type: 'ready', protocolVersion: 1, viewGeneration: 'gen-2' });
document.getText = () => '文字 <mark>高亮</mark> 与 <u>下划线</u>\n';
posted = [];
await panel._handler({ type: 'ready', protocolVersion: 1, viewGeneration: 'gen-3' });
const init = posted.find(message => message.type === 'init');
assert.ok(init, 'init must be posted on ready');
assert.equal(init.loss.total, 2, JSON.stringify(init.loss));
assert.equal(init.loss.semantic, false);
assert.ok(init.loss.summary.includes('<mark>'));

// source.open must ask for a beside column instead of rewriting the file.
let opened = [];
const revealed = [];
const paneFor = doc => ({
  document: doc,
  viewColumn: 2,
  revealRange: range => revealed.push(range),
});
const pane = paneFor(document);
vscodeStub.window.showTextDocument = async (doc, options) => {
  opened.push(options?.viewColumn);
  return pane;
};
await panel._handler({ type: 'source.open', line: 1 });
// Not `Beside`: a symbolic column re-creates a group on every call, so the
// pane would walk right on each Ctrl+/. The first free column (Two, since the
// rich view occupies One) is the stable choice.
assert.equal(opened[0], 2, 'source.open must open a NEW column beside the rich view');

// The line the renderer computed is what the pane is opened at: if it were
// dropped, the user would land at the top of the file - the bug this fixes.
// The host does not push a line at the renderer; it asks it to start REPORTING
// its viewport, because the same report also drives the outline. Reporting may
// already be on (the stub's outline is visible), and the guard that suppresses
// the duplicate is exactly what keeps this from costing a message per frame -
// so what must be asserted is that it was turned on at all, not re-sent here.
assert.ok(
  watchPosts.some(message => message.watch === true),
  `something following the viewport must switch reporting on, got ${JSON.stringify(watchPosts)}`
);
// The pane already existed, so showTextDocument did not move it: the renderer's
// line is applied by a reveal instead. That is exactly the aligned-open path.
vscodeStub.window.visibleTextEditors = [pane];
await panel._handler({ type: 'viewport.line', line: 42 });
assert.equal(revealed.at(-1)?.a, 41, 'source line 42 (1-based) is index 41');

/**
 * 回归：两个面板互相同步时必须收敛。
 *
 * 这条链踩过三个坑，每一个在真机上的表现都是「源码区卡顿/闪烁」：
 *   1. 回声按**最新一次请求的行号**判定 —— 滚动时每帧一次 reveal，某一帧的回声
 *      对上的却是上一帧的行号，被判成「用户在滚源码区」，宿主反推编辑区，两边互推；
 *   2. 宿主自己移动面板时会触发一连串可见范围事件（平滑滚动、文末夹取），
 *      按行号匹配**天生漏掉**这些；
 *   3. 每帧一次 `revealRange`，面板被重画 60 次/秒。
 *
 * 现在的口径：**我们自己在驱动面板时，对它的滚动事件一律不闻**（时间窗，
 * 每次 reveal 都刷新），间隔小于 `PANE_REVEAL_MIN_INTERVAL_MS` 的请求合并成一次。
 */
revealed.length = 0;
await panel._handler({ type: 'viewport.line', line: 42 });
assert.equal(revealed.length, 0, '同一个行号不该反复 reveal：没移动就没有重画的理由');

// 节流：紧接着的几帧合并成一次，而且落到**最新**的那一行，不是第一帧。
// 行号必须留在桩文档的 lineCount（42）以内——越界会被夹到末行，测的就不是节流了。
revealed.length = 0;
await panel._handler({ type: 'viewport.line', line: 10 });
await panel._handler({ type: 'viewport.line', line: 11 });
await panel._handler({ type: 'viewport.line', line: 12 });
await new Promise(resolve => setTimeout(resolve, 150));
assert.equal(revealed.length, 1, `连着的几帧应合并成一次 reveal，实际 ${revealed.length} 次`);
assert.equal(revealed.at(-1)?.a, 11, '合并后的那一次必须落在最新一行（第 12 行 → 索引 11）');

// 我们自己驱动面板时，它报回来的滚动事件一律不算用户操作。
posted = [];
const driving = posted.length;
await panel._handler({ type: 'viewport.line', line: 20 });
vscodeStub.window.__emitVisibleRanges({ textEditor: pane, visibleRanges: [{ start: { line: 7 } }] });
assert.equal(
  posted.filter(message => message.type === 'reveal.line').length,
  driving,
  '我们正在驱动面板，它这一串可见范围事件不能反推编辑区'
);
// 时间窗过去后，用户在源码区里滚动必须照常传给渲染层。
await new Promise(resolve => setTimeout(resolve, 350));
vscodeStub.window.__emitVisibleRanges({ textEditor: pane, visibleRanges: [{ start: { line: 99 } }] });
assert.equal(
  posted.filter(message => message.type === 'reveal.line').at(-1)?.line,
  100,
  `scrolling the raw pane must move the rich view, got ${JSON.stringify(posted.map(m => m.type))}`
);

// 不支持的 scheme 必须拒绝，而不是半工作。
{
  const remoteUri = { ...Uri.file('/remote/x.md'), scheme: 'vscode-vfs', toString: () => 'vscode-vfs://x/y.md' };
  const remoteDoc = {
    uri: remoteUri,
    fileName: '/remote/x.md',
    languageId: 'markdown',
    version: 1,
    getText: () => '# 远程',
    positionAt: () => ({ line: 0, character: 0 }),
  };
  const remotePanel = {
    webview: {
      options: {},
      html: '',
      cspSource: 'vscode-webview:',
      asWebviewUri: u => ({ toString: () => String(u) }),
      postMessage: () => Promise.resolve(true),
      onDidReceiveMessage: () => ({ dispose() {} }),
    },
    onDidDispose: () => ({ dispose() {} }),
  };
  registered[0].provider.resolveCustomTextEditor(remoteDoc, remotePanel, { isCancellationRequested: false });
  assert.ok(
    !remotePanel.webview.html.includes('dist/webview.js'),
    '不支持的 scheme 绝不能加载渲染层 bundle'
  );
  assert.match(remotePanel.webview.html, /不支持 vscode-vfs/, '必须给出明确拒绝理由');
  assert.ok(
    output.some(([level, text]) => level === 'warning' && String(text).includes('vscode-vfs')),
    `必须弹警告，实际输出：${JSON.stringify(output)}`
  );
}

// 模板库非空时才会走到 Separator / 家具标签分支，所以这里真造一个。
// 上一轮端到端测试把模板留在 %TEMP%，反而暴露了桩件缺 QuickPickItemKind。
fs.rmSync(SMOKE_TEMPLATES, { recursive: true, force: true });
fs.mkdirSync(path.join(SMOKE_TEMPLATES, '样板', 'page'), { recursive: true });
fs.writeFileSync(path.join(SMOKE_TEMPLATES, '样板', 'style.json'), '{"docx":{}}', 'utf8');
fs.writeFileSync(path.join(SMOKE_TEMPLATES, '样板', 'page', 'header1.xml'), '<w:hdr/>', 'utf8');

/**
 * 回归：自定义编辑器打开时 window.activeTextEditor 是 undefined，导出命令必须
 * 从活动标签拿到文档；并且「资源管理器右键一个还没打开的文件」也要能导出——
 * 现在它先把文件开进富文本编辑器，再弹同一个对话框。导出只有一套 UI，
 * 旧的三连问向导已整段删除。
 */
{
  const mdUri = { ...Uri.file('/ws/规范.md'), scheme: 'file', toString: () => 'file:///ws/规范.md' };
  const mdDoc = {
    uri: mdUri,
    fileName: '/ws/规范.md',
    languageId: 'markdown',
    version: 3,
    isDirty: false,
    getText: () => '# 规范\n\n正文。\n',
    positionAt: () => ({ line: 0, character: 0 }),
    save: async () => true,
  };
  const mdPosted = [];
  const mdPanel = {
    webview: {
      options: {},
      html: '',
      cspSource: 'vscode-webview:',
      asWebviewUri: u => ({ toString: () => `https://v/${u.path}` }),
      postMessage: message => { mdPosted.push(message); return Promise.resolve(true); },
      onDidReceiveMessage: handler => { mdPanel._handler = handler; return { dispose() {} }; },
    },
    onDidDispose: () => ({ dispose() {} }),
    onDidChangeViewState: () => ({ dispose() {} }),
    visible: true,
  };
  // 真实 VS Code 里这一步会 resolve 自定义编辑器；桩件必须同形，否则
  // ensureLiveView 只能等超时。
  handlers.set('vscode.openWith', async (uri, viewType) => {
    if (viewType !== 'mdman.editor') return;
    registered[0].provider.resolveCustomTextEditor(mdDoc, mdPanel, { isCancellationRequested: false });
    await mdPanel._handler({ type: 'ready', protocolVersion: 1, viewGeneration: 'gen-md' });
  });

  const warnings = [];
  const quickPicks = [];
  vscodeStub.window.tabGroups = {
    all: [{ tabs: [{ isActive: true, input: { uri: mdUri, viewType: 'mdman.editor' } }], viewColumn: 1 }],
    onDidChangeTabs: () => ({ dispose() {} }),
  };
  vscodeStub.window.activeTextEditor = undefined;
  vscodeStub.workspace.textDocuments = [mdDoc];
  vscodeStub.window.showQuickPick = async items => { quickPicks.push(items.map(i => i.label)); return undefined; };
  vscodeStub.window.showWarningMessage = message => {
    warnings.push(String(message));
    return Promise.resolve(undefined);
  };

  assert.ok(commands.includes('mdman.docx.export'), '导出命令必须已注册');
  await vscodeStub.commands.__run('mdman.docx.export');

  assert.equal(
    warnings.filter(text => text.includes('不是一个已打开的文档')).length,
    0,
    `没有从活动标签解析出文档：${JSON.stringify(warnings)}`
  );
  const open = mdPosted.find(message => message.type === 'export.dialog.open');
  assert.ok(
    open,
    `无就绪视图时必须先打开富文本编辑器再弹对话框，实际推送：${JSON.stringify(mdPosted.map(m => m.type))}`
  );
  assert.equal(open.state.fileName, '规范.md');
  assert.ok(
    open.state.templates.some(t => t.name === '样板'),
    `对话框必须列出模板库：${JSON.stringify(open.state.templates)}`
  );
  assert.equal(quickPicks.length, 0, '三连问向导已删，不该再弹 QuickPick');
}

/**
 * 回归：历史上 `host.request` 没有分发分支 —— provider 定义了
 * handleHostRequest 却没有任何调用点，所以 webview 发的切换源码、插链接、
 * 右键导出全部静默失效。这正是“桩件与真机不同形”掩盖的那类 bug：只有真发
 * 消息才能发现。这条测试钉住这条链不再断。
 */
{
  // 上一个块把 tabGroups/textDocuments 改成了另一个文档；这里要回到 panel 的文档。
  vscodeStub.workspace.textDocuments = [document];
  vscodeStub.window.tabGroups = {
    all: [{ tabs: [{ isActive: true, input: { uri: document.uri, viewType: 'mdman.editor' } }], viewColumn: 1 }],
    onDidChangeTabs: () => ({ dispose() {} }),
  };
  vscodeStub.window.activeTextEditor = undefined;
  // The aligned-open block above leaves a pane in the visible list; a fresh
  // "no source pane yet" state is what this block is about.
  vscodeStub.window.visibleTextEditors = [];
  opened = [];
  executed.length = 0;
  await panel._handler({ type: 'host.request', request: 'docx.exportDialog' });
  await panel._handler({ type: 'host.request', request: 'docx.exportAgain' });
  await panel._handler({ type: 'host.request', request: 'diagnostics' });
  await panel._handler({ type: 'host.request', request: 'toggleSourceMode' });
  const names = executed.map(([id]) => id);
  for (const need of ['mdman.docx.export', 'mdman.docx.exportAgain', 'mdman.diagnostics']) {
    assert.ok(names.includes(need), `host.request ${need} 没被分发：${JSON.stringify(names)}`);
  }
  assert.ok(opened.length > 0, 'toggleSourceMode 必须并排打开源码');

  /**
   * Ctrl+. 的命脉：VS Code 把 Ctrl+. 在编辑器焦点下留给 editor.action.quickFix，
   * 键盘事件根本到不了 webview，所以真正的入口是 keybinding -> 命令 -> 广播。
   * 这条链里任何一环断掉，用户按 Ctrl+. 就只是「什么都没发生」，所以这里
   * 必须真执行命令，确认消息落到了活动视图。
   */
  posted = [];
  await vscodeStub.commands.__run('mdman.quickFixSpelling');
  assert.ok(
    posted.some(message => message.type === 'quickFixSpelling'),
    `Ctrl+. 命令必须广播给活动视图，实际推送：${JSON.stringify(posted.map(m => m.type))}`
  );
}

/**
 * 回归：右键导出走对话框而不是三连问。有就绪富文本视图时，宿主必须推
 * export.dialog.open；没有（比如在资源管理器右键未打开的文件）才退回向导。
 */
{
  posted = [];
  executed.length = 0;
  // 上一个块把 showWarningMessage 改成了只写自己的局部数组；这里要恢复成
  // 记到 output，否则“被拒”的断言根本看不到警告。
  vscodeStub.window.showWarningMessage = (message, ...items) => {
    output.push(['warning', String(message)]);
    return Promise.resolve(items[0]);
  };
  await panel._handler({ type: 'host.request', request: 'docx.exportDialog' });
  const open = posted.find(message => message.type === 'export.dialog.open');
  assert.ok(open, `有就绪视图时必须弹对话框，实际推送：${JSON.stringify(posted.map(m => m.type))}`);
  assert.equal(open.state.fileName, 'doc.md');
  assert.ok(open.state.templates.some(template => template.name === '样板'),
    `对话框必须列出模板库：${JSON.stringify(open.state.templates)}`);
  assert.deepEqual(open.state.templates[0].furniture, ['页眉'], '家具标签必须如实反映 sidecar 内容');
  // 缺依赖时必须是结构化的阻塞信息（对话框据此只弹提示，不摆表单），而不是一个字符串。
  if (open.state.blocked) {
    assert.equal(typeof open.state.blocked.title, 'string', 'blocked 必须是带 title 的对象');
    assert.ok(['pandoc', 'skill'].includes(open.state.blocked.kind), `未知阻塞类型：${open.state.blocked.kind}`);
  }
  assert.ok(open.state.outputPath.endsWith('.docx'), '输出路径必须预填且带扩展名');
  // 没有“上次”时绝不静默抓第一个模板：静默换一套样式比不用模板更难发现。
  assert.equal(open.state.lastTemplate, null, `不该替用户选模板：${open.state.lastTemplate}`);
  // 但上次真用过，就要沿用。
  globalStore.set('mdman.docx.lastChoices', { templateName: '样板', numbering: 'auto' });
  posted = [];
  await panel._handler({ type: 'host.request', request: 'docx.exportDialog' });
  const reopened = posted.find(message => message.type === 'export.dialog.open');
  assert.equal(reopened?.state.lastTemplate, 'global:样板', '上次的模板没被沿用');
  assert.equal('numbering' in reopened.state, false, '章节编号已改为跟随文档开关，对话框 state 不该再有 numbering');
  // 上次的模板被删了：回到空，而不是换成字母序第一个。
  globalStore.set('mdman.docx.lastChoices', { templateName: '已经不在了', numbering: 'auto' });
  posted = [];
  await panel._handler({ type: 'host.request', request: 'docx.exportDialog' });
  const ghost = posted.find(message => message.type === 'export.dialog.open');
  assert.equal(ghost?.state.lastTemplate, null, '幽灵模板应当回空，不能静默换一个');

  // 提交后宿主必须把结果回报给对话框；空路径绝不能算成功。
  posted = [];
  await panel._handler({
    type: 'export.dialog',
    action: 'submit',
    values: {
      templateKey: 'global:样板',
      toc: false,
      tocDepth: 3,
      page: 'a4',
      margins: '',
      outputPath: '',
    },
  });
  const types = posted.map(message => message.type);
  assert.ok(types.includes('export.dialog.result'), `提交必须有结果回报：${JSON.stringify(types)}`);
  const result = posted.find(message => message.type === 'export.dialog.result');
  assert.equal(result.ok, false, '空路径绝不能算导出成功');
  assert.match(result.message ?? '', /输出文件路径/);

  // 刷新模板列表：必须带完整 state，否则对话框会把自己清空。
  posted = [];
  // 点「新建…」会先开系统文件对话框；选中后才重推 state 进入命名步骤。这里只
  // 验重推的形状，用一个不存在的源文件即可——抽取发生在 newTemplateCreate。
  vscodeStub.window.showOpenDialog = async () => [Uri.file(path.join(SMOKE_TEMPLATES, '不会存在.docx'))];
  await panel._handler({ type: 'export.dialog', action: 'newTemplate' });
  const refreshed = posted.find(message => message.type === 'export.dialog.state');
  assert.ok(refreshed, `新建模板后必须重推 state：${JSON.stringify(posted.map(m => m.type))}`);
  assert.ok(refreshed.state.newTemplate, `重推的 state 必须带命名步骤：${JSON.stringify(refreshed.state.newTemplate)}`);
  assert.equal(
    refreshed.state.newTemplate.sourcePath,
    path.join(SMOKE_TEMPLATES, '不会存在.docx'),
    '命名步骤必须记住选中的源文件'
  );
  vscodeStub.window.showOpenDialog = async () => undefined;
  assert.ok(refreshed.state.templates.some(template => template.name === '样板'));
  // 版面字段（目录/页面/页边距）已从对话框移除，回到设置里
  for (const gone of ['toc', 'tocDepth', 'page', 'margins']) {
    assert.equal(gone in refreshed.state, false, `state 不该再带 ${gone}`);
  }
  assert.equal(typeof refreshed.state.revision, 'number', 'state 必须带 revision 供对话框区分主动改选');

  /**
   * 回归：用户报「新建选了 word 文档后没反应」。根因是新建成功后既不选中新
   * 模板也不提示。这里跑完整链路：选文件 -> 输入名字 -> 跑抽取 -> 重推 state。
   */
  {
    // 用内置管线（resources/docx-pipeline）而不是外部 .pi/agent skill：
    // smoke 要验证的是"独立安装"也能导出，依赖外部 skill 会让这条路径静默失效。
    const skill = path.join(here, '..', 'resources', 'docx-pipeline');
    const hasPandoc = spawnSync('pandoc', ['--version'], { encoding: 'utf8' }).status === 0;
    if (!hasPandoc || !fs.existsSync(path.join(skill, 'scripts', 'md2docx.mjs'))) {
      console.log('SKIP 新建模板全链路（缺 pandoc 或内置管线脚本）');
    } else {
      const src = path.join(SMOKE_TEMPLATES, '..', 'smoke-源.docx');
      const md = path.join(SMOKE_TEMPLATES, '..', 'smoke-源.md');
      fs.writeFileSync(md, '# 标题\n\n正文\n', 'utf8');
      // `--no-style`: md2docx otherwise insists on `<stem>.style.json` next to
      // the source and exits, so this generator ALWAYS produced nothing and the
      // whole-chain block silently skipped. The factory template is all this
      // test needs.
      spawnSync(process.execPath, [path.join(skill, 'scripts', 'md2docx.mjs'), md, '--no-style', '-o', src], { stdio: 'ignore' });
      if (!fs.existsSync(src)) {
        console.log('SKIP 新建模板全链路（造不出源 docx）');
      } else {
        // 名字在对话框里就地输入（newTemplateCreate），不再有 showInputBox 这一步。
        vscodeStub.window.showOpenDialog = async () => [Uri.file(src)];
        posted = [];
        const before = refreshed.state.revision;
        await panel._handler({ type: 'export.dialog', action: 'newTemplate' });
        const draft = posted.find(message => message.type === 'export.dialog.state');
        assert.ok(draft?.state?.newTemplate, '第一步（选源文件）后必须进入命名步骤');
        assert.equal(draft.state.newTemplate.sourcePath, src, '命名步骤必须记住选中的源文件');
        await panel._handler({
          type: 'export.dialog',
          action: 'newTemplateCreate',
          name: '对话框新建的',
          sourcePath: src,
          scope: 'global',
        });
        const after = posted.filter(message => message.type === 'export.dialog.state').at(-1);
        assert.ok(after, '新建后没重推 state');
        assert.ok(
          after.state.templates.some(t => t.name === '对话框新建的'),
          `新模板没进列表：${JSON.stringify(after.state.templates.map(t => t.name))}`
        );
        assert.equal(after.state.lastTemplate, 'global:对话框新建的', '新建后必须自动选中，否则看起来像没反应');
        assert.match(after.state.notice ?? '', /已创建/, '新建后必须有可见提示');
        assert.ok(after.state.revision > before, 'revision 必须递增，否则对话框会把它当普通刷新');
        console.log('✓ 新建模板全链路（内置管线作源 docx 生成器）通过');
        fs.rmSync(src, { force: true });
        fs.rmSync(md, { force: true });
        vscodeStub.window.showOpenDialog = async () => undefined;
      }
    }
  }

  posted = [];
  await panel._handler({ type: 'export.dialog', action: 'cancel' });
  assert.equal(posted.length, 0, '取消不该再推消息');

  // 取消后 liveExports 必须清掉，否则后续提交会对着过期上下文跑。
  posted = [];
  await panel._handler({
    type: 'export.dialog',
    action: 'submit',
    values: { templateKey: null, outputPath: 'D:/x.docx' },
  });
  assert.ok(
    output.some(([level, text]) => level === 'warning' && String(text).includes('对话框已失效')),
    '取消后的提交必须被拒，而不是默默导出'
  );
}

/**
 * 字数统计：渲染层上报 stats → 宿主状态栏显示；行数取源文件行数；
 * 切到普通文本编辑器标签时隐藏，切回 MDMan 标签恢复上次统计。
 */
{
  vscodeStub.workspace.textDocuments = [document];
  document.getText = () => '# 标题\n\n正文\n';
  vscodeStub.window.tabGroups = {
    all: [{ isActive: true, tabs: [{ isActive: true, input: { uri: document.uri, viewType: 'mdman.editor' } }] }],
    onDidChangeTabs: () => ({ dispose() {} }),
    onDidChangeTabGroups: () => ({ dispose() {} }),
  };
  const item = statusItems[0];
  assert.ok(item, '激活时必须创建状态栏字数条目');
  await panel._handler({ type: 'stats', words: 4, characters: 4 });
  assert.equal(item.visible, true, '活动标签是 MDMan 编辑器时应显示字数统计');
  assert.equal(item.text, '字数 4 · 字符 4 · 行 3', `行数应取源文件行数，实际：${item.text}`);

  await panel._handler({
    type: 'stats',
    words: 4,
    characters: 4,
    selection: { words: 2, characters: 2, lines: 1 },
  });
  assert.equal(item.text, '选中 2 字 · 2 字符 · 1 行（全文 4 字 · 4 字符 · 3 行）');

  output.length = 0;
  await vscodeStub.commands.__run('mdman.wordCountDetails');
  assert.ok(
    output.some(([level, message]) => level === 'info' && message === 'MDMan 字数统计'),
    '点击状态栏应弹出字数统计详情'
  );

  const fireTabsChanged = () => {
    for (const listener of vscodeStub.window.__tabsListeners ?? []) listener();
  };
  vscodeStub.window.tabGroups.all = [
    { isActive: true, tabs: [{ isActive: true, input: { uri: document.uri, viewType: 'default' } }] },
  ];
  fireTabsChanged();
  assert.equal(item.visible, false, '切到普通文本编辑器后状态栏字数应隐藏');

  vscodeStub.window.tabGroups.all = [
    { isActive: true, tabs: [{ isActive: true, input: { uri: document.uri, viewType: 'mdman.editor' } }] },
  ];
  fireTabsChanged();
  assert.equal(item.visible, true, '切回 MDMan 标签后应恢复显示');
  assert.match(item.text, /选中 2 字/, '恢复显示时保留上次的选区统计');
}


/**
 * 回归：关闭源码窗格选「不保存」时，编辑区（渲染层）不能被磁盘旧文本刷回。
 *
 * 这里模拟的是真实输入路径：编辑由渲染层的 `edit` 消息写入（因此 view.lastProposed
 * 等于修改后的文本），而不是像集成脚本那样从外部改文档。关闭源码页签后 VS Code 先
 * revert 共享缓冲区，再触发面板可见性变化；旧实现会在还原完成前把磁盘旧文本 sync
 * 给渲染层，而 echo 分支看到 lastProposed 已经是还原文本就跳过回推，编辑区永远停在旧内容。
 */
{
  const provider = registered[0].provider;
  const raceUri = Uri.file('/tmp/race-close.md');
  const diskText = '# 标题\n\n原文\n';
  const newText = '# 标题\n\n原文 + 新内容\n';
  let docText = diskText;
  const raceDoc = {
    uri: raceUri,
    fileName: '/tmp/race-close.md',
    languageId: 'markdown',
    version: 1,
    isDirty: false,
    isClosed: false,
    getText: () => docText,
    positionAt: offset => ({ line: 0, character: offset }),
    lineCount: 3,
  };
  const racePosted = [];
  let viewStateListener;
  let disposeListener;
  let messageHandler;
  const racePanel = {
    visible: true,
    webview: {
      options: {},
      html: '',
      cspSource: 'vscode-webview:',
      asWebviewUri: uri => ({ toString: () => `https://vscode-webview/${uri.path}` }),
      postMessage: message => { racePosted.push(message); return Promise.resolve(true); },
      onDidReceiveMessage: handler => { messageHandler = handler; return { dispose() {} }; },
    },
    onDidDispose: listener => { disposeListener = listener; return { dispose() {} }; },
    onDidChangeViewState: listener => { viewStateListener = listener; return { dispose() {} }; },
  };
  const prevApplyEdit = vscodeStub.workspace.applyEdit;
  const prevReadFile = vscodeStub.workspace.fs.readFile;
  const prevTabs = vscodeStub.window.tabGroups.all;
  vscodeStub.workspace.fs.readFile = async () => new TextEncoder().encode(diskText);
  const fireDocChange = contentChanges => {
    for (const listener of vscodeStub.workspace.__docChangeListeners ?? []) {
      listener({ document: raceDoc, contentChanges });
    }
  };
  vscodeStub.workspace.applyEdit = async edit => {
    const applied = edit.edits.at(-1)?.text ?? docText;
    docText = applied;
    raceDoc.version += 1;
    raceDoc.isDirty = true;
    fireDocChange([{ text: applied }]);
    return true;
  };
  provider.resolveCustomTextEditor(raceDoc, racePanel, { isCancellationRequested: false });
  await messageHandler({ type: 'ready', protocolVersion: 1, viewGeneration: 'gen-race' });
  vscodeStub.window.tabGroups.all = [{
    tabs: [
      { isActive: true, input: { uri: raceUri, viewType: 'mdman.editor' } },
      { isActive: false, input: { uri: raceUri, viewType: 'default' } },
    ],
  }];
  racePosted.length = 0;

  // 真实输入路径：渲染层提交 edit，view.lastProposed 等于修改后的文本。
  await messageHandler({
    type: 'edit',
    protocolVersion: 1,
    editId: 'race-edit-1',
    viewGeneration: 'gen-race',
    localRevision: 1,
    baseDocumentVersion: 1,
    content: newText,
    editReason: 'typing',
  });
  assert.equal(docText, newText, '前置条件：编辑应写入共享缓冲区');
  assert.equal(raceDoc.isDirty, true, '前置条件：编辑后缓冲区应为未保存');
  racePosted.length = 0;

  // 关闭源码页签：页签数变成 1，VS Code revert 共享缓冲区，随后焦点回到编辑区。
  vscodeStub.window.tabGroups.all = [{
    tabs: [{ isActive: true, input: { uri: raceUri, viewType: 'mdman.editor' } }],
  }];
  for (const listener of vscodeStub.window.__tabsListeners ?? []) {
    listener({ closed: [{ input: { uri: raceUri, viewType: 'default' } }], opened: [], changed: [] });
  }
  docText = diskText;
  raceDoc.version += 1;
  raceDoc.isDirty = false;
  fireDocChange([{ text: diskText }]);
  fireDocChange([]);
  viewStateListener({ webviewPanel: racePanel });
  await new Promise(resolve => setTimeout(resolve, 80));

  assert.equal(docText, newText, '关闭源码窗格选「不保存」后，共享缓冲区必须恢复为编辑区内容');
  assert.equal(raceDoc.isDirty, true, '恢复后缓冲区必须仍是未保存');
  const syncedDisk = racePosted.filter(message => message.type === 'sync' && message.content === diskText);
  assert.equal(syncedDisk.length, 0, `磁盘旧文本不能 sync 给渲染层：${JSON.stringify(racePosted.map(m => m.type))}`);
  assert.ok(
    output.some(([level, message]) => level === 'info' && String(message).includes('关闭窗格时的「不保存」被撤销')),
    '应提示用户关闭窗格的「不保存」已被撤销'
  );

  disposeListener?.();
  vscodeStub.workspace.applyEdit = prevApplyEdit;
  vscodeStub.workspace.fs.readFile = prevReadFile;
  vscodeStub.window.tabGroups.all = prevTabs;
}


/**
 * `Ctrl+/` 的 `toggleSourceMode` 是开关：第一次打开源码窗格，第二次关闭，
 * 第三次重新打开；关闭时通过 tabGroups.close 关掉对应页签并保持焦点在富文本。
 */
{
  const provider = registered[0].provider;
  const uri = Uri.file('/tmp/toggle-source.md');
  const doc = {
    uri,
    fileName: '/tmp/toggle-source.md',
    languageId: 'markdown',
    version: 1,
    isDirty: false,
    isClosed: false,
    getText: () => '# 标题\n',
    positionAt: offset => ({ line: 0, character: offset }),
    lineCount: 1,
  };
  const postedToggle = [];
  let messageHandler;
  let disposeListener;
  const togglePanel = {
    visible: true,
    webview: {
      options: {},
      html: '',
      cspSource: 'vscode-webview:',
      asWebviewUri: u => ({ toString: () => `https://vscode-webview/${u.path}` }),
      postMessage: m => { postedToggle.push(m); return Promise.resolve(true); },
      onDidReceiveMessage: handler => { messageHandler = handler; return { dispose() {} }; },
    },
    onDidDispose: listener => { disposeListener = listener; return { dispose() {} }; },
    onDidChangeViewState: () => ({ dispose() {} }),
  };
  const prevShow = vscodeStub.window.showTextDocument;
  const prevTabs = vscodeStub.window.tabGroups.all;
  const prevVisible = vscodeStub.window.visibleTextEditors;
  const prevClose = vscodeStub.window.tabGroups.close;
  let openedCount = 0;
  let closedTabs = [];
  const rawTab = { input: { uri, viewType: 'default' } };
  vscodeStub.window.tabGroups.all = [{ viewColumn: 1, tabs: [{ input: { uri, viewType: 'mdman.editor' } }] }];
  vscodeStub.window.showTextDocument = async (target, options) => {
    openedCount += 1;
    const column = options?.viewColumn ?? 2;
    const editor = { document: target, viewColumn: column, revealRange() {} };
    vscodeStub.window.visibleTextEditors = [editor];
    vscodeStub.window.tabGroups.all = [
      { viewColumn: 1, tabs: [{ input: { uri, viewType: 'mdman.editor' } }] },
      { viewColumn: column, tabs: [rawTab] },
    ];
    return editor;
  };
  vscodeStub.window.tabGroups.close = async tab => {
    closedTabs.push(tab);
    vscodeStub.window.tabGroups.all = [{ viewColumn: 1, tabs: [{ input: { uri, viewType: 'mdman.editor' } }] }];
    vscodeStub.window.visibleTextEditors = [];
    for (const listener of vscodeStub.window.__tabsListeners ?? []) {
      listener({ closed: [tab], opened: [], changed: [] });
    }
    return true;
  };
  provider.resolveCustomTextEditor(doc, togglePanel, { isCancellationRequested: false });
  await messageHandler({ type: 'ready', protocolVersion: 1, viewGeneration: 'gen-toggle' });
  postedToggle.length = 0;

  await messageHandler({ type: 'host.request', request: 'toggleSourceMode', line: 1 });
  assert.equal(openedCount, 1, '第一次 Ctrl+/ 应打开源码窗格');
  assert.equal(closedTabs.length, 0, '第一次 Ctrl+/ 不应关闭页签');

  await messageHandler({ type: 'host.request', request: 'toggleSourceMode', line: 1 });
  assert.equal(closedTabs.length, 1, '第二次 Ctrl+/ 应关闭源码页签');
  assert.equal(closedTabs[0], rawTab, '关闭的应是源码页签');

  await messageHandler({ type: 'host.request', request: 'toggleSourceMode', line: 1 });
  assert.equal(openedCount, 2, '第三次 Ctrl+/ 应重新打开源码窗格');

  disposeListener?.();
  vscodeStub.window.showTextDocument = prevShow;
  vscodeStub.window.tabGroups.all = prevTabs;
  vscodeStub.window.visibleTextEditors = prevVisible;
  if (prevClose === undefined) delete vscodeStub.window.tabGroups.close;
  else vscodeStub.window.tabGroups.close = prevClose;
}

console.log('host smoke test OK:', {
  viewType: registered[0].viewType,
  commands,
  htmlBytes: panel.webview.html.length,
  lossSummary: init.loss.summary,
});

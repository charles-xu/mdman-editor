/**
 * Host 侧测试：关闭其中一个窗格时选「不保存」，另一个窗格的内容必须保住，
 * 而且富文本区**不该被刷新一次**。
 *
 * ── 用户报的 ──
 *
 * 「源码修改后提醒保存时取消，渲染区的内容没有回滚，但感觉内容还是有刷新过，
 * 有时候下面会有 mermaid syntax 的问题」。
 *
 * ── 这里钉住的两条 ──
 *
 * 1. **内容保住**：关掉源码区、选「不保存」时，VS Code 会 `revert()` 共享缓冲区。
 *    富文本区还开着，所以那份改动必须被还原回去。
 * 2. **不刷新**：还原本身会触发一次 content change。如果把它当成「外部修改」推给
 *    webview，用户会看到界面闪一下（并可能触发一次 mermaid 重渲染——中间态语法
 *    未必合法）。所以还原必须带着 echo guard 写，推送要被跳过。
 *
 * 原来的 bug：`handleContentChange` 在识别回滚**之前**就无条件用当前文本覆盖
 * `lastGoodText`，于是「已知内容」被写成磁盘版本，还原逻辑判定「没什么要还原的」，
 * 用户的改动静默丢失。
 *
 *   node scripts/regress-close-revert.mjs
 */
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';
import Module from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const entry = path.join(here, '..', 'dist', 'extension.js');

const registered = [];
const commands = [];
const output = [];

const Uri = {
  joinPath: (base, ...parts) => ({ ...base, path: `${base.path}/${parts.join('/')}`, toString: () => `file://${base.path}` }),
  file: p => ({ path: p, fsPath: p, scheme: 'file', toString: () => `file://${p}` }),
  parse: s => ({ toString: () => s }),
};

/** 磁盘内容：`revert()` 之后缓冲区会变成它。 */
const DISK_TEXT = '# 标题\n\n旧内容\n';
/** 用户在源码区改出来、还没保存的内容。 */
const EDITED_TEXT = '# 标题\n\n新内容\n';

const documentListeners = [];

const vscodeStub = {
  Uri,
  window: {
    registerCustomEditorProvider: (viewType, provider) => {
      registered.push({ viewType, provider });
      return { dispose() {} };
    },
    createTreeView: (id, options) => {
      // 大纲视图在激活时会订阅可见性并调用 reveal；桩件必须同形，
      // 否则会在 activate 里抛 TypeError，而不是给出测试结论。
      return {
        id,
        options,
        visible: true,
        reveal: () => Promise.resolve(true),
        onDidChangeVisibility: () => ({ dispose() {} }),
        dispose() {},
      };
    },
    registerWebviewViewProvider: () => ({ dispose() {} }),
    registerCommand: (id, handler) => {
      commands.push({ id, handler });
      return { dispose() {} };
    },
    showInformationMessage: message => {
      output.push(['info', String(message)]);
      return Promise.resolve(undefined);
    },
    showWarningMessage: (message, ...items) => {
      output.push(['warning', String(message)]);
      return Promise.resolve(items[0]);
    },
    showErrorMessage: message => {
      output.push(['error', String(message)]);
      return Promise.resolve(undefined);
    },
    showOpenDialog: async () => undefined,
    showSaveDialog: async () => undefined,
    showInputBox: async () => undefined,
    showQuickPick: async () => undefined,
    withProgress: async (_opts, task) => task(),
    createOutputChannel: () => ({ appendLine() {}, append() {}, show() {}, dispose() {} }),
    createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {}, text: '', tooltip: '', command: '' }),
    activeTextEditor: undefined,
    visibleTextEditors: [],
    tabGroups: { all: [], onDidChangeTabs: () => ({ dispose() {} }) },
    showTextDocument: async () => undefined,
    onDidChangeActiveTextEditor: () => ({ dispose() {} }),
    onDidChangeVisibleTextEditors: () => ({ dispose() {} }),
    onDidChangeTextEditorVisibleRanges: () => ({ dispose() {} }),
    onDidChangeTextEditorSelection: () => ({ dispose() {} }),
    onDidChangeWindowState: () => ({ dispose() {} }),
    registerTextEditorCommand: () => ({ dispose() {} }),
  },
  workspace: {
    getConfiguration: () => ({
      get: (_key, fallback) => fallback,
      inspect: () => undefined,
      update: async () => {},
      has: () => false,
    }),
    getWorkspaceFolder: () => undefined,
    onDidChangeConfiguration: () => ({ dispose() {} }),
    onDidChangeTextDocument: listener => {
      documentListeners.push(listener);
      return { dispose() {} };
    },
    onDidChangeWorkspaceFolders: () => ({ dispose() {} }),
    onDidSaveTextDocument: () => ({ dispose() {} }),
    onDidCloseTextDocument: () => ({ dispose() {} }),
    onDidOpenTextDocument: () => ({ dispose() {} }),
    textDocuments: [],
    applyEdit: async () => true,
    fs: { readFile: async () => new TextEncoder().encode(DISK_TEXT) },
    openTextDocument: async () => ({}),
  },
  commands: {
    registerCommand: (id, handler) => {
      commands.push({ id, handler });
      return { dispose() {} };
    },
    executeCommand: async () => undefined,
  },
  env: { openExternal: async () => true, clipboard: { writeText: async () => {} } },
  ViewColumn: { One: 1, Two: 2, Beside: -2 },
  ProgressLocation: { Notification: 15 },
  ConfigurationTarget: { Workspace: 2, Global: 1 },
  Range: class {
    constructor(start, end) { this.start = start; this.end = end; }
  },
  Position: class {
    constructor(line, character) { this.line = line; this.character = character; }
  },
  Selection: class {
    constructor(anchor, active) { this.anchor = anchor; this.active = active; }
  },
  WorkspaceEdit: class {
    constructor() { this.replacements = []; }
    replace(uri, range, newText) { this.replacements.push({ uri, range, newText }); }
  },
  TabInputText: class {},
  TabInputCustom: class {},
  UIKind: { Desktop: 1 },
  DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
  Diagnostic: class {
    constructor(range, message, severity) { this.range = range; this.message = message; this.severity = severity; }
  },
  EventEmitter: class {
    constructor() { this.listeners = []; this.event = listener => { this.listeners.push(listener); return { dispose() {} }; }; }
    fire(value) { for (const listener of this.listeners) listener(value); }
    dispose() {}
  },
  Disposable: class { constructor(fn) { this.dispose = fn ?? (() => {}); } },
  CodeActionKind: { QuickFix: 'quickfix' },
  languages: {
    registerCodeActionProvider: () => ({ dispose() {} }),
    createDiagnosticCollection: () => ({ set() {}, clear() {}, delete() {}, dispose() {} }),
    registerDocumentSymbolProvider: () => ({ dispose() {} }),
    registerCodeLensProvider: () => ({ dispose() {} }),
  },
  extensions: { getExtension: () => undefined },
  version: '1.95.0',
  // 大纲的 `class HeadingItem extends vscode.TreeItem` 在模块加载期就执行，
  // 桩件里没有它的话整个 bundle 会在 activate 之前就抛。
  TreeItem: class {
    constructor(label, state) {
      this.label = label;
      this.collapsibleState = state;
    }
  },
  TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
  ThemeIcon: class {
    constructor(id) { this.id = id; }
  },
  l10n: { t: value => value },
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') return vscodeStub;
  return originalLoad.call(this, request, parent, isMain);
};

const extension = await import(`file://${entry}`);

const context = {
  subscriptions: [],
  extensionUri: Uri.file('/ext'),
  globalStorageUri: Uri.file('/storage'),
  workspaceState: { get: () => undefined, update: async () => {} },
  globalState: { get: (_key, fallback) => fallback, update: async () => {} },
  secrets: { get: async () => undefined, store: async () => {} },
};

await extension.activate(context);

const provider = registered.find(item => item.viewType === 'mdLive.editor')?.provider;
assert.ok(provider, '激活后必须注册 mdLive.editor 的 provider');

// ---------------------------------------------------------------- 搭一个面板
/** 可变的文档桩：`getText()` 反映当前缓冲区。 */
let buffer = DISK_TEXT;
let dirty = false;
let version = 1;
const document = {
  uri: Uri.file('/tmp/close-revert.md'),
  fileName: '/tmp/close-revert.md',
  languageId: 'markdown',
  get version() { return version; },
  get isDirty() { return dirty; },
  getText: () => buffer,
  get lineCount() { return buffer.split('\n').length; },
  positionAt: offset => ({ line: 0, character: offset }),
  save: async () => true,
  isClosed: false,
};

const posted = [];
const panel = {
  webview: {
    options: {},
    html: '',
    cspSource: 'vscode-webview:',
    asWebviewUri: uri => ({ toString: () => `https://vscode-webview/${uri.path}` }),
    postMessage: message => {
      posted.push(message);
      return Promise.resolve(true);
    },
    onDidReceiveMessage: handler => {
      panel._handler = handler;
      return { dispose() {} };
    },
  },
  onDidDispose: () => ({ dispose() {} }),
  onDidChangeViewState: () => ({ dispose() {} }),
  visible: true,
};

vscodeStub.workspace.textDocuments = [document];
provider.resolveCustomTextEditor(document, panel, { isCancellationRequested: false });
await panel._handler({ type: 'ready', protocolVersion: 1, viewGeneration: 'gen-1' });

// 用户在**源码区**改出 EDITED_TEXT（未保存）。
buffer = EDITED_TEXT;
dirty = true;
version += 1;
const emit = contentChanges =>
  documentListeners.forEach(listener =>
    listener({ document, contentChanges, reason: undefined })
  );

// webview 收到的是改动后的内容。
posted.length = 0;
emit([{ range: { start: {}, end: {} }, rangeOffset: 0, rangeLength: 0, text: EDITED_TEXT }]);
await new Promise(r => setTimeout(r, 60));
const syncedBefore = posted.filter(m => m.type === 'sync');

// ------------------------------------------------- 模拟「关窗格 → 不保存」
// VS Code 的 revert：缓冲区变回磁盘内容、变干净，并发出 content change。
buffer = DISK_TEXT;
dirty = false;
version += 1;

// 两个窗格还开着（富文本 + 源码区）。
vscodeStub.window.tabGroups = {
  all: [
    { tabs: [{ isActive: true, input: { uri: document.uri, viewType: 'mdLive.editor' } }], viewColumn: 1 },
    { tabs: [{ isActive: false, input: { uri: document.uri } }], viewColumn: 2 },
  ],
  onDidChangeTabs: () => ({ dispose() {} }),
};

let restoredText = null;
vscodeStub.workspace.applyEdit = async edit => {
  const replacement = edit.replacements?.[0];
  if (replacement) {
    restoredText = replacement.newText;
    buffer = replacement.newText;
    dirty = true;
    version += 1;
  }
  return true;
};

posted.length = 0;
emit([{ range: { start: {}, end: {} }, rangeOffset: 0, rangeLength: 0, text: DISK_TEXT }]);
await new Promise(r => setTimeout(r, 120));
const diag = provider.diagnosticsFor ? provider.diagnosticsFor(document.uri) : null;

// 判据 1：用户的改动被还原回缓冲区。
assert.equal(
  restoredText,
  EDITED_TEXT,
  `关闭窗格选「不保存」后，另一个窗格的内容必须被还原。实际写回：${JSON.stringify(restoredText)}`
);
assert.equal(buffer, EDITED_TEXT, '缓冲区应回到用户改动后的内容');

// 判据 2：还原那次写入**不能**再推一次 sync（那就是用户看到的「刷新一下」）。
const repushed = posted.filter(
  message => message.type === 'sync' && message.content === EDITED_TEXT
);
assert.equal(
  repushed.length,
  0,
  `还原缓冲区不该再推 sync（webview 本来就持有这段内容）。实际推了 ${repushed.length} 次：` +
    JSON.stringify(posted.map(m => m.type))
);

// 判据 3：确实提示了用户（这一条是既有行为，别在重构中弄丢）。
assert.ok(
  output.some(([level, message]) => level === 'info' && message.includes('不保存')),
  `应提示「不保存」被撤销：${JSON.stringify(output)}`
);

console.log('close-revert OK:',
  JSON.stringify({
    restoredBytes: restoredText === EDITED_TEXT,
    syncedBeforeRevert: syncedBefore.length,
    repushedAfterRestore: repushed.length,
  }));
/**
 * `vscode` 的最小桩，供 `node --test` 使用。
 *
 * 真实模块只存在于 VS Code 宿主进程里，测试进程加载不到。`build-tests.mjs` 通过
 * esbuild 的 `alias` 把 `vscode` 指到这里——**不外部化**，所以 import 会被真解析到
 * 本文件。之前用 `Module._load` 拦截在 ESM 下无效：那条路只对 CommonJS 生效。
 *
 * 只放被测试模块在**加载期**用到的东西（类的继承、枚举）。业务逻辑里调用的 API
 * 由各测试自己按需补，补不到就会立刻抛 TypeError——那比静默返回 undefined 好。
 */

export const EventEmitter = class {
  constructor() {
    this.listeners = [];
    /** 与 VS Code 同形：返回 Disposable。 */
    this.event = listener => {
      this.listeners.push(listener);
      return { dispose() {} };
    };
  }
  fire(value) {
    for (const listener of this.listeners) listener(value);
  }
  dispose() {
    this.listeners.length = 0;
  }
};

export const TreeItem = class {
  constructor(label, collapsibleState) {
    this.label = label;
    this.collapsibleState = collapsibleState;
  }
};

export const TreeItemCollapsibleState = { None: 0, Collapsed: 1, Expanded: 2 };

export const ThemeIcon = class {
  constructor(id) {
    this.id = id;
  }
};

export const Uri = {
  file: p => ({ path: p, fsPath: p, scheme: 'file', toString: () => `file://${p}` }),
  parse: s => ({ toString: () => s }),
  joinPath: (base, ...parts) => ({
    ...base,
    path: `${base.path}/${parts.join('/')}`,
    toString: () => `file://${base.path}`,
  }),
};

export const window = {
  tabGroups: {
    all: [],
    onDidChangeTabs: () => ({ dispose() {} }),
    onDidChangeTabGroups: () => ({ dispose() {} }),
  },
  activeTextEditor: undefined,
  onDidChangeActiveTextEditor: () => ({ dispose() {} }),
  createStatusBarItem: () => ({
    text: '',
    tooltip: '',
    command: '',
    name: '',
    show() {},
    hide() {},
    dispose() {},
  }),
  registerCommand: () => ({ dispose() {} }),
  showInformationMessage: () => Promise.resolve(undefined),
  showWarningMessage: () => Promise.resolve(undefined),
  showErrorMessage: () => Promise.resolve(undefined),
};

export const workspace = {
  getConfiguration: () => ({ get: (_key, fallback) => fallback }),
  onDidChangeTextDocument: () => ({ dispose() {} }),
  onDidCloseTextDocument: () => ({ dispose() {} }),
  textDocuments: [],
};

export const commands = {
  registerCommand: () => ({ dispose() {} }),
  executeCommand: () => Promise.resolve(undefined),
};

export const ViewColumn = { One: 1, Two: 2, Beside: -2 };
export const ConfigurationTarget = { Workspace: 2, Global: 1 };
export const ProgressLocation = { Notification: 15 };

export class Position {
  constructor(line, character) {
    this.line = line;
    this.character = character;
  }
}

export class Range {
  constructor(start, end) {
    this.start = start;
    this.end = end;
  }
}
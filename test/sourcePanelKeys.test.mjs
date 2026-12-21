/**
 * 源码面板里的按键（`src/webview/sourcePanelKeys.ts`）：Tab 缩进、Shift+Tab 反缩进、
 * Enter 插入换行。
 *
 * 缩进是**空格**（用户要求：mermaid 源码用空格缩进，免得手打多个空格）。宽度**从这张
 * 图自己的其它行读出来**（`indentWidthFor`：第一行是图的类型、顶格，往下各行的空格就是
 * 缩进宽度），**正在编辑的那一行不算证据**（否则按一次 Tab 就把自己的缩进读回来、越缩
 * 越深）；读不出来（新图、单行图、以制表符起头的行）退回默认 2。
 *
 * 用真实编辑器（`dist/test/realEditor.js`）三件事才测得到：光标落在 mermaid 节点
 * 里、改完之后节点内容与文档位置、以及**块没有被切开**（Enter 那个 bug 的形状）。
 *
 * Esc 不在这里测：它走的是 `sourceEdit.ts` 的登记表，另一个文件的事，
 * `test/mermaidEscape.test.mjs` 已经盯着。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from './fixtures/jsdom.mjs';

const dom = installDom();

const { createEditor } = await import('../dist/test/realEditor.js');
const { applyExternalContent } = await import('../dist/test/externalContent.js');

const SOURCE = 'flowchart LR\n  A --> B';

function open() {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const editor = createEditor(el, { mermaidTheme: 'default', mermaidLook: 'classic' }, {
    onDocumentChanged: () => {},
    onLinkClick: () => {},
  });
  applyExternalContent(editor, `\`\`\`mermaid\n${SOURCE}\n\`\`\`\n`);
  return editor;
}

/** The mermaid node's own text, straight from the document. */
function mermaidText(editor) {
  let found = null;
  editor.state.doc.forEach(node => {
    if (node.type.name === 'mermaid') found = node.textContent;
  });
  return found;
}

function mermaidCount(editor) {
  let count = 0;
  editor.state.doc.forEach(node => {
    if (node.type.name === 'mermaid') count += 1;
  });
  return count;
}

/** Put a plain caret at `offset` characters into the mermaid source. */
function caretAt(editor, offset) {
  let start = -1;
  editor.state.doc.forEach((node, pos) => {
    if (node.type.name === 'mermaid' && start < 0) start = pos + 1;
  });
  assert.ok(start >= 0, '前置条件：文档里有一个 mermaid 节点');
  editor.commands.setTextSelection(start + offset);
  return start;
}

/** A real keydown on the contenteditable root, the way `handleKeyDown` sees it. */
function press(editor, key, modifiers = {}) {
  const event = new dom.window.KeyboardEvent('keydown', {
    key,
    code: key.length === 1 ? `Key${key.toUpperCase()}` : key,
    bubbles: true,
    cancelable: true,
    ctrlKey: !!modifiers.ctrl,
    shiftKey: !!modifiers.shift,
    altKey: !!modifiers.alt,
    isComposing: !!modifiers.composing,
  });
  editor.view.dom.dispatchEvent(event);
  return event;
}

test('输入法组字期间的 Enter / Tab 不归面板管（否则确认候选词会插进一个换行）', () => {
  // 中文输入法用 Enter 确认候选。组字时那次 Enter 是输入法的，不是「换行」；认领它
  // 就会把换行塞进正在组的那段字里。Tab 同理（输入法用它翻页）。
  //
  // 真实浏览器里要**两件事**才算「组字中」：事件自己带 `isComposing`，且 ProseMirror
  // 因为 `compositionstart` 把 `view.composing` 置了真（PM 的 keymap 只认后者，
  // 所以那一条不能省 —— jsdom 不发 compositionstart，PM 就会照常处理 Enter，
  // 表现成「面板没认领但文档还是变了」的假象）。
  const editor = open();
  editor.view.dom.dispatchEvent(new dom.window.CompositionEvent('compositionstart', { bubbles: true }));
  assert.equal(editor.view.composing, true, '前置条件：ProseMirror 已进入组字状态');

  const before = mermaidText(editor);
  const enter = press(editor, 'Enter', { composing: true });
  assert.equal(enter.defaultPrevented, false, '组字中的 Enter 不能被面板吃掉');
  assert.equal(mermaidText(editor), before, '源码一个字都不能变');

  caretAt(editor, SOURCE.indexOf('A'));
  const tab = press(editor, 'Tab', { composing: true });
  assert.equal(tab.defaultPrevented, false, '组字中的 Tab 不能被面板吃掉');
  assert.equal(mermaidText(editor), SOURCE);
  editor.destroy();
});

test('Tab 缩进光标所在那一行，光标跟着右移一个缩进宽度', () => {
  const editor = open();
  const start = caretAt(editor, SOURCE.indexOf('A'));
  const event = press(editor, 'Tab');
  assert.equal(event.defaultPrevented, true, 'Tab 必须被认领，否则焦点会跳到「完成」按钮');
  assert.equal(mermaidText(editor), 'flowchart LR\n    A --> B', '缩进是两个空格，不是制表符');
  assert.equal(editor.state.selection.from, start + SOURCE.indexOf('A') + 2, '光标仍在 A 之前');
  editor.destroy();
});

test('Tab 被认领后并不会把文档切成两半', () => {
  const editor = open();
  caretAt(editor, SOURCE.indexOf('A'));
  press(editor, 'Tab');
  assert.equal(mermaidCount(editor), 1, '仍然只有一个 mermaid 节点');
  editor.destroy();
});

test('回车新起一行：新行继承上一行的缩进，Tab 还能再加一层', () => {
  // 两件事一起：① 回车继承缩进（用户要求「回车换行时，继承上一行的缩进」），
  // ② 新行上的 Tab 仍然有效（空行曾经被 indentLines 跳过，Tab 被吃掉却什么都没发生）。
  const editor = open();
  caretAt(editor, SOURCE.length);
  press(editor, 'Enter');
  assert.equal(mermaidText(editor), `${SOURCE}\n  `, '新行带着上一行的两格缩进');
  press(editor, 'Tab');
  assert.equal(mermaidText(editor), `${SOURCE}\n    `, '再按 Tab 在继承的缩进之上再加一层');
  editor.destroy();
});

test('回车继承的是整行缩进，不是「一个层级」（两层体内也一样）', () => {
  // subgraph / loop 体内是两层。若回车只加「一个层级」，新行会比上一行浅一层 —— 而用户
  // 要的是「接着上一行写」。宽度取自别的行（第一行是图的类型，顶格的）。
  const el = document.createElement('div');
  document.body.appendChild(el);
  const editor = createEditor(el, { mermaidTheme: 'default', mermaidLook: 'classic' }, {
    onDocumentChanged: () => {},
    onLinkClick: () => {},
  });
  const source = 'flowchart TD\n  subgraph 一\n    A --> B\n  end';
  applyExternalContent(editor, `\`\`\`mermaid\n${source}\n\`\`\`\n`);
  caretAt(editor, source.indexOf('A --> B') + 'A --> B'.length);
  press(editor, 'Enter');
  assert.equal(mermaidText(editor), 'flowchart TD\n  subgraph 一\n    A --> B\n    \n  end', '四格原样带过来');
  editor.destroy();
});

test('Shift+Tab 去掉一个缩进层级', () => {
  const editor = open();
  caretAt(editor, SOURCE.indexOf('A'));
  press(editor, 'Tab');
  assert.equal(mermaidText(editor), 'flowchart LR\n    A --> B');

  const start = caretAt(editor, SOURCE.indexOf('A') + 2);
  press(editor, 'Tab', { shift: true });
  assert.equal(mermaidText(editor), 'flowchart LR\n  A --> B', '缩进被去掉');
  assert.equal(editor.state.selection.from, start + SOURCE.indexOf('A'), '光标退回来两格');
  editor.destroy();
});

test('四格缩进的图，Tab 加的是四格（宽度取自它自己别的行）', () => {
  // 「识别当前缩进」相对「固定默认」的全部意义：一个已经在用 4 格的图不该被改成 2 格。
  // 证据来自光标**不在**的那一行 —— 图里有两行缩进，其余的就是依据。
  const el = document.createElement('div');
  document.body.appendChild(el);
  const editor = createEditor(el, { mermaidTheme: 'default', mermaidLook: 'classic' }, {
    onDocumentChanged: () => {},
    onLinkClick: () => {},
  });
  const source = 'flowchart TD\n    A --> B\n    B --> C';
  applyExternalContent(editor, `\`\`\`mermaid\n${source}\n\`\`\`\n`);
  caretAt(editor, source.indexOf('A'));
  press(editor, 'Tab');
  assert.equal(mermaidText(editor), 'flowchart TD\n        A --> B\n    B --> C', '四格之上再加四格');
  editor.destroy();
});

test('手打出来的制表符缩进，Shift+Tab 也删得掉', () => {
  // 产品现在插空格，但旧文档里存着制表符；制表符算一个层级（无论宽度是几）。
  const el = document.createElement('div');
  document.body.appendChild(el);
  const editor = createEditor(el, { mermaidTheme: 'default', mermaidLook: 'classic' }, {
    onDocumentChanged: () => {},
    onLinkClick: () => {},
  });
  applyExternalContent(editor, '```mermaid\nflowchart LR\n\tA --> B\n```\n');
  // 光标放在**制表符后面**（`\t` 本身的下一个字符位置）。放在换行符上会落回
  // 上一行 —— 那一行没有缩进可删，于是这条断言测不到东西。
  const source = 'flowchart LR\n\tA --> B';
  caretAt(editor, source.indexOf('\t'));
  press(editor, 'Tab', { shift: true });
  assert.equal(mermaidText(editor), 'flowchart LR\nA --> B');
  editor.destroy();
});

test('没有可去掉的缩进：Shift+Tab 被吃掉，但不动文档也不动光标', () => {
  const editor = open();
  const start = caretAt(editor, 0);
  const event = press(editor, 'Tab', { shift: true });
  assert.equal(event.defaultPrevented, true, '必须吃掉——落空会让焦点离开面板');
  assert.equal(mermaidText(editor), SOURCE);
  assert.equal(editor.state.selection.from, start);
  editor.destroy();
});

test('Enter 在源码中间插入一个换行，而不是把文本块切开', () => {
  // 回归：ProseMirror 的默认 Enter 会把当前文本块 splitBlock，mermaid 的内容
  // 于是变成两块、第二块掉到围栏外 —— 源码看起来没变，图却报错。
  // 光标在偏移 14（`  A` 的第二个空格上），插入的换行带着整行的缩进（`newlineIndentAt`）：
  // 于是缩进被「劈开」成光标左边一格 + 新行完整的两格，光标右边那一格留在原行末尾。
  const editor = open();
  caretAt(editor, 14);
  const event = press(editor, 'Enter');
  assert.equal(event.defaultPrevented, true);
  assert.equal(mermaidText(editor), 'flowchart LR\n \n   A --> B');
  assert.equal(mermaidCount(editor), 1, 'mermaid 节点没有被切成两块');
  editor.destroy();
});

test('Enter 的换行写回 Markdown 后仍是同一个围栏', () => {
  const editor = open();
  caretAt(editor, 14);
  press(editor, 'Enter');
  const markdown = editor.getMarkdown();
  assert.ok(markdown.startsWith('```mermaid'), `围栏必须还在：${JSON.stringify(markdown)}`);
  assert.equal((markdown.match(/```mermaid/g) ?? []).length, 1, '不能出现第二个围栏');
  assert.equal((markdown.match(/```/g) ?? []).length, 2, '只有开、闭两个围栏，没有多余的一个');
  editor.destroy();
});

test('Ctrl+T 之类的组合键不被源码面板抢走', () => {
  // 面板只认裸 Tab / Shift+Tab / Enter。Mod+Enter 在 Typora 里是「表格下方加行」，
  // 抢掉它等于把别处的键位一起改坏。
  const editor = open();
  caretAt(editor, 0);
  const event = press(editor, 'Tab', { ctrl: true });
  assert.equal(event.defaultPrevented, false, 'Mod+Tab 不该被面板吃掉');
  assert.equal(mermaidText(editor), SOURCE);
  editor.destroy();
});

test('光标不在 mermaid 里时，Tab 完全不动（表格 / 列表 / 正文各有各的语义）', () => {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const editor = createEditor(el, { mermaidTheme: 'default', mermaidLook: 'classic' }, {
    onDocumentChanged: () => {},
    onLinkClick: () => {},
  });
  applyExternalContent(editor, '普通段落\n');
  editor.commands.setTextSelection(1);
  const event = press(editor, 'Tab');
  assert.equal(event.defaultPrevented, false, '普通段落里的 Tab 不该被扩展处理');
  assert.equal(editor.getMarkdown().trim(), '普通段落');
  editor.destroy();
});

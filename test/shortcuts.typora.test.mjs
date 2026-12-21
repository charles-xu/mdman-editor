import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from './fixtures/jsdom.mjs';

const dom = installDom();

const { createEditor } = await import('../dist/test/realEditor.js');

const hostCalls = [];
const host = {
  editLink: () => hostCalls.push('editLink'),
  insertImage: () => hostCalls.push('insertImage'),
  toggleSourceMode: () => hostCalls.push('toggleSourceMode'),
  focusOutline: () => hostCalls.push('focusOutline'),
  toggleSidebar: () => hostCalls.push('toggleSidebar'),
};
const modes = [];

function open(content) {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const editor = createEditor(el, { mermaidTheme: 'default', mermaidLook: 'classic' }, {
    onDocumentChanged: () => {},
    onLinkClick: () => {},
    host,
    toggleFocusMode: () => modes.push('focus'),
    toggleTypewriterMode: () => modes.push('typewriter'),
  });
  // 忘了灌内容的话测到的是空文档 —— 上一版就是这样假失败的。
  if (content !== undefined) {
    editor.commands.setContent(content, { contentType: 'markdown', emitUpdate: false });
  }
  return editor;
}

/** Press a Typora-style Windows/Linux chord. */
function press(editor, chord) {
  const parts = chord.split('+');
  const key = parts[parts.length - 1];
  const mods = parts.slice(0, -1);
  const event = new dom.window.KeyboardEvent('keydown', {
    key: key === 'Backspace' || key === 'Enter' || key === 'Tab' || key.startsWith('Arrow') ? key : key === 'Space' ? ' ' : key.length === 1 ? key.toLowerCase() : key,
    code: key.length === 1 ? `Key${key.toUpperCase()}` : key,
    bubbles: true,
    cancelable: true,
    ctrlKey: mods.includes('Ctrl'),
    metaKey: false,
    shiftKey: mods.includes('Shift'),
    altKey: mods.includes('Alt'),
  });
  editor.view.dom.dispatchEvent(event);
  return event;
}

function run(chord, content, selectAll = true) {
  const editor = open(content);
  editor.commands.focus('end');
  if (selectAll) editor.commands.selectAll();
  const event = press(editor, chord);
  const out = { markdown: editor.getMarkdown(), prevented: event.defaultPrevented };
  editor.destroy();
  return out;
}

// ---- 与 Typora 官方表逐条对照 ------------------------------------------
const CASES = [
  ['Ctrl+B', '示例文本', '**示例文本**'],
  ['Ctrl+I', '示例文本', '*示例文本*'],
  ['Ctrl+U', '示例文本', '<u>示例文本</u>'],
  ['Alt+Shift+5', '示例文本', '~~示例文本~~'],
  ['Ctrl+Shift+`', '示例文本', '`示例文本`'],
  ['Ctrl+1', '示例文本', '# 示例文本'],
  ['Ctrl+3', '示例文本', '### 示例文本'],
  ['Ctrl+6', '示例文本', '###### 示例文本'],
  ['Ctrl+0', '# 示例文本', '示例文本'],
  ['Ctrl+Shift+Q', '示例文本', '> 示例文本'],
  ['Ctrl+Shift+[', '示例文本', '1. 示例文本'],
  ['Ctrl+Shift+]', '示例文本', '- 示例文本'],
  ['Ctrl+Shift+X', '示例文本', '- [ ] 示例文本'],
  ['Ctrl+Shift+K', '示例文本', '```\n示例文本\n```'],
  ['Ctrl+\\', '**示例文本**', '示例文本'],
];

const results = [];
for (const [chord, content, expected] of CASES) {
  const { markdown, prevented } = run(chord, content);
  const aligned = markdown.trim() === expected;
  results.push({ Typora键位: chord, 结果: aligned ? '✓' : '✗', 实际: markdown.trim(), 期望: expected, 已消费: prevented });
}

test('Typora 快捷键对照必须全部一致', () => {
  console.table(results);
  const bad = results.filter(row => row['结果'] !== '✓');
  assert.deepEqual(bad, [], `${bad.length} 条与 Typora 不一致`);
});

test('Ctrl+T 插入表格、Ctrl+Shift+M 插入公式块', () => {
  const table = run('Ctrl+T', '示例文本', false);
  assert.match(table.markdown, /\|/, `Ctrl+T 没插入表格: ${table.markdown}`);
  const math = run('Ctrl+Shift+M', '示例文本', false);
  assert.match(math.markdown, /\$\$/, `Ctrl+Shift+M 没插入公式块: ${math.markdown}`);
});

/**
 * 标题级别的升降，**光标在标题里**（不是全选）。
 *
 * 这两条曾经完全没生效：`headingLevel()` 用 `editor.isActive({ heading: { level } })`
 * 取级，而 TipTap 3 里对象形式是**静默失效**的 —— 它把 `name` 传成 null，于是拿
 * `{heading:{level}}` 去匹配任意节点上的同名属性，恒为 false。两个命令都先问这一句，
 * 于是「按了、也消费了按键、什么都没改」。
 *
 * 全选式（`run` 的默认）测不出这个 bug：那样的选区覆盖整篇文档，`isActive({...})`
 * 与两参形式都不成立，命令走的是「不是标题 → 设成 H1」那条分支。所以这里必须把光标
 * 真放进标题里。
 */
/**
 * 把光标放进文档**第一个块**的末尾，再按键。
 *
 * 不用「必须找到标题」那种前置断言：`Ctrl+=` 在段落上要变成 H1，那一条本来就没有
 * 标题可找（上一版就是这么写的，于是前置条件自己先炸了——探针的假失败）。
 */
function caretRun(markdown, chord) {
  const editor = open(markdown);
  const first = editor.state.doc.firstChild;
  editor.commands.setTextSelection(1 + (first ? first.nodeSize - 2 : 0));
  const event = press(editor, chord);
  const out = { markdown: editor.getMarkdown().trim(), prevented: event.defaultPrevented };
  editor.destroy();
  return out;
}

const HEADING_CASES = [
  ['Ctrl+-', '# 标题', '## 标题'],
  ['Ctrl+-', '### 标题', '#### 标题'],
  ['Ctrl+-', '###### 标题', '标题'],
  ['Ctrl+=', '## 标题', '# 标题'],
  ['Ctrl+=', '段落文字', '# 段落文字'],
  ['Ctrl+-', '段落文字', '段落文字'],
];

test('Ctrl+= / Ctrl+- 真的升降标题级别', () => {
  const rows = HEADING_CASES.map(([chord, before, expected]) => {
    const { markdown, prevented } = caretRun(`${before}\n`, chord);
    return { 键位: chord, 起始: before, 实际: markdown, 期望: expected, 已消费: prevented, 结果: markdown === expected ? '✓' : '✗' };
  });
  console.table(rows);
  const bad = rows.filter(row => row['结果'] !== '✓');
  assert.deepEqual(bad, [], `${bad.length} 条标题级别不一致`);
});

test('Ctrl+] / Ctrl+[ 真的缩进列表项（`list` 这个名字不存在）', () => {
  // 回归：守卫写的是 `isActive('list')`，而 schema 里没有名为 `list` 的节点
  // （只有 bulletList / orderedList / taskList 与 listItem），`isActive` 对未知
  // 名字返回 false 且**不报错** —— 两个缩进键于是静默变成空操作。
  const caretInSecondItem = editor => {
    let pos = -1;
    editor.state.doc.descendants((node, nodePos) => {
      if (pos < 0 && node.type.name === 'listItem' && node.textContent === '乙') pos = nodePos + 2;
      return true;
    });
    if (pos < 0) throw new Error('前置条件：找不到列表项 乙');
    editor.commands.setTextSelection(pos);
  };

  const sink = (() => {
    const editor = open('- 甲\n- 乙\n');
    caretInSecondItem(editor);
    const event = press(editor, 'Ctrl+]');
    const markdown = editor.getMarkdown();
    editor.destroy();
    return { markdown, prevented: event.defaultPrevented };
  })();
  assert.equal(sink.prevented, true, 'Ctrl+] 必须被认领');
  assert.match(sink.markdown, /\n\s+- 乙/, `Ctrl+] 没缩进：${JSON.stringify(sink.markdown)}`);

  const editor = open('- 甲\n  - 乙\n');
  caretInSecondItem(editor);
  const event = press(editor, 'Ctrl+[');
  const markdown = editor.getMarkdown();
  editor.destroy();
  assert.equal(event.defaultPrevented, true, 'Ctrl+[ 必须被认领');
  assert.match(markdown, /\n- 乙/, `Ctrl+[ 没减少缩进：${JSON.stringify(markdown)}`);
});

test('需要宿主参与的快捷键会转发，而不是静默失效', () => {
  hostCalls.length = 0;
  run('Ctrl+K', '示例文本');
  run('Ctrl+Shift+I', '示例文本', false);
  run('Ctrl+/', '示例文本', false);
  run('Ctrl+Shift+1', '示例文本', false);
  run('Ctrl+Shift+L', '示例文本', false);
  assert.deepEqual(hostCalls, ['editLink', 'insertImage', 'toggleSourceMode', 'focusOutline', 'toggleSidebar']);
});

test('F8 / F9 切模式', () => {
  modes.length = 0;
  run('F8', '示例文本', false);
  run('F9', '示例文本', false);
  assert.deepEqual(modes, ['focus', 'typewriter']);
});

test('表格内的 Ctrl+Enter 加行，表格外不劫持', () => {
  const editor = open('| a | b |\n|---|---|\n| 1 | 2 |\n');
  editor.commands.focus('start');
  press(editor, 'Ctrl+Enter');
  const inTable = editor.getMarkdown();
  editor.destroy();
  assert.match(inTable, /\|/, '表格内容应保留');

  const outside = run('Ctrl+Enter', '示例文本', false);
  assert.ok(!/\|/.test(outside.markdown), '表格外不应插入表格');
});

/**
 * 放行名单的**行为**才是真的：这些键不在绑定表里，所以根本没被消费，自然回到
 * VS Code。从前还维护一个 `NEVER_HANDLED` 集合，但它与绑定表**没有一个键重合**
 * （表里没有 Ctrl+P / Ctrl+W / F1），所以那个集合永远不可能生效 —— 已删除。
 * 断言留在行为层：按下去不被 preventDefault。
 */
test('命令面板等必须留给 VS Code', () => {
  for (const chord of ['Ctrl+Shift+P', 'Ctrl+P', 'Ctrl+W', 'Ctrl+,', 'F1']) {
    const { prevented } = run(chord, '示例文本', false);
    assert.equal(prevented, false, `${chord} 不应被扩展消费`);
  }
});

/**
 * 回归：表格列左移 / 右移曾经是**静默空操作**。
 *
 * `selectCell` 用 `cellPos + 1` 建 CellSelection，那是单元格**内部**的位置：
 * `CellSelection` 的构造要 `node(-1)` 拿表，而解析到单元格内部后 `node(-1)`
 * 变成 `tableRow`，`TableMap.get` 抛 "Not a table node: tableRow"。
 * `dispatchShortcut` 的 `catch` 把它记成「已消费」—— 于是按键被吃掉、表格一个字
 * 没变，正是本仓库反复出现的「按了没反应」。位置必须是**行级**的 `cellPos`。
 */
test('Alt+← / Alt+→ 真的换列（位置是行级，不是格内）', () => {
  const open3 = () => open('| a | b | c |\n|---|---|---|\n| 1 | 2 | 3 |\n');
  const caretIn = (editor, text) => {
    let pos = -1;
    editor.state.doc.descendants((node, nodePos) => {
      if (pos < 0 && node.isText && node.text === text) pos = nodePos;
      return true;
    });
    if (pos < 0) throw new Error(`前置条件：找不到单元格 ${text}`);
    editor.commands.setTextSelection(pos + 1);
  };

  const right = open3();
  caretIn(right, 'a');
  const rightEvent = press(right, 'Alt+ArrowRight');
  const afterRight = right.getMarkdown();
  right.destroy();
  assert.equal(rightEvent.defaultPrevented, true, 'Alt+→ 必须被认领');
  assert.match(afterRight, /\| b\s+\| a\s+\| c\s+\|/, `Alt+→ 没换列：${JSON.stringify(afterRight)}`);

  const left = open3();
  caretIn(left, 'b');
  const leftEvent = press(left, 'Alt+ArrowLeft');
  const afterLeft = left.getMarkdown();
  left.destroy();
  assert.equal(leftEvent.defaultPrevented, true, 'Alt+← 必须被认领');
  assert.match(afterLeft, /\| b\s+\| a\s+\| c\s+\|/, `Alt+← 没换列：${JSON.stringify(afterLeft)}`);
});

/**
 * 回归：`dispatchShortcut` 把「绑定拒绝了」和「绑定执行了」混为一谈。
 *
 * `Ctrl+Enter` 在表格外必须**留给编辑器**（那里它是硬换行）。旧实现先
 * `preventDefault()` 再跑绑定，绑定返回 false 时按键已经被吃掉 —— 换行不会发生，
 * 用户看到的是「按了 Ctrl+Enter 什么都没发生」。现在的判据是：绑定返回 false
 * = 这个键不归我们管，一律不 preventDefault。
 */
test('绑定拒绝执行时要把按键还给编辑器，而不是吃掉它', () => {
  // Ctrl+Enter 在表格外：本扩展的绑定拒绝执行（表格外的 Ctrl+Enter 不是它的），
  // 于是不 preventDefault；随后编辑器自己的 Mod-Enter 把它当硬换行处理。
  // 旧实现先 preventDefault 再跑绑定，这一下就把硬换行吃掉了。
  const hardBreak = run('Ctrl+Enter', '示例文本', false);
  // A hard break serializes as a backslash-newline or two trailing spaces.
  assert.match(hardBreak.markdown, /\n/, `Ctrl+Enter 应在编辑器里留下硬换行：${JSON.stringify(hardBreak.markdown)}`);

  // Ctrl+- 不在标题里：绑定拒绝，编辑器也没有对应命令 —— 按键必须原样放行。
  const declined = run('Ctrl+-', '段落文字', false);
  assert.equal(declined.prevented, false, '绑定拒绝时不该 preventDefault');
  assert.equal(declined.markdown, '段落文字');
});

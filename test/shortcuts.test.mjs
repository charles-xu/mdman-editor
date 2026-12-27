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
  toggleSidebar: () => hostCalls.push('toggleSidebar'),
};
const modes = [];

function open(content, extra = {}, settingsExtra = {}) {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const editor = createEditor(el, { mermaidTheme: 'default', mermaidLook: 'classic', ...settingsExtra }, {
    onDocumentChanged: () => {},
    onLinkClick: () => {},
    host,
    toggleFocusMode: () => modes.push('focus'),
    toggleTypewriterMode: () => modes.push('typewriter'),
    ...extra,
  });
  // 没有灌内容时编辑器是空文档，相关断言会失去意义。
  if (content !== undefined) {
    editor.commands.setContent(content, { contentType: 'markdown', emitUpdate: false });
  }
  return editor;
}

/** Press a Windows/Linux chord in the canonical Ctrl+... form. */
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

// ---- 默认快捷键行为对照 ------------------------------------------------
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
  results.push({ 键位: chord, 结果: aligned ? '✓' : '✗', 实际: markdown.trim(), 期望: expected, 已消费: prevented });
}

test('快捷键对照必须全部一致', () => {
  console.table(results);
  const bad = results.filter(row => row['结果'] !== '✓');
  assert.deepEqual(bad, [], `${bad.length} 条快捷键不一致`);
});

test('快捷键无重复，且 README 记录了每一条绑定', async () => {
  const { readFileSync } = await import('node:fs');
  const { SHORTCUT_BINDINGS } = await import('../dist/test/shortcuts.js');
  const keys = SHORTCUT_BINDINGS.map(b => b.keys);
  const labels = SHORTCUT_BINDINGS.map(b => b.shortcut);
  assert.equal(new Set(keys).size, keys.length, `存在重复键位：${keys.join(', ')}`);
  assert.equal(new Set(labels).size, labels.length, `存在重复快捷键文本：${labels.join(', ')}`);
  const readmeRaw = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  // README 里方向键用箭头符号；统一后再逐条核对。行内代码写作 `Ctrl+Shift+\``（转义了反引号），单独认。
  const arrows = text => text
    .replace(/←/g, 'Left')
    .replace(/→/g, 'Right')
    .replace(/↑/g, 'Up')
    .replace(/↓/g, 'Down');
  const readme = arrows(readmeRaw);
  const hasInReadme = b =>
    b.shortcut === 'Ctrl+Shift+`'
      ? (readme.includes('Ctrl+Shift+`') || readme.includes('Ctrl+Shift+\\`'))
      : readme.includes(arrows(b.shortcut));
  const missing = SHORTCUT_BINDINGS
    .filter(b => !/^Ctrl\+[2-5]$/.test(b.shortcut)) // 标题 2~5 在 README 里用 `Ctrl+1` ~ `Ctrl+6` 表示
    .filter(b => !hasInReadme(b))
    .map(b => `${b.shortcut} (${b.label})`);
  assert.deepEqual(missing, [], `README 缺少这些快捷键的记录：${missing.join(', ')}`);
});

test('每个绑定都有唯一语义动作 ID，README 与 package.json 全部记录', async () => {
  const { readFileSync } = await import('node:fs');
  const { SHORTCUT_BINDINGS, bindingId } = await import('../dist/test/shortcuts.js');
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const desc = pkg.contributes.configuration.properties['mdman.shortcuts'].markdownDescription;
  const ids = SHORTCUT_BINDINGS.map(bindingId);
  assert.equal(new Set(ids).size, ids.length, `动作 ID 重复：${ids.join(', ')}`);
  for (const id of ids) {
    assert.ok(!/^(Mod|Alt|F\d)/.test(id), `动作 ID 应为语义名：${id}`);
    assert.ok(readme.includes(`\`${id}\``), `README 缺少动作 ID ${id}`);
    assert.ok(desc.includes(`\`${id}\``), `package.json 缺少动作 ID ${id}`);
  }
});

test('Ctrl+T 插入表格、Ctrl+Shift+N 插入公式块、Ctrl+Shift+M 插入 Mermaid 图表', () => {
  const table = run('Ctrl+T', '示例文本', false);
  assert.match(table.markdown, /\|/, `Ctrl+T 没插入表格: ${table.markdown}`);
  const math = run('Ctrl+Shift+N', '示例文本', false);
  assert.match(math.markdown, /\$\$/, `Ctrl+Shift+N 没插入公式块: ${math.markdown}`);
  const mermaid = run('Ctrl+Shift+M', '示例文本', false);
  assert.match(mermaid.markdown, /```mermaid/, `Ctrl+Shift+M 没插入图表: ${mermaid.markdown}`);
  assert.match(mermaid.markdown, /graph LR/, '应带示例内容');
});

/**
 * 标题级别的升降，**光标在标题里**（不是全选）。
 *
 * `headingLevel()` 必须用两参 `isActive('heading', { level })`：TipTap 3 里对象
 * 形式会静默失效（name 传成 null，匹配不到任何节点），两个命令都会变成「按了、
 * 也消费了按键、什么都没改」。全选式选区覆盖整篇文档，测不出这个问题；所以这里
 * 必须把光标真放进标题里。
 */
/**
 * 把光标放进文档**第一个块**的末尾，再按键。
 *
 * 不要求第一个块必须是标题：`Ctrl+=` 在段落上要变成 H1，那一条本来就没有标题可找。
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

test('Ctrl+] / Ctrl+[ 真的缩进列表项', () => {
  // 守卫必须问 `bulletList` / `orderedList` / `taskList`，schema 里没有名为 `list`
  // 的节点；`isActive('list')` 对未知名字返回 false 且不报错，缩进键会静默变成空操作。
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

test('Ctrl+Alt+R 切换只读预览：只读时编辑快捷键被拦截', () => {
  let readOnly = false;
  let toggles = 0;
  const editor = open('示例文本', {
    toggleReadOnly: () => { toggles += 1; readOnly = !readOnly; },
    isReadOnly: () => readOnly,
  });
  editor.commands.focus('end');
  editor.commands.selectAll();
  press(editor, 'Ctrl+Alt+R');
  assert.equal(toggles, 1, 'Ctrl+Alt+R 应触发只读切换');

  const blocked = press(editor, 'Ctrl+B');
  assert.equal(blocked.defaultPrevented, true, '只读时编辑快捷键应被消费');
  assert.equal(editor.getMarkdown().trim(), '示例文本', '只读时文档不应被修改');

  press(editor, 'Ctrl+Alt+R');
  assert.equal(toggles, 2, '再按一次退出只读');
  press(editor, 'Ctrl+B');
  assert.equal(editor.getMarkdown().trim(), '**示例文本**', '退出只读后编辑快捷键恢复');
  editor.destroy();
});

test('Ctrl+Alt+↑ / Ctrl+Alt+↓ 也可跳到文首与文末', () => {
  const editor = open('第一段\n\n第二段\n\n第三段\n');
  editor.commands.focus('start');
  const start = editor.state.selection.from;
  editor.commands.focus('end');
  const end = editor.state.selection.from;

  const up = press(editor, 'Ctrl+Alt+ArrowUp');
  assert.equal(up.defaultPrevented, true, 'Ctrl+Alt+↑ 必须被认领');
  assert.equal(editor.state.selection.from, start, 'Ctrl+Alt+↑ 应跳到文首');
  const down = press(editor, 'Ctrl+Alt+ArrowDown');
  assert.equal(down.defaultPrevented, true, 'Ctrl+Alt+↓ 必须被认领');
  assert.equal(editor.state.selection.from, end, 'Ctrl+Alt+↓ 应跳到文末');
  editor.destroy();
});

test('Ctrl+Home / Ctrl+End 跳到文首与文末', () => {
  const editor = open('第一段\n\n第二段\n\n第三段\n');
  editor.commands.focus('start');
  const start = editor.state.selection.from;
  editor.commands.focus('end');
  const end = editor.state.selection.from;

  press(editor, 'Ctrl+Home');
  assert.equal(editor.state.selection.from, start, 'Ctrl+Home 应跳到文首');
  assert.equal(editor.state.selection.empty, true, '光标应为空选区');
  press(editor, 'Ctrl+End');
  assert.equal(editor.state.selection.from, end, 'Ctrl+End 应跳到文末');
  assert.equal(editor.state.selection.empty, true, '光标应为空选区');
  editor.destroy();

  const fromStart = open('第一段\n\n第二段\n');
  const ev = press(fromStart, 'Ctrl+End');
  assert.equal(ev.defaultPrevented, true, 'Ctrl+End 必须被认领');
  fromStart.destroy();
});

test('需要宿主参与的快捷键会转发，而不是静默失效', () => {
  hostCalls.length = 0;
  run('Ctrl+K', '示例文本');
  run('Ctrl+Shift+I', '示例文本', false);
  run('Ctrl+/', '示例文本', false);
  run('Ctrl+Shift+L', '示例文本', false);
  assert.deepEqual(hostCalls, ['editLink', 'insertImage', 'toggleSourceMode', 'toggleSidebar']);
});

test('F8 / F9 切模式', () => {
  modes.length = 0;
  run('F8', '示例文本', false);
  run('F9', '示例文本', false);
  assert.deepEqual(modes, ['focus', 'typewriter']);
});

test('Ctrl+Alt+H 切换工具栏显隐', () => {
  let toggled = 0;
  const editor = open('示例文本', { toggleToolbar: () => { toggled += 1; } });
  const event = press(editor, 'Ctrl+Alt+H');
  assert.equal(event.defaultPrevented, true, 'Ctrl+Alt+H 必须被认领');
  assert.equal(toggled, 1, '应调用 toggleToolbar');
  editor.destroy();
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

test('Alt+↑ / Alt+↓ 在表格内移动行，表格外仍移动块', () => {
  const openT = () => open('| 表头 | 乙 |\n| --- | --- |\n| 第一行 | A |\n| 第二行 | B |\n');
  const caretIn = (editor, text) => {
    let pos = -1;
    editor.state.doc.descendants((node, nodePos) => {
      if (pos < 0 && node.isText && node.text.includes(text)) pos = nodePos;
      return true;
    });
    assert.ok(pos >= 0, `找不到文字：${text}`);
    editor.commands.setTextSelection(pos + 1);
  };

  const up = openT();
  caretIn(up, '第二行');
  const upEvent = press(up, 'Alt+ArrowUp');
  assert.equal(upEvent.defaultPrevented, true, 'Alt+↑ 必须被认领');
  assert.match(up.getMarkdown(), /\| 第二行 \| B\s+\|\n\| 第一行 \| A\s+\|/, '第二行应移到第一行上方');
  up.destroy();

  const down = openT();
  caretIn(down, '第一行');
  const downEvent = press(down, 'Alt+ArrowDown');
  assert.equal(downEvent.defaultPrevented, true, 'Alt+↓ 必须被认领');
  assert.match(down.getMarkdown(), /\| 第二行 \| B\s+\|\n\| 第一行 \| A\s+\|/, '第一行应移到第二行下方');
  down.destroy();

  const block = open('段落一\n\n段落二\n');
  caretIn(block, '段落二');
  press(block, 'Alt+ArrowUp');
  assert.match(block.getMarkdown(), /段落二\n\n段落一/, '表格外 Alt+↑ 仍应移动块');
  block.destroy();
});

test('Alt+↑ / Alt+↓ 移动选中的多块、多行与同级列表项', () => {
  const find = (editor, text) => {
    let pos = -1;
    editor.state.doc.descendants((node, nodePos) => {
      if (pos < 0 && node.isText && node.text.includes(text)) pos = nodePos;
      return true;
    });
    assert.ok(pos >= 0, `找不到文字：${text}`);
    return pos;
  };
  const caretIn = (editor, text) => editor.commands.setTextSelection(find(editor, text) + 1);

  // 选中「段落二 + 段落三」整组上移
  const blocksUp = open('段落一\n\n段落二\n\n段落三\n');
  blocksUp.commands.setTextSelection({
    from: find(blocksUp, '段落二'),
    to: find(blocksUp, '段落三') + '段落三'.length,
  });
  press(blocksUp, 'Alt+ArrowUp');
  assert.equal(blocksUp.getMarkdown().trim(), '段落二\n\n段落三\n\n段落一', '选中的两段应整组上移');
  const selectedText = blocksUp.state.doc.textBetween(blocksUp.state.selection.from, blocksUp.state.selection.to);
  assert.match(selectedText, /段落二[\s\S]*段落三/, '选区应跟着被搬走的块走');
  blocksUp.destroy();

  // 选中「段落一 + 段落二」整组下移
  const blocksDown = open('段落一\n\n段落二\n\n段落三\n');
  blocksDown.commands.setTextSelection({
    from: find(blocksDown, '段落一'),
    to: find(blocksDown, '段落二') + '段落二'.length,
  });
  press(blocksDown, 'Alt+ArrowDown');
  assert.equal(blocksDown.getMarkdown().trim(), '段落三\n\n段落一\n\n段落二', '选中的两段应整组下移');
  blocksDown.destroy();

  // 列表项在同级 listItem 间移动
  const list = open('- 甲\n- 乙\n- 丙\n');
  caretIn(list, '乙');
  press(list, 'Alt+ArrowUp');
  assert.equal(list.getMarkdown().trim(), '- 乙\n- 甲\n- 丙', '列表项应在同级项间上移');
  list.destroy();

  // 表格里选中 B、C 两行，整组上移到 A 前
  const table = open('| H1 | H2 |\n| --- | --- |\n| A1 | A2 |\n| B1 | B2 |\n| C1 | C2 |\n');
  const cellPos = text => {
    const $p = table.state.doc.resolve(find(table, text));
    let d = $p.depth;
    while (d > 0 && !['tableCell', 'tableHeader'].includes($p.node(d).type.name)) d -= 1;
    return $p.before(d);
  };
  table.chain().setCellSelection({ anchorCell: cellPos('B1'), headCell: cellPos('C1') }).run();
  const ev = press(table, 'Alt+ArrowUp');
  assert.equal(ev.defaultPrevented, true);
  const rows = [];
  table.state.doc.descendants(node => {
    if (node.type.name === 'tableRow') rows.push(node.textContent);
    return true;
  });
  assert.deepEqual(rows, ['H1H2', 'B1B2', 'C1C2', 'A1A2'], '选中的两行应整组上移');
  assert.match(table.state.selection.constructor.name, /CellSelection/i, '移动后仍应保持多行选区');
  table.destroy();
});

/**
 * 表格列左移 / 右移必须真正移动列：`CellSelection` 必须用**行级**的 `cellPos` 构造。
 * 传 `cellPos + 1`（单元格内部位置）时，`node(-1)` 解析到 `tableRow` 而不是表，
 * `TableMap.get` 抛错；`dispatchShortcut` 会把它当成「已消费」，结果是按键被吃掉、
 * 表格没有任何变化。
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
 * `dispatchShortcut` 必须区分「绑定拒绝了」和「绑定执行了」。
 *
 * `Ctrl+Enter` 在表格外必须**留给编辑器**（那里它是硬换行）：绑定返回 false
 * 时不能 `preventDefault()`，否则换行不会发生，用户看到的是「按了 Ctrl+Enter
 * 什么都没发生」。判据：绑定返回 false = 这个键不归我们管，一律不 preventDefault。
 */
test('绑定拒绝执行时要把按键还给编辑器，而不是吃掉它', () => {
  // Ctrl+Enter 在表格外：本扩展的绑定拒绝执行（表格外的 Ctrl+Enter 不是它的），
  // 于是不 preventDefault；随后编辑器自己的 Mod-Enter 把它当硬换行处理。
  const hardBreak = run('Ctrl+Enter', '示例文本', false);
  // A hard break serializes as a backslash-newline or two trailing spaces.
  assert.match(hardBreak.markdown, /\n/, `Ctrl+Enter 应在编辑器里留下硬换行：${JSON.stringify(hardBreak.markdown)}`);

  // Ctrl+- 不在标题里：绑定拒绝，编辑器也没有对应命令 —— 按键必须原样放行。
  const declined = run('Ctrl+-', '段落文字', false);
  assert.equal(declined.prevented, false, '绑定拒绝时不该 preventDefault');
  assert.equal(declined.markdown, '段落文字');
});

test('自定义快捷键（mdman.shortcuts）：覆盖默认、禁用、拒绝系统默认键与重复键', async () => {
  const { configureShortcuts, lookupBinding, shortcutLabelFor, normalizeShortcut, SHORTCUT_BINDINGS } =
    await import('../dist/test/shortcuts.js');
  const bullet = SHORTCUT_BINDINGS.find(b => b.keys === 'Mod+Shift+]');

  configureShortcuts({});
  assert.equal(lookupBinding('Mod+Shift+]')?.label, '无序列表');

  // 合法覆盖
  assert.deepEqual(configureShortcuts({ bulletList: 'Ctrl+Shift+9' }), []);
  assert.equal(lookupBinding('Mod+Shift+9')?.label, '无序列表');
  assert.equal(lookupBinding('Mod+Shift+]'), undefined, '默认键位应失效');
  assert.equal(shortcutLabelFor(bullet), 'Ctrl+Shift+9');

  // 与系统/编辑器默认快捷键冲突：复制、粘贴、替换、保存等一律拒绝
  for (const reserved of ['Ctrl+C', 'Ctrl+V', 'Ctrl+F', 'Ctrl+H', 'Ctrl+S', 'Ctrl+Shift+V']) {
    const warnings = configureShortcuts({ bulletList: reserved });
    assert.equal(warnings.length, 1, `${reserved} 应被拒绝`);
    assert.match(warnings[0], /默认快捷键冲突/);
    assert.equal(lookupBinding('Mod+Shift+]')?.label, '无序列表', `${reserved} 被拒绝后应回退默认`);
  }

  // 与本插件其他动作重复也拒绝
  const dup = configureShortcuts({ bulletList: 'Ctrl+Shift+[' });
  assert.equal(dup.length, 1);
  assert.match(dup[0], /重复/);
  assert.equal(lookupBinding('Mod+Shift+]')?.label, '无序列表');

  // 空字符串 = 禁用
  assert.deepEqual(configureShortcuts({ bulletList: '' }), []);
  assert.equal(lookupBinding('Mod+Shift+]'), undefined);
  assert.equal(shortcutLabelFor(bullet), '');

  // 主工具栏提示用的文本跟着自定义键位走（公式块 / 隐藏工具栏等）
  const math = SHORTCUT_BINDINGS.find(b => b.keys === 'Mod+Shift+N');
  const hide = SHORTCUT_BINDINGS.find(b => b.keys === 'Mod+Alt+H');
  configureShortcuts({ blockMath: 'Ctrl+Shift+U', toggleToolbar: 'Ctrl+Alt+J' });
  assert.equal(shortcutLabelFor(math), 'Ctrl+Shift+U');
  assert.equal(shortcutLabelFor(hide), 'Ctrl+Alt+J');

  // 规范化：接受 Ctrl / Mod / 箭头符号
  assert.equal(normalizeShortcut('Ctrl+Alt+B'), 'Mod+Alt+B');
  assert.equal(normalizeShortcut('mod+shift+9'), 'Mod+Shift+9');
  assert.equal(normalizeShortcut('Ctrl+Shift+]'), 'Mod+Shift+]');
  assert.equal(normalizeShortcut('Alt+↑'), 'Alt+ArrowUp');
  assert.equal(normalizeShortcut('Alt+Shift+%'), 'Alt+Shift+5', 'Shift+5 上报的 % 应折叠回数字键');
  assert.equal(normalizeShortcut(''), '');
  assert.equal(normalizeShortcut('Ctrl+Nope'), null);
  configureShortcuts({});
});

test('编辑器读取自定义快捷键：新键生效，旧键不再触发', () => {
  const editor = open('示例文本', {}, { shortcuts: { bulletList: 'Ctrl+Shift+9' } });
  editor.commands.focus('end');
  editor.commands.selectAll();
  const oldEvent = press(editor, 'Ctrl+Shift+]');
  assert.equal(oldEvent.defaultPrevented, false, '默认键位已被覆盖，不应再被认领');
  assert.doesNotMatch(editor.getMarkdown(), /^- 示例文本/m);

  const newEvent = press(editor, 'Ctrl+Shift+9');
  assert.equal(newEvent.defaultPrevented, true, '新键位应被认领');
  assert.match(editor.getMarkdown(), /- 示例文本/, '新键位应触发无序列表');
  editor.destroy();
});

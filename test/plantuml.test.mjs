import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dom, openTestEditor } from './fixtures/editor.mjs';
const { filterSlashItems, SLASH_ITEMS } = await import('../dist/test/slashMenu.js');
const { extractFigures } = await import('../dist/test/figures.js');
const { SHORTCUT_BINDINGS } = await import('../dist/test/shortcuts.js');

const open = content => openTestEditor(content);

function press(editor, chord) {
  const parts = chord.split('+');
  const key = parts[parts.length - 1];
  const mods = parts.slice(0, -1);
  const event = new dom.window.KeyboardEvent('keydown', {
    key: key.toLowerCase(),
    code: `Key${key.toUpperCase()}`,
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

const sample = [
  '```plantuml',
  '@startuml',
  'Alice -> Bob : 你好',
  '@enduml',
  '```',
].join('\n');

test('plantuml 围栏解析成 plantuml 节点，往返字节不变', () => {
  const editor = open(sample + '\n');
  const types = [];
  editor.state.doc.descendants(node => { types.push(node.type.name); });
  assert.ok(types.includes('plantuml'), `文档里应有 plantuml 节点：${types.join(', ')}`);
  assert.equal(editor.getMarkdown().trim(), sample);
  editor.destroy();
});

test('puml 别名同样识别，语言标记原样保留', () => {
  const md = ['```puml', '@startuml', 'A -> B : hi', '@enduml', '```'].join('\n');
  const editor = open(md + '\n');
  let found = false;
  editor.state.doc.descendants(node => { if (node.type.name === 'plantuml') found = true; });
  assert.ok(found, 'puml 围栏应解析成 plantuml 节点');
  assert.equal(editor.getMarkdown().trim(), md);
  editor.destroy();
});

test('普通代码围栏不会被当成 PlantUML', () => {
  const md = ['```text', '@startuml', 'A -> B : hi', '@enduml', '```'].join('\n');
  const editor = open(md + '\n');
  const types = [];
  editor.state.doc.descendants(node => { types.push(node.type.name); });
  assert.ok(!types.includes('plantuml'), 'text 围栏不应成为 plantuml 节点');
  assert.equal(editor.getMarkdown().trim(), md);
  editor.destroy();
});

test('Ctrl+Shift+U 插入带示例内容的 PlantUML 图块', () => {
  const editor = open('示例文本\n');
  editor.commands.focus('end');
  const event = press(editor, 'Ctrl+Shift+U');
  assert.equal(event.defaultPrevented, true, '快捷键应被认领');
  const markdown = editor.getMarkdown();
  assert.match(markdown, /```plantuml/);
  assert.match(markdown, /@startuml/);
  assert.match(markdown, /@enduml/);
  editor.destroy();
});

test('快捷键绑定登记为 plantuml / PlantUML / Ctrl+Shift+U', () => {
  const binding = SHORTCUT_BINDINGS.find(b => b.keys === 'Mod+Shift+U');
  assert.ok(binding, '缺少 Mod+Shift+U 绑定');
  assert.equal(binding.label, 'PlantUML');
  assert.equal(binding.shortcut, 'Ctrl+Shift+U');
});

test('斜杠菜单有 PlantUML 项，可按英文关键字过滤', () => {
  const item = SLASH_ITEMS.find(i => i.id === 'plantuml');
  assert.ok(item, 'SLASH_ITEMS 缺少 plantuml');
  assert.equal(item.label, 'PlantUML 图');
  assert.equal(item.group, '图表');
  assert.equal(item.hint, '```plantuml');
  assert.equal(filterSlashItems('plantuml')[0].id, 'plantuml');
  assert.equal(filterSlashItems('puml')[0].id, 'plantuml');
});

test('侧栏图表索引把 PlantUML 计为图，摘要跳过 @startuml/@enduml 与注释', () => {
  const md = [
    '# 时序',
    '',
    '```plantuml',
    "' 注释",
    '@startuml',
    'Alice -> Bob : 你好',
    '@enduml',
    '```',
  ].join('\n');
  const figures = extractFigures(md);
  assert.deepEqual(figures, [
    { kind: 'figure', line: 2, detail: 'Alice -> Bob : 你好' },
  ]);
});

test('构建产物里的 PlantUML 引擎 chunk 必须是合法 JS（不能压坏 TeaVM 标签语句）', async () => {
  const metaPath = fileURLToPath(new URL('../dist/meta.json', import.meta.url));
  if (!existsSync(metaPath)) return; // 还没构建 webview 时跳过
  const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
  const chunk = Object.keys(meta.outputs).find(
    file => (meta.outputs[file].inputs || {})['node_modules/@plantuml/core/plantuml.js']
  );
  assert.ok(chunk, '构建产物里找不到 PlantUML 引擎 chunk');
  const mod = await import(pathToFileURL(path.resolve(path.dirname(metaPath), '..', chunk)).href);
  assert.equal(typeof mod.renderToString, 'function', '引擎 chunk 应导出 renderToString');
});

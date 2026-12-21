import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from './fixtures/jsdom.mjs';

const dom = installDom();

const { createEditor } = await import('../dist/test/realEditor.js');
const { parseFootnoteDefinition, findFootnoteRefs, renderDefinition, numberFootnotes } =
  await import('../dist/test/footnotes.js');

// ---- 纯函数 -----------------------------------------------------------

test('解析脚注定义', () => {
  const parsed = parseFootnoteDefinition('[^1]: 第一个脚注\n');
  assert.equal(parsed.id, '1');
  assert.equal(parsed.body, '第一个脚注');
});

test('缩进的续行归入同一条定义', () => {
  const parsed = parseFootnoteDefinition('[^gb39786]: 依据国标\n    第二行说明\n    第三行\n');
  assert.equal(parsed.id, 'gb39786');
  assert.equal(parsed.body, '依据国标\n第二行说明\n第三行');
});

test('链接引用定义不能被误认成脚注', () => {
  // 这是最容易搞混的一对：`[id]: url` 是 marked 的原生 def token。
  assert.equal(parseFootnoteDefinition('[ref1]: https://example.com\n'), null);
  assert.equal(parseFootnoteDefinition('[^ref1]: https://example.com\n')?.id, 'ref1');
});

test('引用标记识别', () => {
  assert.deepEqual(findFootnoteRefs('[^1]').map(item => item.id), ['1']);
  assert.deepEqual(findFootnoteRefs('[^gb39786]后续').map(item => item.id), ['gb39786']);
  assert.deepEqual(findFootnoteRefs('[1] 普通引用'), []);
  // 一行里多个引用，偏移必须各自准确
  const many = findFootnoteRefs('甲[^a]乙[^b]');
  assert.deepEqual(many.map(item => item.id), ['a', 'b']);
  assert.deepEqual(many.map(item => item.from), [1, 6]);
});

/**
 * marked 没有脚注，会把 `[^b]: 第二` 注册成链接定义，于是正文里的 `[^b]`
 * 被解析成快捷引用链接：文本变成带 link mark 的 `^b`。
 * 不管它，导出里就会出现 `[^b](第二)` 这种假链接。
 */
test('被 marked 误解析成快捷链接的脚注能被识别', () => {
  const editor = open('甲[^b]乙[^a]丙[^c]。\n\n[^c]: 第三\n[^a]: 第一\n[^b]: 第二\n');
  const out = editor.getMarkdown();
  const json = JSON.stringify(editor.getJSON());
  editor.destroy();
  assert.ok(!out.includes('(第二)'), `假链接没清掉：${out}`);
  assert.ok(!out.includes('(第一)'), `假链接没清掉：${out}`);
  assert.ok(json.includes('"footnoteRef"'), `引用没变成节点：${json.slice(0, 400)}`);
});

test('普通快捷引用链接不受影响', () => {
  const editor = open('见 [规范]。\n\n[规范]: https://example.com\n');
  const out = editor.getMarkdown();
  const json = JSON.stringify(editor.getJSON());
  editor.destroy();
  assert.ok(!json.includes('footnoteRef'), `正常链接被误转成脚注：${out}`);
  assert.ok(out.includes('https://example.com'), `链接目标丢了：${out}`);
});

test('序列化多行定义要缩进续行', () => {
  const out = renderDefinition('1', '第一行\n第二行');
  assert.equal(out, '[^1]: 第一行\n    第二行');
  assert.equal(renderDefinition('a', '单行'), '[^a]: 单行');
});

test('编号按首次引用顺序，不是定义顺序', () => {
  const editor = open(
    '甲[^b]乙[^a]丙[^c]。\n\n[^c]: 第三\n[^a]: 第一\n[^b]: 第二\n'
  );
  const numbers = numberFootnotes(editor.state.doc);
  // 引用顺序是 b, a, c
  assert.equal(numbers.get('b'), 1);
  assert.equal(numbers.get('a'), 2);
  assert.equal(numbers.get('c'), 3);
  editor.destroy();
});

test('从未被引用的定义也拿到编号，而不是隐身', () => {
  const editor = open('正文[^x]。\n\n[^x]: 用到了\n[^orphan]: 没用到\n');
  const numbers = numberFootnotes(editor.state.doc);
  assert.equal(numbers.get('x'), 1);
  assert.equal(numbers.get('orphan'), 2, '孤立定义必须可见可删，不能被静默丢弃');
  editor.destroy();
});

// ---- 端到端 -----------------------------------------------------------

function open(content) {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const editor = createEditor(el, { mermaidTheme: 'default', mermaidLook: 'classic' }, {
    onDocumentChanged: () => {},
    onLinkClick: () => {},
  });
  if (content !== undefined) {
    editor.commands.setContent(content, { contentType: 'markdown', emitUpdate: false });
  }
  return editor;
}

test('打开含脚注的文件：生成真节点而不是纯文本', () => {
  const editor = open('配置必须轮换[^1]，详见规范[^gb39786]。\n\n[^1]: 周期不超过一年\n[^gb39786]: ISO 9001-2015\n');
  const json = JSON.stringify(editor.getJSON());
  assert.ok(json.includes('"footnoteRef"'), `引用没变成节点：${json}`);
  assert.ok(json.includes('"footnoteDef"'), `定义没变成节点：${json}`);
  editor.destroy();
});

test('脚注往返保真：序列化再解析结果不变', () => {
  const source = '配置必须轮换[^1]，详见规范[^gb39786]。\n\n[^1]: 周期不超过一年\n[^gb39786]: ISO 9001-2015\n';
  const first = open(source);
  const once = first.getMarkdown();
  first.destroy();

  const second = open(once);
  const twice = second.getMarkdown();
  second.destroy();

  assert.equal(twice, once, `不幂等：\n第一次 ${JSON.stringify(once)}\n第二次 ${JSON.stringify(twice)}`);
  for (const needle of ['[^1]', '[^gb39786]', '周期不超过一年', 'ISO 9001-2015']) {
    assert.ok(once.includes(needle), `序列化丢了 ${needle}：${once}`);
  }
});

test('脚注体内的行内格式保住', () => {
  const editor = open('正文[^1]。\n\n[^1]: 见 **ISO 9001** 与 `AES`\n');
  const out = editor.getMarkdown();
  editor.destroy();
  assert.ok(out.includes('**ISO 9001**'), `粗体丢了：${out}`);
  assert.ok(out.includes('`AES`'), `行内代码丢了：${out}`);
});

test('链接引用定义不被脚注误抢', () => {
  // marked 会把 `[ref1]: url` 解析成链接定义并就地展开到引用处，所以定义行
  // 本身不出现在输出里是正常的——要验的是链接目标没丢、也没被当成脚注。
  const editor = open('见 [规范][ref1]。\n\n[ref1]: https://example.com\n');
  const out = editor.getMarkdown();
  const json = JSON.stringify(editor.getJSON());
  editor.destroy();
  assert.ok(!json.includes('footnoteDef'), `链接定义被误转成脚注：${out}`);
  assert.ok(out.includes('https://example.com'), `链接目标丢了：${out}`);
});

test('斜杠菜单插入脚注得到真节点与配对定义', async () => {
  const { SLASH_ITEMS } = await import('../dist/test/slashMenu.js');
  const item = SLASH_ITEMS.find(entry => entry.id === 'footnote');
  assert.ok(item, '斜杠菜单里要有脚注');
  const editor = open('正文段落');
  editor.commands.focus('end');
  item.run(editor);
  const json = JSON.stringify(editor.getJSON());
  const out = editor.getMarkdown();
  editor.destroy();
  assert.ok(json.includes('"footnoteRef"'), `没插入引用节点：${out}`);
  assert.ok(json.includes('"footnoteDef"'), `没插入定义块：${out}`);
  assert.match(out, /\[\^1\][\s\S]*\[\^1\]: /, `序列化不成对：${out}`);
});

test('连续插入两次脚注，id 不重复', async () => {
  const { SLASH_ITEMS } = await import('../dist/test/slashMenu.js');
  const item = SLASH_ITEMS.find(entry => entry.id === 'footnote');
  const editor = open('正文');
  editor.commands.focus('end');
  item.run(editor);
  editor.commands.focus('start');
  item.run(editor);
  const out = editor.getMarkdown();
  editor.destroy();
  assert.ok(out.includes('[^1]') && out.includes('[^2]'), `id 重复或没递增：${out}`);
});

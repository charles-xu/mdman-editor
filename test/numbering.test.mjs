import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyNumbering, computeNumbers, hasLeadingNumber, numberedScratchPath,
} from '../dist/test/numbering.js';

const H = (level, text, line) => ({ level, text, line });

test('三级编号 1 / 1.1 / 1.1.1', () => {
  const numbers = computeNumbers([
    H(1, '范围', 0),
    H(2, '术语', 2),
    H(3, '索引', 4),
    H(2, '要求', 6),
    H(1, '附录', 8),
  ]);
  assert.deepEqual(numbers, ['1', '1.1', '1.1.1', '1.2', '2']);
});

test('文档主标题不参与编号', () => {
  const numbers = computeNumbers([
    H(1, '系统设计规范', 0),
    H(2, '范围', 2),
    H(2, '术语', 4),
  ]);
  assert.deepEqual(numbers, [null, '1', '2']);
});

test('从二级标题开始的文档照样从 1 起', () => {
  const numbers = computeNumbers([
    H(2, '范围', 0),
    H(3, '适用', 2),
    H(2, '要求', 4),
  ]);
  assert.deepEqual(numbers, ['1', '1.1', '2']);
});

test('跳级写 0，与 Typora 一致', () => {
  const numbers = computeNumbers([
    H(1, 'A', 0),
    H(3, 'C', 2),
    H(1, 'B', 4),
    H(3, 'D', 6),
  ]);
  assert.deepEqual(numbers, ['1', '1.0.1', '2', '2.0.1']);
});

test('已带编号的标题不重复加', () => {
  assert.ok(hasLeadingNumber('6.9 数据备份流程'));
  assert.ok(hasLeadingNumber('1 范围'));
  assert.ok(hasLeadingNumber('第3章 术语'));
  assert.ok(hasLeadingNumber('三、要求'));
  assert.ok(hasLeadingNumber('(2) 附录'));
  assert.equal(hasLeadingNumber('数据备份流程'), false);
  assert.equal(hasLeadingNumber('1.5 倍行距是参数'), true, '这种歧义行宁可跳过也不加错号');
});

test('applyNumbering 只改标题行', () => {
  const md = ['# 规范', '', '## 范围', '', '正文内容。', '', '### 细则', '', '## 附录'].join('\n');
  const result = applyNumbering(md, 'auto');
  const lines = result.markdown.split('\n');
  assert.equal(lines[0], '# 规范', '主标题不加号');
  assert.equal(lines[2], '## 1 范围');
  assert.equal(lines[4], '正文内容。', '正文不能被碰');
  assert.equal(lines[6], '### 1.1 细则');
  assert.equal(lines[8], '## 2 附录');
  assert.equal(result.numbered, 3);
});

test('关闭时原样返回', () => {
  const md = '# 规范\n\n## 范围\n';
  const result = applyNumbering(md, 'off');
  assert.equal(result.markdown, md);
  assert.equal(result.changed, false);
});

test('已有编号的标题保持不动并计数', () => {
  const md = ['## 1 范围', '', '## 术语', '', '## 要求'].join('\n');
  const result = applyNumbering(md, 'auto');
  const lines = result.markdown.split('\n');
  assert.equal(lines[0], '## 1 范围', '已有号不能被覆盖成两个号');
  assert.equal(result.alreadyNumbered, 1);
});

test('代码块里的 # 不是标题', () => {
  const md = ['# 规范', '', '## 范围', '', '```md', '# 这是示例不是标题', '```', '', '## 要求'].join('\n');
  const result = applyNumbering(md, 'auto');
  assert.ok(result.markdown.includes('# 这是示例不是标题'), '代码块内容被改了');
  assert.equal(result.numbered, 2, `只应编号两个真标题：${result.markdown}`);
});

test('preview 能给人核对', () => {
  const result = applyNumbering('# 规范\n\n## 范围\n', 'auto');
  assert.deepEqual(result.preview, [{ line: 2, before: '## 范围', after: '## 1 范围' }]);
});

test('临时文件与源同目录，否则图片相对路径全断', () => {
  const path = numberedScratchPath('/docs/规范.md');
  assert.equal(path, '/docs/.规范.numbered.mdtxt');
  assert.ok(path.startsWith('/docs/'), '必须落在源文件所在目录');
});

test('CRLF 文档不被改成 LF', () => {
  const md = '# 规范\r\n\r\n## 范围\r\n';
  const result = applyNumbering(md, 'auto');
  assert.ok(result.markdown.includes('\r\n'), '行尾被悄悄归一化了');
});

test('空标题不占编号', () => {
  const numbers = computeNumbers([
    H(1, '规范', 0),
    H(2, '', 2),
    H(2, '范围', 4),
  ]);
  assert.deepEqual(numbers, [null, null, '1'], 'H1 是主标题不编号，空标题被跳过，H2 从 1 起');
});

test('setext 标题也编号，与编辑区/大纲同口径', () => {
  const md = ['规范', '====', '', '范围', '----', '', '正文', ''].join('\n');
  const result = applyNumbering(md, 'auto');
  assert.equal(result.markdown, ['规范', '====', '', '1 范围', '----', '', '正文', ''].join('\n'));
  assert.equal(result.numbered, 1);
});

test('转义后的已编号标题不重复加号（与显示层一致）', () => {
  const md = ['# 规范', '', '## 1\\. 范围', '', '## 术语', ''].join('\n');
  const result = applyNumbering(md, 'auto');
  const lines = result.markdown.split('\n');
  assert.equal(lines[2], '## 1\\. 范围', '读者看到的是 1. 范围，不能再加一个号');
  assert.equal(result.alreadyNumbered, 1);
  assert.equal(lines[4], '## 2 术语');
});

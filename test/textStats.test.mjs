/**
 * 字数统计的计数规则与文案（纯函数，宿主与渲染层共用）。
 *
 * 口径：字数按中文逐字、英文/数字按词；字符不含换行（含空格）；行数不含
 * 末尾换行产生的空行。状态栏、悬停提示、详情弹窗用同一份文案函数。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const {
  countWords,
  countCharacters,
  countLines,
  countText,
  formatStatusBarText,
  formatCountDetail,
  formatCountTooltip,
} = await import('../dist/test/textStats.js');

test('字数：中文逐字计，英文/数字按连续词计', () => {
  assert.equal(countWords('你好世界'), 4);
  assert.equal(countWords('hello world'), 2);
  assert.equal(countWords('Hello 世界'), 3);
  assert.equal(countWords('第 2 版'), 3, '数字串算 1 个字');
  assert.equal(countWords('mdman 0.9.6 发布'), 6, 'mdman / 0 / 9 / 6 / 发 / 布');
});

test('字数：标点、空白、符号不算字', () => {
  assert.equal(countWords('你好，世界！'), 4);
  assert.equal(countWords('  \n\t  '), 0);
  assert.equal(countWords('*** --- ###'), 0);
  assert.equal(countWords('😀🎉'), 0);
});

test('字数：撇号与连字符留在词内，不拆成两个词', () => {
  assert.equal(countWords("don't"), 1);
  assert.equal(countWords('don’t'), 1);
  assert.equal(countWords('well-known'), 1);
  assert.equal(countWords("don't well-known"), 2);
  assert.equal(countWords('word-'), 1, '词尾的连字符不开启新词');
});

test('字数：中文与英文紧挨着时分别计数', () => {
  assert.equal(countWords('中文abc中文'), 5, '中文(2) + abc(1) + 中文(2)');
});

test('字符：不含换行，空格与标点都算', () => {
  assert.equal(countCharacters('abc'), 3);
  assert.equal(countCharacters('a b'), 3);
  assert.equal(countCharacters('你好，世界！'), 6);
  assert.equal(countCharacters('a\nb\r\nc'), 3, '换行不算字符');
  assert.equal(countCharacters('😀'), 1, 'emoji 按一个字符计');
  assert.equal(countCharacters(''), 0);
});

test('行数：末尾换行不产生额外空行，空文本 0 行', () => {
  assert.equal(countLines(''), 0);
  assert.equal(countLines('a'), 1);
  assert.equal(countLines('a\n'), 1);
  assert.equal(countLines('a\nb'), 2);
  assert.equal(countLines('a\nb\n'), 2);
  assert.equal(countLines('a\n\nb'), 3, '中间空行占一行');
  assert.equal(countLines('a\r\nb\r\n'), 2);
});

test('countText 一次返回三项', () => {
  assert.deepEqual(countText('你好 hello\n第二行'), {
    words: 6,
    characters: 11,
    lines: 2,
  });
});

test('状态栏文案：无选区显示全文，有选区同时显示选中范围', () => {
  const doc = { words: 120, characters: 340, lines: 12 };
  assert.equal(formatStatusBarText(doc), '字数 120 · 字符 340 · 行 12');
  const withSelection = {
    ...doc,
    selection: { words: 12, characters: 34, lines: 2 },
  };
  assert.equal(
    formatStatusBarText(withSelection),
    '选中 12 字 · 34 字符 · 2 行（全文 120 字 · 340 字符 · 12 行）'
  );
});

test('提示与详情包含计数口径；提示带「点击查看」', () => {
  const snapshot = {
    words: 10,
    characters: 20,
    lines: 3,
    selection: { words: 2, characters: 4, lines: 1 },
  };
  const detail = formatCountDetail(snapshot);
  assert.match(detail, /全文：字数 10 · 字符 20 · 行 3/);
  assert.match(detail, /选中：字数 2 · 字符 4 · 行 1/);
  assert.match(detail, /计数规则/);
  assert.match(formatCountTooltip(snapshot), /点击查看详细统计/);
  assert.ok(!formatCountDetail({ words: 1, characters: 1, lines: 1 }).includes('选中：'));
});

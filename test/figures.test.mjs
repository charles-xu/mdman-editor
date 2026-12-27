import { test } from 'node:test';
import assert from 'node:assert/strict';

const { extractFigures } = await import('../dist/test/figures.js');

test('提取 Mermaid 图与表格并分别编号', () => {
  const md = [
    '# 设计',
    '',
    '```mermaid',
    'flowchart TD',
    '  A --> B',
    '```',
    '',
    '| 字段 | 说明 |',
    '| --- | --- |',
    '| id | 主键 |',
    '',
    '```ts',
    'const x = "| not a table |";',
    '```',
    '',
    '```mermaid',
    'sequenceDiagram',
    '  甲->>乙: 你好',
    '```',
  ].join('\n');
  const figures = extractFigures(md);
  assert.deepEqual(figures, [
    { kind: 'figure', index: 1, line: 2, detail: 'flowchart TD' },
    { kind: 'table', index: 1, line: 7, detail: '字段 / 说明' },
    { kind: 'figure', index: 2, line: 15, detail: 'sequenceDiagram' },
  ]);
});

test('代码块里的竖线不会被当成表格', () => {
  const md = '```\n| a | b |\n| --- | --- |\n```\n';
  assert.deepEqual(extractFigures(md), []);
});

test('有图/表标题时侧栏用标题代替图类型与表头（表题在表上、图题在图下）', () => {
  const md = [
    '```mermaid',
    'flowchart TD',
    '  A --> B',
    '```',
    '',
    '图: 系统架构',
    '',
    '表: 字段说明',
    '',
    '| 字段 | 说明 |',
    '| --- | --- |',
    '| id | 主键 |',
  ].join('\n');
  const figures = extractFigures(md);
  assert.deepEqual(figures, [
    { kind: 'figure', index: 1, line: 0, caption: '系统架构', detail: '系统架构' },
    { kind: 'table', index: 1, line: 9, caption: '字段说明', detail: '字段说明' },
  ]);
});

test('独立图片段落也计入图编号', () => {
  const md = ['![架构](assets/a.png)', '', '图: 架构图', '', '```mermaid', 'graph LR', 'A-->B', '```'].join('\n');
  const figures = extractFigures(md);
  assert.deepEqual(figures.map(f => `${f.kind}${f.index}:${f.detail}`), ['figure1:架构图', 'figure2:graph LR']);
});

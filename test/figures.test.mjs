import { test } from 'node:test';
import assert from 'node:assert/strict';

const { extractFigures, FigureItem } = await import('../dist/test/figures.js');

test('提取 Mermaid 图、独立图片与表格供侧栏导航', () => {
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
    { kind: 'figure', line: 2, detail: 'flowchart TD' },
    { kind: 'table', line: 7, detail: '字段 / 说明' },
    { kind: 'figure', line: 15, detail: 'sequenceDiagram' },
  ]);
});

test('代码块里的竖线不会被当成表格', () => {
  const md = '```\n| a | b |\n| --- | --- |\n```\n';
  assert.deepEqual(extractFigures(md), []);
});

test('已有标题时侧栏用标题显示（表格标题在表上、图片标题在图下）', () => {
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
    { kind: 'figure', line: 0, caption: '系统架构', detail: '系统架构' },
    { kind: 'table', line: 9, caption: '字段说明', detail: '字段说明' },
  ]);
});

test('独立图片段落也列入导航', () => {
  const md = ['![架构](assets/a.png)', '', '图: 架构图', '', '```mermaid', 'graph LR', 'A-->B', '```'].join('\n');
  const figures = extractFigures(md);
  assert.deepEqual(figures.map(f => `${f.kind}:${f.detail}`), ['figure:架构图', 'figure:graph LR']);
});

test('导入文档里已有的编号标题作为显示名（不重新编号）', () => {
  const md = ['![架构](assets/a.png)', '', '图 1 系统架构', '', '表 2-1 字段说明', '', '| a | b |', '| --- | --- |', '| 1 | 2 |'].join('\n');
  const figures = extractFigures(md);
  assert.deepEqual(figures.map(f => `${f.kind}:${f.number}:${f.detail}`), ['figure:1:系统架构', 'table:2-1:字段说明']);
});

test('中英文图表标题：常规位置优先，另一侧也能识别', () => {
  const md = [
    '图 2 上置架构',
    '',
    '```mermaid',
    'flowchart TD',
    '  A --> B',
    '```',
    '',
    '```mermaid',
    'graph LR',
    '  C --> D',
    '```',
    '',
    'Figure 1: Architecture',
    '',
    'Table 1: Fields',
    '',
    '| 字段 | 说明 |',
    '| --- | --- |',
    '| id | 主键 |',
    '',
    '表 2 下方表标题',
  ].join('\n');
  const figures = extractFigures(md);
  assert.deepEqual(figures, [
    { kind: 'figure', line: 2, caption: '上置架构', number: '2', detail: '上置架构' },
    { kind: 'figure', line: 7, caption: 'Architecture', number: '1', detail: 'Architecture' },
    { kind: 'table', line: 16, caption: 'Fields', number: '1', detail: 'Fields' },
  ]);

  const belowTable = [
    '| a | b |',
    '| --- | --- |',
    '| 1 | 2 |',
    '',
    'Table 2: Results',
  ].join('\n');
  assert.deepEqual(extractFigures(belowTable), [
    { kind: 'table', line: 0, caption: 'Results', number: '2', detail: 'Results' },
  ]);
});

test('英文标题与 Markdown 强调写法可识别，普通正文不误判', () => {
  const md = [
    '**Fig. 1 Flow**',
    '',
    '```mermaid',
    'graph LR',
    '  A --> B',
    '```',
    '',
    '**Tab. 2 Results**',
    '',
    '| a | b |',
    '| --- | --- |',
    '| 1 | 2 |',
    '',
    'Tabletop 不是标题',
    '',
    'Figure 1 shows the flow.',
    '',
    '图论不是标题',
  ].join('\n');
  const figures = extractFigures(md);
  assert.deepEqual(figures.map(f => `${f.kind}:${f.caption ?? f.detail}`), ['figure:Flow', 'table:Results']);
});

test('图表标题和表头里的 Markdown 格式符不会显示到侧栏', () => {
  const md = [
    '**表 1 **字段**说明**',
    '',
    '| **字段** | `说明` |',
    '| --- | --- |',
    '| a | b |',
    '',
    '图 2 [架构](https://example.com/a.png) **总览**',
    '',
    '```mermaid',
    'graph LR',
    '  A --> B',
    '```',
  ].join('\n');
  const figures = extractFigures(md);
  assert.equal(figures[0].caption, '字段说明');
  assert.equal(figures[1].caption, '架构 总览');
  assert.equal(figures[1].detail, '架构 总览');
  const noCaption = extractFigures('| VID值<br>（十六进制） | **含义** |\n|---|---|\n| 0 | x |\n');
  assert.equal(noCaption[0].detail, 'VID值（十六进制） / 含义');
});

test('独立图片：上下标题优先于 alt，无标题时 alt 再退回文件名', () => {
  const md = [
    '![外部架构](https://example.com/assets/arch.png)',
    '',
    '图 1 架构图',
    '',
    '![](https://example.com/assets/diagram.png?v=2)',
    '',
    '![alt 文本](https://example.com/assets/fallback.png)',
  ].join('\n');
  const figures = extractFigures(md);
  assert.deepEqual(figures, [
    { kind: 'figure', line: 0, caption: '架构图', number: '1', detail: '架构图' },
    { kind: 'figure', line: 4, detail: 'diagram.png' },
    { kind: 'figure', line: 6, detail: 'alt 文本' },
  ]);
});

test('导航条目行号始终指向图/表本体，而不是标题行', () => {
  const md = [
    '图 1 标题',
    '',
    '```mermaid',
    'graph LR',
    '  A --> B',
    '```',
    '',
    '表 1 标题',
    '',
    '| a | b |',
    '| --- | --- |',
    '| 1 | 2 |',
  ].join('\n');
  const figures = extractFigures(md);
  assert.deepEqual(figures.map(f => ({ kind: f.kind, line: f.line })), [
    { kind: 'figure', line: 2 },
    { kind: 'table', line: 9 },
  ]);
});

test('附录编号 图A.1 / 表B.2 可识别，导航标签带序号', () => {
  const md = [
    '![](assets/fig-08-1.png)',
    '',
    '图A.1 基于互联网协议及非互联网协议的以太网通信服务，配备针对车载网络设计的各层级特定安全协议',
    '',
    'Table A.1: Fields',
    '',
    '| a | b |',
    '| --- | --- |',
    '| 1 | 2 |',
    '',
    '图B.2 上置标题',
    '',
    '```mermaid',
    'graph LR',
    '  A --> B',
    '```',
  ].join('\n');
  const figures = extractFigures(md);
  assert.deepEqual(figures, [
    {
      kind: 'figure',
      line: 0,
      caption: '基于互联网协议及非互联网协议的以太网通信服务，配备针对车载网络设计的各层级特定安全协议',
      number: 'A.1',
      detail: '基于互联网协议及非互联网协议的以太网通信服务，配备针对车载网络设计的各层级特定安全协议',
    },
    { kind: 'table', line: 6, caption: 'Fields', number: 'A.1', detail: 'Fields' },
    { kind: 'figure', line: 12, caption: '上置标题', number: 'B.2', detail: '上置标题' },
  ]);
  assert.equal(new FigureItem(figures[0]).label, `图 A.1 · ${figures[0].detail}`);
  assert.equal(new FigureItem(figures[1]).label, `表 A.1 · ${figures[1].detail}`);
});

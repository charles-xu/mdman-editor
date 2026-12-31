/**
 * 围栏识别：`resources/document-pipeline/scripts/lib/mermaid-fences.mjs`
 *
 * 起因（2026-12-14 实测）：用户报「导出 docx 只有第一个 mermaid 变成图片，
 * 其余源码进了 Word」。根因是 `md2docx.mjs` 与 `render-mermaid.mjs` 各写一条
 * 正则，都只认「顶格或 ≤3 空格缩进」的反引号围栏 —— 列表项里缩进 4 格的块
 * 两边都匹配不到，既不渲染也不替换；而「块数与图片数不一致就中止」的守卫
 * 拿的是同一个错误计数，所以它永远不触发。
 *
 * 这组测试钉的是**扫描器本身**：计数与替换必须出自同一份扫描，且常见写法
 * （列表内缩进、引用块、四反引号、波浪线、大写语言名、CRLF）都不能漏。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { scanMermaidFences, replaceFences } = await import(
  new URL('../resources/document-pipeline/scripts/lib/mermaid-fences.mjs', import.meta.url).href
);

const shapes = {
  '顶格围栏': '```mermaid\ngraph LR; A-->B\n```\n',
  '列表内 2 空格缩进': '- 步骤\n\n  ```mermaid\n  graph LR; A-->B\n  ```\n',
  '列表内 4 空格缩进': '- 步骤\n\n    ```mermaid\n    graph LR; A-->B\n    ```\n',
  '引用块内': '> ```mermaid\n> graph LR; A-->B\n> ```\n',
  '四反引号围栏': '````mermaid\ngraph LR; A-->B\n````\n',
  '波浪线围栏': '~~~mermaid\ngraph LR; A-->B\n~~~\n',
  '语言名大写': '```Mermaid\ngraph LR; A-->B\n```\n',
  '语言后带空白': '```mermaid   \ngraph LR; A-->B\n```\n',
  'CRLF 换行': '```mermaid\r\ngraph LR; A-->B\r\n```\r\n',
};

for (const [name, markdown] of Object.entries(shapes)) {
  test(`能识别：${name}`, () => {
    const fences = scanMermaidFences(markdown);
    assert.equal(fences.length, 1, `应识别出 1 个块：${JSON.stringify(markdown)}`);
    assert.equal(fences[0].code.trim(), 'graph LR; A-->B', '内容必须去掉围栏缩进');
    assert.equal(fences[0].closed, true, '闭合围栏必须被认出来');
  });
}

test('计数与替换用同一份扫描：每个块都真的被替换', () => {
  const markdown = [
    '```mermaid',
    'graph LR; A-->B',
    '```',
    '',
    '- 步骤',
    '',
    '    ```mermaid',
    '    graph LR; C-->D',
    '    ```',
    '',
    '~~~mermaid',
    'graph LR; E-->F',
    '~~~',
    '',
  ].join('\n');
  const fences = scanMermaidFences(markdown);
  const text = replaceFences(markdown, fences, (_f, i) => `\n![图${i + 1}](f${i + 1}.png)\n`);
  assert.equal(fences.length, 3, '三个块都要数到');
  assert.equal((text.match(/!\[图\d\]/g) || []).length, 3, '三个块都要替换成图片');
  assert.ok(!/mermaid/i.test(text) && !/-->/.test(text), `不能残留源码：\n${text}`);
});

test('非 mermaid 的围栏原样保留', () => {
  const markdown = '```js\nconst a = 1;\n```\n\n```mermaid\ngraph LR; A-->B\n```\n';
  const fences = scanMermaidFences(markdown);
  const text = replaceFences(markdown, fences, () => '\n![图](f.png)\n');
  assert.equal(fences.length, 1);
  assert.ok(text.includes('```js'), '普通代码块不能被吞掉');
  assert.ok(text.includes('const a = 1;'), '普通代码块内容不能被吞掉');
});

test('未闭合的围栏标记为 closed: false（由调用方决定怎么报错）', () => {
  const fences = scanMermaidFences('```mermaid\ngraph LR; A-->B\n');
  assert.equal(fences.length, 1);
  assert.equal(fences[0].closed, false, '缺闭合围栏必须如实报告，不能当正常的块');
});

test('围栏内容剥掉开围栏缩进，更深的相对缩进保留', () => {
  const markdown = '- 步骤\n\n    ```mermaid\n    graph TD\n      A --> B\n    ```\n';
  const [fence] = scanMermaidFences(markdown);
  assert.equal(fence.code, 'graph TD\n  A --> B', '只剥围栏那层缩进，块内相对缩进要留着');
});
const { scanPlantumlFences } = await import(
  new URL('../resources/document-pipeline/scripts/lib/mermaid-fences.mjs', import.meta.url).href
);

test('PlantUML 围栏：plantuml / puml 都识别，普通代码块不混入', () => {
  const markdown = [
    '```plantuml',
    '@startuml',
    'Alice -> Bob',
    '@enduml',
    '```',
    '',
    '~~~puml',
    '@startuml',
    'A -> B',
    '@enduml',
    '~~~',
    '',
    '```mermaid',
    'graph LR; A-->B',
    '```',
    '',
  ].join('\n');
  const fences = scanPlantumlFences(markdown);
  assert.equal(fences.length, 2);
  assert.match(fences[0].code, /Alice -> Bob/);
  assert.match(fences[1].code, /A -> B/);
  assert.ok(fences.every(f => f.closed), '两个围栏都应识别为闭合');
  assert.equal(scanMermaidFences(markdown).length, 1, 'mermaid 扫描不受 plantuml 影响');
});

test('PlantUML 围栏：支持列表缩进与引用块，未闭合如实报告', () => {
  const indented = '- 步骤\n\n    ```plantuml\n    @startuml\n    A -> B\n    @enduml\n    ```\n';
  const [fence] = scanPlantumlFences(indented);
  assert.ok(fence.closed);
  assert.match(fence.code, /A -> B/);
  assert.ok(!fence.code.includes('    @startuml'), '应剥掉开围栏缩进');

  const quoted = '> ```puml\n> @startuml\n> A -> B\n> @enduml\n> ```\n';
  assert.equal(scanPlantumlFences(quoted).length, 1);

  const unclosed = scanPlantumlFences('```plantuml\n@startuml\nA -> B\n');
  assert.equal(unclosed.length, 1);
  assert.equal(unclosed[0].closed, false);
});

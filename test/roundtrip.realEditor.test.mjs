/**
 * Real TipTap round-trip: Markdown -> ProseMirror -> Markdown, then run the
 * host's suppression decision over the pair. This is the only test that can
 * prove "the serializer does not quietly change what the document says".
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import MarkdownIt from 'markdown-it';
import { installDom } from './fixtures/jsdom.mjs';

const dom = installDom();

const { serializeDocument, createHarnessEditor } = await import('../dist/test/roundtripHarness.js');
const {
  shouldSuppressWriteback,
  isRenderEquivalent,
  stitchPreservingUneditedBlocks,
} = await import('../dist/test/sync.js');

const md = new MarkdownIt({ html: true });

/** Everything a reader would actually read: text content, whitespace-insensitive. */
function plainText(markdown) {
  return md
    .render(markdown)
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

const documents = {
  '中文规范文档':
    '# 1 范围\n\n本文档规定了示例服务的功能规范。\n\n- 适用对象：研发、测试\n- 版本：v0.6\n\n## 1.1 术语\n\n| 术语 | 定义 |\n|------|------|\n| API | 应用程序接口 |\n| CLI | 命令行接口 |\n',
  '有序列表与引用': '## 目标\n\n1. 支持 AES\n2. 支持配置轮换\n\n> 说明：这是一个引用块\n',
  '代码块与 mermaid': '```js\nconst a = 1;\n```\n\n```mermaid\ngraph LR\n  A --> B\n```\n',
  '代码块与 plantuml': '```plantuml\n@startuml\nAlice -> Bob : 你好\n@enduml\n```\n',
  '任务列表与行内格式': '- [ ] 未完成\n- [x] 已完成\n\n**粗体** 和 *斜体* 以及 `行内代码`\n',
  '数学': '行内公式 $E = mc^2$ 结束。\n\n$$\n\\begin{align} a &= b \\\\ c &= d \\end{align}\n$$\n',
  'front matter 之外的正文': '---\ntitle: PRD\n---\n\n# 标题\n\n正文段落。\n',
  'HTML 块与注释':
    '<div align="center">\n\n居中内容\n\n</div>\n\n<!-- 给下一个编辑者的说明 -->\n\n<details>\n<summary>展开</summary>\n\n隐藏正文\n\n</details>\n',
  'video 块': '<video src="demo.mp4" controls></video>\n\n正文。\n',
  '[toc] 与标题': '# 手册\n\n[toc]\n\n## 第一章\n\n内容。\n\n## 第二章\n\n内容。\n',
  '分页符与分隔线': '第一页。\n\n<!-- pagebreak -->\n\n第二页。\n\n---\n\n第三页。\n',
};

for (const [name, source] of Object.entries(documents)) {
  test(`${name}: 文本内容零丢失`, () => {
    const serialized = serializeDocument(source);
    assert.equal(plainText(serialized), plainText(source), `输出:\n${serialized}`);
  });
}

for (const [name, source] of Object.entries({
  'HTML 块逐字节': documents['HTML 块与注释'],
  'video 块逐字节': documents['video 块'],
  '[toc] 标记逐字节': documents['[toc] 与标题'],
})) {
  test(`${name}（preservedHtml）`, () => {
    assert.equal(serializeDocument(source).trim(), source.trim(), '块必须原样输出');
  });
}

test('序列化幂等：第二次不再变化', () => {
  for (const [name, source] of Object.entries(documents)) {
    const once = serializeDocument(source);
    assert.equal(serializeDocument(once), once, `not idempotent for ${name}`);
  }
});

test('写回判定表（diff 噪音的直接度量）', () => {
  const report = Object.entries(documents).map(([name, source]) => {
    const serialized = serializeDocument(source);
    const stitched = stitchPreservingUneditedBlocks(source, serialized);
    return {
      name,
      渲染等价: isRenderEquivalent(serialized, source),
      整篇比较_抑制: shouldSuppressWriteback(serialized, source, 'preserve'),
      缝合后_抑制: shouldSuppressWriteback(stitched.text, source, 'preserve'),
      缝合改写块数: stitched.changed.length,
      缝合回退: stitched.fellBack,
    };
  });
  console.table(report);

  for (const row of report) {
    assert.equal(row['渲染等价'], true, `${row.name} 序列化改动了内容`);
  }
  // 未编辑任何内容时，缝合后的文档必须与原文完全一致 -> 写回被抑制。
  for (const row of report) {
    assert.equal(row['缝合改写块数'], 0, `${row.name} 有 ${row['缝合改写块数']} 个块被无谓改写`);
    assert.equal(row['缝合后_抑制'], true, `${row.name} 未编辑却触发了写回`);
  }
});

test('缝合：只改被编辑的那个块', () => {
  const source = documents['中文规范文档'];
  const edited = source.replace('应用程序接口', '应用程序接口（改）');
  const serialized = serializeDocument(edited);
  const stitched = stitchPreservingUneditedBlocks(source, serialized);
  assert.equal(stitched.fellBack, false);
  assert.equal(stitched.changed.length, 1, `期望 1 个块变化，实际 ${stitched.changed.length}`);
  assert.ok(stitched.text.includes('应用程序接口（改）'));
  // 未编辑的块保持原字节。
  assert.ok(stitched.text.includes('# 1 范围'));
  assert.ok(stitched.text.includes('- 适用对象：研发、测试'));
  assert.ok(stitched.text.includes('本文档规定了示例服务的功能规范。'));
  // 已知代价：被编辑的那个表格块整体采用序列化器的排版（列宽重排）。
  // 这是「块粒度」的必然结果，md4h 也一样；要更细就得做单元格级映射。
  assert.match(stitched.text, /\|\s*-{3,}\s*\|/);
});

test('缝合：未编辑的表格一个字节都不动', () => {
  const source = documents['中文规范文档'];
  const serialized = serializeDocument(source);
  const stitched = stitchPreservingUneditedBlocks(source, serialized);
  assert.equal(stitched.text, source, '整篇未编辑时缝合结果必须等于原文');
  assert.ok(stitched.text.includes('|------|------|'));
});

test('嵌套有序列表在说明段落后从 1 重新开始', () => {
  const source = '3. 主项：\n    1. 子项一；\n    2. 子项二；\n\n    **说明**：\n\n    说明内容：\n\n    1. 说明项一；\n        1. 细项；\n    2. 说明项二。\n\n4. 下一主项。\n';
  const serialized = serializeDocument(source);
  assert.match(serialized, /1\. 说明项一/);
  assert.match(serialized, /2\. 说明项二/);
  assert.doesNotMatch(serialized, /3\. 说明项一/);
  assert.match(serialized, /4\. 下一主项/);
});

test('有序列表项内粗体解析为 strong 而不是残留星号', () => {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const editor = createHarnessEditor(el);
  editor.commands.setContent('1. **静态分析**：示例说明。\n2. **动态测试**：示例说明。\n', {
    contentType: 'markdown',
    emitUpdate: false,
  });
  const html = editor.getHTML();
  assert.match(html, /<strong>静态分析<\/strong>/);
  assert.ok(!html.includes('**静态分析**'));
  editor.destroy();
  el.remove();
});

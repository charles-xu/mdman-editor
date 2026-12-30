/**
 * Regression test: the source-mode anchor map must land every block on its own
 * source line.
 *
 * The failure this guards against is the one the feature exists for: opening
 * the raw source beside the rich view and being dumped at line 1, so the user
 * has to hunt for the block they were reading. The mapping is heuristic (the
 * rich view has no line map), so what is asserted is what the heuristic must
 * guarantee:
 *
 *   1. one entry per top-level node, in document order - a skipped node shifts
 *      every later block, which is the only unrecoverable failure;
 *   2. blocks whose text is unique in the source land on the EXACT line;
 *   3. unmatched blocks (tables too narrow to match, HTML with heavy markup)
 *      still land inside the correct block - never at the top of the file.
 *
 * Both counts matter: exactness is what the user notices, containment is what
 * keeps a miss from cascading.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { installDom } from './fixtures/jsdom.mjs';

const dom = installDom();

const { createHarnessEditor } = await import('../dist/test/roundtripHarness.js');
const { splitFrontMatter } = await import('../dist/test/frontmatter.js');
const { mapBlocksToSourceLines, normalizeForAnchor, blockSearchText } = await import('../dist/test/sourceAnchor.js');
const { topLevelBlocks } = await import('../dist/test/sync.js');

const element = document.createElement('div');
document.body.appendChild(element);
const editor = createHarnessEditor(element);

/** Exactly what main.ts does: one text per top-level node, in order. */
function blockTexts() {
  const texts = [];
  editor.state.doc.forEach(node => texts.push(blockSearchText(node)));
  return texts;
}

function check(file, sourceOverride) {
  const source = sourceOverride ?? readFileSync(file, 'utf8');
  const body = splitFrontMatter(source).body;
  editor.commands.setContent(body, { contentType: 'markdown' });
  const texts = blockTexts();
  const mapped = mapBlocksToSourceLines(body, texts);

  let topLevelCount = 0;
  editor.state.doc.forEach(() => (topLevelCount += 1));
  assert.equal(mapped.length, topLevelCount, `${file}: one mapped line per top-level node`);

  const lines = body.split('\n');
  const normalized = lines.map(normalizeForAnchor);
  const blocks = topLevelBlocks(body);
  let unique = 0;
  let exact = 0;
  let contained = 0;
  const misses = [];

  for (let index = 0; index < texts.length; index += 1) {
    const needle = normalizeForAnchor(texts[index]).slice(0, 40);
    if (needle.length < 30) continue;
    const hits = [];
    for (let line = 0; line < normalized.length; line += 1) {
      if (normalized[line].includes(needle)) hits.push(line);
    }
    if (hits.length !== 1) continue;
    unique += 1;
    const truth = hits[0];
    // The map is 0-based; `main.ts` adds 1 when handing a line to VS Code.
    const predicted = mapped[index];
    if (predicted === truth) exact += 1;
    const block = blocks.find(candidate => truth >= candidate.start && truth < candidate.end);
    if (block && predicted >= block.start && predicted < block.end) contained += 1;
    else misses.push({ index, predicted, truth, text: texts[index].slice(0, 30) });
  }

  assert.ok(unique >= 40, `${file}: enough uniquely identifiable blocks to measure (${unique})`);
  const exactRatio = exact / unique;
  const containedRatio = contained / unique;
  assert.ok(
    exactRatio >= 0.98,
    `${file}: exact line accuracy ${(exactRatio * 100).toFixed(1)}% < 98% (${exact}/${unique})`
  );
  assert.ok(
    containedRatio >= 0.99,
    `${file}: correct-block accuracy ${(containedRatio * 100).toFixed(1)}% < 99% — misses must not cascade (${contained}/${unique})`
  );
  // At most ONE block may land in a neighbouring source block: a table row or
  // an HTML block whose markup outweighs its text can only be placed
  // approximately. Two or more would mean a systematic shift, not noise.
  assert.ok(misses.length <= 1, `${file}: ${misses.length} blocks landed outside their source block`);
  return { file, unique, exact, contained };
}

test('README: every unique block anchors to its exact source line', () => {
  check('README.md');
});

test('大文档：唯一块足够多时仍然精确锚定', () => {
  const paragraphs = Array.from({ length: 80 }, (_, index) =>
    `第 ${index + 1} 段用于验证长文档锚点定位的唯一内容 unique-anchor-${index + 1}`
  );
  const source = ['# 大文档', '', ...paragraphs.flatMap(p => [p, ''])].join('\n');
  check('synthetic-large.md', source);
});

test('front matter offset is inside the body, not the whole file', () => {
  // The map is built against the body. A block that only exists AFTER a long
  // front matter must be predicted by its body line, so the caller can add the
  // front-matter offset once - not per block.
  const body = '# 标题\n\n正文\n';
  editor.commands.setContent(body, { contentType: 'markdown' });
  const mapped = mapBlocksToSourceLines(body, blockTexts());
  assert.deepEqual(mapped, [0, 2], '0-based: heading at index 0, paragraph at index 2');
});

test('blocks that cannot be matched are interpolated, never dropped', () => {
  // A table cannot be matched by its own text (the rich view concatenates its
  // cells, the source has pipes); the array must still have one entry per node
  // or every later block would shift, and it must land between its neighbours.
  const body = '# 标题\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n结尾段落，内容足够长可以被匹配到。\n';
  editor.commands.setContent(body, { contentType: 'markdown' });
  const texts = blockTexts();
  const mapped = mapBlocksToSourceLines(body, texts);
  assert.equal(mapped.length, texts.length);
  assert.equal(mapped[1], 2, '表格块应锚到表头行（0-based 2）');
  assert.ok(mapped.every(line => line >= 0 && line < body.split('\n').length));
  // The closing paragraph must be found, not left at line 0.
  const closing = mapped[mapped.length - 1];
  assert.ok(closing >= 5, `closing paragraph mapped to line ${closing}, expected >= 5`);
  // Strictly increasing: a block never maps before the one above it.
  for (let index = 1; index < mapped.length; index += 1) {
    assert.ok(mapped[index] >= mapped[index - 1], `block ${index} moved backwards`);
  }
});

test('表头带 <br> 时表格仍锚到表头行，不会落到标题行', () => {
  const body = [
    '表5 保留的VLAN ID',
    '',
    '| VID值<br>（十六进制） | 含义/用途 |',
    '|---|---|',
    '| 0 | 空VID表示标签头部仅包含优先级信息；帧中没有VID。 |',
    '',
    '后续正文足够长用来定位表格后面的段落。',
  ].join('\n');
  editor.commands.setContent(body, { contentType: 'markdown' });
  const texts = [];
  editor.state.doc.forEach(node => texts.push(blockSearchText(node)));
  const mapped = mapBlocksToSourceLines(body, texts);
  assert.equal(mapped[1], 2, '表格应锚到表头行（0-based 2），而不是标题行 0');
});

test('normalizeForAnchor ignores decoration and whitespace but keeps words', () => {
  assert.equal(normalizeForAnchor('# 标题 *强调*'), '标题强调');
  assert.equal(normalizeForAnchor('- **粗体** 与 `代码`'), '粗体与代码');
  assert.equal(normalizeForAnchor('a b'), 'ab');
});
test('图片-only 段落用 alt/src 作为锚点文本，并映射到图片所在行', () => {
  const body = '前文段落足够长用来定位。\n\n![架构](assets/a.png)\n\n结尾段落足够长用来定位。\n';
  editor.commands.setContent(body, { contentType: 'markdown' });
  const texts = [];
  editor.state.doc.forEach(node => texts.push(blockSearchText(node)));
  assert.equal(normalizeForAnchor(texts[1]), '架构assets/a.png');
  const mapped = mapBlocksToSourceLines(body, texts);
  assert.equal(mapped[1], 2, '图片段落应落在第 3 行（0-based 2）');
});

test('图表索引行（1-based）对应到图块所在行', () => {
  const body = '前文段落足够长用来定位。\n\n```mermaid\ngraph LR\n  A --> B\n```\n';
  editor.commands.setContent(body, { contentType: 'markdown' });
  const texts = [];
  const types = [];
  editor.state.doc.forEach(node => { texts.push(blockSearchText(node)); types.push(node.type.name); });
  const mapped = mapBlocksToSourceLines(body, texts, types);
  assert.equal(mapped[1], 2, 'mermaid 块应落在围栏起始行（0-based 2）');
});

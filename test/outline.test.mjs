import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractHeadings, slugify } from '../dist/test/sync.js';

test('ATX 标题按层级与行号提取', () => {
  const src = ['# 1 范围', '', '正文', '', '## 1.1 术语', '', '### 1.1.1 索引', ''].join('\n');
  assert.deepEqual(extractHeadings(src), [
    { level: 1, text: '1 范围', line: 0 },
    { level: 2, text: '1.1 术语', line: 4 },
    { level: 3, text: '1.1.1 索引', line: 6 },
  ]);
});

test('代码块里的 # 不是标题', () => {
  const src = ['# 真标题', '', '```bash', '# 这是注释', 'echo hi', '```', '', '## 另一个', ''].join('\n');
  assert.deepEqual(
    extractHeadings(src).map(h => h.text),
    ['真标题', '另一个']
  );
});

test('~~~ 围栏同样被跳过，且长度匹配才算闭合', () => {
  const src = ['~~~md', '# 假标题', '~~~', '# 真标题', ''].join('\n');
  assert.deepEqual(extractHeadings(src).map(h => h.text), ['真标题']);

  const nested = ['````md', '```', '# 仍在围栏内', '```', '````', '# 出来了', ''].join('\n');
  assert.deepEqual(extractHeadings(nested).map(h => h.text), ['出来了']);
});

test('setext 标题被识别，裸 --- 分隔线不算', () => {
  const setext = ['标题一', '=======', '', '小节', '---', '', '正文', ''].join('\n');
  assert.deepEqual(extractHeadings(setext), [
    { level: 1, text: '标题一', line: 0 },
    { level: 2, text: '小节', line: 3 },
  ]);

  const rule = ['正文', '', '---', '', '更多正文', ''].join('\n');
  assert.deepEqual(extractHeadings(rule), []);
});

test('空标题保留槽位，行号仍可用于跳转', () => {
  const src = ['#', '', '## 有内容', ''].join('\n');
  const headings = extractHeadings(src);
  assert.deepEqual(headings, [
    { level: 1, text: '', line: 0 },
    { level: 2, text: '有内容', line: 2 },
  ]);
});

test('CRLF 与尾随 # 都处理', () => {
  const src = '# 标题 ##\r\n\r\n正文\r\n';
  assert.deepEqual(extractHeadings(src), [{ level: 1, text: '标题', line: 0 }]);
});

test('超过 6 个 # 不是标题', () => {
  assert.deepEqual(extractHeadings('####### 七级'), []);
});

test('slug 保留中文，去掉标点', () => {
  assert.equal(slugify('1.1 术语'), '11-术语');
  assert.equal(slugify('配置管理 (CLI)!'), '配置管理-cli');
  assert.equal(slugify('  多余   空格  '), '多余-空格');
});

/*
 * 大纲里显示的是**读者看到的那行字**，不是源码里为转义而加的反斜杠。
 * 用户 2026-12-08 报的原话：大纲里为了在 md 下显示的转义字符也可以去除后显示，
 * 不然很奇怪 —— `## 1\. 范围` 在富文本视图里是「1. 范围」，大纲里却是「1\. 范围」，
 * 同一个标题在一个窗口里两种读法。
 *
 * 注意 `Heading.text` 仍然是**原始源码行**：`[toc]` 的锚点 slug、导出时的
 * 「已经带编号了吗」判断，认的都是文件里的字节。变的是显示层。
 */
test('标题里的反斜杠转义按 CommonMark 展开（显示用）', () => {
  // 开头是数字加点的标题必须转义，否则会被解析成有序列表项。
  assert.equal(unescapeHeadingText('1\\. 范围'), '1. 范围');
  // 字面 `#` 同理。
  assert.equal(unescapeHeadingText('\\# 号'), '# 号');
  // 成对出现的 `\[` `\]`（`[toc]` 那类字面标记的写法）。
  assert.equal(unescapeHeadingText('\\[toc\\] 用法'), '[toc] 用法');
  assert.equal(unescapeHeadingText('a\\*b\\*c'), 'a*b*c');
});

test('反斜杠只吃标点：字母、汉字、空格前的反斜杠是字面的', () => {
  // CommonMark 规定反斜杠只转义 ASCII 标点。`\\(.)` 这种写法会把
  // `C:\Work` 吃成 `C:Work` —— 那是错的，文件路径里的反斜杠就该显示出来。
  assert.equal(unescapeHeadingText('C:\\example\\路径'), 'C:\\example\\路径');
  assert.equal(unescapeHeadingText('反斜杠\\ 后面'), '反斜杠\\ 后面');
});

test('没有转义的标题原样显示', () => {
  assert.equal(unescapeHeadingText('1.1 术语'), '1.1 术语');
});

test('front matter 不被当成 setext 标题', () => {
  const src = ['---', 'title: PRD', '---', '', '# 正文标题', ''].join('\n');
  assert.deepEqual(extractHeadings(src).map(h => h.text), ['正文标题']);
});

const { buildHeadingTree, unescapeHeadingText, cleanHeadingDisplay } = await import('../dist/test/sync.js');

/** Render the tree as indented lines so the assertions read like the panel. */
function drawLines(nodes, depth = 0) {
  const out = [];
  for (const node of nodes) {
    out.push(`${'  '.repeat(depth)}${node.heading.text}`);
    out.push(...drawLines(node.children, depth + 1));
  }
  return out;
}
const draw = nodes => drawLines(nodes).join('\n');

test('大纲树按层级嵌套', () => {
  const tree = buildHeadingTree([
    { level: 1, text: '手册', line: 0 },
    { level: 2, text: '第一章', line: 4 },
    { level: 3, text: '1.1 小节', line: 6 },
    { level: 2, text: '第二章', line: 10 },
  ]);
  assert.equal(
    draw(tree),
    ['手册', '  第一章', '    1.1 小节', '  第二章'].join('\n')
  );
});

test('两个一级标题是兄弟，不是父子', () => {
  const tree = buildHeadingTree([
    { level: 1, text: 'A', line: 0 },
    { level: 1, text: 'B', line: 2 },
  ]);
  assert.equal(tree.length, 2);
  assert.equal(tree[0].children.length, 0);
});

test('跳级（# 后直接 ###）仍挂在最近的浅层祖先下', () => {
  const tree = buildHeadingTree([
    { level: 1, text: 'A', line: 0 },
    { level: 3, text: 'C', line: 2 },
  ]);
  assert.equal(tree.length, 1);
  assert.equal(tree[0].children[0].heading.text, 'C');
});

test('文档从 ## 开始时，第一个标题就是根', () => {
  const tree = buildHeadingTree([
    { level: 2, text: 'A', line: 0 },
    { level: 3, text: 'B', line: 2 },
  ]);
  assert.equal(tree.length, 1);
  assert.equal(tree[0].children.length, 1);
});

test('深层回到浅层要正确弹栈', () => {
  const tree = buildHeadingTree([
    { level: 1, text: 'A', line: 0 },
    { level: 2, text: 'B', line: 1 },
    { level: 3, text: 'C', line: 2 },
    { level: 2, text: 'D', line: 3 },
    { level: 1, text: 'E', line: 4 },
  ]);
  assert.equal(
    draw(tree),
    ['A', '  B', '    C', '  D', 'E'].join('\n')
  );
});

test('空文档得到空树', () => {
  assert.deepEqual(buildHeadingTree([]), []);
});

const { headingNodeAtLine } = await import('../dist/test/sync.js');

/**
 * 「当前在哪一章」= 最后一个起点不晚于该行的标题。
 * 这是三处联动（大纲 / 渲染区 / 源码区）里唯一的判定，错一格就是高亮上一章。
 */
test('行号落在哪一章：取起点最接近的那一个', () => {
  const tree = buildHeadingTree([
    { level: 1, text: '甲', line: 0 },
    { level: 2, text: '甲一', line: 4 },
    { level: 3, text: '甲一一', line: 6 },
    { level: 2, text: '甲二', line: 10 },
    { level: 1, text: '乙', line: 20 },
  ]);
  assert.equal(headingNodeAtLine(tree, 0)?.heading.text, '甲', '标题自己那一行属于自己');
  assert.equal(headingNodeAtLine(tree, 3)?.heading.text, '甲', '深一层的子节还没开始');
  assert.equal(headingNodeAtLine(tree, 4)?.heading.text, '甲一');
  assert.equal(headingNodeAtLine(tree, 5)?.heading.text, '甲一');
  assert.equal(headingNodeAtLine(tree, 6)?.heading.text, '甲一一', '子节的子节要能进去');
  assert.equal(headingNodeAtLine(tree, 9)?.heading.text, '甲一一');
  assert.equal(headingNodeAtLine(tree, 10)?.heading.text, '甲二', '回到上一层要正确退出孙节点');
  assert.equal(headingNodeAtLine(tree, 19)?.heading.text, '甲二');
  assert.equal(headingNodeAtLine(tree, 20)?.heading.text, '乙');
  assert.equal(headingNodeAtLine(tree, 400)?.heading.text, '乙', '文末仍属于最后一章');
});

test('第一个标题之前没有“当前章节”，不编一个出来', () => {
  const tree = buildHeadingTree([{ level: 1, text: '正文', line: 10 }]);
  assert.equal(headingNodeAtLine(tree, 9), undefined);
  assert.equal(headingNodeAtLine(tree, 10)?.heading.text, '正文');
});

test('空树不抛错，也没有当前章节', () => {
  assert.equal(headingNodeAtLine([], 0), undefined);
  assert.equal(headingNodeAtLine([], 999), undefined);
});

test('大纲显示去掉标题里的 ~~ 与 [^n] 标记（Word 修订/批注引用）', () => {
  assert.equal(cleanHeadingDisplay('~~示例_章节_1_1~~'), '示例_章节_1_1');
  assert.equal(cleanHeadingDisplay('[^3]示例_章节_10_2'), '示例_章节_10_2');
  assert.equal(cleanHeadingDisplay('[^4]~~示例_章节_12_5~~'), '示例_章节_12_5');
  // 反斜杠转义由 unescapeHeadingText 展开，cleanHeadingDisplay 负责去掉残留标记
  assert.equal(cleanHeadingDisplay(unescapeHeadingText('1.1 \\# 标题')), '1.1 # 标题');
  // 大段正文里不小心进了标题的 * 斜体 / `代码` 也按纯文本显示
  assert.equal(cleanHeadingDisplay('**粗体** 与 `code` 与 *斜体*'), '粗体 与 code 与 斜体');
});

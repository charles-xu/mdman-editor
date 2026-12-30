/**
 * 安全回归：文档内容不能变成可执行代码。
 *
 * 威胁模型：`.md` 文件可能来自别人（同事、Git、下载）。打开它不应该让编辑器
 * 执行文件里的东西。这里钉住三道防线：
 *   1. Mermaid 生成的 SVG 在写入 DOM 前被净化（脚本/事件属性/危险协议）；
 *   2. 粘贴图片的文件名不能带路径或可执行扩展名；
 *   3. 链接只放行 http(s)/mailto/本地文件，别的协议不交给系统。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from './fixtures/jsdom.mjs';

const dom = installDom();

const { sanitizeSvg } = await import('../dist/test/svgSanitize.js');
const { sanitizeName, hasImageExtension } = await import('../dist/test/imageNames.js');

test('SVG：<script> 被移除', () => {
  const out = sanitizeSvg('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><rect width="1" height="1"/></svg>');
  assert.ok(!/script/i.test(out), `脚本残留: ${out}`);
  assert.ok(out.includes('rect'), '正常图形不应被误删');
});

test('SVG：事件属性（onload/onclick）被移除', () => {
  const out = sanitizeSvg('<svg xmlns="http://www.w3.org/2000/svg"><rect onload="alert(1)" onclick="x()" width="1" height="1"/></svg>');
  assert.ok(!/onload|onclick/i.test(out), `事件属性残留: ${out}`);
  assert.ok(out.includes('width="1"'), '普通属性必须保留');
});

test('SVG：javascript: 链接被移除，正常链接保留', () => {
  const bad = sanitizeSvg('<svg xmlns="http://www.w3.org/2000/svg"><a href="javascript:alert(1)"><text>x</text></a></svg>');
  assert.ok(!/javascript:/i.test(bad), `危险协议残留: ${bad}`);
  const good = sanitizeSvg('<svg xmlns="http://www.w3.org/2000/svg"><a href="https://example.com"><text>x</text></a></svg>');
  assert.ok(good.includes('https://example.com'), '正常链接不应被移除');
});

test('SVG：<foreignObject> 被移除（合法 XML 形式）', () => {
  const out = sanitizeSvg('<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><rect xmlns="http://www.w3.org/2000/svg"/></foreignObject><rect/></svg>');
  assert.ok(!/foreignObject/i.test(out), `内嵌文档残留: ${out}`);
});

test('SVG：data:image/svg+xml 与外部可执行标签被移除，普通 data 图片保留', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><image href="data:image/svg+xml,%3Csvg%20onload=alert(1)%3E" width="10" height="10"/><image href="data:image/png;base64,AAAA" width="10" height="10"/><link href="https://evil.example/x.css" rel="stylesheet"/><rect width="1" height="1"/></svg>';
  const out = sanitizeSvg(svg);
  assert.ok(!/data:image\/svg\+xml/i.test(out), `SVG data URL 不应保留: ${out}`);
  assert.ok(out.includes('data:image/png'), '普通 data 图片应保留');
  assert.ok(!/<link/i.test(out), '外部 link 标签应移除');
  assert.ok(out.includes('rect'), '正常图形应保留');
});

test('SVG：解析失败时失败关闭（不把未检查的标记交出去）', () => {
  // 这是攻击者最容易构造的形态：故意不闭合，诱使「解析失败就原样返回」。
  const out = sanitizeSvg('<svg><img src=x onerror=alert(1)></svg>');
  assert.equal(out, '', `失败关闭未生效: ${out}`);
});

test('SVG：含 @import 的 <style> 被移除，普通样式保留', () => {
  const bad = sanitizeSvg('<svg xmlns="http://www.w3.org/2000/svg"><style>@import url(evil.css);</style><rect/></svg>');
  assert.ok(!/@import/i.test(bad), `@import 残留: ${bad}`);
  const good = sanitizeSvg('<svg xmlns="http://www.w3.org/2000/svg"><style>.a{fill:red}</style><rect class="a"/></svg>');
  assert.ok(good.includes('fill:red'), '普通 CSS 必须保留');
});

test('SVG：正常 mermaid 图不会被破坏', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"><g><rect x="0" y="0" width="40" height="20"/><text x="5" y="15">A</text></g><defs><marker id="arrow"/></defs></svg>';
  const out = sanitizeSvg(svg);
  for (const needle of ['viewBox', 'rect', 'text', 'marker', 'A']) {
    assert.ok(out.includes(needle), `正常内容被误删: ${needle}`);
  }
});

test('SVG：重复属性（PlantUML 输出）不会让净化失败关闭', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>';
  const out = sanitizeSvg(svg);
  assert.ok(out.includes('rect'), '重复属性不应导致整张图被丢弃');
  assert.equal((out.match(/xmlns=/g) || []).length, 1, `重复属性应只剩一份: ${out}`);
});

test('文件名：路径分隔符不能逃出目标目录', () => {
  assert.ok(!sanitizeName('../../evil.sh').includes('..'), '`..` 未被清理');
  assert.ok(!sanitizeName('../../evil.sh').includes('/'), '分隔符残留');
  assert.ok(!sanitizeName('C:\\Windows\\system32\\x.png').includes('\\'), '反斜杠残留');
  assert.equal(sanitizeName('..'), 'image');
  assert.equal(sanitizeName(''), 'image');
  assert.ok(!sanitizeName('.hidden.png').startsWith('.'), '前导点会生成隐藏文件');
});

test('文件名：非图片扩展名不会被当成图片落盘', () => {
  assert.equal(hasImageExtension('a.png'), true);
  assert.equal(hasImageExtension('a.PNG'), true);
  assert.equal(hasImageExtension('a.sh'), false);
  assert.equal(hasImageExtension('a.html'), false);
  assert.equal(hasImageExtension('a'), false);
});

test('文件名：正常中文/英文名保留可读性', () => {
  assert.equal(sanitizeName('截图 2026-01-01.png'), '截图-2026-01-01.png');
});
test('Mermaid 配置必须关闭 htmlLabels（否则文字被净化器删光）', async () => {
  // 回归：mermaid 默认 htmlLabels=true，标签是 <foreignObject>；净化器会删它，
  // 结果图里一个字都没有。配置里必须显式关闭（全局 + flowchart 各一处）。
  const source = await import('node:fs').then(fs =>
    fs.readFileSync(new URL('../src/webview/extensions/mermaid.ts', import.meta.url), 'utf8')
  );
  assert.match(source, /htmlLabels:\s*false/, '缺少 htmlLabels: false');
  const occurrences = (source.match(/htmlLabels:\s*false/g) ?? []).length;
  assert.ok(occurrences >= 2, `flowchart 与全局都要关（当前 ${occurrences} 处）`);
});

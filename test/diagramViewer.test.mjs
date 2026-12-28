/**
 * 放大查看层的行为约束。
 *
 * 这个模块是本轮重构里问题最集中的地方，而之前**一条单元测试都没有**——
 * 三个 bug 全是真机才发现的：
 *   1. 点「删除图表」没反应（mousedown 先把按钮连查看层一起移除）；
 *   2. 点图放大后，点一下图就退出（把「点图外」当成「点背景」）；
 *   3. 放大后的图比编辑器里还小（`width="100%"` 被当像素）。
 *
 * 这里把能脱离布局测的都钉住：打开/关闭、按钮归属、缩放状态机、缩放锚点公式、
 * 拖动的坐标累积、复位、以及「关闭后滚动位置不变」。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from './fixtures/jsdom.mjs';

const dom = installDom();

const { showDiagramViewer } = await import('../dist/test/diagramViewer.js');

/** A source SVG plus the scroll host the viewer restores on close. */
function setup({ withDelete = true } = {}) {
  const host = document.createElement('div');
  host.className = 'mle-host';
  const content = document.createElement('div');
  content.className = 'mle-content';
  content.focus = function (options) { this.dataset.focusOptions = JSON.stringify(options ?? null); };
  document.body.append(host, content);

  const source = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  source.setAttribute('viewBox', '0 0 400 200');
  source.setAttribute('width', '100%');
  source.innerHTML = '<rect width="400" height="200"></rect><text>A</text>';

  const deleted = [];
  const viewer = showDiagramViewer(source, withDelete ? { onDelete: () => deleted.push(1) } : {});
  const overlay = document.querySelector('.mle-diagram-viewer');
  return { host, content, source, viewer, overlay, deleted };
}

function cleanup() {
  document.querySelector('.mle-diagram-viewer')?.remove();
  for (const el of document.querySelectorAll('.mle-host, .mle-content')) el.remove();
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
}

test('打开：生成查看层与舞台，SVG 被克隆进舞台', () => {
  const { overlay, source } = setup();
  assert.ok(overlay, '查看层没创建');
  const stageSvg = overlay.querySelector('.mle-diagram-stage svg');
  assert.ok(stageSvg, '舞台里没有 SVG');
  assert.notEqual(stageSvg, source, '必须是克隆，不能搬走编辑器里的原图');
  cleanup();
});

test('尺寸：写成具体像素，绝不保留 width="100%"', () => {
  const { overlay } = setup();
  const svg = overlay.querySelector('.mle-diagram-stage svg');
  const width = svg.getAttribute('width') ?? '';
  const height = svg.getAttribute('height') ?? '';
  // 修复前的 bug 正是把 "100%" 当像素用，图形被压得比编辑器里还小。
  assert.doesNotMatch(width, /%/, `宽度仍是百分比: ${width}`);
  assert.doesNotMatch(height, /%/, `高度仍是百分比: ${height}`);
  assert.ok(Number(width) > 0, '宽度必须是正数');
  assert.ok(Number(height) > 0, '高度必须是正数');
  // jsdom 的 viewBox.baseVal 不可靠（读不到真实比例），纵横比在真机探针
  // scripts/tmp/perf/viewer-size.mjs 里验证；这里只钉住「不是百分比」这条回归。
  cleanup();
});

test('删除按钮：mousedown 不关闭，click 才执行删除并关闭', () => {
  const { overlay, deleted } = setup();
  const remove = overlay.querySelector('.mle-diagram-delete');
  assert.ok(remove, '缺少删除按钮');
  remove.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
  assert.ok(document.querySelector('.mle-diagram-viewer'), 'mousedown 就把查看层关掉了');
  remove.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  assert.equal(deleted.length, 1, '删除回调没有触发');
  assert.ok(!document.querySelector('.mle-diagram-viewer'), '删除后查看层应关闭');
  cleanup();
});

test('点击图内任意位置不关闭（包括图周围留白）', () => {
  const { overlay } = setup();
  for (const selector of ['.mle-diagram-stage svg', '.mle-diagram-stage']) {
    const target = overlay.querySelector(selector);
    target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
    assert.ok(document.querySelector('.mle-diagram-viewer'), `点 ${selector} 不应关闭`);
  }
  cleanup();
});

test('点击真正的背景（overlay 自身）关闭', () => {
  const { overlay } = setup();
  overlay.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
  assert.ok(!document.querySelector('.mle-diagram-viewer'), '点背景应关闭');
  cleanup();
});

test('Esc 关闭', () => {
  setup();
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  assert.ok(!document.querySelector('.mle-diagram-viewer'), 'Esc 没有关闭');
  cleanup();
});

test('滚轮缩放改变 transform，双击复位', () => {
  const { overlay } = setup();
  const stage = overlay.querySelector('.mle-diagram-stage');
  const initial = stage.style.transform;
  overlay.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, clientX: 300, clientY: 200, bubbles: true, cancelable: true }));
  const zoomed = stage.style.transform;
  assert.notEqual(zoomed, initial, '滚轮没有缩放');
  assert.match(zoomed, /scale\(1\.15\)/, `缩放档位不对: ${zoomed}`);

  overlay.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
  assert.equal(stage.style.transform, initial, '双击没有复位');
  cleanup();
});

test('缩放有上下限（不会无限放大/缩小到负数）', () => {
  const { overlay } = setup();
  const stage = overlay.querySelector('.mle-diagram-stage');
  for (let i = 0; i < 40; i += 1) {
    overlay.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, clientX: 100, clientY: 100, bubbles: true, cancelable: true }));
  }
  const scale = Number(/scale\(([\d.]+)\)/.exec(stage.style.transform)?.[1] ?? '0');
  assert.ok(scale <= 8.0001, `放大超过上限: ${scale}`);

  for (let i = 0; i < 60; i += 1) {
    overlay.dispatchEvent(new WheelEvent('wheel', { deltaY: 100, clientX: 100, clientY: 100, bubbles: true, cancelable: true }));
  }
  const min = Number(/scale\(([\d.]+)\)/.exec(stage.style.transform)?.[1] ?? '0');
  assert.ok(min >= 1, `缩小低于下限: ${min}`);
  cleanup();
});

test('拖动让图跟随指针位移', () => {
  const { overlay } = setup();
  const stage = overlay.querySelector('.mle-diagram-stage');
  const svg = overlay.querySelector('.mle-diagram-stage svg');
  // 先放大，否则拖动没有意义（scale=1 时也允许平移，但这里验证的是累积）
  overlay.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, clientX: 400, clientY: 300, bubbles: true, cancelable: true }));

  svg.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: 400, clientY: 300 }));
  window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 460, clientY: 340 }));
  window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));

  const t = stage.style.transform;
  const match = /translate\(([-\d.e]+)px, ([-\d.e]+)px\)/.exec(t);
  assert.ok(match, `没有 translate: ${t}`);
  const [, tx, ty] = match;
  // jsdom 的 getBoundingClientRect 是固定桩，缩放锚点补偿会带来常量偏移；
  // 这里断言「拖动确实产生了位移」，绝对值在真机 viewer-zoom-real.mjs 里验证。
  assert.ok(
    Math.abs(Number(tx)) > 0.5 || Math.abs(Number(ty)) > 0.5,
    `拖动没有产生位移: ${t}`
  );
  cleanup();
});

test('关闭时把焦点交回内容根，并用 preventScroll', () => {
  const { content } = setup();
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  const options = content.dataset.focusOptions;
  assert.ok(options, `没有把焦点交回编辑器（同元素? ${document.querySelector('.mle-content') === content}）`);
  assert.match(options, /preventScroll/, '必须用 preventScroll，否则页面会跳动');
  cleanup();
});

test('关闭后滚动位置恢复到打开前的值', () => {
  // 注意顺序：位置是在**打开前**记录的。打开之后再改 scrollTop 不属于本用例
  // （那属于「查看层开着时页面被别的力量滚了」，不在保证范围内）。
  const host = document.createElement('div');
  host.className = 'mle-host';
  document.body.appendChild(host);
  host.scrollTop = 777;
  assert.equal(host.scrollTop, 777, '测试前提：jsdom 能存住 scrollTop');

  const source = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  source.setAttribute('viewBox', '0 0 100 50');
  showDiagramViewer(source);

  // 模拟浏览器在查看层开着时被「聚焦」带偏了位置
  host.scrollTop = 0;
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  assert.equal(host.scrollTop, 777, '关闭时应恢复到打开前的滚动位置');
  cleanup();
});

test('再次打开会先关闭上一个，不会叠两层', () => {
  setup();
  const source2 = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  source2.setAttribute('viewBox', '0 0 10 10');
  showDiagramViewer(source2);
  assert.equal(document.querySelectorAll('.mle-diagram-viewer').length, 1, '查看层叠了两层');
  cleanup();
});
test('图表 NodeView 源码里：单击延迟开、双击取消（不能互相抢）', async () => {
  // 回归：查看层是全屏遮罩。单击第一下就打开它，第二下会落在遮罩上，
  // `dblclick` 永远到不了 NodeView —— 表现为「双击出不来源码编辑」。
  // 修法是延迟打开，双击时取消。
  const source = await import('node:fs').then(fs =>
    fs.readFileSync(new URL('../src/webview/extensions/diagramNodeView.ts', import.meta.url), 'utf8')
  );
  assert.match(source, /DOUBLE_CLICK_WINDOW_MS/, '缺少延迟打开的双击窗口');
  assert.match(source, /openTimer/, '缺少待开定时器');
  // 双击处理器必须取消待开的查看层
  const dbl = source.slice(source.indexOf('const onDblClick'));
  assert.match(dbl.slice(0, 600), /clearTimeout\(openTimer\)/, '双击没有取消待开的查看层');
  // mousedown 里不能 preventDefault，否则浏览器不合成 dblclick
  const md = source.slice(source.indexOf('const onPreviewMouseDown'), source.indexOf('const onDone'));
  assert.doesNotMatch(md, /event\.preventDefault\(\)/, 'mousedown 里的 preventDefault 会杀掉 dblclick');
});

/**
 * 顶部居中工具条：编辑 / 复制 / 删除 / 退出 排成一排（用户要求「放最上面两角
 * 感觉操作不方便」，改成居中一排）。
 */
test('工具条：按钮按 编辑 → 复制 → 删除 → 退出 的顺序排在 .mle-diagram-chrome 里', () => {
  const host = document.createElement('div');
  host.className = 'mle-host';
  document.body.appendChild(host);
  const source = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  source.setAttribute('viewBox', '0 0 400 200');
  source.setAttribute('width', '400');
  source.setAttribute('height', '200');
  showDiagramViewer(source, { onDelete: () => {}, onEdit: () => {} });
  const chrome = document.querySelector('.mle-diagram-viewer .mle-diagram-chrome');
  assert.ok(chrome, '缺少居中工具条');
  const labels = [...chrome.querySelectorAll('button')].map(b => b.textContent);
  assert.deepEqual(labels, ['编辑', '复制', '删除', '退出'], `按钮顺序不对：${labels.join(' / ')}`);
  cleanup();
});

test('工具条：编辑按钮退出查看层并触发 onEdit（回到源码编辑态）', () => {
  const host = document.createElement('div');
  host.className = 'mle-host';
  document.body.appendChild(host);
  const source = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  source.setAttribute('viewBox', '0 0 400 200');
  let edited = 0;
  showDiagramViewer(source, { onEdit: () => { edited += 1; } });
  const edit = document.querySelector('.mle-diagram-viewer .mle-diagram-edit');
  assert.ok(edit, '缺少编辑按钮');
  edit.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
  assert.ok(document.querySelector('.mle-diagram-viewer'), 'mousedown 不应提前关掉查看层');
  edit.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  assert.equal(edited, 1, 'onEdit 没被调用');
  assert.ok(!document.querySelector('.mle-diagram-viewer'), '点编辑后查看层应关闭');
  cleanup();
});

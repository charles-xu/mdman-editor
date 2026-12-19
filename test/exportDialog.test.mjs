import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body><div id="pm"></div></body></html>', {
  pretendToBeVisual: true,
});
const g = {
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement,
  Element: dom.window.Element,
  Node: dom.window.Node,
  MouseEvent: dom.window.MouseEvent,
  KeyboardEvent: dom.window.KeyboardEvent,
};
for (const [k, v] of Object.entries(g)) {
  try {
    globalThis[k] = v;
  } catch {
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  }
}

const ctx = await import('../dist/test/contextMenu.js');
const dlg = await import('../dist/test/exportDialog.js');

const menu = () => document.querySelector('.mle-ctx');
const items = () => Array.from(document.querySelectorAll('.mle-ctx-item'));
const labels = () => items().map(node => node.querySelector('.mle-ctx-label')?.textContent);

function rightClick(target, x = 100, y = 100) {
  const event = new dom.window.MouseEvent('contextmenu', {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
  });
  target.dispatchEvent(event);
  return event;
}

function key(node, k) {
  node.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
}

const sampleItems = () => [
  { id: 'copy', label: '复制', hint: 'Ctrl+C', run: () => calls.push('copy') },
  { id: 'sep', label: '', separator: true },
  { id: 'export', label: '导出为 Word…', run: () => calls.push('export') },
  { id: 'nope', label: '禁用项', disabled: true, run: () => calls.push('nope') },
];
let calls = [];

test('右键菜单出现，并且吞掉浏览器原生菜单', () => {
  calls = [];
  const host = document.getElementById('pm');
  const bound = ctx.attachContextMenu(host, sampleItems);
  const event = rightClick(host);
  assert.equal(event.defaultPrevented, true, '必须 preventDefault，否则露出浏览器菜单');
  assert.ok(menu(), '菜单没渲染');
  assert.deepEqual(labels(), ['复制', '导出为 Word…', '禁用项']);
  assert.equal(document.querySelectorAll('.mle-ctx-sep').length, 1, '分隔线数量不对');
  bound.dispose();
});

/**
 * 回归：菜单节点绝不能落进 ProseMirror 的视图树。
 * PM 观察自己的 DOM，外来子节点意味着伪 mutation、丢选区甚至视图重建。
 */
test('菜单挂在 document.body，不在编辑器 DOM 里', () => {
  const host = document.getElementById('pm');
  const bound = ctx.attachContextMenu(host, sampleItems);
  rightClick(host);
  const node = menu();
  assert.ok(node, '没有菜单');
  assert.equal(node.parentElement, document.body, '菜单必须挂在 body 下');
  assert.equal(host.contains(node), false, '菜单混进了编辑器 DOM');
  assert.equal(host.children.length, 0, '编辑器 DOM 被污染');
  bound.dispose();
});

test('方向键跳过禁用项，Enter 只触发可用项', () => {
  calls = [];
  const host = document.getElementById('pm');
  const bound = ctx.attachContextMenu(host, sampleItems);
  rightClick(host);
  const node = menu();
  assert.equal(items()[0].classList.contains('is-active'), true, '默认应落在第一个可用项');

  key(node, 'ArrowDown'); // -> 导出
  assert.equal(items()[1].classList.contains('is-active'), true);
  key(node, 'ArrowDown'); // -> 跳过禁用项，绕回 复制
  assert.equal(items()[0].classList.contains('is-active'), true, '禁用项不该被停住');
  key(node, 'Enter');
  assert.deepEqual(calls, ['copy']);
  assert.equal(menu(), null, '触发后菜单要关掉');
  bound.dispose();
});

test('点击项执行动作；点击外部只关闭', () => {
  calls = [];
  const host = document.getElementById('pm');
  const bound = ctx.attachContextMenu(host, sampleItems);

  rightClick(host);
  items()[1].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  assert.deepEqual(calls, ['export']);

  rightClick(host);
  document.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true }));
  assert.equal(menu(), null, '点外部要关闭');
  assert.deepEqual(calls, ['export'], '点外部不该触发任何动作');

  rightClick(host);
  key(menu(), 'Escape');
  assert.equal(menu(), null, 'Esc 要关闭');
  bound.dispose();
});

test('禁用项点了不执行', () => {
  calls = [];
  const host = document.getElementById('pm');
  const bound = ctx.attachContextMenu(host, sampleItems);
  rightClick(host);
  items()[2].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  assert.deepEqual(calls, [], '禁用项被触发了');
  bound.dispose();
});

test('再次右键替换旧菜单，不叠加', () => {
  const host = document.getElementById('pm');
  const bound = ctx.attachContextMenu(host, sampleItems);
  rightClick(host, 10, 10);
  rightClick(host, 20, 20);
  assert.equal(document.querySelectorAll('.mle-ctx').length, 1, '菜单叠了');
  bound.dispose();
});

/**
 * 回归：菜单会把焦点放在自己身上（否则收不到 ↑/↓），菜单一消失焦点就落到
 * body，之后打字毫无反应。所以关闭时必须回调，让 main.ts 把键盘还给编辑器；
 * 但如果接着弹出了别的浮层，焦点要归那个浮层。
 */
test('菜单关闭时回调，且回调在菜单已消失之后', () => {
  const host = document.getElementById('pm');
  let closedCount = 0;
  let menuStillThere = null;
  const bound = ctx.attachContextMenu(host, sampleItems, () => {
    closedCount++;
    menuStillThere = document.querySelector('.mle-ctx');
  });

  assert.equal(ctx.contextMenuOpen(), false, '初始不应报告菜单打开');
  rightClick(host);
  assert.equal(ctx.contextMenuOpen(), true, '菜单打开时应报告为真，否则编辑器会把焦点抢走');

  key(menu(), 'Escape');
  assert.equal(closedCount, 1, '关闭必须触发回调，否则键盘永远回不到编辑器');
  assert.equal(menuStillThere, null, '回调时菜单应已移除，否则回调里又会看到它开着');
  assert.equal(ctx.contextMenuOpen(), false);

  // 选中一项也算关闭。
  rightClick(host);
  items()[0].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  assert.equal(closedCount, 2, '执行菜单项也必须触发关闭回调');
  bound.dispose();
});

/* ------------------------------------------------------------- 导出对话框 */

const state = (over = {}) => ({
  fileName: '规范v3.md',
  outputPath: 'D:/out/规范v3.docx',
  templates: [
    {
      key: 'global:公司规范', name: '公司规范', scope: 'global',
      hasFurniture: true, furniture: ['页眉', '页脚'], profilePath: 'D:/t/公司规范.style.json',
    },
    {
      key: 'project:极简', name: '极简', scope: 'project',
      hasFurniture: false, furniture: [], profilePath: 'D:/t/极简.style.json',
    },
  ],
  lastTemplate: 'global:公司规范',
  numbering: 'auto',
  templateFolder: 'D:/global-templates',
  projectTemplateFolder: 'D:/t',
  revision: 0,
  ...over,
});

function freshBridge() {
  const seen = [];
  return {
    seen,
    browse: () => seen.push(['browse']),
    newTemplate: () => seen.push(['newTemplate']),
    newTemplatePick: () => seen.push(['newTemplatePick']),
    newTemplateCreate: (name, sourcePath, scope) => seen.push(['newTemplateCreate', name, sourcePath, scope]),
    newTemplateBack: () => seen.push(['newTemplateBack']),
    abort: () => seen.push(['abort']),
    deleteTemplate: key => seen.push(['deleteTemplate', key]),
    submit: values => seen.push(['submit', values]),
    cancel: () => seen.push(['cancel']),
    openSettings: () => seen.push(['openSettings']),
  };
}

const q = sel => document.querySelector(`.mle-dlg ${sel}`);
const fieldOf = name => document.querySelector(`.mle-dlg [data-field="${name}"]`);
const btn = text => Array.from(document.querySelectorAll('.mle-dlg-btn')).find(x => x.textContent === text);

test('对话框只有三项：模板、章节自动编码、输出位置', () => {
  const b = freshBridge();
  dlg.openExportDialog(state({ numbering: 'off', lastTemplate: 'project:极简' }), b);
  assert.ok(document.querySelector('.mle-dlg'), '对话框没渲染');
  assert.equal(fieldOf('template').value, 'project:极简', '没沿用上次模板');
  assert.equal(fieldOf('numbering').checked, false, 'numbering=off 却没取消勾选');
  assert.equal(fieldOf('output').value, 'D:/out/规范v3.docx');
  // 版面（目录 / 页面 / 页边距）已按要求移除，它让对话框长得像设置页
  for (const gone of ['toc', 'tocDepth', 'page', 'margins']) {
    assert.equal(fieldOf(gone), null, `版面字段 ${gone} 不该再出现`);
  }
  assert.equal(document.querySelector('.mle-dlg-details'), null, '折叠区不该再出现');
  const labels = Array.from(document.querySelectorAll('.mle-dlg-field-label')).map(n => n.textContent);
  assert.deepEqual(labels, ['模板', '输出到'], `字段标题不对：${JSON.stringify(labels)}`);
  assert.match(document.querySelector('.mle-dlg-check').textContent, /章节自动编码/);
  // 模板要能看出有没有页眉页脚，否则用户不知道为什么会丢家具
  const opts = Array.from(fieldOf('template').options).map(o => o.textContent);
  assert.match(opts.join('|'), /公司规范（全局 · 含页眉 \/ 页脚）/);
  assert.match(opts.join('|'), /极简（项目 · 仅字体版式）/);
});

test('复选框勾=带编号、不勾=不带，提交只交三个值', () => {
  const b = freshBridge();
  dlg.openExportDialog(state({ numbering: 'off' }), b);
  assert.equal(dlg.exportDialogValues().numbering, 'off');
  fieldOf('numbering').checked = true;
  fieldOf('template').value = 'global:公司规范';
  fieldOf('output').value = 'D:/x/y.docx';
  q('.mle-dlg-btn.is-primary').click();
  assert.equal(b.seen.length, 1);
  assert.deepEqual(b.seen[0], [
    'submit',
    { templateKey: 'global:公司规范', numbering: 'auto', outputPath: 'D:/x/y.docx' },
  ]);
});

/**
 * 回归：用户报「新建选了 word 文档后没反应」。根因是新建成功后既不选中新
 * 模板也不提示，下拉框显示的还是原值。revision 就是用来区分"宿主主动改选"
 * 和"普通刷新"的。
 */
test('新建模板后必须自动选中并给出可见反馈', () => {
  const b = freshBridge();
  dlg.openExportDialog(state({ lastTemplate: 'project:极简' }), b);
  assert.equal(fieldOf('template').value, 'project:极简');

  dlg.updateExportDialog(
    state({
      revision: 1,
      lastTemplate: 'global:新模板',
      templates: [...state().templates, { key: 'global:新模板', name: '新模板', scope: 'global', hasFurniture: true, furniture: ['页眉'], profilePath: 'p' }],
      notice: '模板「新模板」已创建并选中（含页眉）。',
    })
  );
  assert.equal(fieldOf('template').value, 'global:新模板', '新建后没选中新模板');
  assert.match(document.querySelector('.mle-dlg-status').textContent, /已创建并选中/);
  assert.equal(document.querySelector('.mle-dlg-status').classList.contains('is-error'), true);
  assert.equal(q('.mle-dlg-btn.is-danger').disabled, false, '选中新模板后删除按钮该可用');
});

test('普通刷新（revision 不变）保留用户已改的选择', () => {
  const b = freshBridge();
  dlg.openExportDialog(state(), b);
  fieldOf('template').value = 'global:公司规范';
  fieldOf('numbering').checked = false;
  fieldOf('output').value = 'D:/keep/me.docx';

  b.seen.length = 0;
  btn('新建…').click();
  assert.deepEqual(b.seen, [['newTemplate']]);

  dlg.updateExportDialog(
    state({ revision: 0, templates: [...state().templates, { key: 'global:X', name: 'X', scope: 'global', hasFurniture: false, furniture: [], profilePath: 'p' }] })
  );
  assert.equal(fieldOf('template').value, 'global:公司规范', '普通刷新丢了已选模板');
  assert.equal(fieldOf('numbering').checked, false, '普通刷新改了用户的勾选');
  assert.equal(fieldOf('output').value, 'D:/keep/me.docx', '普通刷新丢了输出路径');
});

test('被删掉的模板不再停留在选中态，也不静默换成别的', () => {
  const b = freshBridge();
  dlg.openExportDialog(state(), b);
  fieldOf('template').value = 'global:公司规范';
  dlg.updateExportDialog({
    ...state({ revision: 1, templates: [state().templates[1]], lastTemplate: null }),
    notice: '模板「公司规范」已删除，已改回「不使用模板」；需要的话请手动选一个。',
  });
  assert.equal(fieldOf('template').value, '', '幽灵模板还挂着');
  assert.equal(dlg.exportDialogValues().templateKey, null, 'collect 还在交旧名字');
  assert.match(document.querySelector('.mle-dlg-status').textContent, /已删除.*手动选一个/);
});

test('输出路径为空时不导出，就地报错', () => {
  const b = freshBridge();
  dlg.openExportDialog(state({ outputPath: '' }), b);
  q('.mle-dlg-btn.is-primary').click();
  assert.deepEqual(b.seen, [], '空路径也提交了');
  assert.match(q('.mle-dlg-status').textContent, /输出文件路径/);
  assert.equal(q('.mle-dlg-status').classList.contains('is-error'), true);
});

/**
 * 回归：用户报「导出确认后没有反应，是不是卡了」。
 * 静态一行「正在导出…」+ 全部控件置灰，跑 10~60 秒的 pandoc 就是这副样子。
 * 现在导出中给的是：会走的秒表 + 当前阶段 + 一个真能中止的按钮。
 */
test('导出中：状态行在走、控件锁住、有可用的中止', () => {
  const b = freshBridge();
  dlg.openExportDialog(state(), b);
  dlg.setExportDialogBusy(true, '正在导出…');
  const status = q('.mle-dlg-status').textContent;
  assert.match(status, /正在导出… \d+s/, `状态行该带在走的秒数：${status}`);
  assert.equal(fieldOf('template').hasAttribute('disabled'), true, '导出中模板选择器没锁');
  assert.equal(fieldOf('output').hasAttribute('disabled'), true, '导出中输出路径没锁');

  const stop = q('[data-role="abort"]');
  assert.ok(stop, '导出中没有中止按钮');
  assert.equal(stop.hasAttribute('disabled'), false, '中止按钮被自己禁掉了');
  stop.click();
  assert.deepEqual(b.seen, [['abort']], '中止没通知宿主');

  dlg.setExportDialogBusy(false);
  assert.equal(q('.mle-dlg-btn.is-primary').textContent, '导出', '结束后没把导出按钮放回来');
  assert.equal(fieldOf('template').hasAttribute('disabled'), false, '结束后没解锁');
  assert.equal(q('[data-role="abort"]'), null, '结束后中止按钮该消失');

  dlg.reportExportDialog(false, 'pandoc 退出码 2');
  assert.equal(dlg.exportDialogOpen(), true, '失败不该关窗');
  assert.equal(q('.mle-dlg-status').textContent, 'pandoc 退出码 2');

  dlg.reportExportDialog(true);
  assert.equal(dlg.exportDialogOpen(), false, '成功后没关窗');
});

/**
 * 阶段标签必须能改进状态行。宿主报「pandoc 生成 Word」而对话框还写着
 * 「保存文档」，用户就分不清到底动没动。
 */
test('阶段更新会写进状态行', () => {
  const b = freshBridge();
  dlg.openExportDialog(state(), b);
  dlg.setExportDialogBusy(true, '保存文档');
  dlg.setExportDialogProgress('pandoc 生成 Word');
  assert.match(q('.mle-dlg-status').textContent, /pandoc 生成 Word/);
  dlg.setExportDialogBusy(false);
});

/**
 * 导出中按 Esc 是「停下这个」，不是「把证据藏起来」：必须走中止，
 * 并且窗口留着让中止结果看得见。
 */
test('导出中按 Esc 走中止，不静默关窗', () => {
  const b = freshBridge();
  dlg.openExportDialog(state(), b);
  dlg.setExportDialogBusy(true, '正在导出…');
  document
    .querySelector('.mle-dlg-backdrop')
    .dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  assert.deepEqual(b.seen, [['abort']], `导出中 Esc 该中止：${JSON.stringify(b.seen)}`);
  assert.equal(dlg.exportDialogOpen(), true, '导出中 Esc 不该把窗关掉');
  dlg.setExportDialogBusy(false);
});

test('导出中点遮罩不关窗', () => {
  const b = freshBridge();
  dlg.openExportDialog(state(), b);
  dlg.setExportDialogBusy(true, '正在导出…');
  document
    .querySelector('.mle-dlg-backdrop')
    .dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true }));
  assert.deepEqual(b.seen, [], '导出中点遮罩不该取消');
  assert.equal(dlg.exportDialogOpen(), true);
  dlg.setExportDialogBusy(false);
});

/* --------------------------------------------------- 新建模板：在框里问名字 */

const draft = (over = {}) => ({
  sourcePath: 'D:/docs/公司模板.docx',
  suggestedName: '公司模板',
  scope: 'global',
  ...over,
});

/**
 * 回归：用户报「新建模板的名称输入跳到最上面去了，很费劲才到，不应该替换
 * 当前对话框嘛」。showInputBox 画在窗口顶部，对话框在编辑器中间，两者隔着
 * 一整个视口。这一步把名字问在框里。
 */
test('新建模板步骤替换对话框本体，名字输入就在眼前', () => {
  const b = freshBridge();
  dlg.openExportDialog(state({ newTemplate: draft() }), b);
  assert.equal(dlg.exportDialogNewTemplateStep(), true, '没进新建步骤');
  const name = fieldOf('newTemplate');
  assert.ok(name, '框里没有模板名称输入');
  assert.equal(name.value, '公司模板', '没拿源文件名预填');
  assert.equal(document.activeElement, name, '焦点不在名称输入上');
  // 表单节点必须真的不在了，否则两套 UI 并存
  assert.equal(fieldOf('template'), null, '步骤里还留着模板选择器');
  assert.match(q('.mle-dlg-path').textContent, /公司模板\.docx/, '没显示源文件');
  assert.ok(btn('创建模板'), '没有创建按钮');
  assert.ok(btn('返回'), '没有返回按钮');
});

test('步骤里创建：把名字和源文件一起交给宿主', () => {
  const b = freshBridge();
  dlg.openExportDialog(state({ newTemplate: draft() }), b);
  fieldOf('newTemplate').value = ' 我的模板 ';
  btn('创建模板').click();
  assert.deepEqual(b.seen, [['newTemplateCreate', '我的模板', 'D:/docs/公司模板.docx', 'global']]);
});

/**
 * 保存到哪必须让用户在**创建之前**选一次，默认全局；没有工作区时「项目」不可用。
 *
 * 两套库的区别对用户是真实的选择（全局 = 所有项目共用；项目 = 随仓库提交），
 * 替用户决定或事后才让他发现，就是「模板跑到别的项目里去了」。
 */
test('新建步骤问「保存到」：默认全局，切到项目会带上项目', () => {
  const b = freshBridge();
  dlg.openExportDialog(state({ newTemplate: draft() }), b);
  assert.equal(fieldOf('scope-global').checked, true, '默认必须是全局');
  assert.equal(fieldOf('scope-project').checked, false);
  assert.match(fieldOf('scopeHint').textContent, /全局库：D:\/global-templates/, '没显示全局库位置');

  fieldOf('scope-project').checked = true;
  fieldOf('scope-project').dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  assert.match(fieldOf('scopeHint').textContent, /项目库：D:\/t/, '切到项目后提示没换');
  btn('创建模板').click();
  assert.deepEqual(b.seen, [['newTemplateCreate', '公司模板', 'D:/docs/公司模板.docx', 'project']]);
});

test('没有工作区时「项目」是禁用的，提交永远是全局', () => {
  const b = freshBridge();
  // 宿主推来一个「记住的是 project」的草稿，但这一侧没有项目库：必须回落到
  // 全局，而且**单选控件的状态要跟着回落**（否则屏幕上勾着项目、提交的是全局）。
  dlg.openExportDialog(
    state({ newTemplate: draft({ scope: 'project' }), projectTemplateFolder: null }),
    b
  );
  assert.equal(fieldOf('scope-project').disabled, true, '无工作区时项目应为禁用');
  assert.equal(fieldOf('scope-global').checked, true, '禁用项不该是选中态');
  assert.equal(fieldOf('scope-project').checked, false, '禁用项不该是选中态');
  btn('创建模板').click();
  assert.equal(b.seen[0]?.[3], 'global', '无项目库时必须提交到全局');
});

test('名称为空就地拦住，不打扰宿主', () => {
  const b = freshBridge();
  dlg.openExportDialog(state({ newTemplate: draft({ suggestedName: '' }) }), b);
  btn('创建模板').click();
  assert.deepEqual(b.seen, [], '空名称也提交了');
  assert.match(fieldOf('newTemplateError').textContent, /不能为空/);
});

test('宿主把步骤推回来带错误时，保留用户输的名字并显示原因', () => {
  const b = freshBridge();
  dlg.openExportDialog(state({ newTemplate: draft() }), b);
  dlg.updateExportDialog(state({ newTemplate: draft({ suggestedName: 'a/b', error: '名称不能包含路径分隔符' }) }));
  assert.equal(fieldOf('newTemplate').value, 'a/b', '错误后名字被预填值盖掉了');
  assert.match(fieldOf('newTemplateError').textContent, /路径分隔符/);
});

test('返回把表单恢复成用户离开时的样子', () => {
  const b = freshBridge();
  dlg.openExportDialog(state(), b);
  fieldOf('template').value = 'project:极简';
  fieldOf('numbering').checked = false;
  fieldOf('output').value = 'D:/drafts/temp.docx';

  dlg.updateExportDialog(state({ newTemplate: draft() }));
  assert.equal(dlg.exportDialogNewTemplateStep(), true);
  btn('返回').click();

  assert.equal(dlg.exportDialogNewTemplateStep(), false, '返回后还在步骤里');
  assert.equal(fieldOf('template').value, 'project:极简', '返回丢了模板选择');
  assert.equal(fieldOf('numbering').checked, false, '返回丢了勾选');
  assert.equal(fieldOf('output').value, 'D:/drafts/temp.docx', '返回丢了输出路径');
  assert.deepEqual(b.seen, [['newTemplateBack']], '返回没通知宿主');
});

test('步骤里重新选择走宿主，取消选择则留在原步骤', () => {
  const b = freshBridge();
  dlg.openExportDialog(state({ newTemplate: draft() }), b);
  btn('重新选择…').click();
  assert.deepEqual(b.seen, [['newTemplatePick']]);
});

test('创建成功后宿主改选：步骤消失，新模板显示为已选', () => {
  const b = freshBridge();
  dlg.openExportDialog(state({ newTemplate: draft(), lastTemplate: 'project:极简' }), b);
  dlg.updateExportDialog(
    state({
      revision: 1,
      lastTemplate: 'global:公司模板',
      templates: [...state().templates, { key: 'global:公司模板', name: '公司模板', scope: 'global', hasFurniture: true, furniture: ['页眉'], profilePath: 'p' }],
      notice: '模板「公司模板」已创建并选中（含页眉）。',
    })
  );
  assert.equal(dlg.exportDialogNewTemplateStep(), false, '创建成功后还停在步骤里');
  assert.equal(fieldOf('template').value, 'global:公司模板', '新模板没显示成已选');
  assert.match(q('.mle-dlg-status').textContent, /已创建并选中/);
});

test('取消 / Esc / 点遮罩都通知宿主并关闭', () => {
  for (const how of ['button', 'escape', 'backdrop']) {
    const b = freshBridge();
    dlg.openExportDialog(state(), b);
    if (how === 'button') q('.mle-dlg-foot .mle-dlg-btn').click();
    if (how === 'escape') document.querySelector('.mle-dlg-backdrop').dispatchEvent(
      new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    );
    if (how === 'backdrop') document.querySelector('.mle-dlg-backdrop').dispatchEvent(
      new dom.window.MouseEvent('mousedown', { bubbles: true })
    );
    assert.deepEqual(b.seen, [['cancel']], `${how} 没有正确取消`);
    assert.equal(dlg.exportDialogOpen(), false, `${how} 之后窗还开着`);
  }
});

test('删除按钮：没选模板时禁用，选了就把名字交给宿主', () => {
  const b = freshBridge();
  dlg.openExportDialog(state({ lastTemplate: null }), b);
  assert.equal(q('.mle-dlg-btn.is-danger').disabled, true, '未选模板却可删除');

  fieldOf('template').value = 'global:公司规范';
  fieldOf('template').dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  assert.equal(q('.mle-dlg-btn.is-danger').disabled, false, '选了模板还是禁用');
  q('.mle-dlg-btn.is-danger').click();
  assert.deepEqual(b.seen, [['deleteTemplate', 'global:公司规范']]);
  assert.equal(dlg.exportDialogValues().templateKey, 'global:公司规范');
});

test('浏览按钮走宿主，路径回填', () => {
  const b = freshBridge();
  dlg.openExportDialog(state(), b);
  btn('浏览…').click();
  assert.deepEqual(b.seen, [['browse']]);
  fieldOf('output').value = 'D:/picked.docx';
  assert.equal(dlg.exportDialogValues().outputPath, 'D:/picked.docx');
});

test('焦点循环在首尾之间回环，disabled 控件不参与', () => {
  const b = freshBridge();
  dlg.openExportDialog(state({ lastTemplate: null }), b);
  const backdrop = document.querySelector('.mle-dlg-backdrop');
  const tab = shift => backdrop.dispatchEvent(
    new dom.window.KeyboardEvent('keydown', { key: 'Tab', shiftKey: !!shift, bubbles: true, cancelable: true })
  );
  const close = document.querySelector('.mle-dlg-x');
  const go = q('.mle-dlg-btn.is-primary');

  go.focus();
  tab(false);
  assert.equal(document.activeElement, close, 'Tab 到末尾没回环到第一个可达控件');

  close.focus();
  tab(true);
  assert.equal(document.activeElement, go, 'Shift+Tab 没跳到最后一个可达控件');

  document.body.focus();
  tab(false);
  assert.equal(document.activeElement, close, '焦点逃出对话框了');
});

/* --------------------------------------------------- 缺依赖：只提示，不给操作 */

const PANDOC_BLOCK = {
  kind: 'pandoc',
  title: '未安装 pandoc 3.x',
  detail: 'pandoc 是生成 Word 的唯一可靠通道，PATH 里找不到它就无法导出。',
  command: 'winget install --id JohnMacFarlane.Pandoc',
  url: 'https://pandoc.org/installing.html',
};
const SKILL_BLOCK = {
  kind: 'skill',
  title: '缺少 docx-markdown 技能脚本',
  detail: '导出靠它做页眉页脚与样式注入。\n安装该技能，或把下面的设置指到它的目录。',
  setting: 'mdman.docx.skillPath',
};

test('缺 pandoc 时不渲染表单，只给安装提示', () => {
  const b = freshBridge();
  dlg.openExportDialog(state({ blocked: PANDOC_BLOCK }), b);
  assert.equal(dlg.exportDialogBlocked(), true);
  assert.equal(fieldOf('template'), null, '不该出现模板选择器');
  assert.equal(fieldOf('output'), null, '不该出现输出路径');
  assert.equal(fieldOf('numbering'), null, '不该出现章节编号勾选');
  const primary = document.querySelector('.mle-dlg-btn.is-primary');
  assert.notEqual(primary?.textContent, '导出', 'blocked 态不该有「导出」按钮');
  assert.equal(primary?.textContent, '知道了', '主按钮应是「知道了」');
  assert.ok(document.querySelector('.mle-dlg-block'), '没有提示面板');
  assert.match(document.querySelector('.mle-dlg-block-title').textContent, /未安装 pandoc/);
  assert.match(document.querySelector('.mle-dlg-block-code code').textContent, /winget install/);
});

test('提示面板：复制命令、知道了关闭并通知宿主', () => {
  const written = [];
  dom.window.navigator.clipboard = { writeText: async t => void written.push(t) };
  const b = freshBridge();
  dlg.openExportDialog(state({ blocked: PANDOC_BLOCK }), b);
  const copy = btn('复制命令');
  assert.ok(copy, '没有复制命令按钮');
  copy.click();
  assert.deepEqual(written, ['winget install --id JohnMacFarlane.Pandoc']);

  const ok = document.querySelector('.mle-dlg-btn.is-primary');
  assert.equal(ok.textContent, '知道了');
  ok.click();
  assert.deepEqual(b.seen, [['cancel']]);
  assert.equal(dlg.exportDialogOpen(), false);
});

test('缺技能脚本：给「打开设置」而不是安装命令', () => {
  const b = freshBridge();
  dlg.openExportDialog(state({ blocked: SKILL_BLOCK }), b);
  assert.equal(document.querySelector('.mle-dlg-block-code'), null, '没有安装命令时不该造假命令框');
  const settings = btn('打开设置');
  assert.ok(settings, '没有打开设置按钮');
  settings.click();
  assert.deepEqual(b.seen, [['openSettings']]);
  assert.match(document.body.textContent, /mdman\.docx\.skillPath/);
});

test('宿主可以在对话框开着时切成缺依赖态', () => {
  const b = freshBridge();
  dlg.openExportDialog(state(), b);
  assert.ok(fieldOf('template'), '先应是表单态');
  dlg.updateExportDialog(state({ blocked: PANDOC_BLOCK }));
  assert.equal(fieldOf('template'), null, '切成 blocked 后表单还在');
  assert.match(document.querySelector('.mle-dlg-block-title').textContent, /pandoc/);
  dlg.updateExportDialog(state());
  assert.equal(dlg.exportDialogBlocked(), false);
  assert.ok(fieldOf('template'), '修好后没回到表单');
});

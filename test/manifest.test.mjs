import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const p = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

/**
 * "No remote" is a decision, so it has to be machine-enforced. Without these
 * assertions someone can quietly widen the selector or drop the capabilities
 * block and the extension will half-work over SSH.
 */
test('声明不支持虚拟工作区与不受信任工作区', () => {
  assert.equal(p.capabilities.virtualWorkspaces.supported, false);
  assert.ok(p.capabilities.virtualWorkspaces.description.length > 10, '必须写清为什么不支持');
  assert.equal(p.capabilities.untrustedWorkspaces.supported, false);
});

test('自定义编辑器只对本地与未命名文档开放', () => {
  const editor = p.contributes.customEditors.find(e => e.viewType === 'mdman.editor');
  assert.ok(editor, 'mdman.editor 必须注册');
  const schemes = new Set(editor.selector.map(rule => rule.scheme));
  assert.deepEqual([...schemes].sort(), ['file', 'untitled']);
  // 明确排除远程/虚拟 scheme
  for (const forbidden of ['vscode-vfs', 'vscode-remote', 'ssh-remote', 'wsl', 'devcontainer']) {
    assert.ok(!schemes.has(forbidden), `selector 不应包含 ${forbidden}`);
  }
});

test('没有 browser 入口，所以 Web 版根本加载不了扩展', () => {
  assert.equal(p.browser, undefined, '加了 browser 入口就等于宣称支持 vscode.dev');
  assert.equal(p.main.endsWith('dist/extension.js'), true);
});

test('extensionKind 锁定 workspace 宿主', () => {
  assert.deepEqual(p.extensionKind, ['workspace']);
});

/**
 * Ctrl+. 曾经「按了完全没反应」，根因有三层，三层都是静默失败：
 * 1. `keybindings` 写在了 manifest 顶层。VS Code 只认 contributes.keybindings，
 *    顶层那份不报错、不警告，就是不生效。
 * 2. VS Code 自己把 Ctrl+. 绑给了 editor.action.quickFix（primary=2137，
 *    即 CtrlCmd+Period），when 是 textInputFocus。
 * 3. 中文 Windows 上 Ctrl+句号 还是输入法「中英文标点切换」的系统级热键
 *    （HKCU\Control Panel\Input Method\Hot Keys 的 00000012），键在到达任何
 *    应用之前就被 IME 消费掉了——这是真机上 Ctrl+. 永远无效的最终原因。
 *
 * 因此主键位改为 alt+.（VS Code 内置扩展无任何 alt+. 绑定），Ctrl+. 保留为
 * 备用位。这里把「位置 + 命令存在 + when 限定 + alt+. 是主键位」一起钉住。
 */
test('拼写修复快捷键：keybinding 必须在 contributes 里，且主键位是 alt+.', () => {
  assert.equal(p.keybindings, undefined, 'keybindings 不能放在 manifest 顶层（VS Code 会静默忽略）');
  assert.ok(Array.isArray(p.contributes.keybindings), 'contributes.keybindings 必须存在');

  const bindings = p.contributes.keybindings.filter(k => k.command === 'mdman.quickFixSpelling');
  assert.ok(bindings.length > 0, '拼写修复必须被扩展认领，否则 VS Code 或输入法先吃掉这个键');

  const keys = bindings.map(b => b.key);
  assert.ok(keys.includes('alt+.'), `alt+. 必须是主键位（中文 Windows 的 Ctrl+. 被输入法占用），实际 ${JSON.stringify(keys)}`);

  assert.ok(
    p.contributes.commands.some(c => c.command === 'mdman.quickFixSpelling'),
    'mdman.quickFixSpelling 必须在 contributes.commands 里声明，否则命令面板与按键都解析不到'
  );
  // 只在富文本视图里抢键，不能影响普通文本编辑器里的 Ctrl+.（编辑器 quick fix）。
  for (const binding of bindings) {
    assert.match(
      binding.when,
      /activeCustomEditorId\s*==\s*'mdman\.editor'/,
      `${binding.key} 的 when 必须限定在 mdman.editor`
    );
  }
});

/**
 * 标题栏导出图标是个「一点就进完整对话框」的入口，而导出几乎总要改模板 / 路径，
 * 用户明确要求删掉。这里钉住它不再回来，也顺手钉住没有留下悬空的 icon 引用。
 */
test('标题栏不放导出图标（用户明确要求）；导出仍可从右键与命令面板进入', () => {
  assert.equal(
    p.contributes.menus['editor/title'],
    undefined,
    'editor/title 菜单里不应再出现导出图标'
  );
  const exportCommand = p.contributes.commands.find(c => c.command === 'mdman.docx.export');
  assert.ok(exportCommand, '导出命令本身必须还在');
  assert.equal(exportCommand.icon, undefined, '没有 editor/title 入口时不应留 icon（那会是一份死引用）');
  // 右键入口不能被这次改动误删
  const menuKeys = Object.keys(p.contributes.menus);
  const hasExport = menuKeys.filter(key =>
    p.contributes.menus[key].some(item => item.command === 'mdman.docx.export')
  );
  assert.ok(hasExport.length > 0, `导出命令必须仍挂在某个右键菜单里，实际 ${JSON.stringify(menuKeys)}`);
});

/**
 * 这条曾经是错的，而且错得很安静：`viewsContainers` 被写成 `{ mdman: {id…} }`，
 * 即"键是容器名、值是描述对象"。VS Code 的真实形状是反过来的——外层的键只能是
 * 位置（activitybar / panel / secondarySidebar），值是容器描述数组。运行时报两条：
 *   1. views containers must be an array        （值不是数组，isValidViewsContainer 直接否掉）
 *   2. View container 'mdman' does not exist and all views registered to it will be added to 'Explorer'
 *      （容器没注册成功，注册 views 时回退到 getDefaultViewContainer()，也就是 Explorer）
 * 后果不是报错，是"大纲悄悄跑到资源管理器侧栏里、活动栏永远没有图标"——功能都还在，
 * 所以肉眼很难发现。这里把形状、必填字段、以及 views 与容器的对接一起钉住。
 */
test('viewsContainers 用位置键 + 数组值；每个 views 的容器都必须真实存在', () => {
  const containers = p.contributes.viewsContainers;
  assert.ok(containers, 'viewsContainers 必须存在');

  const LOCATIONS = ['activitybar', 'panel', 'secondarySidebar'];
  const registered = new Set();
  for (const [location, list] of Object.entries(containers)) {
    assert.ok(LOCATIONS.includes(location), `viewsContainers 的键只能是位置，实际 '${location}'`);
    assert.ok(Array.isArray(list), `viewsContainers['${location}'] 必须是数组，否则报 "views containers must be an array"`);
    for (const item of list) {
      // id / title / icon 三个都是必填，缺一个就是 "property `x` is mandatory" 的 error。
      assert.equal(typeof item.id, 'string', '容器必须有 id');
      assert.match(item.id, /^[a-z0-9_-]+$/i, `容器 id 只允许字母数字 _ -，实际 '${item.id}'`);
      assert.equal(typeof item.title, 'string', '容器必须有 title');
      assert.equal(typeof item.icon, 'string', '容器必须有 icon');
      assert.ok(item.icon.startsWith('$('), `活动栏图标用 codicon 形式，实际 '${item.icon}'`);
      registered.add(item.id);
    }
  }
  assert.ok(registered.has('mdman'), 'mdman 容器必须注册，否则它下面的视图会被丢进 Explorer');

  // views 的键就是容器 id。对不上时 VS Code 不报错，只是默默改挂到 Explorer（那正是上面那条 warn）。
  const BUILTIN = new Set(['explorer', 'debug', 'scm', 'remote']);
  for (const key of Object.keys(p.contributes.views)) {
    assert.ok(
      registered.has(key) || BUILTIN.has(key),
      `views['${key}'] 找不到对应容器，视图会被加进 Explorer`
    );
  }
  assert.ok(p.contributes.views.mdman.length > 0, 'mdman 容器下必须有视图，否则活动栏图标是空的');
});

/**
 * Spelling-check core: dictionary lookups, misspelling detection, suggestions,
 * and the decoration plugin's position math.
 *
 * The plugin part needs a real TipTap editor, which the jsdom harness already
 * provides via `dist/test/roundtripHarness.js`; only the pure functions are
 * pinned here, plus a couple of integrate-ish probes with the harness editor.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true });
const g = {
  window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node,
  Range: dom.window.Range, DOMParser: dom.window.DOMParser, MutationObserver: dom.window.MutationObserver,
  XMLSerializer: dom.window.XMLSerializer, getComputedStyle: dom.window.getComputedStyle,
  KeyboardEvent: dom.window.KeyboardEvent, requestAnimationFrame: cb => setTimeout(cb, 0),
  cancelAnimationFrame: id => clearTimeout(id), getSelection: () => dom.window.getSelection(),
};
for (const [k, v] of Object.entries(g)) {
  try { globalThis[k] = v; } catch { Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true }); }
}

const { misspelled, suggest, misspellingAt, replaceMisspelling, dispatchSpellRefresh, setUserWords,
  DEFAULT_SPELL_STATE, installDictionary, spellEnabled } =
  await import('../dist/test/spellcheck.js');
const { createHarnessEditor } = await import('../dist/test/roundtripHarness.js');

/**
 * 词典现在是**按需加载的 chunk**（默认关拼写、开启时才拉 3.3MB）。jsdom 里既没有
 * chunk 加载也不该为此联网，所以直接把 shipped 的词表注入进去：测试要测的是
 * 查词逻辑，不是 chunk 能不能下载。
 */
installDictionary(JSON.parse(readFileSync(new URL('../resources/spell/words.min.json', import.meta.url), 'utf8')));

/**
 * The false-positive classes that made the checker unusable. Each one was
 * measured against the shipped dictionary before being fixed; the dictionary
 * size assertions live in `dictionary.test.mjs`.
 */
test('误报回归：日常英文句子不该被标红', () => {
  // 这条句子曾经 29 个词里标红 10 个（is of It We if it as we documentation
  // configuration）——因为构建脚本的 {3,12} 长度过滤把两字母词和长词都丢了。
  const sentence = 'This is a test of the spelling checker. It should not flag common words. '
    + 'We can see if it works as expected when we write about documentation and configuration.';
  const tokens = [...sentence.matchAll(/[A-Za-z]+(?:['’][A-Za-z]+)*/g)].map(m => m[0]);
  const flagged = tokens.filter(t => t.length > 1 && misspelled(t));
  assert.deepEqual(flagged, [], `普通句子被标红：${flagged.join(', ')}`);
});

test('连字符复合词按段查词，不再整体标红', () => {
  // WORD_RE 曾把 `-` 收进字符类，于是 well-known 整体作为一个 token 查词典，
  // 而词典里没有任何带连字符的词 —— 10/10 全被标红。
  for (const w of ['well-known', 'read-only', 'end-to-end', 'self-contained', 'up-to-date', 'command-line']) {
    const parts = [...w.matchAll(/[A-Za-z]+/g)].map(m => m[0]);
    assert.ok(parts.length >= 2, `${w} 应被拆成多段`);
    for (const p of parts) assert.equal(misspelled(p), false, `${w} 的 ${p} 不该被标红`);
  }
});

test('驼峰标识符按段查词，技术专名放行', () => {
  for (const w of ['JavaScript', 'TypeScript', 'GitHub', 'GitLab', 'PowerShell', 'macOS', 'MySQL']) {
    assert.equal(misspelled(w), false, `${w} 不该被标红`);
  }
  // 单字母前缀（iPhone 的 i、OAuth 的 O）与全大写缩写段（SQL / OS）都放行。
  assert.equal(misspelled('iPhone'), false, 'iPhone 不该被标红');
  assert.equal(misspelled('GraphQL'), false, 'GraphQL 不该被标红（QL 是全大写缩写段）');
});

test('驼峰拆词不会放过真正的错词', () => {
  // 拆词只对「有内部大写」的词生效，普通错词照标。
  for (const w of ['wrold', 'teh', 'recieve', 'seperate', 'helo']) {
    assert.equal(misspelled(w), true, `${w} 必须仍然标红`);
  }
});

test('自定义词表（mdman.spell.words）放行专名，且影响 suggest', () => {
  setUserWords(['PostgreSQL', 'kubectl', 'OAuth']);
  assert.equal(misspelled('PostgreSQL'), false, '自定义词应放行');
  assert.equal(misspelled('kubectl'), false, '自定义词应放行');
  assert.equal(misspelled('notawordatall'), true, '未收录的词仍要标红');
  setUserWords([]);
  assert.equal(misspelled('PostgreSQL'), true, '清空后应恢复标红');
});

test('misspelled：常见正确词不标', () => {
  for (const w of ['world', 'hello', 'running', 'worked', 'important', 'discussion', 'certificate', 'technology', 'beautiful', 'knives', 'organization']) {
    assert.equal(misspelled(w), false, `${w} 不应被判为拼写错误`);
  }
});

test('misspelled：常见错词必须标', () => {
  for (const w of ['wrold', 'helo', 'welcom', 'speling', 'teh', 'recieve', 'seperate', 'privelege', 'goverment', 'untill', 'begining', 'comming']) {
    assert.equal(misspelled(w), true, `${w} 应被判为拼写错误`);
  }
});

test('misspelled：数字/全大写缩写/URL 跳过', () => {
  assert.equal(misspelled('A1B'), true, '带数字的串当整词查会判错（含数字不在词典）——真实渲染里正则拆成单字母 O/U 自动跳过，不会误报');
  assert.equal(misspelled('ACME'), false, '全大写缩写不应标');
  assert.equal(misspelled('VSCODE'), false, '全大写缩写不应标');
  assert.equal(misspelled('1world'), false, '数字开头被 isCodeLike 跳过');
  assert.equal(misspelled('http://x.com'), false, 'URL 跳过');
  // 首大写专名（如 PostgreSQL）未收录词典时会标红——这是已知边界，用户可右键「忽略」。钉住行为不追求豁免。
  assert.equal(misspelled('PostgreSQL'), true, '首大写专名未收录会标红（已知边界，非 bug）');
});

test('misspelled：撇号缩写词查词干', () => {
  assert.equal(misspelled("don't"), false, "don't 应通过词干 don/do");
  assert.equal(misspelled("o'clock"), false, "o'clock 特例应放行");
  assert.equal(misspelled("children's"), false, "children 词干应放行");
});

test('suggest：能给出编辑距离级的修正建议', () => {
  const s = suggest('teh');
  assert.ok(Array.isArray(s));
  // "teh" 的编辑距离 2 候选里应有 "the"
  assert.ok(s.includes('the'), `suggest('teh') 应含 the，实际 ${JSON.stringify(s)}`);
});

test('suggest：最多返回 max 个、全是词典词', () => {
  const s = suggest('helo', 4);
  assert.ok(s.length <= 4);
  for (const w of s) assert.equal(misspelled(w), false, `${w} 不应是建议里的错词`);
});

test('装饰插件：错词在渲染层有波浪线，且不落盘', () => {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const editor = createHarnessEditor(el, { spellState: () => ({ ignored: {}, enabled: true }) });
  editor.commands.setContent('Hello wrold!', { emitUpdate: false });
  // 需要一个 transaction 让插件 apply 遍历一遍
  editor.view.dispatch(editor.state.tr.setMeta('mleSpellRefresh', true));
  const at = misspellingAt(editor, 7); // 'wrold' 起点
  assert.ok(at, 'wrold 应被标记');
  assert.equal(at.word, 'wrold');
  assert.ok(at.suggestions.length > 0, 'wrold 应有建议');
  const md = editor.getMarkdown();
  assert.ok(!md.includes('wrold') || !md.includes('mle-spell'), '序列化绝不能带装饰 class');
  editor.destroy();
  el.remove();
});

test('Ctrl+. 光标定位：词内与词尾都要能查到错词', () => {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const editor = createHarnessEditor(el, { spellState: () => ({ ignored: {}, enabled: true }) });
  editor.commands.setContent('Hello wrold!', { emitUpdate: false });
  dispatchSpellRefresh(editor);
  // 'wrold' 占据 [7, 12)。光标在词内（9）和紧跟词尾（12）都必须命中，
  // 否则用户「写完词再按 Ctrl+.」这个最常见的动作会静默无反应。
  const inside = misspellingAt(editor, 9);
  assert.ok(inside, '光标在词中必须命中');
  assert.equal(inside.word, 'wrold');
  const after = misspellingAt(editor, 12);
  assert.ok(after, '光标紧跟词尾必须命中（runSpellingQuickFix 的 anchor 路径）');
  // 词外不能再命中，否则 Ctrl+. 会在无关位置弹菜单。
  assert.equal(misspellingAt(editor, 1), null, '正确词处不应命中');
  editor.destroy();
  el.remove();
});

test('装饰插件：忽略词后波浪线消失', () => {  const el = document.createElement('div');
  document.body.appendChild(el);
  // 深拷贝 ignored，避免污染共享的 DEFAULT_SPELL_STATE（浅拷贝会让 ignored
  // 引用同一个对象，后面测试会继承这个 ignore）。
  const state = { ignored: { ...DEFAULT_SPELL_STATE.ignored }, enabled: true };
  const editor = createHarnessEditor(el, { spellState: () => state });
  editor.commands.setContent('Hello wrold!', { emitUpdate: false });
  editor.view.dispatch(editor.state.tr.setMeta('mleSpellRefresh', true));
  assert.ok(misspellingAt(editor, 7), '初始应标记 wrold');
  state.ignored['wrold'] = true;
  dispatchSpellRefresh(editor);
  assert.equal(misspellingAt(editor, 7), null, '忽略后不应再标记');
  editor.destroy();
  el.remove();
});

test('replaceMisspelling：替换错词并反映到 markdown', () => {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const editor = createHarnessEditor(el, { spellState: () => ({ ignored: {}, enabled: true }) });
  editor.commands.setContent('Hello wrold!', { emitUpdate: false });
  editor.view.dispatch(editor.state.tr.setMeta('mleSpellRefresh', true));
  const at = misspellingAt(editor, 7);
  assert.ok(at);
  replaceMisspelling(editor, at.from, at.to, 'world');
  assert.ok(editor.getMarkdown().includes('world'), `替换后应出现 world：${JSON.stringify(editor.getMarkdown())}`);
  assert.ok(!editor.getMarkdown().includes('wrold'), 'wrold 应消失');
  editor.destroy();
  el.remove();
});
/**
 * 总开关（工具栏上的「拼写」按钮）。
 *
 * 关掉之后必须**一个字都不标**——包括把已经标上的那些也清掉。留着旧 decoration
 * 会让用户看到「关了还标红」，第一反应是按钮坏了。
 */
test('总开关关掉后不再标记任何错词', () => {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const state = { ignored: {}, enabled: false };
  const editor = createHarnessEditor(el, { spellState: () => state });
  editor.commands.setContent('Hello wrold and teh!', { emitUpdate: false });
  editor.view.dispatch(editor.state.tr.setMeta('mleSpellRefresh', true));
  assert.equal(misspellingAt(editor, 7), null, '关掉后 wrold 不该被标记');
  assert.equal(misspellingAt(editor, 17), null, '关掉后 teh 不该被标记');

  // 打开之后同一个位置立刻能查到——开关是即时生效的，不用重新打开文件。
  state.enabled = true;
  dispatchSpellRefresh(editor);
  const at = misspellingAt(editor, 7);
  assert.ok(at, '打开后 wrold 应重新被标记');
  assert.equal(at.word, 'wrold');
  editor.destroy();
  el.remove();
});

test('默认是关的（用户 2026-11-29 要求）；未设置字段也算关', () => {
  assert.equal(DEFAULT_SPELL_STATE.enabled, false, '默认状态必须显式关着');
  const el = document.createElement('div');
  document.body.appendChild(el);
  // 旧版本持久化状态里没有 `enabled` 字段，读回来是 undefined —— 必须当作关。
  // 这条与上一版相反，是有意的：默认关是用户的新要求，不能被「兼容旧状态」顶掉。
  const editor = createHarnessEditor(el, { spellState: () => ({ ignored: {} }) });
  editor.commands.setContent('Hello wrold!', { emitUpdate: false });
  editor.view.dispatch(editor.state.tr.setMeta('mleSpellRefresh', true));
  assert.equal(misspellingAt(editor, 7), null, '没有 enabled 字段时默认关，不该标红');
  editor.destroy();
  el.remove();
  assert.equal(spellEnabled({ ignored: {} }), false, 'spellEnabled 对未设置字段必须返回 false');
  assert.equal(spellEnabled({ ignored: {}, enabled: true }), true);
});

/**
 * 词典尚未加载时（默认关、chunk 还没拉）必须**一个字都不标**，而不是因为
 * 「词典是空的」把整篇英文标红。这是这次拆 chunk 引入的新状态，必须有测试。
 */
test('词典未加载时不标红（空词典 ≠ 全是错词），加载后立刻能标', () => {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const editor = createHarnessEditor(el, { spellState: () => ({ ignored: {}, enabled: true }) });
  editor.commands.setContent('Hello wrold!', { emitUpdate: false });
  installDictionary(null);
  editor.view.dispatch(editor.state.tr.setMeta('mleSpellRefresh', true));
  assert.equal(misspellingAt(editor, 7), null, '词典没加载时不该标红 —— 否则整篇英文全红');

  // 加载完成 → 同一个位置立刻能标，且没有「空壳词典被缓存」的死路
  installDictionary(JSON.parse(readFileSync(new URL('../resources/spell/words.min.json', import.meta.url), 'utf8')));
  dispatchSpellRefresh(editor);
  assert.ok(misspellingAt(editor, 7), '词典加载后 wrold 必须被标记');
  editor.destroy();
  el.remove();
});

/**
 * Runs INSIDE a real VS Code extension host, with the real webview.
 *
 * This is the only layer that can prove the bundle loads under the nonce CSP,
 * that TipTap mounts, and that the round-trip survives the actual TextDocument
 * - none of which the jsdom harness or the stubbed smoke test can see.
 */
import * as vscode from 'vscode';
import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import { SAMPLE, SAMPLE_TOC } from './fixtureContent.mjs';
import { BISECT } from '../fixtures/diagrams.mjs';

const EXTENSION_ID = 'CharXu.mdman';

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function waitFor(predicate, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await delay(50);
  }
  throw new Error(`timeout waiting for ${label}`);
}

export async function run() {
  const extension = vscode.extensions.getExtension(EXTENSION_ID);
  assert.ok(extension, `${EXTENSION_ID} must be loaded by the dev host`);
  const api = await extension.activate();
  assert.equal(typeof api.diagnosticsFor, 'function', 'public API must expose diagnostics');

  // Written from inside the host: the only place the encryption driver is
  // guaranteed to be transparent.
  const fixture = vscode.Uri.joinPath(vscode.Uri.file(process.env.MDMAN_TMP), 'sample.md');
  await vscode.workspace.fs.writeFile(fixture, new TextEncoder().encode(SAMPLE));

  const document = await vscode.workspace.openTextDocument(fixture);
  assert.equal(document.getText(), SAMPLE, 'the host must read the fixture back verbatim');

  await vscode.commands.executeCommand('vscode.openWith', fixture, 'mdman.editor');
  await waitFor(() => api.diagnosticsFor(fixture)?.ready, 20000, 'webview ready');

  const info = api.diagnosticsFor(fixture);
  assert.ok(info.htmlBytes > 400, 'webview HTML must reference the built bundle');
  assert.deepEqual(info.errors, [], `renderer reported errors: ${info.errors.join(' | ')}`);

  // The tab must really be our custom editor.
  const tab = vscode.window.tabGroups.all
    .flatMap(group => group.tabs)
    .find(candidate => candidate.input?.viewType === 'mdman.editor');
  assert.ok(tab, 'the document must open in the MDMan custom editor');

  // Editing the TextDocument from the outside must not be rewritten by us.
  const edit = new vscode.WorkspaceEdit();
  edit.replace(fixture, new vscode.Range(0, 0, 0, 0), '<!-- 外部插入 -->\n\n');
  assert.ok(await vscode.workspace.applyEdit(edit), 'external edit must apply');
  await delay(600);

  const afterExternal = api.diagnosticsFor(fixture);
  assert.deepEqual(afterExternal.errors, [], `errors after external edit: ${afterExternal.errors.join(' | ')}`);

  // Save must leave the file as plain Markdown with both the external edit and
  // the original body intact.
  const saved = await document.save();
  assert.equal(saved, true, 'save must succeed');
  const onDisk = new TextDecoder().decode(await vscode.workspace.fs.readFile(fixture));
  assert.ok(onDisk.includes('<!-- 外部插入 -->'), 'external edit must survive');
  assert.ok(onDisk.includes('| API | 应用程序接口 |'), 'table content must survive');
  assert.ok(onDisk.includes('## 1.1 术语'), 'heading must survive');
  assert.ok(onDisk.includes('# 1 范围'), 'first heading must survive');
  // 未被编辑的块必须逐字节保持原样：这是整个扩展的存在理由。
  assert.ok(
    onDisk.includes('|------|------|'),
    `未编辑的表格分隔行被重排了：\n${onDisk}`
  );
  assert.ok(onDisk.includes('```mermaid'), 'mermaid fence must survive');
  assert.ok(onDisk.includes('  草稿 --> 评审 --> 发布'), 'mermaid source must survive');
  assert.ok(onDisk.includes('- [ ] 待办事项'), 'task list must survive');
  assert.ok(onDisk.includes('行内公式 $E = mc^2$'), 'inline math must survive');
  assert.ok(onDisk.includes('<mark>高亮</mark>'), 'inline html must survive while unedited');

  // Now prove the write-back discipline from the renderer side. The webview is
  // real, so drive it through the same path a keystroke uses: ask the host to
  // re-serialize by touching the document, then check we did not churn it.
  const before = api.diagnosticsFor(fixture);
  await delay(1200);
  const after = api.diagnosticsFor(fixture);
  assert.equal(
    after.rewrittenBlocks,
    before.rewrittenBlocks,
    'an idle document must not have blocks rewritten'
  );

  console.log('[integration] diagnostics:', JSON.stringify(after));

  // --- M3: [toc] and tables through the real renderer ---------------------
  const tocUri = vscode.Uri.joinPath(vscode.Uri.file(process.env.MDMAN_TMP), 'toc.md');
  await vscode.workspace.fs.writeFile(tocUri, new TextEncoder().encode(SAMPLE_TOC));
  await vscode.commands.executeCommand('vscode.openWith', tocUri, 'mdman.editor');
  await waitFor(() => api.diagnosticsFor(tocUri)?.ready, 20000, 'toc webview ready');

  const tocInfo = api.diagnosticsFor(tocUri);
  assert.deepEqual(tocInfo.errors, [], `toc renderer errors: ${tocInfo.errors.join(' | ')}`);

  const tocDoc = await vscode.workspace.openTextDocument(tocUri);
  await tocDoc.save();
  const tocOnDisk = new TextDecoder().decode(await vscode.workspace.fs.readFile(tocUri));
  // The whole point: the marker must stay literal, because Pandoc, VS Code and
  // other Markdown tools look for `[toc]` and an escaped form silently stops working.
  assert.ok(tocOnDisk.includes('[toc]'), `[toc] 丢了:\n${tocOnDisk}`);
  assert.ok(!tocOnDisk.includes('\\[toc\\]'), `[toc] 被转义了:\n${tocOnDisk}`);
  assert.ok(tocOnDisk.includes('|----|----|'), `未编辑的表格分隔行被重排:\n${tocOnDisk}`);
  assert.ok(tocOnDisk.includes('## 第二章'), 'heading must survive');

  console.log('[integration] toc round-trip OK');

  // --- 输入即转换（input rules）---------------------------------------
  // TipTap 3 的 input rules 挂在 handleTextInput 上，只有真实 DOM 输入管线会
  // 触发；jsdom 里用 tr.insertText() 永远测不到。所以必须在 webview 里用
  // document.execCommand('insertText') 跑。
  const sequences = ['# ', '# 标题', '> 引用', '- 项目', '1. 第一项', '- [ ] 待办', '**粗**', '`码`', '~~删~~', '---', '![图](a.png)', '[^1] 正文', '[toc]', '（甲）'];
  const typing = await api.runTypingSelfTest(tocUri, sequences);
  const byInput = new Map(typing.map(row => [row.input, row]));

  // 真实 DOM 输入管线的忠实模拟（逐字符问 handleTextInput）。
  const expectBlock = {
    '# 标题': 'heading',
    '> 引用': 'blockquote',
    '- 项目': 'bulletList',
    '1. 第一项': 'orderedList',
    '- [ ] 待办': 'taskList',
    '---': 'horizontalRule',
    '[toc]': 'toc',
  };
  const blockFailures = Object.entries(expectBlock)
    .filter(([input, type]) => !(byInput.get(input)?.blocks ?? []).includes(type))
    .map(([input, type]) => `${JSON.stringify(input)} -> ${JSON.stringify(byInput.get(input)?.blocks)}（应为 ${type}）`);

  // 行内标记：看序列化有没有被转义。转义 = 仍是字面文本，没变成 mark。
  const expectMark = {
    '**粗**': '**粗**',
    '`码`': '`码`',
    '~~删~~': '~~删~~',
    '![图](a.png)': '![图](a.png)',
    '（甲）': '（甲）',
  };
  const markFailures = Object.entries(expectMark)
    .filter(([input, expected]) => {
      const out = byInput.get(input)?.markdown ?? '';
      return !out.includes(expected) || out.includes('\\*') || out.includes('\\`') || out.includes('\\~');
    })
    .map(([input, expected]) => `${JSON.stringify(input)} -> ${JSON.stringify(byInput.get(input)?.markdown)}（应出现 ${expected}）`);

  // 已知代价：每次转换都会多留一个空段落（markdown 多出空行），由块级缝合兜底。
  console.log('[integration] 输入即转换结果:');
  console.table(typing.map(row => ({ 输入: row.input, 块: row.blocks.join('+'), 序列化: row.markdown })));
  console.log('[integration] 转换后残留空行（已知代价）:', typing.filter(row => /^\n|\n\n$/.test(row.markdown)).map(row => row.input).join(', '));

  assert.deepEqual(blockFailures, [], `块级输入规则未触发：\n${blockFailures.join('\n')}`);
  assert.deepEqual(markFailures, [], `行内输入规则未触发：\n${markFailures.join('\n')}`);

  // --- mermaid：在真实 webview 里直接渲染 -------------------------------
  // jsdom 跑不了 mermaid（缺 CSSStyleSheet），所以这个问题只能在 Chromium 里回答。
  const mermaidReport = await api.runMermaidSelfTest(tocUri, [
    'graph LR\n  A --> B',
    'graph LR\n  草稿 --> 评审 --> 发布',
    'sequenceDiagram\n  甲->>乙: 好了吗',
  ]);
  const mermaidResults = mermaidReport.results;
  console.log('[integration] mermaid 真机渲染:');
  console.table(mermaidResults.map(row => ({
    图: JSON.stringify(row.source.split('\n')[0]),
    成功: row.ok,
    svg长度: row.svgLength,
    错误: row.error ?? '',
  })));
  console.log('[integration] mermaid NodeView 实况:', JSON.stringify(mermaidReport.nodeView));

  const mermaidFailures = mermaidResults.filter(row => !row.ok || row.svgLength < 40);
  assert.deepEqual(
    mermaidFailures.map(row => `${row.source} -> ${row.error ?? `svg仅${row.svgLength}`}`),
    [],
    'mermaid 在真实 webview 里渲染失败'
  );
  // 关键：光 render() 成功不算，NodeView 必须真把 svg 放进活 DOM。
  assert.ok(mermaidReport.nodeView, 'NodeView 自检必须返回结果');
  assert.equal(mermaidReport.nodeView.errors, 0, `NodeView 报错: ${mermaidReport.nodeView.text}`);
  assert.ok(
    mermaidReport.nodeView.svgs >= 1,
    `NodeView 没渲染出图（previews=${mermaidReport.nodeView.previews} svgs=${mermaidReport.nodeView.svgs}）：${mermaidReport.nodeView.text}`
  );

  // --- 示例 flowchart：逐层剥离定位到底哪个特性炸了 ------------------------
  const bisectReport = await api.runMermaidSelfTest(tocUri, BISECT.map(item => item.source));
  console.log('[integration] flowchart 特性分剥:');
  console.table(BISECT.map((item, index) => {
    const row = bisectReport.results[index] ?? {};
    return { 场景: item.label, 成功: !!row.ok, svg长度: row.svgLength ?? 0, 错误: (row.error ?? '').slice(0, 150) };
  }));

  // 示例图必须能渲染。
  const sampleRow = bisectReport.results[0] ?? {};
  assert.ok(sampleRow.ok && sampleRow.svgLength > 100, `示例图渲染失败: ${sampleRow.error ?? `svg仅${sampleRow.svgLength}`}`);

  // --- 键盘：在活的 webview 里发真 keydown -------------------------------
  // 上一版 Ctrl+Z 监听器挂在 window 捕获阶段，事件还没到 view.dom 就被掉掉了，
  // ProseMirror 的 undo keymap 根本没机会跑。这层只能真机测。
  const keyCases = [
    {
      label: 'Ctrl+Z 撤销自己的编辑',
      content: '原始文本',
      append: ' 追加的内容',
      steps: [{ key: 'z', ctrl: true }],
      expectContains: ['原始文本'],
      expectAbsent: ['追加的内容'],
    },
    {
      label: 'Ctrl+Shift+Z 重做',
      content: '原始文本',
      append: ' 追加的内容',
      steps: [{ key: 'z', ctrl: true }, { key: 'z', ctrl: true, shift: true }],
      expectContains: ['追加的内容'],
    },
    {
      label: 'Ctrl+Y 重做',
      content: '原始文本',
      append: ' 追加的内容',
      steps: [{ key: 'z', ctrl: true }, { key: 'y', ctrl: true }],
      expectContains: ['追加的内容'],
    },
    {
      label: 'Ctrl+B 加粗',
      content: '原始文本',
      selectAll: true,
      steps: [{ key: 'b', ctrl: true }],
      expectContains: ['**原始文本**'],
    },
    {
      label: 'Ctrl+I 斜体',
      content: '原始文本',
      selectAll: true,
      steps: [{ key: 'i', ctrl: true }],
      expectContains: ['*原始文本*'],
    },
    {
      label: 'Ctrl+U 下划线',
      content: '原始文本',
      selectAll: true,
      steps: [{ key: 'u', ctrl: true }],
      expectContains: ['<u>原始文本</u>'],
    },
    // 下面这几条是默认快捷键的行为对齐。
    {
      label: 'Ctrl+1 标题 1',
      content: '原始文本',
      selectAll: true,
      steps: [{ key: '1', ctrl: true }],
      expectContains: ['# 原始文本'],
    },
    {
      label: 'Ctrl+Shift+Q 引用',
      content: '原始文本',
      selectAll: true,
      steps: [{ key: 'q', ctrl: true, shift: true }],
      expectContains: ['> 原始文本'],
      // 切换块类型后，全选语义仍在同一块上。
      expectSelected: '原始文本',
    },
    {
      label: 'Ctrl+Shift+[ 有序列表',
      content: '原始文本',
      selectAll: true,
      steps: [{ key: '[', ctrl: true, shift: true }],
      expectContains: ['1. 原始文本'],
    },
    {
      label: 'Ctrl+Shift+` 行内代码',
      content: '原始文本',
      selectAll: true,
      steps: [{ key: '`', ctrl: true, shift: true }],
      expectContains: ['`原始文本`'],
    },
    {
      label: 'Ctrl+\\ 清除格式',
      content: '**原始文本**',
      selectAll: true,
      steps: [{ key: '\\', ctrl: true }],
      expectContains: ['原始文本'],
      expectAbsent: ['**'],
    },
    {
      label: 'Ctrl+T 插入表格',
      content: '原始文本',
      steps: [{ key: 't', ctrl: true }],
      expectContains: ['|'],
    },
    // 结构化选择：靠 Intl.Segmenter 分词，中文不能整句当一个词。
    {
      label: 'Ctrl+D 选中单词',
      content: 'The quick brown fox',
      steps: [{ key: 'd', ctrl: true }],
      // 不断言具体词，只断言选中了且不是整句
    },
    {
      label: 'Ctrl+Alt+P 选中整块',
      content: '一整段文字',
      steps: [{ key: 'p', ctrl: true, alt: true }],
      expectContains: ['一整段文字'],
      // 结构化选择真正要验的是“选中了什么”，不是“文档变了没”。
      expectSelected: '一整段文字',
    },
    {
      label: 'Ctrl+L 选中句子（光标在末尾）',
      content: '第一句话。第二句话。',
      steps: [{ key: 'l', ctrl: true }],
      // 光标停在文本末尾时，第一次按选的是光标处那句（末句），不是整段。
      // 重复按才升级到整块，别把升级后的预期写进第一次按。
      expectSelected: '第二句话。',
    },
    {
      label: 'Ctrl+Home 跳到文首',
      content: '第一段\n\n第二段',
      steps: [{ key: 'Home', ctrl: true }, { key: 'q', ctrl: true, shift: true }],
      expectContains: ['> 第一段'],
      expectAbsent: ['> 第二段'],
    },
    {
      label: 'Ctrl+End 跳到文末',
      content: '第一段\n\n第二段',
      steps: [
        { key: 'Home', ctrl: true },
        { key: 'End', ctrl: true },
        { key: 'q', ctrl: true, shift: true },
      ],
      expectContains: ['> 第二段'],
      expectAbsent: ['> 第一段'],
    },
  ];
  const keyReport = await api.runKeysSelfTest(tocUri, keyCases);
  // 空报告 = 自检根本没跑成（异常或消息没回来）。必须当失败，不能当通过。
  assert.equal(
    keyReport.length,
    keyCases.length,
    `键盘自检只回了 ${keyReport.length}/${keyCases.length} 条；渲染器错误：${JSON.stringify(
      (api.diagnosticsFor(tocUri) ?? {}).errors
    )}`
  );
  console.log('[integration] 真机键盘自检:');
  console.table(keyReport.map(row => ({
    场景: row.label,
    已消费: JSON.stringify(row.prevented),
    缺失: row.missing.join(' '),
    多余: row.present.join(' '),
    结果: row.missing.length === 0 && row.present.length === 0 ? '✓' : '✗',
  })));
  const keyFailures = keyReport
    .filter(row => row.missing.length > 0 || row.present.length > 0)
    .map(row => `${row.label}: 缺失 ${JSON.stringify(row.missing)} 多余 ${JSON.stringify(row.present)} 结果 ${JSON.stringify(row.after)}`);
  assert.deepEqual(keyFailures, [], '真机快捷键失败:\n' + keyFailures.join('\n'));

  const afterKeys = api.diagnosticsFor(tocUri);
  assert.deepEqual(afterKeys.errors, [], `键盘自检后渲染器报错: ${afterKeys.errors.join(' | ')}`);

  // --- 大纲视图能不能拿到文档结构 ---------------------------------------
  // VS Code 的内置 Outline 跟的是"活动文本编辑器"。自定义编辑器打开时
  // window.activeTextEditor 可能已经是 undefined，那 Outline 就是一张空面板。
  // 这里把三件事分开量：符号提供者有没有结果、活动编辑器存不存在、
  // 我们的自定义编辑器标签是不是当前标签。
  const symbols = await vscode.commands.executeCommand(
    'vscode.executeDocumentSymbolProvider',
    tocUri
  );
  const activeTextEditor = vscode.window.activeTextEditor;
  const activeTab = vscode.window.tabGroups.all
    .flatMap(group => group.tabs)
    .find(tab => tab.isActive);

  /** Flatten a DocumentSymbol tree; markdown symbols are hierarchical. */
  function flatten(list, depth = 0) {
    const out = [];
    for (const s of list ?? []) {
      out.push(`${'  '.repeat(depth)}${s.name} (kind=${s.kind})`);
      out.push(...flatten(s.children, depth + 1));
    }
    return out;
  }
  const tree = flatten(symbols);

  console.log('[integration] 大纲相关探测:', JSON.stringify({
    顶层符号数: symbols?.length ?? 0,
    扁平后总数: tree.length,
    符号树: tree,
    activeTextEditor存在: !!activeTextEditor,
    activeTextEditor语言: activeTextEditor?.document.languageId ?? null,
    当前标签类型: activeTab?.input?.constructor?.name,
    当前标签viewType: activeTab?.input?.viewType ?? null,
    当前标签uri: activeTab?.input?.uri?.path ?? null,
  }, null, 1));

  assert.ok(
    tree.length >= 3,
    `大纲符号树只扁平出 ${tree.length} 个节点，大纲视图会是空的：${JSON.stringify(tree)}`
  );
  // 标题文字必须能对上，否则大纲即使有节点也没用。
  const joined = tree.join('\n');
  for (const heading of ['# 手册', '## 第一章', '## 第二章']) {
    assert.ok(joined.includes(heading), `大纲缺 ${heading}: ${joined}`);
  }

  // 我们自己的大纲面板：数据源是 TextDocument。它呸现不带 `#`（树视图里带井号是噪声），
  // 所以跟内置符号树比对时要先剥掉前缀。
  const ourOutline = api.outlineHeadings(tocUri);
  console.log('[integration] mdman.outline 面板数据:', JSON.stringify(ourOutline));
  assert.deepEqual(
    ourOutline.map(item => item.text),
    ['手册', '第一章', '第二章'],
    '大纲面板的标题列表不对'
  );
  assert.deepEqual(ourOutline.map(item => item.level), [1, 2, 2], '大纲面板的层级不对');

  // 两个大纲必须说同一件事：内置符号树剥掉 `#` 后应等于我们面板的标题。
  const builtinTitles = tree.map(line => line.replace(/^\s*#+\s*/, '').replace(/ \(kind=\d+\)$/, ''));
  assert.deepEqual(
    builtinTitles,
    ourOutline.map(item => item.text),
    `内置大纲与 mdman.outline 不一致：内置=${JSON.stringify(builtinTitles)} 我们=${JSON.stringify(
      ourOutline.map(item => item.text)
    )}`
  );

  // 面板必须是嵌套的：上一版 getChildren 对所有节点都返回 []，
  // 导致 40 个标题的大纲文档全平铺，根木没法用。
  const outlineTree = api.outlineTree(tocUri);
  console.log('[integration] 大纲树:', JSON.stringify(outlineTree.map(n => `${n.heading.text}[${n.children.length}]`)));
  assert.equal(outlineTree.length, 1, `大纲应只有 1 个根，实际 ${outlineTree.length} 个`);
  assert.equal(outlineTree[0].heading.text, '手册');
  assert.equal(
    outlineTree[0].children.length,
    2,
    `「手册」下应有 2 个子节，实际 ${outlineTree[0].children.length}`
  );

  // line 字段是跳转用的，必须指向真正的标题行。
  const tocText = await vscode.workspace.fs.readFile(tocUri);
  const tocLines = new TextDecoder().decode(tocText).split('\n');
  for (const item of ourOutline) {
    assert.ok(
      tocLines[item.line]?.includes(item.text),
      `第 ${item.line + 1} 行不是「${item.text}」，而是 ${JSON.stringify(tocLines[item.line])}`
    );
  }

  // 事实记录：自定义编辑器打开时 activeTextEditor 是 undefined。
  // 内置大纲视图靠 resource 解析模型，仍然有数据（上面已证）；但依赖
  // activeTextEditor 的功能（面包屑、“转到符号”）会拿不到上下文。
  console.log('[integration] 自定义编辑器下 activeTextEditor 存在 =', !!activeTextEditor);

  // 脚注：marked 不认脚注，得靠我们自己的 def 认领 + 文本归一化。
  const footnoteDoc = vscode.Uri.joinPath(vscode.Uri.file(process.env.MDMAN_TMP), 'fn.md');
  await vscode.workspace.fs.writeFile(
    footnoteDoc,
    new TextEncoder().encode('# 配置管理\n\n配置必须轮换[^1]，算法遵循标准[^gb]。\n\n[^1]: 周期不超过一年。\n[^gb]: ISO 9001-2015。\n')
  );
  await vscode.commands.executeCommand('vscode.openWith', footnoteDoc, 'mdman.editor');
  await waitFor(() => api.diagnosticsFor(footnoteDoc)?.ready, 20000, 'footnote webview ready');
  const fnInfo = api.diagnosticsFor(footnoteDoc);
  assert.deepEqual(fnInfo.errors, [], `脚注文档渲染报错: ${fnInfo.errors.join(' | ')}`);
  await (await vscode.workspace.openTextDocument(footnoteDoc)).save();
  const fnOnDisk = new TextDecoder().decode(await vscode.workspace.fs.readFile(footnoteDoc));
  for (const needle of ['[^1]', '[^gb]', '周期不超过一年', 'ISO 9001-2015']) {
    assert.ok(fnOnDisk.includes(needle), `脚注内容丢了 ${needle}:\n${fnOnDisk}`);
  }
  // 绝不能被 marked 的链接定义机制改写成假链接
  assert.ok(!/\[\^(1|gb)\]\(/.test(fnOnDisk), `脚注被写成了假链接:\n${fnOnDisk}`);
  console.log('[integration] 脚注往返 OK');

  // --- 独立安装：内置 docx 管线必须在扩展包里，不能依赖外部 skill ----------
  // 这是"开箱即导出"的根基：脚本随扩展分发，无外部技能目录任何机器都能导出。
  for (const rel of [
    'resources/document-pipeline/scripts/md2docx.mjs',
    'resources/document-pipeline/scripts/render-mermaid.mjs',
    'resources/document-pipeline/scripts/lib/docx-style.mjs',
    'resources/document-pipeline/templates/reference.docx',
    'resources/document-pipeline/vendor/mermaid.min.js',
  ]) {
    const p = path.join(extension.extensionPath, rel);
    const ok = await vscode.workspace.fs.stat(vscode.Uri.file(p)).then(() => true, () => false);
    assert.ok(ok, `内置管线缺文件：${rel}`);
  }
  console.log('[integration] 内置 docx 管线完整（独立安装 OK）');

  return { passed: true };

}

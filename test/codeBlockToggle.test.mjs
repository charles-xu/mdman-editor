/**
 * 代码块开关：Ctrl+A 后关不掉（已修）+ 取消后文字回不到 markdown 标记（已修）。
 *
 * 用户原话：「选一段带 markdown 标记的文字，作为代码块，然后再取消这段文字的代码块
 * 标记，然后这段文字就不能转回 markdown 标记的文字，或者，不能渲染了」。
 *
 * 查下来是**两个**独立的毛病，逐条钉住：
 *
 * ── A. Ctrl+A 之后永远关不掉 ──
 * TipTap 的 toggleCodeBlock 用 isNodeActive 判活跃，判据是「选区覆盖到的 codeBlock
 * 长度之和 >= 选区长度」。ProseMirror 的文档必须以段落收尾，Ctrl+A 一定把那个尾
 * 段落包进选区，于是长度永远差 2，判定恒为 false，命令永远走「开」。实测：
 *
 *     Ctrl+A      选区 0-16  paragraph
 *     第 1 次     选区 0-18  codeBlock + paragraph   sum=16 < 18 → 仍然「开」
 *     第 2 次     选区 0-20  codeBlock ×2 + paragraph sum=18 < 20 → 仍然「开」
 *
 * 用户看到的就是「每按一次多一个空代码块，这段文字再也回不去」。
 *
 * ── B. 取消后字面记号回不来 ──
 * 代码块里存字面字符，退成段落时序列化器加反斜杠（`\*\*加粗\*\*`），渲染视图里就是
 * 普通字符。用户明确选择「重新解析成 markdown」，所以关掉时把块内文字再解析一次。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from './fixtures/jsdom.mjs';

const dom = installDom();

const { createHarnessEditor } = await import('../dist/test/roundtripHarness.js');
const { toggleCodeBlockSelection, decideCodeBlockToggle } = await import('../dist/test/codeBlockToggle.js');

/** 块类型序列，带粗体/行内代码标记，用来断言「真的变回标记了」。 */
function shape(editor) {
  return editor
    .getJSON()
    .content.map(node => {
      if (!node.content) return node.type;
      const inner = node.content
        .map(child => (child.marks ? child.marks.map(m => m.type).join('+') + ':' : '') + `"${child.text ?? ''}"`)
        .join(' + ');
      return `${node.type}[${inner}]`;
    })
    .join(' | ');
}

function withEditor(markdown, run) {
  const element = dom.window.document.createElement('div');
  dom.window.document.body.appendChild(element);
  const editor = createHarnessEditor(element);
  try {
    editor.commands.setContent(markdown, { contentType: 'markdown', emitUpdate: false });
    return run(editor);
  } finally {
    editor.destroy();
    element.remove();
  }
}

/* ------------------------------------------------------- A. 能开也要能关 */

test('Ctrl+A 之后连续按：开 → 关 → 开 → 关，不再堆积空代码块', () => {
  withEditor('这是 **加粗** 和 `代码` 的一段\n', editor => {
    editor.commands.selectAll();
    const states = [];
    for (let i = 0; i < 4; i++) {
      assert.equal(toggleCodeBlockSelection(editor), true, `第 ${i + 1} 次切换应生效`);
      states.push(editor.getJSON().content.map(n => n.type).join(','));
    }
    // 关键断言：偶数次之后必须回到「没有代码块」——旧实现在这里永远是 codeBlock。
    assert.equal(states[0], 'codeBlock,paragraph', '第 1 次：开');
    assert.equal(states[1], 'paragraph,paragraph', '第 2 次：关（旧实现在这里关不掉）');
    assert.equal(states[2], 'codeBlock,paragraph', '第 3 次：再开');
    assert.equal(states[3], 'paragraph,paragraph', '第 4 次：再关');
    // 关掉之后不该多出空代码块。
    assert.doesNotMatch(editor.getMarkdown(), /```/, '关掉后不该残留代码块围栏');
  });
});

test('多块一起切换：两段一起变成代码块，再一起变回来', () => {
  withEditor('第一段\n\n第二段\n', editor => {
    editor.commands.selectAll();
    toggleCodeBlockSelection(editor);
    assert.equal(editor.getJSON().content.map(n => n.type).join(','), 'codeBlock,codeBlock,paragraph', '两段都该变成代码块');
    toggleCodeBlockSelection(editor);
    assert.equal(editor.getJSON().content.map(n => n.type).join(','), 'paragraph,paragraph,paragraph', '两段都该变回来');
    assert.equal(editor.getMarkdown().trim(), '第一段\n\n第二段', '内容一字不少');
  });
});

test('段内选中：同样的开关行为（两条路径不能一个修好一个没修）', () => {
  withEditor('前一段。\n\n这是 **加粗** 的一段\n\n后一段。\n', editor => {
    // 位置 6 是第二段的**块边界**（resolve 到 doc 层，不是行内内容），
    // 所以要 +1 才是这一段的第一个字符——`TextSelection.create` 在边界上会
    // 打印 "endpoint not pointing into a node with inline content" 警告。
    editor.commands.setTextSelection({ from: 7, to: 7 + '这是 加粗 的一段'.length });
    toggleCodeBlockSelection(editor);
    assert.match(shape(editor), /^paragraph\["前一段。"\] \| codeBlock\[/);
    toggleCodeBlockSelection(editor);
    // 关掉之后粗体必须回来——这正是用户报的那条路径。
    assert.equal(
      shape(editor),
      'paragraph["前一段。"] | paragraph["这是 " + bold:"加粗" + " 的一段"] | paragraph["后一段。"]'
    );
  });
});

test('光标（空选区）仍走 TipTap 原命令：开一次、关一次', () => {
  withEditor('一段文字\n', editor => {
    editor.commands.setTextSelection(3);
    toggleCodeBlockSelection(editor);
    assert.equal(editor.getJSON().content[0].type, 'codeBlock');
    toggleCodeBlockSelection(editor);
    assert.equal(editor.getJSON().content[0].type, 'paragraph');
    assert.equal(editor.getMarkdown().trim(), '一段文字', '文字不能丢');
  });
});

test('判定：文档末尾的必需空段落不算「用户选中的内容」', () => {
  withEditor('一段文字\n', editor => {
    editor.commands.selectAll();
    // 起始是普通段落 → 该开。
    assert.equal(decideCodeBlockToggle(editor).turnOn, true);
    assert.equal(decideCodeBlockToggle(editor).covered.length, 1, '尾段落要被剔除，只留那一段');

    toggleCodeBlockSelection(editor);
    editor.commands.selectAll();
    // 现在是代码块 → 该关。旧判据在这里恒为 false。
    assert.equal(decideCodeBlockToggle(editor).turnOn, false, '全是代码块时判定必须是「关」');
  });
});

/* ------------------------------------ B. 取消代码块后文字回到 markdown 标记 */

test('取消代码块：字面 **加粗** 与 `代码` 变回真的标记', () => {
  withEditor('```\n**加粗** 和 `代码`\n```\n', editor => {
    editor.commands.selectAll();
    toggleCodeBlockSelection(editor);
    const json = editor.getJSON().content[0];
    assert.equal(json.type, 'paragraph', '应该变回普通段落');
    const marks = json.content.filter(c => c.marks).map(c => `${c.marks[0].type}:${c.text}`);
    assert.deepEqual(marks, ['bold:加粗', 'code:代码'], '字面记号要真的变成粗体与行内代码');
    assert.equal(editor.getMarkdown().trim(), '**加粗** 和 `代码`', '序列化后不能带反斜杠转义');
  });
});

test('取消代码块：列表字面量变回真列表', () => {
  withEditor('```\n- 第一项\n- 第二项\n```\n', editor => {
    editor.commands.selectAll();
    toggleCodeBlockSelection(editor);
    assert.equal(editor.getJSON().content[0].type, 'bulletList');
    assert.equal(editor.getMarkdown().trim(), '- 第一项\n- 第二项');
  });
});

test('取消代码块：普通代码保持字面，不会被当成 markdown 吃掉', () => {
  withEditor('```\nconst x = 1;\n```\n', editor => {
    editor.commands.selectAll();
    toggleCodeBlockSelection(editor);
    assert.equal(editor.getJSON().content[0].type, 'paragraph');
    assert.equal(editor.getMarkdown().trim(), 'const x = 1;');
  });
});

test('取消代码块：多块一起取消，各自解析各自的文字', () => {
  withEditor('```\n**a**\n```\n\n```\n**b**\n```\n', editor => {
    editor.commands.selectAll();
    toggleCodeBlockSelection(editor);
    assert.equal(editor.getJSON().content.map(n => n.type).join(','), 'paragraph,paragraph,paragraph');
    assert.equal(editor.getMarkdown().trim(), '**a**\n\n**b**');
  });
});

test('取消空代码块：不抛错，退回空段落', () => {
  withEditor('```\n\n```\n', editor => {
    editor.commands.selectAll();
    assert.doesNotThrow(() => toggleCodeBlockSelection(editor));
    assert.equal(editor.getJSON().content[0].type, 'paragraph');
  });
});

test('取消代码块后，内容一个字都不许丢（HTML 块原样保留）', () => {
  withEditor('```\n<div>hi</div>\n```\n', editor => {
    editor.commands.selectAll();
    toggleCodeBlockSelection(editor);
    assert.ok(editor.getMarkdown().includes('<div>hi</div>'), 'HTML 块要保住，不能被解析器吞掉');
  });
});

/* --------------------------------- 容器块：绝不能把结构改坏（静默产出垃圾） */

/**
 * `setBlockType` 只对「行内有内容的块」（段落、标题）成立。用它去改**容器**节点，
 * 后果不是报错而是静默产出垃圾——实测过的三种：
 *
 *   表格          → 表格还在，内层被改烂，markdown 变成一长串空格
 *   引用 / 任务列表 → 套一层又一层 `> &gt; &amp;gt;`、`- [ ] - \[ \] - \\\[ \\\]`
 *   mermaid 节点   → 代码块里嵌了一堆 ```mermaid 围栏，越切越多
 *
 * 所以这里对每种容器块断言「开关一个来回后原文一字不变」。这是本次修复里最要紧的
 * 一组：上面那些后果全都不会抛错，只有把 markdown 打出来比对才看得见。
 */
const CONTAINERS = [
  ['表格', '| a | b |\n| --- | --- |\n| 1 | 2 |\n'],
  ['引用', '> 引用一段\n'],
  ['任务列表', '- [ ] 待办\n'],
  ['有序列表', '1. 第一项\n2. 第二项\n'],
  ['mermaid 图', '```mermaid\nflowchart LR\n  A --> B\n```\n'],
];

for (const [label, markdown] of CONTAINERS) {
  test(`容器块来回切之后原文不变：${label}`, () => {
    withEditor(markdown, editor => {
      const original = editor.getMarkdown();
      editor.commands.selectAll();
      toggleCodeBlockSelection(editor);
      editor.commands.selectAll();
      toggleCodeBlockSelection(editor);
      assert.equal(editor.getMarkdown(), original, `${label}：来回切一次后必须回到原文`);
      // 中间状态（代码块那一步）也必须还能被重新解析——否则保存后重开就乱了。
      editor.commands.selectAll();
      toggleCodeBlockSelection(editor);
      const mid = editor.getMarkdown();
      editor.commands.setContent(mid, { contentType: 'markdown', emitUpdate: false });
      assert.equal(editor.getMarkdown(), mid, `${label}：中间状态的 markdown 必须自解析稳定`);
    });
  });
}

test('mermaid 节点不会被塞成嵌套围栏（这条会一层层套上去，用户看到文档越切越乱）', () => {
  withEditor('```mermaid\nflowchart LR\n  A --> B\n```\n', editor => {
    editor.commands.selectAll();
    toggleCodeBlockSelection(editor);
    const markdown = editor.getMarkdown();
    assert.equal((markdown.match(/```/g) || []).length, 2, '围栏只能有一对，不能套出嵌套围栏');
    assert.match(markdown, /^```mermaid\n/, 'mermaid 节点保原样（它就是带语言的围栏）');
  });
});

/* ------------------------------------------------------------ 往返稳定 */

test('来回切换后 markdown 仍能再解析出同样的东西（不会越切越乱）', () => {
  withEditor('这是 **加粗** 和 `代码` 的一段\n', editor => {
    editor.commands.selectAll();
    // 开：代码块里放的是**Markdown 源码**（富文本的粗体标记要变成字面的 **）。
    toggleCodeBlockSelection(editor);
    const asCode = editor.getMarkdown().trim();
    assert.equal(asCode, '```\n这是 **加粗** 和 `代码` 的一段\n```');
    editor.commands.setContent(asCode, { contentType: 'markdown', emitUpdate: false });
    assert.equal(editor.getMarkdown().trim(), asCode, '代码块重新解析后必须稳定');

    // 关：变回带标记的富文本，且序列化回同一段源码。
    editor.commands.selectAll();
    toggleCodeBlockSelection(editor);
    const back = editor.getMarkdown().trim();
    assert.equal(back, '这是 **加粗** 和 `代码` 的一段', '一来一回必须无损');
    editor.commands.setContent(back, { contentType: 'markdown', emitUpdate: false });
    assert.equal(editor.getMarkdown().trim(), back, '重新解析后必须稳定');
  });
});

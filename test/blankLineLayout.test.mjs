/**
 * 空行编辑必须真的落到文件里。
 *
 * 用户 2026-12-15 报的原话：「为什么富文本编辑区，修改后，tab 上没有脏标记？」
 * 「尤其是有时候删了空行，没有脏标记，然后 CTRL+S 存了，也没有反应，打开还是有
 * 空行」。这两句话说的是同一件事：空行改动被写回路径吞掉了。
 *
 * 根因在 `stitchPreservingUneditedBlocks`：它无条件保留**原文件**块与块之间的
 * 字节，而富文本 schema 里根本没有「两块之间有 N 个空行」这个概念 —— 序列化器
 * 永远输出它自己的规范间距。于是一个只动空行的编辑，缝合后与原文件逐字节相同，
 * 上层判定为「纯排版往返」而抑制写回：缓冲区不变脏，Ctrl+S 自然也没东西可存。
 *
 * 这里的用例守住三件事：
 *   1. 只动空行的编辑要写回（脏标记必须出现）；
 *   2. 什么都没动时必须逐字节保留原文件（否则每次保存都产生 diff 噪音）；
 *   3. 序列化器自己的空行偏好（表格周围补空行）不能盖过用户的排版。
 *
 * 用例走真序列化器（`roundtripHarness`），不手写「序列化会输出什么」，
 * 否则测的就不是真实编辑器了。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from './fixtures/jsdom.mjs';

const dom = installDom();

const { createHarnessEditor } = await import('../dist/test/roundtripHarness.js');
const {
  stitchPreservingUneditedBlocks,
  shouldSuppressWriteback,
  blankLineLevel,
  edgeBlankLineLevel,
} = await import('../dist/test/sync.js');

/** 在真序列化器里打开 `source`，可选地改一下，返回序列化结果。 */
function serializeAfter(source, mutate) {
  const element = document.createElement('div');
  document.body.appendChild(element);
  const editor = createHarnessEditor(element);
  try {
    editor.commands.setContent(source, { contentType: 'markdown', emitUpdate: false });
    if (mutate) mutate(editor);
    return editor.getMarkdown();
  } finally {
    editor.destroy();
    element.remove();
  }
}

/** 走完整决策链：序列化 → 缝合 → 是否抑制写回。 */
function writeback(source, mutate) {
  const serialized = serializeAfter(source, mutate);
  const stitched = stitchPreservingUneditedBlocks(source, serialized);
  return {
    serialized,
    stitched: stitched.text,
    suppressed: shouldSuppressWriteback(stitched.text, source, 'preserve'),
    fellBack: stitched.fellBack,
  };
}

/**
 * 空行 → 空段落节点数。
 *
 * 富文本把空行存成空段落节点，序列化器再把每个节点还原成两个换行。所以
 * 1-2 个空行只是段落边界（没有空段落），3-4 个是一个空段落，5-6 是两个。
 * 这是用户实际操作的粒度 —— 他加/删的是空段落，不是一个孤零零的换行。
 */
test('空行到空段落节点的换算与实际序列化一致', () => {
  assert.equal(blankLineLevel(1), 0, '只有一个换行 = 段落边界，没有空段落');
  assert.equal(blankLineLevel(2), 0);
  assert.equal(blankLineLevel(3), 1);
  assert.equal(blankLineLevel(4), 1);
  assert.equal(blankLineLevel(5), 2);
  assert.equal(blankLineLevel(6), 2);

  // 文档末尾（下面没有块要终止那一行），两个换行才是一个空段落。
  assert.equal(edgeBlankLineLevel(0), 0);
  assert.equal(edgeBlankLineLevel(1), 0);
  assert.equal(edgeBlankLineLevel(2), 1);
  assert.equal(edgeBlankLineLevel(3), 1);
  assert.equal(edgeBlankLineLevel(4), 2);

  // 换算表必须与真序列化器逐一吻合，否则上面的常数就只是自说自话。
  // 只测 1-4 个空行：5 个以上时序列化器改用一个 `&nbsp;` 段落表示空行，
  // 那是另一种编码（`"A\n\n\n\n&nbsp;\n\nB"`），不在这张表的适用范围内。
  for (let blanks = 1; blanks <= 4; blanks += 1) {
    const source = `A\n${'\n'.repeat(blanks)}B\n`;
    const out = serializeAfter(source);
    const gap = out.slice(out.indexOf('A') + 1, out.indexOf('B')).length;
    assert.equal(
      blankLineLevel(gap),
      blankLineLevel(blanks),
      `${blanks} 个空行的文件，序列化后间隙变成了 ${gap} 行，换算对不上`
    );
  }
});

test('删掉一个空段落：写回，不能被吞掉', () => {
  const source = '第一段\n\n\n\n第二段\n';
  const result = writeback(source, editor => {
    const json = editor.getJSON();
    json.content.splice(1, 1); // 删掉那个空段落节点
    editor.commands.setContent(json, { emitUpdate: false });
  });
  assert.equal(result.fellBack, false);
  assert.equal(
    result.suppressed,
    false,
    `删空行被当成「纯排版往返」抑制了，缓冲区不会变脏 —— 这正是用户报的问题。缝合结果：${JSON.stringify(result.stitched)}`
  );
  assert.equal(result.stitched, '第一段\n\n第二段\n', '空行应该真的少了');
});

test('末尾加一个空段落：已知限制 —— 文本上无法与序列化器的尾部补白区分', () => {
  // 富文本文档里「末尾有一个空段落」和「什么也没加」序列化出来可能是同一串
  // 字节（引用块、表格都会被补上尾部空行），而编辑消息只带文本、不带节点结构，
  // 所以这一侧无法分辨。选择保留原文件字节：代价是「只在末尾加空行」不写回；
  // 反过来猜「用户改了」会让每个以引用块/表格结尾的文档每次保存都变脏。
  const source = '第一段\n\n第二段\n';
  const result = writeback(source, editor => {
    editor.commands.insertContentAt(editor.state.doc.content.size, { type: 'paragraph' });
  });
  assert.equal(result.stitched, source, '末尾补白不写回（已知限制）');
  assert.equal(result.suppressed, true);
});

test('多空行文档里只删一处空行：其余空行逐字节不变', () => {
  const source = '一\n\n\n\n二\n\n\n\n三\n\n\n\n四\n';
  const result = writeback(source, editor => {
    const json = editor.getJSON();
    // 删掉「二」「三」之间的空段落
    json.content.splice(3, 1);
    editor.commands.setContent(json, { emitUpdate: false });
  });
  assert.equal(result.suppressed, false);
  assert.equal(result.stitched, '一\n\n\n\n二\n\n三\n\n\n\n四\n', '只该动被删的那一处');
});

test('什么都没动：逐字节保留原文件（否则每次保存都产生 diff 噪音）', () => {
  for (const source of [
    'A\n\nB\n',
    'A\n\n\n\nB\n',
    '第一段\n\n\n\n第二段\n\n\n\n第三段\n',
    '# 标题\n\n\n\n正文\n',
    '段落一\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n段落二\n',
  ]) {
    const result = writeback(source);
    assert.equal(result.suppressed, true, `未编辑却触发了写回：${JSON.stringify(source)}`);
    assert.equal(result.stitched, source, `未编辑但字节变了：${JSON.stringify(source)}`);
  }
});

test('序列化器给表格补的空行不算用户改动', () => {
  // 序列化器习惯在表格前后各留一个空行；原文件只留了 1 行或 3 行。
  // 换算成空段落数都是同一个值（0 或 1），所以原排版必须被保留。
  const source = '段落\n\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n\n段落二\n';
  const result = writeback(source);
  assert.equal(result.suppressed, true, '表格周围的空行被当成改动写回了');
  assert.equal(result.stitched, source);
});

test('纯空白文档：不替用户做主', () => {
  const source = '\n\n\n';
  const result = stitchPreservingUneditedBlocks(source, '\n\n');
  assert.equal(result.text, source, '没有块的文档没有任何排版依据，不该改写');
  assert.equal(result.fellBack, false);
});

test('块数对不上时回退为整篇写回（安全方向）', () => {
  const result = stitchPreservingUneditedBlocks('A\n\nB\n', 'A\n\nB\n\nC');
  assert.equal(result.fellBack, true);
  assert.equal(result.text, 'A\n\nB\n\nC');
});
/**
 * 撤销之后「看见刚才动了哪里」。
 *
 * 用户 2026-12-15：「CTRL+Z 撤销时，能否跳转并高亮对应修改的地方，不然不知道发生了什么」。
 *
 * 这里钉住两件容易做错的事：
 *   1. **坐标属于哪个文档**。逆 step 的 `from`/`to` 是「撤销前」的坐标，直接拿去在
 *      撤销后的文档里画高亮，标到的是完全不相干的内容（实测标到了下一段）。必须用
 *      mapping 把落点映射到结果文档，再在落点附近取仍然存在的文字。
 *   2. 退化输入（空区间、越界、空文档）不能让高亮画到文档外或画一个空装饰。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from './fixtures/jsdom.mjs';

const dom = installDom();

const { undoChangeFromTransaction, undoVisualTargets, blockPosAt } = await import('../dist/test/undoHighlight.js');
const { createEditor } = await import('../dist/test/realEditor.js');
const { applyExternalContent } = await import('../dist/test/externalContent.js');
const { undo, isHistoryTransaction } = await import('../dist/test/history-shim.js');

/**
 * 假事务。`mapping` 用恒等映射：这些用例测的是「落点附近取多宽」，
 * 坐标映射本身在最后一条真机用例里验证。
 */
function fakeTransaction(size, steps, anchor = null) {
  return {
    doc: { content: { size } },
    steps,
    mapping: { map: pos => (anchor === null ? pos : anchor) },
  };
}

test('落点在前面有文字时，高亮往左取（那是刚被撤销改动的地方）', () => {
  // 撤销把 5..8 的三个字抹掉了，落点 5，前面还有一个字。
  const change = undoChangeFromTransaction(
    fakeTransaction(30, [{ from: 5, to: 8, slice: { size: 0 } }])
  );
  assert.deepEqual(change, { from: 4, to: 5 }, '应标出落点左侧那一个字');
});

test('落点贴着文档开头时，向右取而不是画到文档外', () => {
  const change = undoChangeFromTransaction(
    fakeTransaction(30, [{ from: 1, to: 4, slice: { size: 0 } }])
  );
  assert.deepEqual(change, { from: 1, to: 2 });
});

test('没有 from/to 的 step（纯选择）不产生高亮', () => {
  assert.equal(undoChangeFromTransaction(fakeTransaction(20, [{ slice: {} }])), null);
  assert.equal(undoChangeFromTransaction(fakeTransaction(20, [])), null);
});

test('越界位置被夹回文档内', () => {
  const change = undoChangeFromTransaction(
    fakeTransaction(10, [{ from: 50, to: 80, slice: { size: 0 } }])
  );
  assert.ok(change, '越界时应夹取，而不是返回 null');
  assert.ok(change.from >= 1 && change.to <= 10, `范围必须在文档内，实际 ${JSON.stringify(change)}`);
});

test('空文档（size 很小）时不会画出空装饰之外的越界范围', () => {
  const change = undoChangeFromTransaction(fakeTransaction(2, [{ from: 1, to: 2, slice: { size: 0 } }]));
  if (change) {
    assert.ok(change.from >= 1 && change.to <= 2);
    assert.ok(change.to > change.from);
  }
});

test('多段高亮宽度有上限，不会因为撤销一大段就整篇点亮', () => {
  const change = undoChangeFromTransaction(
    fakeTransaction(5000, [{ from: 2000, to: 3000, slice: { size: 0 } }])
  );
  assert.ok(change);
  assert.ok(change.to - change.from <= 40, `宽度应封顶，实际 ${change.to - change.from}`);
});

test('blockPosAt：内联位置解析到所在顶层块的起点', () => {
  const element = document.createElement('div');
  document.body.appendChild(element);
  const editor = createEditor(
    element,
    { mermaidTheme: 'default', mermaidLook: 'classic' },
    { onDocumentChanged: () => {}, onLinkClick: () => {} }
  );
  try {
    applyExternalContent(editor, '# 标题\n\n第一段文字\n\n第二段文字');
    // 文档结构：doc > heading(0..4), paragraph(5..), paragraph(...)
    const second = editor.state.doc.child(1);
    const inside = 6; // 第一段内部
    const pos = blockPosAt(editor.state.doc, inside);
    const node = editor.state.doc.nodeAt(pos);
    assert.equal(node?.type.name, 'paragraph', '应解析到段落，而不是内联文字');
    assert.equal(node, second, '应解析到「第一段」这个节点');
  } finally {
    editor.destroy();
    element.remove();
  }
});

test('真实撤销：范围落在刚被撤销的那处，而不是相邻段落', () => {
  const element = document.createElement('div');
  document.body.appendChild(element);
  const editor = createEditor(
    element,
    { mermaidTheme: 'default', mermaidLook: 'classic' },
    { onDocumentChanged: () => {}, onLinkClick: () => {} }
  );
  try {
    applyExternalContent(editor, '# 标题\n\n第一段文字\n\n第二段文字');
    // 在第一段末尾插入几个字，再撤销。
    const target = editor.state.doc.child(1);
    let pos = 0;
    editor.state.doc.forEach((node, offset) => {
      if (node === target) pos = offset + node.nodeSize - 1;
    });
    editor.commands.insertContentAt(pos, '，插入了这些字');
    const captured = [];
    // tiptap 的 `editor.on` 返回 void，不能当成「取消订阅」的函数用。
    editor.on('transaction', ({ transaction }) => {
      if (isHistoryTransaction(transaction)) captured.push(transaction);
    });
    undo(editor.state, tr => {
      if (tr) editor.view.dispatch(tr);
    });
    assert.equal(captured.length, 1, '撤销应当冒出一个历史事务');
    const change = undoChangeFromTransaction(captured[0]);
    assert.ok(change, '撤销事务里必须能取到改动范围');
    const text = editor.state.doc.textBetween(change.from, change.to, '\n', ' ');
    assert.ok(text.length > 0, '高亮范围里必须有文字');
    assert.ok(
      editor.state.doc.textBetween(0, change.from, '\n', '').includes('第一段'),
      `高亮应落在第一段里，实际范围 ${JSON.stringify(change)} 覆盖 ${JSON.stringify(text)}`
    );
    assert.ok(
      !text.includes('第二段'),
      `高亮不该标到下一段，实际覆盖 ${JSON.stringify(text)}`
    );
    assert.ok(
      change.to - change.from <= 1,
      `撤销粘贴只应标出精确落点，不应扩成整段，实际宽度 ${change.to - change.from}`
    );
  } finally {
    editor.destroy();
    element.remove();
  }
});

test('真实撤销：删除 mermaid 下方文字后撤销，高亮落在恢复的文字而不是图', () => {
  const element = document.createElement('div');
  document.body.appendChild(element);
  const editor = createEditor(
    element,
    { mermaidTheme: 'default', mermaidLook: 'classic' },
    { onDocumentChanged: () => {}, onLinkClick: () => {} }
  );
  try {
    applyExternalContent(editor, '# 标题\n\n```mermaid\ngraph LR\n  A --> B\n```\n\n下面的文字\n\n结尾\n');
    let pPos = -1;
    let pEnd = -1;
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === 'paragraph' && node.textContent === '下面的文字') {
        pPos = pos;
        pEnd = pos + node.nodeSize;
      }
      return true;
    });
    assert.ok(pPos > 0, '找不到 mermaid 下方的段落');
    editor.commands.setTextSelection({ from: pPos + 1, to: pEnd - 1 });
    editor.commands.deleteSelection();

    const captured = [];
    editor.on('transaction', ({ transaction }) => {
      if (isHistoryTransaction(transaction)) captured.push(transaction);
    });
    undo(editor.state, tr => {
      if (tr) editor.view.dispatch(tr);
    });
    assert.equal(captured.length, 1, '撤销应当产生一个历史事务');
    const change = undoChangeFromTransaction(captured[0]);
    assert.ok(change, '撤销事务里必须能取到改动范围');
    const text = editor.state.doc.textBetween(change.from, change.to, '\n', ' ');
    assert.equal(text, '下面的文字', `高亮应覆盖刚恢复的文字，实际覆盖 ${JSON.stringify(text)}`);
    const blockPos = blockPosAt(editor.state.doc, change.from);
    const block = editor.state.doc.nodeAt(blockPos);
    assert.equal(block?.type.name, 'paragraph', `高亮块应是文字段落，实际是 ${block?.type.name}`);
  } finally {
    editor.destroy();
    element.remove();
  }
});

test('真实撤销：删除 mermaid 下方图表标题后撤销，高亮落在恢复的标题', () => {
  const element = document.createElement('div');
  document.body.appendChild(element);
  const editor = createEditor(
    element,
    { mermaidTheme: 'default', mermaidLook: 'classic' },
    { onDocumentChanged: () => {}, onLinkClick: () => {} }
  );
  try {
    applyExternalContent(editor, '# 标题\n\n```mermaid\ngraph LR\n  A --> B\n```\n\n图 1 系统架构\n\n结尾\n');
    let pPos = -1;
    let pEnd = -1;
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === 'paragraph' && node.textContent === '图 1 系统架构') {
        pPos = pos;
        pEnd = pos + node.nodeSize;
      }
      return true;
    });
    assert.ok(pPos > 0, '找不到图表标题段落');
    editor.commands.setTextSelection({ from: pPos + 1, to: pEnd - 1 });
    editor.commands.deleteSelection();

    const captured = [];
    editor.on('transaction', ({ transaction }) => {
      if (isHistoryTransaction(transaction)) captured.push(transaction);
    });
    undo(editor.state, tr => {
      if (tr) editor.view.dispatch(tr);
    });
    const change = undoChangeFromTransaction(captured[0]);
    assert.ok(change, '撤销事务里必须能取到改动范围');
    const text = editor.state.doc.textBetween(change.from, change.to, '\n', ' ');
    assert.equal(text, '图 1 系统架构', `高亮应覆盖恢复的标题，实际覆盖 ${JSON.stringify(text)}`);
    const block = editor.state.doc.nodeAt(blockPosAt(editor.state.doc, change.from));
    assert.equal(block?.type.name, 'paragraph', '高亮块应是标题段落，不是 mermaid 图');
  } finally {
    editor.destroy();
    element.remove();
  }
});


test('undoVisualTargets 收集图片和图表节点用于 overlay 高亮', () => {
  const element = document.createElement('div');
  document.body.appendChild(element);
  const editor = createEditor(
    element,
    { mermaidTheme: 'default', mermaidLook: 'classic' },
    { onDocumentChanged: () => {}, onLinkClick: () => {} }
  );
  try {
    applyExternalContent(editor, '# 标题\n\n![图](assets/a.png)\n\n```mermaid\ngraph LR\n  A --> B\n```\n');
    let imagePos = -1;
    let imageSize = 0;
    let mermaidPos = -1;
    let mermaidSize = 0;
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === 'image') { imagePos = pos; imageSize = node.nodeSize; }
      if (node.type.name === 'mermaid') { mermaidPos = pos; mermaidSize = node.nodeSize; }
    });
    assert.ok(imagePos >= 0 && mermaidPos >= 0, '夹具应包含图片和 mermaid 节点');
    const imageTargets = undoVisualTargets(editor.view, imagePos, imagePos + imageSize);
    assert.ok(imageTargets.some(node => node.tagName === 'IMG'), '图片节点应返回 img 目标');
    const diagramTargets = undoVisualTargets(editor.view, mermaidPos, mermaidPos + mermaidSize);
    assert.ok(diagramTargets.some(node => node.classList.contains('mle-mermaid-wrap')), '图表节点应返回 NodeView 容器');
  } finally {
    editor.destroy();
    element.remove();
  }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dom } from './fixtures/editor.mjs';
const { showDiagramEditor } = await import('../dist/test/diagramEditor.js');

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2000 1000"><rect width="2000" height="1000"/></svg>';

function openEditor(source = 'graph LR\n  A --> B') {
  document.querySelectorAll('.mle-diagram-editor').forEach(node => node.remove());
  return showDiagramEditor({
    kindLabel: 'Mermaid',
    language: 'mermaid',
    source,
    renderSvg: async () => SVG,
    onCommit: () => {},
  });
}

test('编辑层源码有高亮层，并支持缩放与实际大小', async () => {
  const handle = openEditor();
  const overlay = document.querySelector('.mle-diagram-editor');
  const highlight = overlay.querySelector('.mle-diagram-editor-highlight');
  assert.match(highlight.innerHTML, /tok-keyword/);
  await new Promise(resolve => setTimeout(resolve, 20));
  const preview = overlay.querySelector('.mle-diagram-editor-preview');
  const stage = overlay.querySelector('.mle-diagram-stage');
  assert.ok(stage.querySelector('svg'), '预览应渲染出 SVG');
  const initial = stage.style.transform;
  preview.dispatchEvent(new dom.window.WheelEvent('wheel', {
    deltaY: -100, clientX: 100, clientY: 100, bubbles: true, cancelable: true,
  }));
  assert.notEqual(stage.style.transform, initial, '滚轮应放大');
  const zoomIn = [...overlay.querySelectorAll('button')].find(node => node.textContent === '+');
  zoomIn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  assert.notEqual(stage.style.transform, initial, '放大按钮应生效');
  const zoomOut = [...overlay.querySelectorAll('button')].find(node => node.textContent === '−');
  zoomOut.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  const actual = [...overlay.querySelectorAll('button')].find(node => node.textContent === '实际大小');
  actual.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  assert.notEqual(stage.style.transform, initial, '实际大小应切换到 100%');
  handle.close();
});

test('Tab 按源码已有缩进宽度插入空格', () => {
  const source = 'flowchart LR\n    A --> B\n';
  const handle = openEditor(source);
  const textarea = document.querySelector('.mle-diagram-editor-textarea');
  textarea.setSelectionRange(source.length, source.length);
  textarea.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
  assert.equal(textarea.value, `${source}    `);
  handle.close();
});


test('源码编辑支持撤销、重做与按钮状态', () => {
  const handle = openEditor('graph LR\n  A --> B');
  const overlay = document.querySelector('.mle-diagram-editor');
  const textarea = overlay.querySelector('.mle-diagram-editor-textarea');
  const undoBtn = [...overlay.querySelectorAll('button')].find(b => b.textContent === '撤销');
  const redoBtn = [...overlay.querySelectorAll('button')].find(b => b.textContent === '重做');
  assert.equal(undoBtn.disabled, true, '初始不能撤销');
  assert.equal(redoBtn.disabled, true, '初始不能重做');

  textarea.value = 'graph LR\n  A --> C';
  textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  textarea.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  assert.equal(undoBtn.disabled, false, '编辑后可以撤销');

  undoBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  assert.equal(textarea.value, 'graph LR\n  A --> B', '撤销回到上一步');
  assert.equal(redoBtn.disabled, false, '撤销后可以重做');

  redoBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  assert.equal(textarea.value, 'graph LR\n  A --> C', '重做恢复编辑');
  handle.close();
});

test('Ctrl+Z / Ctrl+Shift+Z 在源码框内生效', () => {
  const handle = openEditor('graph LR\n  A --> B');
  const textarea = document.querySelector('.mle-diagram-editor-textarea');
  textarea.value = 'graph LR\n  A --> D';
  textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  textarea.dispatchEvent(new dom.window.Event('input', { bubbles: true }));

  textarea.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
  assert.equal(textarea.value, 'graph LR\n  A --> B');
  textarea.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'z', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
  assert.equal(textarea.value, 'graph LR\n  A --> D');
  handle.close();
});


test('补全片段支持占位符与 Tab 跳转', () => {
  const handle = openEditor('sub');
  const overlay = document.querySelector('.mle-diagram-editor');
  const textarea = overlay.querySelector('.mle-diagram-editor-textarea');
  textarea.focus();
  textarea.setSelectionRange(3, 3);
  textarea.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  assert.equal(overlay.querySelector('.mle-diagram-suggest').hidden, false, '应弹出补全');

  textarea.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
  assert.equal(textarea.value, 'subgraph 标题\n  \nend');
  assert.equal(textarea.value.slice(textarea.selectionStart, textarea.selectionEnd), '标题', '首个占位符应被选中');

  // 修改占位符后 Tab 仍能跳到下一个停靠点
  textarea.setRangeText('流程', textarea.selectionStart, textarea.selectionEnd, 'end');
  textarea.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  textarea.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
  assert.equal(textarea.value, 'subgraph 流程\n  \nend');
  assert.equal(textarea.selectionStart, textarea.value.indexOf('\nend'), '最后停在 $0 位置');
  handle.close();
});


test('note 与 note over 补全都带占位符，切换前缀后重置选择', () => {
  const handle = openEditor('no');
  const overlay = document.querySelector('.mle-diagram-editor');
  const textarea = overlay.querySelector('.mle-diagram-editor-textarea');
  textarea.focus();
  textarea.setSelectionRange(2, 2);
  textarea.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  for (let i = 0; i < 2; i += 1) {
    textarea.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
  }

  // 改成 note：候选应重新从第一项 note 开始，而不是保留上一次的下标。
  textarea.value = 'note';
  textarea.setSelectionRange(4, 4);
  textarea.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  textarea.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  assert.equal(textarea.value, 'note right of A: 说明');
  assert.equal(textarea.value.slice(textarea.selectionStart, textarea.selectionEnd), 'right of A');
  textarea.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
  assert.equal(textarea.value.slice(textarea.selectionStart, textarea.selectionEnd), '说明');

  // note over 同样有占位符
  const handle2 = openEditor('note');
  const ta2 = document.querySelector('.mle-diagram-editor-textarea');
  ta2.focus();
  ta2.setSelectionRange(4, 4);
  ta2.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  ta2.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
  ta2.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  assert.equal(ta2.value, 'note over A,B: 说明');
  assert.equal(ta2.value.slice(ta2.selectionStart, ta2.selectionEnd), 'A,B');
  handle2.close();
  handle.close();
});


test('源码编辑区会补全当前图中已声明的参与者', () => {
  const handle = openEditor('sequenceDiagram\nparticipant Alice\nAli');
  const overlay = document.querySelector('.mle-diagram-editor');
  const textarea = overlay.querySelector('.mle-diagram-editor-textarea');
  textarea.focus();
  textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  textarea.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  const labels = [...overlay.querySelectorAll('.mle-diagram-suggest-label')].map(node => node.textContent);
  assert.ok(labels.includes('Alice'), `候选应包含 Alice：${labels.join(',')}`);
  textarea.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  assert.equal(textarea.value, 'sequenceDiagram\nparticipant Alice\nAlice');
  handle.close();
});


test('渲染失败时高亮错误行并显示行号', async () => {
  document.querySelectorAll('.mle-diagram-editor').forEach(node => node.remove());
  const handle = showDiagramEditor({
    kindLabel: 'Mermaid',
    language: 'mermaid',
    source: 'graph TD\n  A --> B\n  bad syntax',
    renderSvg: async () => { throw new Error('Parse error on line 3:\n  bad syntax'); },
    onCommit: () => {},
  });
  await new Promise(resolve => setTimeout(resolve, 20));
  const overlay = document.querySelector('.mle-diagram-editor');
  const errorLine = overlay.querySelector('.mle-diagram-editor-error-line');
  assert.notEqual(errorLine.style.display, 'none', '错误行高亮层应显示');
  const lines = [...overlay.querySelectorAll('.mle-diagram-editor-line')];
  assert.ok(lines[2].classList.contains('is-error'), '第 3 行行号应标记为错误');
  assert.match(overlay.querySelector('.mle-diagram-editor-status').textContent, /第 3 行/);
  handle.close();
});


test('PlantUML 错误 SVG 也能高亮正确的出错行', async () => {
  document.querySelectorAll('.mle-diagram-editor').forEach(node => node.remove());
  const errorSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200">'
    + '<text>[From textarea (line 5) ]</text><text>Syntax Error? (Assumed diagram type: sequence)</text></svg>';
  const handle = showDiagramEditor({
    kindLabel: 'PlantUML',
    language: 'plantuml',
    source: '@startuml\n\n\' comment\nAlice -> Bob\nthis is bad syntax\n@enduml',
    renderSvg: async () => errorSvg,
    onCommit: () => {},
  });
  await new Promise(resolve => setTimeout(resolve, 20));
  const overlay = document.querySelector('.mle-diagram-editor');
  const lines = [...overlay.querySelectorAll('.mle-diagram-editor-line')];
  assert.ok(lines[4].classList.contains('is-error'), '第 5 行应标记为错误');
  assert.match(overlay.querySelector('.mle-diagram-editor-status').textContent, /第 5 行/);
  handle.close();
});


test('撤销后立即清除渲染区错误高亮并重新渲染', async () => {
  document.querySelectorAll('.mle-diagram-editor').forEach(node => node.remove());
  let fail = false;
  const handle = showDiagramEditor({
    kindLabel: 'Mermaid',
    language: 'mermaid',
    source: 'graph LR\n  A --> B',
    renderSvg: async () => {
      if (fail) throw new Error('Parse error on line 2');
      return SVG;
    },
    onCommit: () => {},
  });
  await new Promise(resolve => setTimeout(resolve, 20));
  const overlay = document.querySelector('.mle-diagram-editor');
  const textarea = overlay.querySelector('.mle-diagram-editor-textarea');
  const preview = overlay.querySelector('.mle-diagram-editor-preview');

  fail = true;
  textarea.value = 'graph LR\n  A -->';
  textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  textarea.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  await new Promise(resolve => setTimeout(resolve, 350));
  assert.ok(preview.classList.contains('is-error'), '错误时渲染区应带错误高亮');

  const undoBtn = [...overlay.querySelectorAll('button')].find(node => node.textContent === '撤销');
  undoBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  assert.equal(preview.classList.contains('is-error'), false, '撤销后渲染区错误高亮应立即清除');
  assert.equal(overlay.querySelector('.mle-diagram-editor-error-line').style.display, 'none');
  handle.close();
});

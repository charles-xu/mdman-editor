/** Full-window split editor for Mermaid / PlantUML: live zoomable preview left, highlighted source right. */
import { button, el } from '../dom';
import { copyDiagramImage } from './diagramCopy';
import { createDiagramStage, type DiagramStageHandle } from './diagramEditorStage';
import { createEditorHistory, type EditorHistoryState } from './diagramEditorHistory';
import { advanceSnippet, adjustSnippetStops, type SnippetSession } from './diagramEditorSnippet';
import {
  DARK_PALETTE,
  HIGH_CONTRAST_PALETTE,
  LIGHT_PALETTE,
} from './diagramLanguage';
import { completionsFor } from './diagramCompletions';
import { contextCompletions } from './diagramContext';
import { errorLineFromMessage, plantumlErrorFromSvg } from './diagramErrors';
import { highlightDiagram, parseSnippet, wordAtCaret } from './diagramLanguage';
import type { DiagramCompletion, DiagramLanguage, DiagramPalette } from './diagramTypes';
import {
  applyPatchToField,
  indentLines,
  indentWidthFor,
  insertTextAt,
  newlineIndentAt,
  outdentLines,
} from '../sourceIndent';

export interface DiagramEditorOptions {
  kindLabel: string;
  language: DiagramLanguage;
  source: string;
  renderSvg: (source: string, id: string) => Promise<string>;
  onCommit: (source: string) => void;
  onCancel?: () => void;
  onDelete?: () => void;
}

export interface DiagramEditorHandle {
  close(): void;
}

function editorPalette(): DiagramPalette {
  const classes = document.body?.classList;
  let base: DiagramPalette = DARK_PALETTE;
  if (classes?.contains('vscode-high-contrast-light')) base = LIGHT_PALETTE;
  else if (classes?.contains('vscode-high-contrast')) base = HIGH_CONTRAST_PALETTE;
  else if (classes?.contains('vscode-light')) base = LIGHT_PALETTE;
  else if (!classes?.contains('vscode-dark')) {
    // Standalone / probe pages may omit the VS Code body class: follow the page background.
    const bg = window.getComputedStyle(document.body).backgroundColor;
    const match = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(bg);
    if (match) {
      const luminance = (Number(match[1]) * 299 + Number(match[2]) * 587 + Number(match[3]) * 114) / 1000;
      if (luminance > 150) base = LIGHT_PALETTE;
    }
  }
  // Match the surrounding VS Code editor exactly; token colors stay explicit so
  // they never collapse to the theme's plain foreground.
  const style = window.getComputedStyle(document.body);
  const read = (name: string, fallback: string): string => style.getPropertyValue(name).trim() || fallback;
  return {
    ...base,
    background: read('--vscode-editor-background', base.background),
    gutter: read('--vscode-editorGutter-background', read('--vscode-editor-background', base.gutter)),
    foreground: read('--vscode-editor-foreground', base.foreground),
    lineNumber: read('--vscode-editorLineNumber-foreground', base.lineNumber),
  };
}

function caretPoint(field: HTMLTextAreaElement, position: number): { left: number; top: number } {
  const rect = field.getBoundingClientRect();
  const style = window.getComputedStyle(field);
  const mirror = document.createElement('div');
  mirror.style.cssText = [
    'position:fixed', 'visibility:hidden', 'pointer-events:none', 'top:0', 'left:0',
    `width:${field.clientWidth}px`, 'box-sizing:border-box', 'white-space:pre', 'overflow:hidden',
    `font-family:${style.fontFamily}`, `font-size:${style.fontSize}`, `line-height:${style.lineHeight}`,
    `letter-spacing:${style.letterSpacing}`, `tab-size:${style.tabSize}`, `padding:${style.padding}`,
  ].join(';');
  mirror.textContent = field.value.slice(0, position);
  const marker = document.createElement('span');
  marker.textContent = '\u200b';
  mirror.appendChild(marker);
  document.body.appendChild(mirror);
  const markerRect = marker.getBoundingClientRect();
  mirror.remove();
  return {
    left: rect.left + markerRect.left - field.scrollLeft,
    top: rect.top + markerRect.top - field.scrollTop,
  };
}

export function showDiagramEditor(options: DiagramEditorOptions): DiagramEditorHandle {
  const host = document.querySelector('.mle-host') as HTMLElement | null;
  const scrollTopBeforeOpen = host?.scrollTop ?? 0;
  const palette = editorPalette();
  const overlay = el('div', 'mle-diagram-editor');
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', `${options.kindLabel} 源码编辑`);

  const header = el('div', 'mle-diagram-editor-head');
  const title = el('span', 'mle-diagram-editor-title', `${options.kindLabel} 源码编辑`);
  const status = el('span', 'mle-diagram-editor-status', '正在渲染…');
  const zoomInfo = el('span', 'mle-diagram-editor-zoom', '100%');
  const actions = el('div', 'mle-diagram-editor-actions');
  let stageView: DiagramStageHandle | null = null;
  const undoButton = button('mle-diagram-btn', '撤销', () => undo());
  undoButton.title = '撤销 (Ctrl+Z)';
  const redoButton = button('mle-diagram-btn', '重做', () => redo());
  redoButton.title = '重做 (Ctrl+Shift+Z / Ctrl+Y)';
  const fitButton = button('mle-diagram-btn', '适应窗口', () => {
    reset();
    status.textContent = '已适应窗口';
  });
  const resetButton = button('mle-diagram-btn', '实际大小', () => {
    actualSize();
    status.textContent = '实际大小 100%';
  });
  fitButton.title = '缩放到完整显示在预览区';
  resetButton.title = '按图片实际像素 100% 显示';
  const zoomOutButton = button('mle-diagram-btn mle-zoom-step', '−', () => zoomStep(1 / 1.15));
  zoomOutButton.title = '缩小';
  zoomOutButton.setAttribute('aria-label', '缩小');
  const zoomInButton = button('mle-diagram-btn mle-zoom-step', '+', () => zoomStep(1.15));
  zoomInButton.title = '放大';
  zoomInButton.setAttribute('aria-label', '放大');
  const copyButton = button('mle-diagram-btn', '复制', () => { void copy(); });
  const cancelButton = button('mle-diagram-btn', '取消', () => { options.onCancel?.(); close(); });
  const doneButton = button('mle-diagram-btn is-primary', '完成', () => { options.onCommit(textarea.value); close(); });
  actions.append(undoButton, redoButton, fitButton, resetButton, zoomOutButton, zoomInfo, zoomInButton, copyButton);
  if (options.onDelete) {
    actions.append(button('mle-diagram-btn is-danger', '删除', () => { options.onDelete?.(); close(); }));
  }
  actions.append(cancelButton, doneButton);
  header.append(title, status, actions);

  const body = el('div', 'mle-diagram-editor-body');
  const footer = el('div', 'mle-diagram-editor-foot');
  const previewPane = el('div', 'mle-diagram-editor-preview');
  const stage = el('div', 'mle-diagram-stage');
  previewPane.appendChild(stage);
  stageView = createDiagramStage({
    previewPane,
    stage,
    onScaleChange: percent => { zoomInfo.textContent = `${percent}%`; },
  });
  const divider = el('div', 'mle-diagram-editor-divider');
  divider.setAttribute('role', 'separator');
  divider.setAttribute('aria-orientation', 'vertical');
  const sourcePane = el('div', 'mle-diagram-editor-source');
  const tabBar = el('div', 'mle-diagram-editor-tabbar');
  const tab = el('div', 'mle-diagram-editor-tab');
  const tabDot = el('span', 'mle-diagram-editor-tab-dot');
  const tabLabel = el('span', 'mle-diagram-editor-tab-label', `${options.kindLabel} 源码`);
  const tabKind = el('span', 'mle-diagram-editor-tab-kind', options.language === 'mermaid' ? 'Mermaid' : 'PlantUML');
  tab.append(tabDot, tabLabel, tabKind);
  tabBar.appendChild(tab);
  const codeArea = el('div', 'mle-diagram-editor-code');
  const activeLine = el('div', 'mle-diagram-editor-active-line');
  activeLine.setAttribute('aria-hidden', 'true');
  const errorLine = el('div', 'mle-diagram-editor-error-line');
  errorLine.setAttribute('aria-hidden', 'true');
  errorLine.style.display = 'none';
  const gutter = el('pre', 'mle-diagram-editor-lines');
  gutter.setAttribute('aria-hidden', 'true');
  const highlight = el('pre', 'mle-diagram-editor-highlight');
  highlight.setAttribute('aria-hidden', 'true');
  const textarea = el('textarea', 'mle-diagram-editor-textarea');
  textarea.spellcheck = false;
  textarea.value = options.source;
  textarea.setAttribute('aria-label', `${options.kindLabel} 源码`);
  const popup = el('div', 'mle-diagram-suggest');
  popup.setAttribute('role', 'listbox');
  popup.hidden = true;
  codeArea.append(activeLine, errorLine, gutter, highlight, textarea);
  sourcePane.append(tabBar, codeArea);
  // Inline fallbacks: even if an older stylesheet is cached, the code pane and
  // token colors stay readable.
  sourcePane.style.setProperty('background', palette.background, 'important');
  gutter.style.setProperty('background', palette.gutter, 'important');
  gutter.style.setProperty('color', palette.lineNumber, 'important');
  highlight.style.setProperty('color', palette.foreground, 'important');
  highlight.style.setProperty('background', 'transparent', 'important');
  highlight.style.setProperty('z-index', '2', 'important');
  highlight.style.setProperty('pointer-events', 'none', 'important');
  textarea.style.setProperty('background', 'transparent', 'important');
  textarea.style.setProperty('color', 'transparent', 'important');
  textarea.style.setProperty('-webkit-text-fill-color', 'transparent', 'important');
  textarea.style.setProperty('caret-color', palette.foreground, 'important');
  textarea.style.setProperty('z-index', '1', 'important');
  body.append(previewPane, divider, sourcePane);
  overlay.append(header, body, footer, popup);
  document.body.appendChild(overlay);

  let timer: number | undefined;
  let requestId = 0;
  let closed = false;
  let suggestions: DiagramCompletion[] = [];
  let selectedSuggestion = 0;
  let popupOpen = false;
  let composing = false;
  let activeLineNumber = 1;
  let wordRange = { from: 0, to: 0, text: '' };
  const history = createEditorHistory();
  let applyingEdit = false;
  let snippetSession: SnippetSession | null = null;
  let lastSuggestionPrefix = '';
  let lastFieldValue = textarea.value;
  let errorLineNumber: number | null = null;

  function reset(): void { stageView?.reset(); }
  function actualSize(): void { stageView?.actualSize(); }
  function zoomStep(factor: number): void { stageView?.zoomStep(factor); }

  const EDITOR_LINE_HEIGHT = 19.2;

  function updateHistoryButtons(): void {
    undoButton.disabled = !history.canUndo();
    redoButton.disabled = !history.canRedo();
  }

  function recordHistory(coalesce: boolean): void {
    history.record({
      value: textarea.value,
      start: textarea.selectionStart,
      end: textarea.selectionEnd,
    }, coalesce);
    updateHistoryButtons();
  }

  function restoreHistory(state: EditorHistoryState): void {
    applyingEdit = true;
    try {
      textarea.value = state.value;
      textarea.setSelectionRange(state.start, state.end);
    } finally {
      applyingEdit = false;
    }
    snippetSession = null;
    lastFieldValue = textarea.value;
    closePopup();
    clearErrorState();
    updateLineNumbers();
    updateHighlight();
    status.textContent = '正在渲染…';
    void render();
    updateHistoryButtons();
    textarea.focus();
  }

  function undo(): void {
    const state = history.undo();
    if (!state) return;
    restoreHistory(state);
    status.textContent = '已撤销';
  }

  function redo(): void {
    const state = history.redo();
    if (!state) return;
    restoreHistory(state);
    status.textContent = '已重做';
  }

  function updateActiveLine(): void {
    const offset = (activeLineNumber - 1) * EDITOR_LINE_HEIGHT - textarea.scrollTop;
    activeLine.style.transform = `translateY(${offset}px)`;
    activeLine.style.opacity = offset < -EDITOR_LINE_HEIGHT || offset > (textarea.clientHeight || 9999) ? '0' : '1';
    gutter.querySelectorAll<HTMLElement>('.mle-diagram-editor-line').forEach((line, index) => {
      line.classList.toggle('is-active', index + 1 === activeLineNumber);
    });
  }

  function updateErrorLine(): void {
    if (errorLineNumber === null) {
      errorLine.style.display = 'none';
      gutter.querySelectorAll<HTMLElement>('.mle-diagram-editor-line').forEach(line => {
        line.classList.remove('is-error');
      });
      return;
    }
    errorLine.style.display = 'block';
    const offset = (errorLineNumber - 1) * EDITOR_LINE_HEIGHT - textarea.scrollTop;
    errorLine.style.transform = `translateY(${offset}px)`;
    errorLine.style.opacity = offset < -EDITOR_LINE_HEIGHT || offset > (textarea.clientHeight || 9999) ? '0' : '1';
    gutter.querySelectorAll<HTMLElement>('.mle-diagram-editor-line').forEach((line, index) => {
      line.classList.toggle('is-error', index + 1 === errorLineNumber);
    });
  }

  function setErrorLine(line: number | null): void {
    if (line !== null) {
      const lineCount = Math.max(1, textarea.value.split('\n').length);
      line = Math.max(1, Math.min(lineCount, line));
    }
    errorLineNumber = line;
    updateErrorLine();
  }

  function clearErrorState(): void {
    setErrorLine(null);
    previewPane.classList.remove('is-error');
  }

  function revealErrorLine(line: number): void {
    const target = (line - 1) * EDITOR_LINE_HEIGHT;
    const viewport = textarea.clientHeight || 240;
    textarea.scrollTop = Math.max(0, target - viewport / 3);
    gutter.scrollTop = textarea.scrollTop;
    highlight.scrollTop = textarea.scrollTop;
    highlight.scrollLeft = textarea.scrollLeft;
    updateActiveLine();
    updateErrorLine();
  }

  function updateLineNumbers(): void {
    const count = Math.max(1, textarea.value.split('\n').length);
    let out = '';
    for (let i = 1; i <= count; i += 1) {
      out += `<span class="mle-diagram-editor-line${i === activeLineNumber ? ' is-active' : ''}">${i}</span>`;
    }
    if (gutter.innerHTML !== out) gutter.innerHTML = out;
    updateActiveLine();
    updateErrorLine();
  }

  function updateCursorInfo(): void {
    const value = textarea.value;
    const caret = textarea.selectionStart;
    const before = value.slice(0, caret);
    const line = before.split('\n').length;
    const col = caret - before.lastIndexOf('\n');
    const width = indentWidthFor(value, textarea.selectionStart, textarea.selectionEnd);
    footer.textContent = `${options.kindLabel}  |  行 ${line}, 列 ${col}  |  缩进 ${width} 空格  |  UTF-8  |  LF`;
    if (line !== activeLineNumber) {
      activeLineNumber = line;
      gutter.querySelectorAll<HTMLElement>('.mle-diagram-editor-line').forEach((item, index) => {
        item.classList.toggle('is-active', index + 1 === activeLineNumber);
      });
    }
    updateActiveLine();
  }

  function updateHighlight(): void {
    highlight.innerHTML = highlightDiagram(textarea.value, options.language, palette) + '\n';
    highlight.scrollTop = textarea.scrollTop;
    highlight.scrollLeft = textarea.scrollLeft;
    updateCursorInfo();
  }

  function closePopup(): void {
    popupOpen = false;
    suggestions = [];
    selectedSuggestion = 0;
    lastSuggestionPrefix = '';
    popup.hidden = true;
    popup.replaceChildren();
  }

  function renderPopup(): void {
    popup.replaceChildren();
    suggestions.forEach((item, index) => {
      const row = el('div', `mle-diagram-suggest-item${index === selectedSuggestion ? ' is-selected' : ''}`);
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(index === selectedSuggestion));
      const label = el('span', 'mle-diagram-suggest-label', item.label);
      row.appendChild(label);
      if (item.detail) row.appendChild(el('span', 'mle-diagram-suggest-detail', item.detail));
      row.addEventListener('mousedown', event => {
        event.preventDefault();
        applyCompletion(item);
      });
      popup.appendChild(row);
    });
    popup.hidden = false;
    popupOpen = true;
  }

  function positionPopup(): void {
    if (!popupOpen) return;
    const point = caretPoint(textarea, textarea.selectionStart);
    const maxLeft = Math.max(8, window.innerWidth - popup.offsetWidth - 12);
    popup.style.left = `${Math.max(8, Math.min(maxLeft, point.left))}px`;
    const below = point.top + 24;
    const top = below + popup.offsetHeight > window.innerHeight - 8
      ? Math.max(8, point.top - popup.offsetHeight - 24)
      : below;
    popup.style.top = `${top}px`;
  }

  function updateSuggestions(force = false): void {
    if (composing || textarea.selectionStart !== textarea.selectionEnd) {
      closePopup();
      return;
    }
    const caret = textarea.selectionStart;
    const word = wordAtCaret(textarea.value, caret);
    wordRange = word;
    const trigger = force || word.text.length >= 2 || /[\u4e00-\u9fff]/.test(word.text)
      || /^[@!]/.test(word.text) || (word.text.length === 1 && /[<.-]/.test(word.text));
    if (!trigger) {
      closePopup();
      return;
    }
    const seen = new Set<string>();
    const list = [...contextCompletions(textarea.value, options.language, word.text), ...completionsFor(options.language, word.text, textarea.value)]
      .filter(item => {
        const key = item.label.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .slice(0, 12);
    if (!list.length) {
      closePopup();
      return;
    }
    if (word.text !== lastSuggestionPrefix) {
      selectedSuggestion = 0;
      lastSuggestionPrefix = word.text;
    }
    suggestions = list;
    selectedSuggestion = Math.min(selectedSuggestion, list.length - 1);
    renderPopup();
    positionPopup();
  }

  function jumpSnippet(direction: 1 | -1): void {
    if (!snippetSession) return;
    const { stop, done } = advanceSnippet(snippetSession, direction);
    if (!stop) {
      snippetSession = null;
      return;
    }
    textarea.setSelectionRange(stop.start, stop.end);
    if (done) snippetSession = null;
    updateCursorInfo();
  }

  function applyCompletion(item: DiagramCompletion): void {
    const parsed = parseSnippet(item.insert);
    // Capture the range BEFORE the edit: execCommand fires an input event,
    // and onInput recomputes wordRange for the new caret position.
    const replaceFrom = wordRange.from;
    const replaceTo = wordRange.to;
    const patch = insertTextAt(textarea.value, replaceFrom, replaceTo, parsed.text);
    snippetSession = null;
    applyingEdit = true;
    try { applyPatchToField(textarea, patch); } finally { applyingEdit = false; }
    textarea.focus();
    const stops = parsed.stops.map(stop => ({
      number: stop.number,
      start: replaceFrom + stop.start,
      end: replaceFrom + stop.end,
    }));
    if (stops.length > 0) {
      const first = stops[0];
      textarea.setSelectionRange(first.start, first.end);
      snippetSession = { stops, index: 0 };
    }
    lastFieldValue = textarea.value;
    recordHistory(false);
    closePopup();
    updateHighlight();
    updateLineNumbers();
    schedule();
  }

  async function render(): Promise<void> {
    const text = textarea.value;
    const mine = ++requestId;
    if (!text.trim()) {
      status.textContent = '源码为空';
      previewPane.classList.remove('is-error');
      setErrorLine(null);
      return;
    }
    status.textContent = '正在渲染…';
    previewPane.classList.add('is-loading');
    try {
      const svg = await options.renderSvg(text, `${options.kindLabel.toLowerCase()}-editor-${mine}`);
      if (mine !== requestId || closed) return;
      const plantumlError = options.language === 'plantuml' ? plantumlErrorFromSvg(svg) : null;
      stageView?.setSvg(svg);
      if (plantumlError) {
        setErrorLine(plantumlError.line);
        if (plantumlError.line !== null) revealErrorLine(plantumlError.line);
        previewPane.classList.remove('is-loading');
        previewPane.classList.add('is-error');
        status.textContent = plantumlError.line !== null
          ? `渲染失败（第 ${plantumlError.line} 行）：PlantUML 语法错误`
          : '渲染失败：PlantUML 语法错误';
        return;
      }
      setErrorLine(null);
      previewPane.classList.remove('is-error', 'is-loading');
      status.textContent = '已更新';
    } catch (error) {
      if (mine !== requestId || closed) return;
      previewPane.classList.remove('is-loading');
      previewPane.classList.add('is-error');
      const message = error instanceof Error ? error.message : String(error);
      const line = errorLineFromMessage(message);
      setErrorLine(line);
      if (line !== null) {
        revealErrorLine(line);
        status.textContent = `渲染失败（第 ${line} 行）：${message}`;
      } else {
        status.textContent = `渲染失败：${message}`;
      }
      // Keep the last good SVG in place while the source is temporarily invalid.
    }
  }

  function schedule(): void {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void render(), 280);
  }

  async function copy(): Promise<void> {
    const svg = stageView?.getSvg() ?? null;
    if (!svg) return;
    copyButton.disabled = true;
    const outcome = await copyDiagramImage(svg);
    copyButton.textContent = outcome === 'png' ? '已复制' : outcome === 'svg' ? '已复制 SVG' : '复制失败';
    window.setTimeout(() => {
      if (!closed) {
        copyButton.disabled = false;
        copyButton.textContent = '复制';
      }
    }, 1400);
  }

  const onPreviewDoubleClick = (event: MouseEvent): void => {
    event.preventDefault();
    reset();
    status.textContent = '已适应窗口';
  };
  const onDocumentKeyDown = (event: KeyboardEvent): void => {
    // Esc must never close the editor: a user dismissing autocomplete may
    // press it repeatedly. Only the textarea handler dismisses the popup.
    if (event.key === 'Escape') {
      if (event.target === textarea) return;
      event.preventDefault();
      event.stopPropagation();
    }
  };
  const onTextareaKeyDown = (event: KeyboardEvent): void => {
    if (event.isComposing || composing) return;
    if ((event.ctrlKey || event.metaKey) && !event.altKey) {
      const key = event.key.toLowerCase();
      if (key === 'z') {
        event.preventDefault();
        event.stopPropagation();
        closePopup();
        if (event.shiftKey) redo(); else undo();
        return;
      }
      if (key === 'y') {
        event.preventDefault();
        event.stopPropagation();
        closePopup();
        redo();
        return;
      }
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (popupOpen) closePopup();
      else if (snippetSession) snippetSession = null;
      return;
    }
    if (popupOpen) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        event.stopPropagation();
        const delta = event.key === 'ArrowDown' ? 1 : -1;
        selectedSuggestion = (selectedSuggestion + delta + suggestions.length) % suggestions.length;
        renderPopup();
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        event.stopPropagation();
        applyCompletion(suggestions[selectedSuggestion]);
        return;
      }
    }
    if (event.ctrlKey && event.key === ' ') {
      event.preventDefault();
      event.stopPropagation();
      updateSuggestions(true);
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      const insert = newlineIndentAt(textarea.value, start);
      const patch = insertTextAt(textarea.value, start, end, insert);
      applyingEdit = true;
      try { applyPatchToField(textarea, patch); } finally { applyingEdit = false; }
      recordHistory(false);
      updateHighlight();
      updateLineNumbers();
      closePopup();
      schedule();
      return;
    }
    if (event.key === 'Tab') {
      if (snippetSession) {
        event.preventDefault();
        event.stopPropagation();
        jumpSnippet(event.shiftKey ? -1 : 1);
        return;
      }
      event.preventDefault();
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      const width = indentWidthFor(textarea.value, start, end);
      const patch = event.shiftKey
        ? outdentLines(textarea.value, start, end, width)
        : indentLines(textarea.value, start, end, width);
      if (patch.text !== textarea.value) {
        applyingEdit = true;
        try { applyPatchToField(textarea, patch); } finally { applyingEdit = false; }
        recordHistory(false);
        updateHighlight();
        updateLineNumbers();
        closePopup();
        schedule();
      }
    }
  };
  const onInput = (): void => {
    if (composing) return;
    if (snippetSession) adjustSnippetStops(snippetSession, lastFieldValue, textarea.value);
    lastFieldValue = textarea.value;
    if (!applyingEdit) recordHistory(true);
    clearErrorState();
    updateLineNumbers();
    updateHighlight();
    schedule();
    if (!applyingEdit) updateSuggestions();
  };
  const onCompositionStart = (): void => {
    composing = true;
    closePopup();
  };
  const onCompositionEnd = (): void => {
    composing = false;
    onInput();
  };
  const onScroll = (): void => {
    gutter.scrollTop = textarea.scrollTop;
    highlight.scrollTop = textarea.scrollTop;
    highlight.scrollLeft = textarea.scrollLeft;
    updateActiveLine();
    updateErrorLine();
  };
  const onSelectionChange = (): void => updateCursorInfo();
  const onSourceMouseDown = (event: MouseEvent): void => {
    if (event.target !== textarea) return;
    window.setTimeout(() => {
      if (!closed) updateSuggestions();
    }, 0);
  };

  // Drag the divider to adjust preview/source width.
  let resizing = false;
  const onDividerDown = (event: MouseEvent): void => {
    event.preventDefault();
    resizing = true;
    body.classList.add('is-resizing');
  };
  const onResizeMove = (event: MouseEvent): void => {
    if (!resizing) return;
    const rect = body.getBoundingClientRect();
    const min = 180;
    const max = Math.max(min, rect.width - 220);
    const width = Math.min(max, Math.max(min, rect.right - event.clientX));
    body.style.setProperty('--mle-diagram-source-width', `${Math.round(width)}px`);
  };
  const endResize = (): void => {
    if (!resizing) return;
    resizing = false;
    body.classList.remove('is-resizing');
  };

  previewPane.addEventListener('dblclick', onPreviewDoubleClick);
  divider.addEventListener('mousedown', onDividerDown);
  window.addEventListener('mousemove', onResizeMove);
  window.addEventListener('mouseup', endResize);
  textarea.addEventListener('input', onInput);
  textarea.addEventListener('scroll', onScroll);
  textarea.addEventListener('keydown', onTextareaKeyDown);
  textarea.addEventListener('compositionstart', onCompositionStart);
  textarea.addEventListener('compositionend', onCompositionEnd);
  textarea.addEventListener('mousedown', onSourceMouseDown);
  textarea.addEventListener('keyup', onSelectionChange);
  textarea.addEventListener('click', onSelectionChange);
  textarea.addEventListener('select', onSelectionChange);
  document.addEventListener('keydown', onDocumentKeyDown, true);

  function close(): void {
    if (closed) return;
    closed = true;
    window.clearTimeout(timer);
    requestId += 1;
    closePopup();
    stageView?.destroy();
    previewPane.removeEventListener('dblclick', onPreviewDoubleClick);
    divider.removeEventListener('mousedown', onDividerDown);
    window.removeEventListener('mousemove', onResizeMove);
    window.removeEventListener('mouseup', endResize);
    textarea.removeEventListener('input', onInput);
    textarea.removeEventListener('scroll', onScroll);
    textarea.removeEventListener('keydown', onTextareaKeyDown);
    textarea.removeEventListener('compositionstart', onCompositionStart);
    textarea.removeEventListener('compositionend', onCompositionEnd);
    textarea.removeEventListener('mousedown', onSourceMouseDown);
    textarea.removeEventListener('keyup', onSelectionChange);
    textarea.removeEventListener('click', onSelectionChange);
    textarea.removeEventListener('select', onSelectionChange);
    document.removeEventListener('keydown', onDocumentKeyDown, true);
    overlay.remove();
    const content = document.querySelector('.mle-content') as HTMLElement | null;
    try { content?.focus?.({ preventScroll: true }); } catch { content?.focus?.(); }
    if (host && host.scrollTop !== scrollTopBeforeOpen) host.scrollTop = scrollTopBeforeOpen;
  }

  history.init({ value: textarea.value, start: textarea.selectionStart, end: textarea.selectionEnd });
  updateHistoryButtons();
  updateLineNumbers();
  updateHighlight();
  reset();
  void render();
  // The viewer closes right after calling onEdit and restores editor focus;
  // focus the textarea on the next task so that restore does not steal it.
  window.setTimeout(() => {
    if (!closed) textarea.focus();
  }, 0);
  if (host && host.scrollTop !== scrollTopBeforeOpen) host.scrollTop = scrollTopBeforeOpen;
  return { close };
}

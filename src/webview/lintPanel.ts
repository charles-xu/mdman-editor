/** Floating document health panel (lint issues + one-click fixes). */
import type { Editor } from '@tiptap/core';
import { button, el } from './dom';
import { collectRelativeTargets, runLint, type LintIssue } from './lint';

export interface LintPanelHandle {
  isOpen(): boolean;
  open(): void;
  close(): void;
  toggle(): void;
  refresh(): void;
  count(): number;
}

export function createLintPanel(
  getEditor: () => Editor | null,
  onJump: (issue: LintIssue) => void,
  checkMissing?: (paths: string[]) => Promise<string[]>
): LintPanelHandle {
  const root = el('div', 'mle-lint');
  root.hidden = true;

  const summary = el('span', 'mle-lint-summary');
  const closeBtn = button('mle-lint-close', '×', () => close());
  closeBtn.setAttribute('aria-label', '关闭体检面板');
  closeBtn.addEventListener('mousedown', event => event.preventDefault());
  const head = el('div', 'mle-lint-head');
  head.append(el('span', 'mle-lint-title', '文档体检'), summary, closeBtn);

  const list = el('div', 'mle-lint-list');
  root.append(head, list);
  document.body.appendChild(root);

  let issues: LintIssue[] = [];
  let opened = false;

  const render = (): void => {
    summary.textContent = issues.length === 0 ? '未发现问题' : `${issues.length} 项`;
    list.replaceChildren();
    if (issues.length === 0) {
      list.appendChild(el('div', 'mle-lint-empty', '未发现标题、锚点、图表编号、表格或占位内容问题。'));
      return;
    }
    for (const issue of issues) {
      const row = el('div', `mle-lint-item is-${issue.severity}`);
      const dot = el(
        'span',
        'mle-lint-dot',
        issue.severity === 'error' ? '✕' : issue.severity === 'warning' ? '!' : 'i'
      );
      row.append(dot, el('span', 'mle-lint-message', issue.message));
      if (issue.fix && issue.fixLabel) {
        const fix = button('mle-lint-fix', issue.fixLabel, event => {
          event.preventDefault();
          event.stopPropagation();
          issue.fix?.();
          refresh();
        });
        fix.addEventListener('mousedown', event => event.preventDefault());
        row.appendChild(fix);
      }
      row.addEventListener('click', () => onJump(issue));
      list.appendChild(row);
    }
  };

  let refreshToken = 0;

  const refresh = (): void => {
    const editor = getEditor();
    issues = editor ? runLint(editor) : [];
    if (opened) render();
    if (!editor || !checkMissing) return;
    const targets = collectRelativeTargets(editor.state.doc);
    if (targets.length === 0) return;
    const paths = [...new Set(targets.map(target => target.path))];
    const token = ++refreshToken;
    void checkMissing(paths).then(missing => {
      if (token !== refreshToken || !opened || missing.length === 0) return;
      const missingSet = new Set(missing);
      const added: LintIssue[] = [];
      const seen = new Set<string>();
      for (const target of targets) {
        if (!missingSet.has(target.path) || seen.has(target.path)) continue;
        seen.add(target.path);
        added.push({
          id: `missing-${target.path}`,
          severity: 'warning',
          message: `链接/图片文件不存在：${target.href}`,
          pos: target.pos,
          from: target.pos,
          to: target.to,
          inline: true,
        });
      }
      if (added.length === 0) return;
      issues = [...issues, ...added].sort((a, b) => a.pos - b.pos);
      render();
    });
  };

  function open(): void {
    opened = true;
    root.hidden = false;
    refresh();
    render();
  }
  function close(): void {
    opened = false;
    root.hidden = true;
  }

  return {
    isOpen: () => opened,
    open,
    close,
    toggle: () => (opened ? close() : open()),
    refresh,
    count: () => {
      if (!opened) {
        const editor = getEditor();
        issues = editor ? runLint(editor) : [];
      }
      return issues.length;
    },
  };
}

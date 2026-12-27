/** Floating document health panel (lint issues + one-click fixes). */
import type { Editor } from '@tiptap/core';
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
  onJump: (pos: number) => void,
  checkMissing?: (paths: string[]) => Promise<string[]>
): LintPanelHandle {
  const root = document.createElement('div');
  root.className = 'mle-lint';
  root.hidden = true;

  const head = document.createElement('div');
  head.className = 'mle-lint-head';
  const title = document.createElement('span');
  title.className = 'mle-lint-title';
  title.textContent = '文档体检';
  const summary = document.createElement('span');
  summary.className = 'mle-lint-summary';
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'mle-lint-close';
  closeBtn.textContent = '×';
  closeBtn.setAttribute('aria-label', '关闭体检面板');
  closeBtn.addEventListener('mousedown', event => event.preventDefault());
  closeBtn.addEventListener('click', () => close());
  head.append(title, summary, closeBtn);

  const list = document.createElement('div');
  list.className = 'mle-lint-list';
  root.append(head, list);
  document.body.appendChild(root);

  let issues: LintIssue[] = [];
  let opened = false;

  const render = (): void => {
    summary.textContent = issues.length === 0 ? '未发现问题' : `${issues.length} 项`;
    list.replaceChildren();
    if (issues.length === 0) {
      const ok = document.createElement('div');
      ok.className = 'mle-lint-empty';
      ok.textContent = '未发现标题跳级、表格列数、占位内容或图表问题。';
      list.appendChild(ok);
      return;
    }
    for (const issue of issues) {
      const row = document.createElement('div');
      row.className = `mle-lint-item is-${issue.severity}`;
      const dot = document.createElement('span');
      dot.className = 'mle-lint-dot';
      dot.textContent = issue.severity === 'error' ? '✕' : issue.severity === 'warning' ? '!' : 'i';
      const text = document.createElement('span');
      text.className = 'mle-lint-message';
      text.textContent = issue.message;
      row.append(dot, text);
      if (issue.fix && issue.fixLabel) {
        const fix = document.createElement('button');
        fix.type = 'button';
        fix.className = 'mle-lint-fix';
        fix.textContent = issue.fixLabel;
        fix.addEventListener('mousedown', event => event.preventDefault());
        fix.addEventListener('click', event => {
          event.preventDefault();
          event.stopPropagation();
          issue.fix?.();
          refresh();
        });
        row.appendChild(fix);
      }
      row.addEventListener('click', () => onJump(issue.pos));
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

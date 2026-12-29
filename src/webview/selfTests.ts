/** The three renderer self-tests (typing / keys / mermaid), loaded on demand by the host. */
import type { Editor } from '@tiptap/core';
import type { EditorOptions, SelfTestCase } from '../shared/protocol';
import type { HostBridge } from './shortcuts';
import { createEditor } from './editor';
import { applyExternalContent } from './externalContent';
import { renderLog, resetRenderLog } from './extensions/mermaid';

export interface SelfTestDeps {
  /** How a result reaches the host; `main.ts` passes its own `vscode.postMessage`. */
  post: (message: unknown) => void;
  /** Current renderer options - the probe editor must look like the real one. */
  options: EditorOptions;
  /** The host bridge; the keys test deliberately runs without it. */
  host: HostBridge;
}

/**
 * A scratch editor parked off-screen.
 *
 * `withHost` is false for the keys test: it drives raw keydown events and never
 * needs a host round-trip, so it stays free of the host bridge.
 */
function scratchEditor(
  deps: SelfTestDeps,
  withHost = true
): { editor: Editor; dispose: () => void } {
  const scratch = document.createElement('div');
  scratch.style.position = 'fixed';
  scratch.style.left = '-10000px';
  document.body.appendChild(scratch);
  const editor = createEditor(
    scratch,
    { mermaidTheme: deps.options.mermaidTheme, mermaidLook: deps.options.mermaidLook },
    withHost
      ? { onDocumentChanged: () => {}, onLinkClick: () => {}, host: deps.host }
      : { onDocumentChanged: () => {}, onLinkClick: () => {} }
  );
  return {
    editor,
    dispose: () => {
      editor.destroy();
      scratch.remove();
    },
  };
}

/**
 * Typing self-test.
 *
 * `document.execCommand('insertText')` is NOT a faithful simulation: it mutates
 * the DOM itself, so PM's `handleTextInput` and the DOM observer race, and the
 * result looks like lost characters. The real pipeline is: PM asks
 * `handleTextInput(view, from, to, text)`; if a plugin returns true the text is
 * consumed (the input rule already dispatched the transaction), otherwise the
 * text is inserted. This reproduces exactly that, per character.
 */
export async function runTypingSelfTest(
  deps: SelfTestDeps,
  requestId: string,
  sequences: string[]
): Promise<void> {
  const results: Array<{ input: string; blocks: string[]; markdown: string; error?: string }> = [];
  const { editor: probe, dispose } = scratchEditor(deps);

  try {
    for (const sequence of sequences) {
      try {
        applyExternalContent(probe, '');
        probe.commands.focus('start');
        for (const char of sequence) {
          const pos = probe.state.selection.from;
          const consumed = probe.view.someProp('handleTextInput', f =>
            f(probe.view, pos, pos, char, () => probe.state.tr.insertText(char))
          );
          if (!consumed) probe.view.dispatch(probe.state.tr.insertText(char));
        }
        results.push({
          input: sequence,
          blocks: (probe.getJSON().content ?? []).map(node => node.type ?? '?'),
          markdown: probe.getMarkdown(),
        });
      } catch (error) {
        results.push({ input: sequence, blocks: [], markdown: '', error: String(error) });
      }
    }
  } finally {
    dispose();
  }

  deps.post({ type: 'selftest.typing.result', requestId, results });
}

/**
 * Fire real keydown events and report what each case produced. Listener order
 * and capture-vs-bubble are exactly what broke Ctrl+Z before, and neither the
 * jsdom harness (which never loads the renderer entry) nor the stubbed host can
 * reproduce them.
 *
 * Setup goes through `applyExternalContent` so the test's own loading does not
 * land in the undo stack - otherwise Ctrl+Z undoes the fixture, not the edit.
 */
export async function runKeysSelfTest(
  deps: SelfTestDeps,
  requestId: string,
  cases: SelfTestCase[]
): Promise<void> {
  const results: Array<{
    label: string;
    after: string;
    selected: string;
    prevented: boolean[];
    missing: string[];
    present: string[];
  }> = [];

  const { editor, dispose } = scratchEditor(deps, false);

  try {
    for (const item of cases) {
      applyExternalContent(editor, item.content);
      editor.commands.focus('end');
      if (item.append) editor.commands.insertContent(item.append);
      if (item.selectAll) editor.commands.selectAll();

      const prevented: boolean[] = [];
      for (const step of item.steps) {
        const event = new KeyboardEvent('keydown', {
          key: step.key,
          code: step.key.length === 1 ? `Key${step.key.toUpperCase()}` : step.key,
          bubbles: true,
          cancelable: true,
          ctrlKey: !!step.ctrl,
          // 不能同时置 metaKey：非 Mac 下 Mod 归一为 Ctrl，两个都 true 会拼成
          // "Ctrl-Meta-z"，keymap 永远匹配不上。
          metaKey: false,
          shiftKey: !!step.shift,
          altKey: !!step.alt,
        });
        editor.view.dom.dispatchEvent(event);
        prevented.push(event.defaultPrevented);
        await new Promise(resolve => setTimeout(resolve, 30));
      }

      const after = editor.getMarkdown();
      const { selection } = editor.state;
      // 取选区内的文本来做断言。textBetween 第 3、4 参是 blockSeparator、leafText。
      // 都传空串：选区恰好跨块边界（全选换块）时，否则会被塞进一个表示空块的标记
      // 字符，expectSelected 就永远对不上。
      const selected = editor.state.doc.textBetween(selection.from, selection.to, '', '');
      results.push({
        label: item.label,
        after,
        selected,
        prevented,
        missing: (item.expectContains ?? []).filter(needle => !after.includes(needle)),
        present: (item.expectAbsent ?? []).filter(needle => after.includes(needle)),
        // 选中内容不对也算失败，不能只看文档变了没。
        ...(item.expectSelected !== undefined && selected !== item.expectSelected
          ? { missing: [`选中应为 ${JSON.stringify(item.expectSelected)}，实际 ${JSON.stringify(selected)}`] }
          : {}),
      });
    }
  } finally {
    dispose();
  }

  deps.post({ type: 'selftest.keys.result', requestId, results });
}

/**
 * Render diagrams inside the real webview and report the outcome, including the
 * active mermaid version. This is how "mermaid doesn't render" gets answered
 * with data instead of guesses - jsdom cannot run mermaid at all.
 *
 * The second half counts the NodeView's DOM, because that is what the user's
 * complaint is actually about: `render()` succeeding while the view stays blank
 * is a different bug, and it is invisible unless someone counts.
 */
export async function runMermaidSelfTest(
  deps: SelfTestDeps,
  requestId: string,
  sources: string[]
): Promise<void> {
  const results: Array<{ source: string; ok: boolean; svgLength: number; error?: string }> = [];
  const mermaid = (await import('mermaid')).default;
  for (const source of sources) {
    try {
      const { svg } = await mermaid.render(`mle-selftest-${results.length}-${Date.now()}`, source);
      results.push({ source, ok: true, svgLength: svg.length });
    } catch (error) {
      results.push({
        source,
        ok: false,
        svgLength: 0,
        error: `${error instanceof Error ? error.message : String(error)} | mermaid ${(mermaid as unknown as { version?: () => string }).version?.() ?? '?'}`,
      });
    }
  }

  // 上面只证明 mermaid 能用。用户报的是“图不出来”，那要看 NodeView 到底渲染了没有。
  // 关键：在独立的临时编辑器里做。上一版直接往活文档里插 mermaid 块，把用户的
  // 文档改脏了（没落盘但行号已变），自检自己变成了干扰源。
  const { editor: probe, dispose } = scratchEditor(deps);
  // The off-screen container the probe was built in - counting must stay inside
  // it, or the user's own diagrams get counted too.
  const scratch = probe.view.dom.parentElement as HTMLElement;

  let nodeView: {
    inserted: boolean;
    previews: number;
    svgs: number;
    errors: number;
    text: string;
    log?: string;
    docText?: string;
  };
  try {
    resetRenderLog();
    applyExternalContent(probe, '```mermaid\ngraph LR\n  自检 --> 通过\n```');
    await new Promise(resolve => setTimeout(resolve, 2500));
    // 只数这个子树里的，不要把用户文档里的图也算进来。
    nodeView = {
      inserted: true,
      previews: scratch.querySelectorAll('.mle-mermaid-preview').length,
      svgs: scratch.querySelectorAll('.mle-mermaid-preview svg').length,
      errors: scratch.querySelectorAll('.mle-mermaid-preview.is-error').length,
      text: (scratch.querySelector('.mle-mermaid-preview')?.textContent ?? '').slice(0, 200),
      log: JSON.stringify(renderLog.slice(-6)),
      docText: JSON.stringify(
        (probe.getJSON().content ?? []).filter(node => node.type === 'mermaid').map(node => node.content)
      ).slice(0, 200),
    };
  } catch (error) {
    nodeView = { inserted: false, previews: 0, svgs: 0, errors: 0, text: String(error), log: '' };
  } finally {
    dispose();
  }

  deps.post({ type: 'selftest.mermaid.result', requestId, results, nodeView });
}

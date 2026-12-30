/**
 * Probe: document-open latency in a real Chromium webview.
 *
 *   node scripts/probe/open-latency.mjs
 *
 * Measures from page navigation start to first rendered editor frame for a
 * plain Markdown document and for a document containing a Mermaid block.
 * Numbers are machine-specific; use them as a same-machine baseline, not as
 * absolute cross-machine SLAs.
 */
import { finish, report, withBrowser } from './lib.mjs';

const PLAIN = '# 打开耗时基线\n\n这是用于测量首屏渲染的普通段落。\n';
const MERMAID = '# 打开耗时基线\n\n```mermaid\nflowchart LR\n  A --> B\n```\n';

async function measure(content, waitExpression) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    let elapsed = -1;
    try {
      await withBrowser({ content, label: 'open-latency' }, async ({ evaluate, waitFor, close }) => {
        await waitFor(`document.readyState === 'complete'`, { timeoutMs: 30000, intervalMs: 25, what: '页面加载完成' });
        elapsed = Number(await evaluate(`new Promise(resolve => {
          const deadline = performance.now() + 30000;
          const tick = () => {
            if (${waitExpression}) {
              requestAnimationFrame(() => resolve(performance.now()));
              return;
            }
            if (performance.now() > deadline) { resolve(-1); return; }
            setTimeout(tick, 10);
          };
          tick();
        })`));
        close();
      });
    } catch {
      elapsed = -1;
    }
    if (Number.isFinite(elapsed) && elapsed > 0) return elapsed;
  }
  return -1;
}

const plain = [];
const mermaid = [];
for (let i = 0; i < 3; i += 1) {
  plain.push(await measure(PLAIN, `!!document.querySelector('.mle-content') && document.querySelector('.mle-content').textContent.includes('基线')`));
  mermaid.push(await measure(MERMAID, `!!document.querySelector('.mle-mermaid-preview svg')`));
}
const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const plainMedian = median(plain);
const mermaidMedian = median(mermaid);
console.log(JSON.stringify({ plainMs: plain, plainMedianMs: plainMedian, mermaidMs: mermaid, mermaidMedianMs: mermaidMedian }, null, 2));
const failures = 0;
const failed = failures + report('普通 Markdown 首帧完成', plainMedian > 0, `${plainMedian.toFixed(1)}ms`);
const failed2 = failed + report('含 Mermaid 文档首帧完成', mermaidMedian > 0, `${mermaidMedian.toFixed(1)}ms`);
finish(failed2);

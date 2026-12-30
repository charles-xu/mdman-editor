/** Banner warning when inline HTML cannot be preserved by the rich view. */
import type { LossReportDto } from '../shared/protocol';

export function showLossReport(
  report: LossReportDto,
  banner: HTMLElement,
  topVisibleFileLine: () => number | undefined,
  postMessage: (message: unknown) => void
): void {
  if (report.total === 0) return;
  banner.hidden = false;
  banner.classList.add('is-warning');
  banner.textContent = '';
  const text = document.createElement('span');
  text.textContent = `此文档含富文本视图无法保留的行内 HTML：${report.summary}。编辑所在块时会被丢弃。`;
  const action = document.createElement('button');
  action.type = 'button';
  action.textContent = '打开原始源码';
  action.addEventListener('click', () => {
    postMessage({
      type: 'source.open',
      line: report.findings[0]?.line ?? topVisibleFileLine(),
    });
  });
  const dismiss = document.createElement('button');
  dismiss.type = 'button';
  dismiss.className = 'mle-banner-dismiss';
  dismiss.textContent = '知道了';
  dismiss.addEventListener('click', () => {
    banner.hidden = true;
    banner.classList.remove('is-warning');
  });
  banner.append(text, action, dismiss);
}

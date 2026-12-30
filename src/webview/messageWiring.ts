/** Host -> webview message dispatch. */
import type { HostToWebview, EditorOptions, LossReportDto, ReviewThreadDto } from '../shared/protocol';
import type { SelfTestDeps } from './selfTests';
import type { ExportDialogBridge } from './exportDialog';

export interface MessageWiringOptions {
  getOptions(): EditorOptions;
  setOptions(options: EditorOptions): void;
  getDocumentVersion(): number;
  setDocumentVersion(version: number): void;
  getReviewThreads(): ReviewThreadDto[];
  setReviewThreads(threads: ReviewThreadDto[]): void;
  applyTypography(): void;
  applySpellOptions(): void;
  applyHeadingNumbering(): void;
  applyFillWidth(): void;
  refreshToolbar(): void;
  rebuildToolbar(): void;
  restorePresentationState(): void;
  scheduleLint(): void;
  scheduleStats(): void;
  showLossReport(report: LossReportDto): void;
  revealHeading(text: string, level: number, line?: number): void;
  revealSourceLine(line: number, highlight: boolean): void;
  runSpellingQuickFix(): void;
  openLintPanel(): void;
  resolveLintPaths(requestId: string, missing: string[]): void;
  sync: {
    applyFromHost(content: string, version: number, apply: (content: string) => void): void;
    handleAck(message: Extract<HostToWebview, { type: 'edit.ack' }>): void;
    flushForHost(callback: () => void): void;
  };
  documentState: {
    setAnchorBasis(content: string): void;
    applyContent(content: string, external?: boolean): void;
  };
  viewportReporter: { reset(): void; watch(watch: boolean): void };
  metaPanel: { refresh(): void };
  reviewPanel: { refresh(): void };
  reviewWiring: { reveal(id: string): void };
  lintWiring: { resolvePaths(requestId: string, missing: string[]): void };
  imagePipeline: { handleSaved(message: Extract<HostToWebview, { type: 'image.saved' }>): void };
  exportWiring: { bridge: ExportDialogBridge };
  contextMenu: { close(): void };
  getSelfTestDeps(): SelfTestDeps;
  setResourceBase(base: string): void;
  configureShortcuts(shortcuts: Record<string, string>): string[];
  log(level: 'warn', message: string): void;
  closePrompt(): void;
  openExportDialog(state: Extract<HostToWebview, { type: 'export.dialog.open' }>['state'], bridge: ExportDialogBridge): void;
  updateExportDialog(state: Extract<HostToWebview, { type: 'export.dialog.state' }>['state']): void;
  setExportDialogBusy(busy: boolean, label?: string): void;
  setExportDialogProgress(label: string): void;
  reportExportDialog(ok: boolean, message: string): void;
  onReviewSync(threads: ReviewThreadDto[]): void;
  closeReviewPopover(): void;
  isReviewPopoverOpen(): boolean;
  onDocumentVersion(version: number): void;
  onSaveFlushed(requestId: string): void;
  syncTableLayout(): void;
}

export function createMessageWiring(options: MessageWiringOptions): { handle(message: HostToWebview): void } {
  const handle = (message: HostToWebview): void => {
    switch (message.type) {
      case 'init':
        options.setOptions(message.options);
        options.viewportReporter.reset();
        options.setResourceBase(message.resourceBase);
        options.applyTypography();
        options.applySpellOptions();
        options.applyHeadingNumbering();
        options.applyFillWidth();
        options.refreshToolbar();
        options.sync.applyFromHost(message.content, message.documentVersion, content => options.documentState.applyContent(content, false));
        options.onDocumentVersion(message.documentVersion);
        options.restorePresentationState();
        options.metaPanel.refresh();
        requestAnimationFrame(() => options.syncTableLayout());
        options.scheduleLint();
        options.scheduleStats();
        if (message.loss) options.showLossReport(message.loss);
        break;
      case 'sync':
        options.sync.applyFromHost(message.content, message.documentVersion, content => options.documentState.applyContent(content, true));
        options.onDocumentVersion(message.documentVersion);
        options.metaPanel.refresh();
        requestAnimationFrame(() => options.syncTableLayout());
        break;
      case 'anchor.basis':
        options.documentState.setAnchorBasis(message.content);
        break;
      case 'edit.ack':
        options.sync.handleAck(message);
        break;
      case 'save.flush':
        options.sync.flushForHost(() => options.onSaveFlushed(message.requestId));
        break;
      case 'image.saved':
        options.imagePipeline.handleSaved(message);
        break;
      case 'options': {
        const prev = JSON.stringify(options.getOptions().shortcuts ?? {});
        options.setOptions(message.options);
        options.setResourceBase(message.resourceBase);
        const warnings = options.configureShortcuts(options.getOptions().shortcuts ?? {});
        if (warnings.length > 0) options.log('warn', `[shortcuts] ${warnings.join('; ')}`);
        options.applyTypography();
        options.applySpellOptions();
        options.applyHeadingNumbering();
        if (JSON.stringify(options.getOptions().shortcuts ?? {}) !== prev) options.rebuildToolbar();
        else options.refreshToolbar();
        break;
      }
      case 'reveal.heading':
        options.revealHeading(message.text, message.level, message.line);
        break;
      case 'reveal.line':
        options.revealSourceLine(message.line, message.highlight === true);
        break;
      case 'lint.open':
        options.openLintPanel();
        options.refreshToolbar();
        break;
      case 'lint.paths':
        options.resolveLintPaths(message.requestId, message.missing);
        break;
      case 'review.sync':
        options.onReviewSync(message.threads);
        break;
      case 'review.reveal':
        options.reviewWiring.reveal(message.id);
        break;
      case 'viewport.watch':
        options.viewportReporter.watch(message.watch);
        break;
      case 'quickFixSpelling':
        options.runSpellingQuickFix();
        break;
      case 'selftest.typing':
        void import('./selfTests').then(m => m.runTypingSelfTest(options.getSelfTestDeps(), message.requestId, message.sequences));
        break;
      case 'selftest.mermaid':
        void import('./selfTests').then(m => m.runMermaidSelfTest(options.getSelfTestDeps(), message.requestId, message.sources));
        break;
      case 'selftest.keys':
        void import('./selfTests').then(m => m.runKeysSelfTest(options.getSelfTestDeps(), message.requestId, message.cases));
        break;
      case 'export.dialog.open':
        options.closePrompt();
        options.contextMenu.close();
        options.openExportDialog(message.state, options.exportWiring.bridge);
        break;
      case 'export.dialog.state':
        options.updateExportDialog(message.state);
        break;
      case 'export.dialog.path': {
        const box = document.querySelector<HTMLInputElement>('[data-field="output"]');
        if (box) box.value = message.outputPath;
        break;
      }
      case 'export.dialog.busy':
        options.setExportDialogBusy(message.busy, message.label);
        break;
      case 'export.dialog.progress':
        options.setExportDialogProgress(message.label ?? '');
        break;
      case 'export.dialog.result':
        options.reportExportDialog(message.ok, message.message ?? '');
        break;
      default:
        break;
    }
  };
  return { handle };
}

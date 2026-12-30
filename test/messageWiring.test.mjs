import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from './fixtures/jsdom.mjs';

installDom();
globalThis.requestAnimationFrame = callback => { callback(0); return 0; };

const { createMessageWiring } = await import('../dist/test/messageWiring.js');

function makeWiring(overrides = {}) {
  const calls = [];
  const record = (name, ...args) => { calls.push([name, ...args]); };
  let state = { options: { shortcuts: {} }, version: 1, threads: [] };
  const options = {
    getOptions: () => state.options,
    setOptions: next => { state.options = next; record('setOptions', next); },
    getDocumentVersion: () => state.version,
    setDocumentVersion: next => { state.version = next; record('setDocumentVersion', next); },
    getReviewThreads: () => state.threads,
    setReviewThreads: next => { state.threads = next; record('setReviewThreads', next); },
    applyTypography: () => record('applyTypography'),
    applySpellOptions: () => record('applySpellOptions'),
    applyHeadingNumbering: () => record('applyHeadingNumbering'),
    applyFillWidth: () => record('applyFillWidth'),
    refreshToolbar: () => record('refreshToolbar'),
    rebuildToolbar: () => record('rebuildToolbar'),
    restorePresentationState: () => record('restorePresentationState'),
    scheduleLint: () => record('scheduleLint'),
    scheduleStats: () => record('scheduleStats'),
    showLossReport: report => record('showLossReport', report),
    revealHeading: (...args) => record('revealHeading', ...args),
    revealSourceLine: (...args) => record('revealSourceLine', ...args),
    runSpellingQuickFix: () => record('runSpellingQuickFix'),
    openLintPanel: () => record('openLintPanel'),
    resolveLintPaths: (...args) => record('resolveLintPaths', ...args),
    sync: {
      applyFromHost(content, version, apply) {
        record('sync.applyFromHost', content, version);
        apply(content);
      },
      handleAck: message => record('sync.handleAck', message),
      flushForHost: callback => { record('sync.flushForHost'); callback(); },
    },
    documentState: {
      setAnchorBasis: content => record('setAnchorBasis', content),
      applyContent: (content, external) => record('applyContent', content, external),
    },
    viewportReporter: { reset: () => record('viewportReset'), watch: watch => record('viewportWatch', watch) },
    metaPanel: { refresh: () => record('metaRefresh') },
    reviewPanel: { refresh: () => record('reviewPanelRefresh') },
    reviewWiring: { reveal: id => record('reviewReveal', id) },
    lintWiring: { resolvePaths: (id, missing) => record('lintResolve', id, missing) },
    imagePipeline: { handleSaved: message => record('imageSaved', message) },
    exportWiring: { bridge: { browse() {} } },
    contextMenu: { close: () => record('contextMenuClose') },
    getSelfTestDeps: () => ({}),
    setResourceBase: base => record('setResourceBase', base),
    configureShortcuts: shortcuts => { record('configureShortcuts', shortcuts); return []; },
    log: (level, message) => record('log', level, message),
    closePrompt: () => record('closePrompt'),
    openExportDialog: (dialogState, bridge) => record('openExportDialog', dialogState, bridge),
    updateExportDialog: dialogState => record('updateExportDialog', dialogState),
    setExportDialogBusy: (busy, label) => record('exportBusy', busy, label),
    setExportDialogProgress: label => record('exportProgress', label),
    reportExportDialog: (ok, message) => record('exportResult', ok, message),
    onReviewSync: threads => { state.threads = threads; record('onReviewSync', threads); },
    closeReviewPopover: () => record('closeReviewPopover'),
    isReviewPopoverOpen: () => false,
    onDocumentVersion: version => { state.version = version; record('onDocumentVersion', version); },
    onSaveFlushed: requestId => record('onSaveFlushed', requestId),
    syncTableLayout: () => record('syncTableLayout'),
    ...overrides,
  };
  return { wiring: createMessageWiring(options), calls, state };
}

const names = calls => calls.map(call => call[0]);

test('init / sync 消息：更新选项、文档状态、版本并刷新面板', () => {
  const { wiring, calls, state } = makeWiring();
  const initOptions = { shortcuts: {}, mermaidTheme: 'default' };
  wiring.handle({
    type: 'init', options: initOptions, resourceBase: 'vscode-resource://x/', content: '# 标题',
    documentVersion: 3, loss: null,
  });
  assert.equal(state.options, initOptions);
  assert.equal(state.version, 3);
  assert.ok(names(calls).includes('viewportReset'));
  assert.ok(names(calls).includes('setResourceBase'));
  assert.ok(names(calls).includes('applyTypography'));
  assert.ok(names(calls).includes('applySpellOptions'));
  assert.ok(names(calls).includes('applyHeadingNumbering'));
  assert.ok(names(calls).includes('applyFillWidth'));
  assert.ok(names(calls).includes('refreshToolbar'));
  assert.deepEqual(calls.find(call => call[0] === 'applyContent'), ['applyContent', '# 标题', false]);
  assert.ok(names(calls).includes('restorePresentationState'));
  assert.ok(names(calls).includes('metaRefresh'));
  assert.ok(names(calls).includes('scheduleLint'));
  assert.ok(names(calls).includes('scheduleStats'));
  assert.ok(names(calls).includes('syncTableLayout'));

  calls.length = 0;
  wiring.handle({ type: 'sync', content: '## 新标题', documentVersion: 4, source: 'external' });
  assert.equal(state.version, 4);
  assert.deepEqual(calls.find(call => call[0] === 'applyContent'), ['applyContent', '## 新标题', true]);
  assert.ok(names(calls).includes('metaRefresh'));
  assert.ok(names(calls).includes('syncTableLayout'));
});

test('options 消息：快捷键变化时重建工具栏，并记录警告', () => {
  const { wiring, calls } = makeWiring({
    configureShortcuts: () => ['重复绑定'],
  });
  wiring.handle({
    type: 'options', resourceBase: 'vscode-resource://x/',
    options: { shortcuts: { 'Mod+B': 'Mod+Shift+B' } },
  });
  assert.ok(names(calls).includes('log'));
  assert.ok(calls.some(call => call[0] === 'log' && call[1] === 'warn' && /重复绑定/.test(call[2])));
  assert.ok(names(calls).includes('rebuildToolbar'));
  assert.ok(!names(calls).includes('refreshToolbar'));
});

test('导出、批注、体检、锚点与保存 flush 消息分发正确', () => {
  const { wiring, calls } = makeWiring();
  const threads = [{ id: 't1' }];
  wiring.handle({ type: 'review.sync', threads });
  assert.deepEqual(calls.find(call => call[0] === 'onReviewSync'), ['onReviewSync', threads]);
  wiring.handle({ type: 'review.reveal', id: 't1' });
  assert.deepEqual(calls.find(call => call[0] === 'reviewReveal'), ['reviewReveal', 't1']);
  wiring.handle({ type: 'lint.open' });
  assert.ok(names(calls).includes('openLintPanel'));
  wiring.handle({ type: 'lint.paths', requestId: 'l1', missing: ['a.png'] });
  assert.deepEqual(calls.find(call => call[0] === 'resolveLintPaths'), ['resolveLintPaths', 'l1', ['a.png']]);
  wiring.handle({ type: 'anchor.basis', content: '# x' });
  assert.deepEqual(calls.find(call => call[0] === 'setAnchorBasis'), ['setAnchorBasis', '# x']);
  wiring.handle({ type: 'save.flush', requestId: 's1' });
  assert.ok(names(calls).includes('sync.flushForHost'));
  assert.deepEqual(calls.find(call => call[0] === 'onSaveFlushed'), ['onSaveFlushed', 's1']);
  wiring.handle({ type: 'export.dialog.open', state: { outputPath: 'a.docx' } });
  assert.ok(names(calls).includes('closePrompt'));
  assert.ok(names(calls).includes('contextMenuClose'));
  assert.ok(names(calls).includes('openExportDialog'));
  wiring.handle({ type: 'export.dialog.result', ok: true, message: '完成' });
  assert.deepEqual(calls.find(call => call[0] === 'exportResult'), ['exportResult', true, '完成']);
});

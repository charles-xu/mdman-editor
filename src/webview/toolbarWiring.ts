/** Formatting toolbar: groups, buttons, visibility and lifecycle. */
import type { Editor } from '@tiptap/core';
import { createToolbar, type ToolbarButton, type ToolbarGroup, type ToolbarHandle } from './toolbar';
import { SHORTCUT_BINDINGS, bindingId, shortcutLabelFor } from './shortcuts';
import type { HostBridge } from './shortcuts';
import { TOOLBAR_ICONS } from './toolbarIcons';
import { EXAMPLE_BLOCK_MATH, insertBlockMath } from './extensions/math';
import { spellEnabled, type SpellState } from './extensions/spellcheck';
import { MAX_ZOOM, MIN_ZOOM, stepZoom, zoomLabel } from './zoom';
import type { ZoomController } from './zoomController';
import { mergeState } from './presentationState';

export interface ToolbarWiringOptions {
  getEditor: () => Editor;
  getToolbar: () => ToolbarHandle | undefined;
  setToolbar: (handle: ToolbarHandle) => void;
  root: HTMLElement;
  editorHost: HTMLElement;
  getReadOnly: () => boolean;
  toggleReadOnly: () => void;
  hostBridge: HostBridge;
  refocusEditor: () => void;
  spellState: SpellState;
  setSpellEnabled: (enabled: boolean) => Promise<void>;
  toast: (message: string, anchor?: { x: number; y: number }, ms?: number) => void;
  headingNumberingOn: () => boolean;
  setHeadingNumbering: (enabled: boolean) => void;
  fillWidthOn: () => boolean;
  setFillWidth: (on: boolean) => void;
  lintPanel: { isOpen(): boolean; toggle(): void; refresh(): void };
  getLintIssueCount: () => number;
  reviewPanel: { isOpen(): boolean; toggle(): void };
  metaPanel: { isOpen(): boolean; toggle(): void };
  zoom: ZoomController;
  getState: <T>() => T | undefined;
  setState: (state: unknown) => void;
}

export interface ToolbarWiring {
  setup(): void;
  rebuild(): void;
}

export function createToolbarWiring(options: ToolbarWiringOptions): ToolbarWiring {
  const getEditor = options.getEditor;
  const getToolbar = options.getToolbar;

  const shortcutHint = (key: string, fallback = ''): string => {
    const binding = SHORTCUT_BINDINGS.find(b => b.keys === key);
    return binding ? shortcutLabelFor(binding) || fallback : fallback;
  };

  const ACTIVE_BY_BINDING: Record<string, () => boolean> = {
    'Mod+B': () => getEditor()?.isActive('bold') ?? false,
    'Mod+I': () => getEditor()?.isActive('italic') ?? false,
    'Mod+U': () => getEditor()?.isActive('underline') ?? false,
    'Alt+Shift+5': () => getEditor()?.isActive('strike') ?? false,
    'Mod+Shift+`': () => getEditor()?.isActive('code') ?? false,
    'Mod+0': () => getEditor()?.isActive('paragraph') ?? false,
    'Mod+Shift+Q': () => getEditor()?.isActive('blockquote') ?? false,
    'Mod+Shift+]': () => getEditor()?.isActive('bulletList') ?? false,
    'Mod+Shift+[': () => getEditor()?.isActive('orderedList') ?? false,
    'Mod+Shift+X': () => getEditor()?.isActive('taskList') ?? false,
    'Mod+T': () => getEditor()?.isActive('table') ?? false,
    'Mod+Shift+K': () => getEditor()?.isActive('codeBlock') ?? false,
    'Mod+Shift+M': () => getEditor()?.isActive('mermaid') ?? false,
    'Mod+Shift+U': () => getEditor()?.isActive('plantuml') ?? false,
    'Mod+K': () => getEditor()?.isActive('link') ?? false,
    'Mod+Shift+I': () => false,
  };

  const tbOf = (key: string): ToolbarButton | null => {
    const binding = SHORTCUT_BINDINGS.find(b => b.keys === key);
    if (!binding) return null;
    const ctx = () => ({
      editor: getEditor(),
      host: options.hostBridge,
      toggleFocusMode: () => {},
      toggleTypewriterMode: () => {},
      toggleToolbar: () => getToolbar()?.toggle(),
      toggleReadOnly: () => options.toggleReadOnly(),
      isReadOnly: () => options.getReadOnly(),
    });
    return {
      id: bindingId(binding),
      label: binding.label,
      icon: TOOLBAR_ICONS[bindingId(binding)],
      hint: shortcutHint(key) || '未设置',
      isActive: ACTIVE_BY_BINDING[key] ?? (() => false),
      isDisabled: () => !getEditor() || (options.getReadOnly() && !binding.allowReadOnly),
      run: () => { binding.run(ctx()); options.refocusEditor(); },
    };
  };

  const tbList = (keys: string[]): ToolbarButton[] =>
    keys.map(tbOf).filter((button): button is ToolbarButton => button !== null);

  const tbHeading = (level: 1 | 2 | 3): ToolbarButton => ({
    id: `heading-${level}`,
    label: `H${level}`,
    icon: TOOLBAR_ICONS[`heading${level}`],
    hint: shortcutHint(`Mod+${level}`, `Ctrl+${level}`),
    isActive: () => getEditor()?.isActive('heading', { level }) ?? false,
    isDisabled: () => !getEditor() || options.getReadOnly(),
    run: () => { getEditor().chain().focus().toggleHeading({ level }).run(); },
  });

  const tbToggle = (
    id: string,
    label: string,
    hint: string,
    isActive: () => boolean,
    run: () => void,
    extra: Partial<ToolbarButton> = {}
  ): ToolbarButton => ({
    id,
    label,
    icon: TOOLBAR_ICONS[id],
    hint,
    isActive,
    isDisabled: () => !getEditor(),
    run,
    ...extra,
  });

  const tbSpell = (): ToolbarButton =>
    tbToggle('spell-toggle', '拼写', '仅英文', () => spellEnabled(options.spellState), () => {
      const turningOn = !spellEnabled(options.spellState);
      void options.setSpellEnabled(turningOn).then(() => {
        getToolbar()?.refresh();
        options.toast(turningOn ? '拼写检查已开启（仅英文）' : '拼写检查已关闭');
      });
    });

  const tbHeadingNumbering = (): ToolbarButton =>
    tbToggle('heading-numbering', '编号', '标题自动编号',
      () => options.headingNumberingOn(),
      () => options.setHeadingNumbering(!options.headingNumberingOn()));

  const tbFillWidth = (): ToolbarButton =>
    tbToggle('fill-width-toggle', '平铺', '撑满窗口宽度',
      () => options.fillWidthOn(),
      () => options.setFillWidth(!options.fillWidthOn()));

  const tbFormula = (): ToolbarButton =>
    tbToggle('formula', '公式', shortcutHint('Mod+Shift+N', '插入示例并编辑'), () => false, () => {
      if (getEditor()) insertBlockMath(getEditor(), EXAMPLE_BLOCK_MATH, true);
    }, { isDisabled: () => !getEditor() || options.getReadOnly() });

  const tbPageBreak = (): ToolbarButton =>
    tbToggle('page-break', '分页', '插入分页符', () => false, () => {
      getEditor().chain().focus().insertContent({ type: 'pageBreak' }).run();
    }, { isDisabled: () => !getEditor() || options.getReadOnly() });

  const tbLint = (): ToolbarButton =>
    tbToggle('lint-toggle', '文档体检', '检查结构 / 表格 / 图表 / 占位内容',
      () => options.lintPanel.isOpen(), () => {
        options.lintPanel.toggle();
        options.lintPanel.refresh();
        getToolbar()?.refresh();
      }, {
        dynamicLabel: () => ({
          label: '文档体检',
          hint: options.getLintIssueCount() > 0
            ? `${options.getLintIssueCount()} 项问题`
            : '检查结构 / 表格 / 图表 / 占位内容',
        }),
      });

  const tbReviewPanel = (): ToolbarButton =>
    tbToggle('review-toggle', '批注', '右侧批注面板',
      () => options.reviewPanel.isOpen(), () => {
        options.reviewPanel.toggle();
        getToolbar()?.refresh();
      }, { isDisabled: () => !getEditor() });

  const tbMeta = (): ToolbarButton =>
    tbToggle('meta-toggle', '属性', '文档元数据（标题 / 作者 / 版本 / 状态 / 评审人）',
      () => options.metaPanel.isOpen(), () => {
        options.metaPanel.toggle();
        getToolbar()?.refresh();
      });

  const tbReadOnly = (): ToolbarButton =>
    tbToggle('readonly-toggle', '只读', shortcutHint('Mod+Alt+R', '预览'),
      () => options.getReadOnly(), () => options.toggleReadOnly());

  const tbZoomIn = (): ToolbarButton =>
    tbToggle('zoom-in', 'A+', 'Ctrl+滚轮', () => false,
      () => options.zoom.apply(stepZoom(options.zoom.level, 1)),
      { isDisabled: () => options.zoom.level >= MAX_ZOOM });

  const tbZoomOut = (): ToolbarButton =>
    tbToggle('zoom-out', 'A-', 'Ctrl+滚轮', () => false,
      () => options.zoom.apply(stepZoom(options.zoom.level, -1)),
      { isDisabled: () => options.zoom.level <= MIN_ZOOM });

  const tbZoomLevel = (): ToolbarButton =>
    tbToggle('zoom-reset', '100%', '点击恢复',
      () => options.zoom.level !== 1, () => options.zoom.apply(1), {
        isDisabled: () => options.zoom.level === 1,
        dynamicLabel: () => ({
          label: zoomLabel(options.zoom.level),
          hint: options.zoom.level === 1 ? '' : '点击恢复 100%',
        }),
      });

  const toolbarHidden = (): boolean => options.getState<{ toolbarHidden?: boolean }>()?.toolbarHidden ?? false;
  const persistToolbarHidden = (hidden: boolean): void => {
    options.setState(mergeState(options.getState<unknown>(), { toolbarHidden: hidden }));
  };

  const buildToolbarGroups = (): ToolbarGroup[] => [
    { name: '格式', buttons: tbList(['Mod+B', 'Mod+I', 'Mod+U', 'Alt+Shift+5', 'Mod+Shift+`', 'Mod+\\']) },
    {
      name: '段落',
      buttons: [tbHeading(1), tbHeading(2), tbHeading(3), ...tbList(['Mod+0', 'Mod+Shift+Q'])],
    },
    { name: '列表', buttons: tbList(['Mod+Shift+]', 'Mod+Shift+[', 'Mod+Shift+X']) },
    {
      name: '插入',
      buttons: [
        ...tbList(['Mod+K', 'Mod+Shift+I', 'Mod+T', 'Mod+Shift+K']),
        tbFormula(),
        ...tbList(['Mod+Shift+M', 'Mod+Shift+U']),
        tbPageBreak(),
      ],
    },
    {
      name: '视图',
      buttons: [
        tbSpell(), tbHeadingNumbering(), tbFillWidth(), tbMeta(), tbReadOnly(),
        tbLint(), tbReviewPanel(), tbZoomOut(), tbZoomLevel(), tbZoomIn(),
      ],
    },
  ];

  const setup = (): void => {
    const hideShortcut = shortcutHint('Mod+Alt+H', 'Ctrl+Alt+H');
    const toolbar = createToolbar(buildToolbarGroups(), persistToolbarHidden, !toolbarHidden(), hideShortcut);
    options.setToolbar(toolbar);
    options.root.insertBefore(toolbar.el, options.editorHost);
    options.zoom.restore();
    toolbar.refresh();
  };

  const rebuild = (): void => {
    const current = getToolbar();
    const visible = current?.isVisible() ?? true;
    current?.dispose();
    current?.el.remove();
    setup();
    if (!visible) getToolbar()?.hide();
  };

  return { setup, rebuild };
}

# 架构拆分计划

现状基线（2026-12-30）：

- `src/webview/main.ts`：1930 行，42 个 import；
- `src/extension/provider.ts`：1300 行；
- `src/webview/theme.css`：2564 行；
- `npm run preflight` 全绿，`node scripts/check-architecture.mjs` 无循环依赖。

目标不是追求最小行数，而是让每个模块只有一个主要变化原因；拆分期间保持行为不变、测试全绿、依赖方向不变。

## 1. `src/webview/main.ts`

目标：把编排层收敛到约 700 行以内，`main.ts` 只负责组装与生命周期。

建议模块：

- `webview/undoFeedback.ts`：撤销/重做后的滚动、块 overlay、行内闪标高亮；
- `webview/searchWiring.ts`：查找面板与编辑器、快捷键、宿主状态的接线；
- `webview/reviewWiring.ts`：批注面板、锚点交互、消息接线；
- `webview/exportWiring.ts`：导出对话框与宿主导出消息接线；
- `webview/toolbarWiring.ts`：工具栏分组、刷新、按钮动作绑定；
- `webview/keyboardWiring.ts`：编辑器快捷键与宿主命令桥接。

分阶段：

1. 先搬纯接线逻辑（search / review / export / toolbar），每搬一个模块跑一次 `npm run preflight`；
2. 再处理 `undoFeedback` 与全局状态读写，避免改动文档同步核心；
3. 最后保留 `main.ts` 的初始化顺序、消息总线和模块装配。

验收：`main.ts` 行数下降、无新增循环依赖、现有测试与宿主 smoke 全绿。

## 2. `src/extension/provider.ts`

目标：保留文档同步与写回的核心状态机，把独立请求处理搬出，目标约 900 行以内。

建议模块：

- `extension/hostRequests.ts`：`insertImage`、`link.open`、`source.open`、导出、诊断等 host request 分支；
- `extension/viewLifecycle.ts`：视图创建/销毁、`ready` 初始化、视图状态恢复；
- `extension/exportDialogHost.ts`：导出对话框消息桥接；
- 保留 `provider.ts` 内的 `acceptEdit` / `writeThrough` / 回滚保护逻辑，不拆散写入一致性。

分阶段：

1. 先抽无状态/低耦合的 host request 处理；
2. 再抽视图生命周期与导出对话框接线；
3. 每次抽取后用 `npm test` + 宿主 smoke 验证。

验收：同步/写回相关测试全绿；`provider.ts` 只保留协调与一致性逻辑。

## 3. `src/webview/theme.css`

目标：按功能拆成入口聚合的样式模块，每个文件控制在约 600 行以内。

建议文件：

- `webview/styles/base.css`：变量、布局、正文排版、表格、代码块；
- `webview/styles/diagram-viewer.css`：查看层与图表基础样式；
- `webview/styles/diagram-editor.css`：分屏源码编辑器（当前约 450 行）；
- `webview/styles/math.css`：公式面板；
- `webview/styles/search.css`：查找替换面板；
- `webview/styles/review.css`：批注面板与弹层；
- `webview/styles/dialogs.css`：导出/元数据/快捷键/上下文菜单。

由入口 CSS 或 `main.ts` 统一 import；构建产物仍合并为单个 `dist/webview.css`，不增加运行时请求。

验收：`node scripts/check-dist.mjs` 仍通过，视觉无回归，无未引用选择器。

## 4. 执行顺序与护栏

1. `main.ts` 接线模块 → 2. `theme.css` 分段 → 3. `provider.ts` host 请求与生命周期；
2. 每步单独提交，提交前必须通过 `npm run preflight`；
3. 不引入新依赖，不改变懒加载边界（Mermaid/PlantUML/KaTeX/词典/lowlight 仍按需加载）；
4. 不在拆分中顺手改变用户可见行为；行为变更另开提交并补测试。

## 当前进度（2026-12-30，首轮完成）

- `main.ts`：约 695 行，达到 ≤700 目标；已拆出 undo/search/export/review/keyboard/toolbar/context-menu/clipboard/spell/presentation/source-navigation/document-state/lint/ui-feedback/math-prompt/link/editor-focus/loss-report/message 等模块。
- `theme.css`：已拆为 `src/webview/styles/` 下 8 个样式模块，由 `theme.css` 按顺序 `@import`。
- `provider.ts`：约 897 行，达到 ≤900 目标；已拆出 host requests、document actions、provider commands、navigation、helpers、document change、view request 等模块。
- 架构检查：无循环依赖、无越层依赖；`npm run preflight` 全绿。

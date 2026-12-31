# MDMan Editor · 变更日志

即时渲染式的 Markdown 编辑体验，跑在 VS Code 里，并多做一件关键的事：

> **只改你真正编辑过的块。没动的块，字节不变。**

这条不是口号，`npm test` 与真机集成测试会量给你看。

状态：源文件安全、交互层、拼写检查、DOCX 导出、查找替换均已完成。
873 个测试 + 宿主 smoke 全绿（真机集成测试另跑 `npm run test:integration`，需本机 VS Code）。

本文只保留「为什么这么做」和结论。逐文件的改动清单看 git 历史，逐条实现细节看代码注释。

---

## 快速上手

```bash
npm install
npm run build          # dist/extension.js + dist/webview.js + dist/webview.css
npm test               # 873 个测试 + 宿主 smoke，约 45 秒
```

在本目录按 `F5`（`.vscode/launch.json` 已配好）。或：

```bash
code --extensionDevelopmentPath="$PWD" --disable-workspace-trust README.md
```

右键任意 `.md` → **Open With… → MDMan Editor**（`priority: "option"`，**不抢默认编辑器**）。

---

## 实测

**序列化保真**（`test/roundtrip.realEditor.test.mjs`，真实 TipTap 编辑器）。
10 篇文档（表格 / 列表 / front matter / mermaid / KaTeX / HTML 块 / `[toc]` / 分页符与分隔线）全部：渲染等价、
0 个块被改写、空行分布不变。

关键在**块级缝合**：只做「整篇比较」时，序列化器的空行分布与原文不同，永远判定为真实编辑，
于是每次保存都重排整篇——这正是同类插件 git 差异脏的根因。按 markdown-it 顶层块配对、
等价块保留原字节之后，9/9 抑制成功。

**表格保真**（`test/tableFidelity.test.mjs`）：对齐读写一致且幂等；单元格内 `<br>`、转义竖线
保留；列宽不写进 Markdown（所以不提供拖拽改列宽）；超出表头列数的单元格按 GFM 截断。

**真机集成**（`npm run test:integration`）：单元测试跑在 jsdom、宿主 smoke 跑在 `vscode` 桩里，
两者都看不到 CSP、bundle 解析与真实 `TextDocument`。所以还有一层跑在真实 VS Code 里
（`@vscode/test-electron` 复用本机已装的 Code.exe，不下载第二份），断言渲染器零错误、
外部 `WorkspaceEdit` 后仍零错误、保存后 `|------|`、`` ```mermaid ``、`- [ ]`、`<mark>`、
`[toc]` 逐字节仍在。

---

## 架构：五道防线

```
webview (TipTap 3 / ProseMirror)          extension host (VS Code)
─────────────────────────────────         ────────────────────────────────
DocumentSyncController        ── edit ──▶  EditCoordinator（每文档串行队列）
  一次只允许一条未确认编辑                    │
  首个改动 0ms、后续 400ms 防抖               ▼
  Ctrl+S 是屏障不是消息                   shouldSuppressWriteback()
                                        ① 块级缝合 blockStitch.ts
                                        ② 渲染等价 astEquivalent.ts
  ◀── edit.ack ──  逐条确认             ③ 空行签名（preserve 模式）
                                        ④ 裸 HTML 逐字节前置守卫
                                              │
                                              ▼
                                        writeThrough()
                                        ≥32KiB 走最小单区间替换 minimalEdit.ts
                                        （边界避开 CRLF / 代理对）
```

| 模块 | 职责 |
|---|---|
| `sync/blockStitch.ts` | 按 markdown-it 顶层块行区间配对，等价块保留原字节 |
| `sync/astEquivalent.ts` | 渲染等价 + 空行签名 + 裸 HTML 守卫 |
| `sync/lossGuard.ts` | 行内 HTML 丢失清单，区分「只丢格式」与「改语义」 |
| `sync/headings.ts` | 标题抽取（跳过围栏、识别 setext、跳过 front matter）+ slug |
| `sync/minimalEdit.ts` | 最小单区间替换，UTF-16 边界安全 |
| `sync/coordinator.ts` | 每文档串行队列，相邻 typing 编辑合并 |
| `webview/syncController.ts` | 防抖、单条未确认、ack 重放、**保存屏障**、拆毁前 flush |
| `webview/presentationState.ts` | 只允许 `{v, documentVersion, selection, scrollTop}` 等已知键 |
| `webview/slashMenu.ts` | `/` 菜单 18 项，中文/英文/拼音检索，Esc 保留 `/` |
| `webview/extensions/preservedHtml.ts` | HTML 块与注释原样保留 |
| `webview/extensions/tableOfContents.ts` | `[toc]` 专用节点，序列化恒为 `[toc]`，列表实时派生 |
| `webview/extensions/tableControls.ts` | 表格控制条 + 右键菜单项 + Tab 行为（一份动作表伺候两个入口） |
| `webview/tableBarPlacement.ts` | 表格控制条的位置计算（纯几何，无 DOM），刻意可单测 |
| `webview/extensions/mermaid.ts` | 源码 + 预览双栏，双击切源码 |
| `webview/extensions/searchHighlight.ts` | 查找高亮（装饰，按 step map 重映射，不进 Markdown / 撤销栈） |
| `webview/searchIndex.ts` | 文档拍平成「字符 → 文档位置」，跨块命中拒绝 |
| `webview/searchQuery.ts` | 查询编译（字面 / 全词 / 正则）与替换展开，纯函数 |
| `webview/searchPanel.ts` | 查找替换面板（`Ctrl+F` / `Ctrl+H`），只调 bridge，不认识 ProseMirror |
| `webview/sourceIndent.ts` | 行缩进算术（纯函数），两个源码面板共用一份 |
| `webview/sourcePanelKeys.ts` | 源码面板的按键（Tab / Shift+Tab / Enter），mermaid 侧 |
| `extension/outline.ts` | 大纲 TreeView（数据源是 TextDocument，不是渲染器；无图标、显示未转义标题） |

**权威归属**：可编辑源永远是 `TextDocument`；webview 只「提议」序列化结果；落盘全走
`WorkspaceEdit`，保存、dirty、Git、格式化保持原生。大纲树也直接读 `TextDocument`。

**撤销归属**：ProseMirror 独占文档内 undo 并吞掉 `Ctrl+Z` chord。若让它冒泡，workbench 会对
`TextDocument` 二次撤销，每次撤销都触发「文件已被外部修改」。

**内存**：`retainContextWhenHidden: true` —— 切走的 md 标签常驻（见下方「切文档慢」一节）。

**派生内容不落盘**：`[toc]` 存的是字面标记，目录列表是 NodeView 里现算的。

---

## 设置

| 键 | 默认 | 说明 |
|---|---|---|
| `mdman.imageFolder` | `assets` | 图片落盘目录，相对 md 文件；`${projectRoot}/assets` 锚到工作区根 |
| `mdman.blankLines` | `preserve` | `preserve`=不重排空行；`normalize`=保存时压成单空行 |
| `mdman.minimalEditThreshold` | `32768` | 达到此长度改用最小单区间替换 |
| `mdman.mermaid.theme` / `.look` | `redux-color` / `neo` | 与本机已验证的 mermaid 基线一致 |

完整设置表（含 `mdman.docx.*`、拼写、缩放、段距等）见 [README.md](README.md) §6。

---

## 已做 / 未做

**已做**：即时渲染；标题/列表/任务列表/引用/代码块（lowlight）/表格（控制条增删行列、表头、
整列对齐、Tab 移动）/KaTeX 行内与块级/Mermaid 双栏/HTML 块与注释原样保留/`[toc]` 目录；
`/` 斜杠菜单 18 项；大纲 TreeView（真层级，点击跳转）；图片粘贴与拖拽落盘；链接 Ctrl+Click
交宿主；行内 HTML 丢失告警横幅；**Focus / Typewriter 模式**；经典键位对齐快捷键；**内置英文
拼写检查**；**DOCX 导出 + 模板库**（内置管线，独立安装可导出）；**脚注**；主题跟随 VS Code
CSS 变量；nonce CSP 且**零 CDN**；不抢默认编辑器。

**未做**：导出 PDF、Remote-SSH 与 vscode.dev、表格拖拽改列宽（Markdown 表达不了，故意不做）、
单元格级表格保真、Zen 模式、markdownlint 自定义风格、wiki link、中文/多语言拼写检查。

---

## 许可与出处

MIT。核心机制的设计取自 [concretios/markdown-for-humans](https://github.com/concretios/markdown-for-humans)
（MIT）的 `minimalTextEdit` / `markdownAstEquivalence` / `documentSyncProtocol` 与它仓库里的
`docs/ARCHITECTURE.md`；`minimalEdit.ts`、`blockStitch.ts`、`presentationState.ts` 的语义
按其实现重写并标注来源。渲染层为 [TipTap 3](https://tiptap.dev)（`@tiptap/*` 整族钉死 3.35.0）。

与任何第三方 Markdown 编辑器无关联，不使用其名称、代码或主题；本项目是独立实现。

---

## 开发历程

按天汇总，只记结论与关键修复。

**2026-11-25**
- 完成第一轮真机手测修复：手敲围栏渲染、Ctrl+Z 撤销、快捷键与大纲层级。
- 明确不支持远程工作区；补齐表格粘贴、结构化选择、DOCX 导出与模板库、脚注。

**2026-11-26**
- 导出增加章节编号，修复导出无响应、任意扩展名打开、Mermaid 默认折叠与模板误报失败。

**2026-11-27**
- 内置 DOCX 管线；加入英文拼写检查、图片段落居中、工具栏与就近交互。
- 修复 `Ctrl+.` 与输入法系统热键冲突及启动类型错误。

**2026-11-28**
- 修复词典误标、导出三问、本地文件打开命令形状、工具栏居中与字号缩放。
- 加入代码块开关、Mermaid 源码 Esc；导出改为整篇复用单个 Chrome；修复滚动容器缺陷。

**2026-11-29**
- 对齐表格操作入口、修复列对齐/表格边框/引用块外观、模板缓存与参数解析。
- 修复模板校验、模板优先取值链，拆分主 bundle 改善切文档速度。

**2026-11-30**
- 更新图标与 publisher 信息。

**2026-12-02**
- 源码模式对齐阅读位置，切文档不重载，公式可编辑，图表/公式可删除。
- 加入 Mermaid 放大查看；完成安全审计、撤销跳转、工具栏焦点保护、导出居中与探针固化。

**2026-12-04**
- 支持手敲块公式，更新图标；精简变更日志；打通大纲/编辑区/源码区联动。

**2026-12-07**
- 修复源码区滚动闪烁、跟随滞后与滚动精度；公式编辑对齐 Mermaid 并支持面板内删除。

**2026-12-08**
- 加入查找替换与源码面板编辑。

**2026-12-09**
- 修复 TipTap `isActive` 对象形式静默失效、缩进宽度与空行 Tab 行为、SVG 尺寸竞态。

**2026-12-10**
- 清理死代码与重复逻辑，拆分自检与图片管线，缩减主入口。

**2026-12-11**
- 明确双窗格关闭不丢内容、宿主保存前等待渲染器；模板分全局/项目两套库，项目优先。

**2026-12-14**
- 审计设置项与快捷键，清理假选项与静默空操作；修复关窗格回滚与 Mermaid 多图转换。

**2026-12-15**
- 修复大纲定位不居中、空行改动被吞、查找命中不可见、源码面板误收起。
- 撤销后高亮改动位置；查找命中滚到正中；Mermaid 源码加行号；拆分 DOCX 命令层；导出提速。

**2026-12-16**
- 修复表格粘贴产生双表头、关闭窗格不保存刷新渲染区、文档关闭后大纲残留。

**2026-12-20**
- 标题自动编号、自动配对、字数统计统一到编辑区/大纲/导出。
- 清理未用符号、统一解析、拆分大文件；分页符独立为标记。

**2026-12-25**
- 加入平铺显示、Mermaid 放大工具条；调整清除格式、表格控制条与快捷键设置。

**2026-12-26**
- 修复关闭源码窗格选不保存丢失修改；预检加入类型/架构/隐私/卫生。
- 对齐表格控制条；`Ctrl+/` 再按关闭源码窗格；修订自动配对、目录交互与文首文末快捷键。

**2026-12-27**
- 阅读增强、图表导航、文档体检与元数据面板。

**2026-12-28**
- 抽取 PlantUML 与图表 NodeView；完善只读折叠、标题清理、菜单与工具栏。

**2026-12-29**
- 新增 PDF 导出、批注评审（右侧面板、Word 批注往返）、资源管理与远程图片本地化。
- 图表标题支持 DOCX Caption/SEQ 往返；补资源/批注/PDF 测试。

### 2026-12-31
- 新增 PDF 导入 Markdown（单文件与目录批量）：使用随管线打包的 PDF.js 提取文字层与内嵌图片，支持标题/段落/粗体/列表/表格/分割线、内嵌图片与矢量流程图落盘到 `assets/`、忽略目录页与页眉页脚清理；识别加密、权限保护、扫描/影印、损坏与空 PDF 并给出中文报错，失败不覆盖已有文件。

### 2026-12-30
- 移除历史快照功能；修复 Release 工作流重复创建失败（已存在时覆盖上传）。
- 隐私与安全加固：清理测试夹具个人路径、SVG 净化限制、远程图片流式大小上限、模板覆盖改为临时目录原子替换。
- 修复中文输入法组合输入时回车误提交（提示框、批注、查找、列编辑、导出对话框、斜杠菜单）。
- 公式工具栏图标改为 SVG，统一基线对齐。
- Webview 复用导出管线的 Mermaid / PlantUML vendor 引擎，去掉重复打包的 5MB+ 引擎 chunk，VSIX 从 6.9MB 降到约 5.9MB。
- 新增内部/跨文件锚点跳转（`#标题`、`other.md#标题`）、`/` 菜单思维导图入口；文档体检增加锚点缺失、图表编号重复、重复表头、全空列检查。
- 图表（Mermaid / PlantUML）新增全窗口左右分屏编辑：左侧可缩放平移的实时预览、右侧源码，重新渲染保持当前视图；源码支持语法高亮、自动补全、缩进宽度识别与 Tab/Shift+Tab/Enter 编辑。
- 图表编辑层补「适应窗口」「实际大小」「−/+」缩放控制与当前比例显示，支持拖动分隔条与复制/删除。

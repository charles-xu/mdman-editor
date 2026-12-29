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

### 第一篇修复：手测三条（2026-11-25）

| 报的问题 | 结论 | 根因 → 修法 |
|---|---|---|
| 表格 Tab 到最后不加行 | 真缺陷 | `goToNextCell` 在最后一格返回 false → `TableControls` 接 Tab，末格 `addRowAfter()` |
| mermaid 不渲染 | 真缺陷 | PM 的 DOM observer 把 NodeView 内注入的 svg 当文档外改动去「修复」，销毁重建 → `ignoreMutation: () => true` |
| 输入 `-` 不自动变列表 | 大部分是假象 | 自检用 `execCommand('insertText')` 与 PM 三方打架。真坏的只有 `- [ ]`：TipTap 自带规则包出非法结构后静默失败 → 新增 `TaskListInput` |

顺带修了回声守卫的时序：`lastApplied` 原来在 `applyEdit()` **之后**才写，而 VS Code 在
applyEdit 内部就发变更事件，守卫漏判 → 整篇 `setContent` 重建。

### 手敲围栏不出图（2026-11-25）

根因不在 mermaid，在**节点类型**：手敲 `` ```mermaid `` + 回车生成的是 `codeBlock{language:"mermaid"}`，
而预览逻辑只认 `mermaid` 节点。新增 `mermaidNormalize.ts`，在 `appendTransaction` 里归一。
一层归一同时覆盖粘贴、输入法提交与程序化插入。

### Ctrl+Z 在真机里失效（2026-11-25）

自己写的「阻止 chord 冒泡」监听挂在 **window 捕获阶段**，从 window 往下走时事件还没到
`view.dom` 就被吞了，ProseMirror 的 undo keymap 根本没机会跑。改成挂在 `view.dom` 上、
只在 ProseMirror 之后阻止冒泡。

顺带挖出第二个缺陷：`editor.commands.setContent()` 总会写一步历史，宿主推内容也走它，
用户第一次 Ctrl+Z 撤的是「上一个外部状态」。抽出 `externalContent.ts`，用
`setMeta('addToHistory', false)`，产品与测试共用同一函数。

### 快捷键对齐经典键位表（2026-11-25）

`shortcuts.ts` 把经典键位表实现成显式映射，落在 `editorProps.handleKeyDown`（ProseMirror
的 `someProp` 先查它再遍历插件，所以有第一优先拒绝权）。**与经典键位表一致 15/15**
（仅 `Ctrl+B/I/U` 时是 3/15）。新增设置 `mdman.shortcuts` 的前身开关。

三个实现要点：Shift 会改变标点字符本身（`Ctrl+Shift+[` 送来的是 `{`），所以按物理键匹配；
`Ctrl+Shift+P`、`Ctrl+P`、`Ctrl+W` 等 11 个 chord 列进放行名单，webview 是按键孤岛，必须显式让路；
移动列用 `moveTableColumn`，要求先把光标提升成 `CellSelection`。

### 大纲面板改真层级（2026-11-25）

`getChildren` 写的是 `if (element || !this.document) return []` —— 对任何节点都返回空，
VS Code 只能拿到一层。改为按节点返回子树，并新增纯函数 `buildHeadingTree`（跳级挂最近浅层
祖先、两个 `#` 是兄弟、深层回浅层正确弹栈，四条规则都有测试）。

**不要自己再注册 `DocumentSymbolProvider`**：VS Code 会合并所有 provider，每个标题会出现两遍。

### 明确决定：不支持远程（2026-11-25）

远程（SSH / WSL / Codespaces）与虚拟工作区（vscode.dev）是**明确的不支持项**。图片落盘、导出、
原样保留的 HTML 块都依赖真实本地文件系统。落成三层：`capabilities` 声明 + selector 限定
`scheme: file | untitled` + `resolveCustomTextEditor` 开头的运行时守卫（「Open With…」能绕开
selector，而半工作的编辑器比直接拒绝更糟）。`test/manifest.test.mjs` 机器强制。

### 从 Word / Excel 粘贴表格（2026-11-25）

ProseMirror 的剪贴板管线本来就吃 HTML，内容零丢失。修了两个质量问题：Word/Excel 都不输出
`<th>` 而 GFM 管道表必须有表头行 → 首行 `<td>` 提升为 `<th>`；`rowspan`/`colspan` 在 GFM 里
无法表达 → **必须报警**（静默改变含义），经 `onPasteWarning` 进诊断。

### 结构化选择（2026-11-25）

`Ctrl+D` 选词 / `Ctrl+L` 选句 / `Ctrl+E` 选样式域 / `Ctrl+Alt+P` 选整块，重复按**升级**而不是缩回。
中文分词用 `Intl.Segmenter`（正则会把整句当一个词，这是 CJK 编辑器最典型的错）。

踩到两个「位置单位 vs 字符单位」的真 bug：`Node.text` 只在 Text 节点上存在；
`$from.parentOffset` 数的是文档位置不是字符（原子节点占 1 位置 0 字符）。补了
`positionToOffset` 与 `offsetToPosition` 的**互逆不变量测试**——一次覆盖所有偏移。

### DOCX 导出 + 模板库（2026-11-25）

**不重写 OOXML**：pandoc 是 docx 读写的唯一可靠通道。导出、建模板、选模板三个命令；
模板 = 风格档案 `.style.json` + `.page/` sidecar（页眉页脚背景的 OOXML 部件），两者缺一不可
（只提交档案不提交 sidecar 是最常见的坑，会让页眉页脚静默丢失）。

编辑区右键菜单是**渲染层自绘**的（自定义编辑器拿不到宿主菜单），节点挂 `document.body`，
绝不进 ProseMirror 视图树——外来子节点会造成伪 mutation、丢选区甚至视图重建。

导出对话框只有三项（模板 / 章节号 / 输出路径），目录、页面、页边距回到设置里：把它们摆进
对话框，对话框就长得像设置页。缺 pandoc / 缺脚本时对话框整个换成安装提示。

抓到两个自己写的解析 bug：`indexOf('{')` 定位 JSON 会撞上回显命令行里的花括号（改成锚定
行首单独的 `{`）；`docx.headings` 是个 map 不是数字，旧代码 `typeof !== 'number'` 直接
`continue`，于是**计数比对静默失效**。

### 脚注支持（2026-11-25）

没有官方 `@tiptap/extension-footnote`，marked 也完全没有脚注支持。两个坑：块级 tokenizer 抢不到
定义行（marked 的 `def` 规则排在扩展 tokenizer 之前）→ 改成**认领 `def` token**；
marked 会把 `[^b]` 变成带 link mark 的假链接 → `collectRefReplacements` 同时识别两种形态。

按**首次引用顺序**编号（与 pandoc / GitHub 一致），id 原样保留（重写序号等于改用户没碰过的文本）。
导出成的是**真 Word 脚注**，不是正文里的方括号文本。

### 导出时添加章节编号（2026-11-26）

编号写进一份**临时副本**，源文件不动；不走 Word 的 `numbering.xml`（会跟自带编号的企业模板撞车）。
主标题判定：**仅当 H1 是全文唯一的 H1 时**才算封面标题、不编号——第一版把「第一个 H1」当主标题，
于是 `# 范围 / ## 术语 / # 附录` 这种把 H1 当章节用的文档输出成 `0.1`。

临时副本必须与源**同目录**（`md2docx` 按 markdown 所在目录解析图片相对路径，丢到 `os.tmpdir()`
会让所有图片静默丢失），落在 `<源目录>/.<名>.numbered.mdtxt`，导出后 `finally` 删除。

### 导出「没反应」+ 任意扩展名 + mermaid 默认折叠（2026-11-26）

导出命令原来用 `window.activeTextEditor` 找文档，而**自定义编辑器打开时它是 `undefined`**。
解析顺序改为：显式参数 → 活动标签的 `input.uri` → `activeTextEditor`。

「任意扩展名」：VS Code 的 `customEditors.selector` 只支持 glob、没有按 `languageId` 匹配的能力，
所以 selector 放宽到 `*`（`priority: "option"` 不抢默认打开方式），运行时按 `languageId` 把关。

mermaid 改成经典约定：默认只显示图，**双击**展开源码，`Esc` 收起。`contentDOM` 必须一直
留在 DOM 里（PM 靠它渲染节点内容），用 `display:none` 切换而不是移除。

### 带模板导出误报失败（2026-11-26）

文件其实生成完好，是扩展把成功判成了失败。根因：md2docx 带 style 档案时先打印 preflight JSON、
再 echo 命令行、最后打印完整报告；旧 `locateJson` 用「第一个行首 `{` 到最后一个 `}`」横切，
必然解析失败。改成按段找报告（每段做括号配平，从后往前选带 `out` 且带 `docx` 的那段）。

顺带堵上反馈缺口：失败原来只写进对话框状态行，而对话框生活在可能被销毁的 webview 里——
现在失败也走 `showErrorMessage`。

### DOCX 管线内置（2026-11-27）

脚本随扩展打包进 `resources/docx-pipeline/`，`findSkillScripts` 优先解析包内路径，旧 skill
路径只作回退。还修掉：带前导空格的 mermaid 围栏（`^[ \t]{0,3}````）之前匹配不到，
图整段被当代码文本留在 Word 里。

### 拼写检查（英文，2026-11-27）

VS Code 的拼写下划线走不进 custom editor 的 webview（ProseMirror 自己也关掉了 `spellcheck`），
所以在渲染层内置。**只查英文**（CJK 无词界）。词表是 24 万词版本，预处理成按首字母分组的
紧凑 JSON。纯渲染层，**绝不写进 .md**，undo 干净。

两个实现要点：TipTap 会把 PluginKey 重命名成 `mle-spellcheck$`（带 `$`），要按前缀匹配；
`Decoration.inline` 的第三参 attrs 存在 `dec.type.attrs` 而不是 `dec.attrs`。

### 图片段落居中（2026-11-27）

pandoc 给独立图片段落套 `BodyText`，模板若左对齐或带首行缩进，图会被推向右侧。修法：
只含 `<w:drawing>` 不含文字的段落 → 去 pStyle + 缩进归零 + 居中；表格内的图先用占位符保护。
**教训**：改 doc 内存后必须确认它真的 `parts.set` 回去了，否则一切 postprocess 都是假象。

### 工具栏 + 「启动类型错误」根因（2026-11-27）

工具栏组在 `main.ts` **模块顶层**构造，而构造回调读 `SHORTCUT_BINDINGS`；esbuild 折叠后它的
`var` 初始化在文件较后位置 → 模块顶层执行时还是 `undefined` → 加载期抛 `TypeError`，
整个 webview 崩溃。改成惰性 `buildToolbarGroups()`。
**教训**：webview 主文件的模块顶层不能碰任何跨模块依赖做即时初始化。

错误也接进了「输出」面板（激活失败、渲染错误、未捕获异常全部写入），不再只藏在 toast 里。

### `Ctrl+.` 拼写修复：输入法的系统级热键（2026-11-27）

查了三层才定案：VS Code 自己在 `textInputFocus` 下占了 `Ctrl+.`（`editor.action.quickFix`）；
但决定性的一层是**输入法**——读 `HKCU\Control Panel\Input Method\Hot Keys` 发现
`Ctrl+句号` 是中文输入法共有的「中英文标点切换」，注册在 Windows 的 IME 热键表里，
**按键在到达任何应用程序之前就被消费**。日志证据链：`ctrl+z`/`ctrl+p` 都进了 webview，
唯独 `ctrl+.` 一次都没有。主键位改 `Alt+.`，`Ctrl+.` 保留为备用。
**教训**：「按键没反应」要在整条链上逐层验证（键盘 → 输入法 → 应用 → VS Code → webview），
前三层在代码之外。

### 交互全部就近显示（2026-11-27）

超链接输入框原来走宿主的 `showInputBox`，画在窗口顶部，跟光标隔着一整个编辑器。改由渲染层
绘制、**锚定在光标正下方**（放不下自动翻到上方）。拼写提示同样贴到错词下方而不是视口底部。
`Ctrl+K` 的 `promptLink` 请求与 `link.apply` 消息整条删除。

### 词典误标根因（2026-11-28）

词表本身没问题，是构建脚本的过滤正则 `/^[a-z]{3,12}$/` 砍错了两头：丢掉 124 个 2 字母词与
33,256 个 13+ 字母词（`is`/`of`/`documentation`/`configuration` 全被标红）。区间改 `{2,}`、
去掉上界。顺带修：连字符复合词按段查（`well-known` → `well` + `known`）、驼峰专名按内部
大写拆词、撇号同时支持 ASCII `'` 与印刷体 `’`。

新增 `mdman.spell.words` / `.flag`：**设置影响所有文件**，右键「忽略」只影响当前文件。

### 导出三问（2026-11-28）

1. **图片又缩进** → 懒续行：围栏紧跟列表项且中间没空行时，图被并进列表项段落继承缩进。
   修法是在 `md2docx` 把替换结果摆成独立段落。修复过程被自己的测试抓到：初版归一化写在
   `if (mmdCount)` 块里，于是纯图片文档完全没有这条保护。
2. **导出慢** → Chrome 每次启动 4.3s，每块启动两次。`spawnSync` 改 `spawn` + Promise，
   每启动用独立 `--user-data-dir`。结果按**下标**写回数组，保证报告顺序等于文档顺序。
3. **打开文件失败** → `vscode.env.openExternal` 对本地文件不可用（详见下节）。

### 打开本地文件：两次都坏在「命令形状」（2026-11-28）

第一次：`openExternal` 对本地文件不可用，失败**完全静默**——VS Code 主进程里 shell 调用是
detach 的，失败只以模态框出现，而且 `openExternal` **永远 resolve true**；交给 Electron shell
的还是百分号编码 URI。

第二次：改用 `cmd.exe /c start "" "路径"` —— **它本身就静默失败**。失败点不在 `start`，
在 Node→cmd 这一跳：Node 把 `"path"` 转义成 `\"path\"`，而 cmd 的转义符是 `^`，不认 `\"`。
`windowsVerbatimArguments` 也救不回来。

**判据用「.txt 关联 notepad，数 notepad 进程」**（自制关联脚本会引入它自己的 cmd 解析，
曾给出假信号）。实测表：`explorer.exe` 在逗号后无空格的路径上 3/3 失败；
选定 **`rundll32 url.dll,FileProtocolHandler <纯路径>`**（真 exe + 纯路径 + 路径作为独立 argv，
中间没有任何 shell 解析）。判据只看 `spawn` 事件、不看退出码。

### 工具栏居中 + 字号缩放（2026-11-28 续二）

居中不能给 `.mle-toolbar` 加 `justify-content: center`——收起按钮的 `margin-left: auto`
会先吃掉全部剩余空间。拆成两层：`.mle-tb-row` 居中按钮，收起按钮留在行外贴最右。

字号/段距缩放（后被「直接指定字号」取代）最大的风险是**缩错东西**：OOXML 里 `<w:sz w:val=` 是
字号，而 `w:sz=` **属性**是表格边框粗细。正则只认元素形态，并单独写了成品级断言。

### 代码块开关（2026-11-28 续三）

两个独立毛病：**Ctrl+A 后关不掉** —— `isNodeActive` 要求「覆盖到的 codeBlock 长度 ≥ 选区长度」，
而 ProseMirror 文档必以段落收尾且 `AllSelection` 一定把它包进选区，判定恒为 false。
改成「覆盖到的块**全是**代码块」且末尾空段落不参与。**取消后回不到 markdown 标记** ——
一是进去时就丢了（`**加粗**` 的星号没被带进代码块），二是出来时被转义。开时把选区的
**Markdown 源码**写进代码块，关时再当 Markdown 解析一次。

`setBlockType` 改**容器**节点（表格/引用/任务列表/mermaid）会**静默产出垃圾**、一次都不抛错。
改用 `replaceWith`，把每块序列化成 Markdown 源码整块换成代码块；代码块与 mermaid 节点原样保留
（否则越切越多层嵌套围栏）。

### Mermaid 源码编辑的 Esc（2026-11-28 续四）

监听挂在 NodeView 的 `dom` 上，但 keydown 的 target 是**持有焦点的元素**，而 `setMode(true)`
会 `focus()` 到 contenteditable 根——`wrap` 是它的**后代**，事件从根往上冒泡，永远不经过 `wrap`。
**现有测试为什么是绿的**：它把 Esc 直接派发到 `wrap`，绕过了真实冒泡路径。
修法：改挂到插件（`addProseMirrorPlugins` → `handleKeyDown`），「关哪一个」按选区判断，
只有真关掉了一张图才吞 Esc。

### 导出提速落地：一个 Chrome 服务整篇（2026-11-28 续五）

上一轮否掉 CDP 方案的判据错了。**旧实现自己在两个不同视口里量了两次**（量尺寸用默认视口，
截图用 `--window-size`），所以「逐位复刻旧产物」是追不到的自相矛盾。换判据为**版面等价**：
一个 Chrome 进程服务整篇文档（`--remote-debugging-port=0` + 手写 CDP 客户端，
走 Node 24 内置 `WebSocket`，不引入 puppeteer），测量与截图同一个视口。

5 图全流程 **39.5s → 8.6s**，同时活着的浏览器从 5 个降到 1 个。产出变化是**修好了**：
宽图不再被 744px 容器压扁，PNG 更清晰，Word 版面基本没动。

顺带：`md2docx.mjs` 里 4 处 `spawnSync('node', ...)` 改成 `process.execPath`——
这条管线随插件分发，用户机器上没装 Node 就整条炸掉。

### 滚轮缩放 + 一个藏了三轮的滚动容器缺陷（2026-11-28 续六）

`.mle-host` 写了 `overflow-y: auto` 但**从不滚动**：`#live-editor` 没有任何高度，
`height:100%` 解析成 `auto`。三处看起来毫不相干的症状其实是同一个根因：切标签回来滚动位置
永远回顶部、打字机模式没反应、表格控制条一滚动就错位。**断的是「高度链路」这一层，
症状却分散在三个模块。** 修法是 flex + `min-height: 0`。

滚轮缩放用 CSS `zoom` 而不是 `font-size`（改 `font-size` 只带动文字，mermaid 的 SVG 是
`width="100%"`，容器不变就一像素不动）；套在内容根而不是滚动容器；锚点用「先缩放、再量一次、
补偿一次」而不是推导公式。**不加键盘快捷键**（`Ctrl+=`/`-`/`0` 已是经典键位的标题级别语义）。

顺带修真丢数据的缺陷：`vscode.setState` 是一个共享袋子，而 `parsePresentationState` 遇到未知
顶层键就**整份拒绝**——用户点过一次「忽略此词」，下次切回选区与滚动位置就全丢。改成
「顶层宽松、字段严格」，并让所有写入方走 `mergeState()`。

### 表格操作入口对齐经典编辑器（2026-11-29 续七）

先把控制条锚点从「表格」改到「指针」，**用户当场否掉**——控制条浮在单元格上挡视线。
**教训：「离手近」不等于「不碍事」。** 最终方案：高频写操作（增删行列）走**右键菜单**，
控制条退回固定锚点贴表格上沿（发现性入口），键盘路径不变。控制条与菜单**共用同一张动作表**。

一个必须动手才发现的坑：ProseMirror 的 `contextmenu` handler **不动选区**，
而增删行列命令作用在当前光标上。所以菜单弹出前必须先把光标搬进右键那一格；
`posAtCoords` 可能落在边框/行间隙（没有行内内容），`TextSelection.create` 会抛错 →
改用 `Selection.near`。

### 本列对齐只有第一列有反应（2026-11-29 续八）

`$anchor.index(tableDepth + 2)` 落在**段落**那一层，而段落是单元格里唯一的子节点，
指数恒为 0。最坑的是 `resolveDepth` 取错层**不报错、不抛、不警告**，只是安静地返回 0。
改成按**节点类型**找单元格，再按 `colspan` 累加列号。

### 引用块外观（2026-11-29 续九 ~ 续十二）

pandoc 把 `>` 映射到 `Block Text` 样式，出厂模板里只有一条缩进——在 Word 里就是一段缩进的
普通文字。修法是把外观写进**段落样式**而不是给每个引用段落塞 `pPr`；两条导出路径
（默认模板 / 风格档案）共用一份 `applyQuoteStyle`。

中途换过一次取值的来源：从「照 Markdown 渲染器惯例自己挑」改成**照一份现成的发布参照件抄**
（浅灰底 `F5F5F5` + 深灰左竖条 `7F7F7F` / 3 磅 + 不写灰字，因为灰底再压灰字对比度掉一档）。
原来那版底纹 `F2F2F2` 与表格表头**完全同色**，引用紧挨表格时会被读成表格的延伸。

两个共性坑：`patchStyle` 整段替换 `pPr`，没传的项等于删掉（丢了 `firstLine="0"` 会让引用
跟着中文模板的首行缩进）；只认 `BlockText` 会漏掉脚注里的 `FootnoteBlockText`。

**OOXML 的坑**：`pPr` / `CT_Style` 的子元素是**有序**的，顺序错了 Word 不报错、直接丢弃。
所以有专门的按位置断言测试（只断言「包含这个标签」抓不到顺序错）。

**验证口径**：不看 XML，用 **Word 自己**渲染一遍（COM 导「筛选过的 HTML」，再比 Word 写出来的
CSS 与结构）。本机 PowerShell 禁 `.ps1`，用 `-EncodedCommand` 绕开执行策略。

### 模板缓存：同一轮踩了三次（2026-11-29）

模板按 `sha1(档案 + TEMPLATE_REV)` 缓存。改完 `applyProfile` 不 bump `TEMPLATE_REV`，
旧缓存命中时它**根本不跑**，改了代码却看不到效果。已把「缓存键必须含 `TEMPLATE_REV`」
写成回归测试。

### 7 个脚本各写一套 argparse（2026-11-29 续十）

三套写法各自错在不同地方，共同后果**不是报错，而是静默跑默认值**：
`--reference ref.docx` 里 `ref.docx` 落成位置参数被丢掉，导出照样成功，只是用错了模板。
新增 `scripts/lib/args.mjs` 登记表，**不猜**（靠「下一个 token 像不像路径」来猜会把源文件吃掉）。
测试第二层专门测「注释与实现不许再漂移」——扫源码里读的每个 `opt` 键、以及用法注释里
提到的每个 `--x`，都必须在登记表里。

### 模板优先的取值链（2026-11-29 续十三 / 续十四）

真实链条是 **设置（显式设过） > 模板档案 > 出厂默认**，逐字段判定。断点在「显式设过」：
`getConfiguration().get(k, fallback)` 分不清「用户设成了 fallback」和「用户没设」——
`page` 默认 `a4` 时只能无条件传 `--page=a4`，把档案里量好的页面设置整块盖掉。
改用「空串 / 0 = 未设置」这一个哨兵值贯穿全部版式设置。
（续十四里我先在文档写反过方向，用户反问后实测确认是用户对；这条教训是
**只测「参数传下去了」证明不了优先级方向**。）

同轮修掉 8 处静默降级（档案缺字段 → 解引用崩溃但上层只打印「退回默认模板」就继续；
`--style` 指向不存在的档案 → 静默改用默认模板却报告「沿用风格档案」等）。

### 表格没边框（2026-11-29 续十六）

`CT_Style` 规定 `… → pPr → rPr → tblPr → tblStylePr`，而补 `<w:rPr>` 时一律追加到
`</w:style>` 前，顺序成了 `… tblPr → tblStylePr → rPr`，Word 丢弃 `tblPr`，边框与单元格
边距一起消失。**这个 bug 存在很久**，`--no-style` 路径看不出来，只有带风格档案时才暴露。
改用 `ensureRPr()` 插到最靠前那个之前。

### 自己抽的档案过不了自己的校验（2026-11-29 续十七）

校验要求 `headings` 至少有 **1 级**，而抽取器只记录源文档**实际用过**的级别——中文长文档
习惯上只有一个封面 H1，于是自己抽的档案过不了自己加的校验。改成「1–6 级至少有一级」。

### 切文档慢：9.3MB 主 bundle（2026-11-29 续十九）

`retainContextWhenHidden: false` 让切走的 webview 整个销毁重建。实测 90% 的时间花在**加载
代码**而不是画文档：mermaid 5.07MB + 拼写词典 3.28MB。改成按需加载的 chunk
（esbuild `splitting` + `await import()`），入口 **9.3MB → 1.0MB**，无图文档 ready
**~930ms → ~300ms**。配套：入口脚本改 `type="module"`、`script-src` 额外放行 `cspSource`。

**没做** `retainContextWhenHidden: true`（那时）：每个隐藏标签常驻 ~38MB 堆，开十个就是 380MB。

### 图标 + publisher（2026-11-30 续二十 / 2026-12-02 续三十）

扩展图标要求 PNG、正方形、256×256 以上，用无头 Chrome 把 SVG 渲染成 `icon/icon-256.png`。
publisher 从 `local` → `charles-xu` → `CharXu`（vsce 拒绝带空格的标识符；扩展 ID 随之变化，
装上旧 ID 的用户会被当成另一个扩展，需要卸载重装）。

**`.vscodeignore` 的前导斜杠坑**：vsce 写 `/icon/icon.png` 不生效，必须写相对路径。

### 源码模式对齐到阅读位置（2026-12-02 续二十二）

富文本没有行号，序列化文本也不是用户的文件。能对上的只有**文档顺序**：把每个顶层块自己的
文字拿去源码里找，命中就记行号；找不到的块在已命中的前后邻居之间插值，让一次失配只影响
它自己。在仓库自己的两篇文档上量：精确命中 100% / 99.6%，门限 `exact ≥ 98%` 写进了测试。

### 切文档不再重新载入 + 公式可编辑（2026-12-02 续二十三）

慢的不是绘制，是每次重新编译代码（每个 webview 的 origin 都是新 UUID，V8 code cache
永远不命中）。改为 `retainContextWhenHidden: true`，切回 0ms 重建；隐藏期间的外部改动靠
`onDidChangeViewState` 比对 `lastSynced` 补一次同步。KaTeX 与 lowlight 也改成用到才 `import()`。

### 删除图表 / 公式（2026-12-02 续二十四）

mermaid 节点的 `content: 'text*'` 意味着点击会落进内部文本，删掉文字后节点还在、围栏与
语言标记也还在。改法：单击 = 整块选中（`NodeSelection`），选中态加主题色描边让用户看得出
「现在删是删整块」，右键菜单也给「删除图表 / 删除公式」。删除用 `deleteSelection()`
而不是删文本。

### Mermaid 放大查看（2026-12-02 续二十五 ~ 续二十七）

`cursor: zoom-in` 从初始提交就在，但**从来没有实现过任何放大功能**——光标承诺了一个不存在
的动作。补上全窗口查看层（滚轮缩放以指针为锚点、拖动平移、双击复位、`Esc` 关闭）。

随后两轮修：**图比编辑器里还小** —— mermaid 的 SVG 是 `width="100%"` + 内联 `max-width`，
查看层删掉内联样式后百分比退化成 0；改成由 viewBox + 编辑器实测宽度共同决定。
**退出后位置漂移** —— 打开时改选区触发 `scrollIntoView`、关闭时 `focus()` 滚进视野、
删除后 `view.focus()`，三处全修，实测 `scrollTop` 零位移。

**注意**：用**合成事件**测拖动/双击会假阴性（`window` 上的监听收不到），必须用 CDP 真实输入。

### 提交前清理（2026-12-02 续二十八）

顺带修掉：`openSourceFor` 少 `await` 让「退回并排纯文本」的分支永远不可达；行内公式与块公式的
`markdownTokenizer.start` 同为 `$`，块 tokenizer 抢走了行内公式的位置。删掉一批死代码
（两处近 130 行的重复定义合并成 `createMathNode(variant)`）。`esbuild.mjs` 在非 watch 构建前
清空 `dist`（chunk 名带 hash，重建只增不删）。

### 安全审计（2026-12-02 续二十九）

威胁模型：`.md` 可能来自别人（同事、Git、下载）。新增 `svgSanitize.ts`（移除
`script/iframe/object/embed/foreignObject`、`on*` 属性、危险协议、含 `@import` 的 `<style>`，
**解析失败一律返回空串**）与 `imageNames.ts`（去路径、强制图片扩展名白名单）；图片粘贴
32MB 上限；链接只放行 http(s)/mailto/file；CSP 补齐 `object-src`/`frame-src`/`base-uri`/`form-action`。

同轮修：查看层的删除按钮点不动——遮罩把「按在图上以外」当点背景关闭，`mousedown` 先把
查看层（连同按钮）关掉。按钮区单独聚进 `.mle-diagram-chrome`。

### Mermaid 图里没有文字（2026-12-02 续三十一）

`svgSanitize` 移除 `<foreignObject>`，而 Mermaid **默认 `htmlLabels: true`**，把每个标签渲染成
`foreignObject` 里的 HTML——于是净化器把**图里所有文字**删掉，只剩空框。
**安全扫描看不到这个问题**，因为它检查的是「危险内容有没有被移除」，而不是「正常内容有没有
被误删」。修法：显式关掉 `htmlLabels`（全局与 `flowchart` 两处都要写，后者优先级更高）。

### 撤销跳回开头（2026-12-02 续三十二 / 续三十三）

`prosemirror-history` 用 `Selection.near(doc.resolve(被删范围末端))` 决定撤销后的选区，
整块删除时那个位置紧挨文档开头，undo 随后 `scrollIntoView()` 把视图拉到顶部。新增
`undoAnchor.ts`：删除前记住光标位置，撤销时用它覆盖 history 的选择。
**第二版仍跳** —— 因为 undo 已经调过 `scrollIntoView()`，还得**同时恢复 `.mle-host` 的
`scrollTop`**。真机实测：删除前 4812 → 删除后 4812 → 撤销后 4812。

### 工具栏 mousedown 焦点保护（2026-12-02 续三十四）

按按钮会把焦点移出 contenteditable，而 ProseMirror 的选区是从 DOM 同步来的，期间是否发生过
一次选区同步会决定命令作用在哪——正是「有时没反应」的典型来源。补上 `mousedown`
`preventDefault`（表格控制条早就有，格式按钮一直漏了）。

### 导出全居中 + 双击编辑失效（2026-12-02 续三十五）

`extractProfile` 会把样本段落的 `align` 也取众数，封面/落款居中文字一旦占多数，`body.align`
就成了 `center`，而 `applyProfile` 把它一次性 patch 进 `Normal`/`BodyText`/`FirstParagraph`，
**整篇导出都居中**。抽取端默认不取 `align`（只有标题与表格显式开启），应用端直接丢弃
`body.align`。

mermaid 双击出不来源码编辑：上一轮为「点图不退出放大」加的处理调了 `event.preventDefault()`，
**这会抑制浏览器合成 `dblclick`**。改成**延迟打开查看层**（300ms），`onDblClick` 里取消定时器。

### 探针固化（2026-12-02 续三十六）

一次性手写探针反复出错，而且错都记在案（heredoc 里现拼 JS 括号少一个；用正则断言 XML 把存在的
`Heading1` 判成不存在并写进变更日志；合成事件测真机交互给假阴性）。
新增 `scripts/probe/`（与不入库的 `scripts/tmp/` 分开），把「起浏览器 / 连 CDP / 解析 OOXML」
固化在 `lib.mjs`。五条防错约定写在 `scripts/probe/README.md`。
**验证探针真的能抓回归**：故意删掉 `onDblClick` 里的取消逻辑，探针立刻变红。

### 手敲块公式（2026-12-04 续三十七）

两条 `InputRule` 照抄上游，在手敲场景下都不可用：行内正则 `/\$(?!\$)([^$\n]+?)\$(?!\$)/g`
敲 `$$a=b$$` 时在第四个 `$` 就命中（开头的 `$` 是 `$$` 的第二个字符，`(?!\$)` 看的是它后面
不是前面），把输入吃掉了；块正则要求**五个** `$` 且锚在段落开头。改成扫描式判定前后是否
还有 `$` 跳过，块接受 `$$…$$` 与 `$$`+回车两种手势。替换后要把光标放到公式后面，
否则紧接着敲的字符会被当成「替换所选节点」。

### 图标换新稿（2026-12-04 续三十八）

`icon-256.png` 一度从仓库里被删掉（`package.json` 指向它，缺了图标就是空白），
而且不能靠 `git checkout` 找回——仓库里那一版内容还是上一版图标。
旧的出图脚本走 CDP `Page.captureScreenshot` 拿 base64，这次产出的 PNG **每一项结构检查都通过，
但 `createImageBitmap` 报 `InvalidStateError`**。换成 `chrome --headless --screenshot=<file>`
一步出图，并**真的解码一次**自检。

### 变更日志瘦身（2026-12-04 续三十九）

本文从 3500 行压到约 400 行：逐条只留「症状 → 根因 → 修法 → 教训」，删掉终端输出、
XML 片段、逐文件改动表（这些看 git 历史）与重复的测试计数。同时清掉两处粘进来试编辑器
用的临时内容（其中是两个与项目无关的流程图）、以及仓库里的内部业务痕迹。

### 三处联动：大纲 / 编辑区 / 源码区（2026-12-04 续四十）

**症状**：拖动编辑区滚到新章节，大纲的选中焦点不跟着更新。

**根因**：三处里只有一条链路存在——编辑区滚动 → `source.scroll` → 源码区。大纲从头到尾
没有被通知过：`TreeView.reveal` 在宿主里一次都没被调用；反过来滚源码区也不会动编辑区，
宿主没有订阅 `onDidChangeTextEditorVisibleRanges`。三处各说各话。

**修法**：把这条链路改成**一个输入、一次分发**。

- 渲染层只报一件事：视口顶部对应的行号（`viewport.line`）。宿主再看谁在听——源码区滚过去、
  大纲高亮过去——渲染层不必知道有几个跟随者。
- 反向也是对称的：滚源码区 → `reveal.line` → 编辑区滚过去（**只滚不改光标**，否则
  滚一下就等于改了一下），大纲同步更新。
- 宿主增设 `viewport.watch`：源码区没开、大纲也收起时，渲染层一个消息都不发。
  报告的粒度是「块」不是像素，所以同一个块内滚动天然静默。

**踩到的四个坑**：

1. **行号有两种口径。** 渲染区的块→行映射建在 `getMarkdown()` 上，而它**根本看不到
   front matter**；源码区与大纲说的是文件行。差 N 行的表现是「大纲高亮上一章」，
   且**只在有 front matter 的文档上出现**——规范文档几乎都有，所以这条错得又普遍又隐蔽。
   定成一条规矩：**跨进程只说文件行**，渲染层在出口加上 front matter 偏移、入口减掉，
   宿主一侧一次换算都不做。`linesAboveBody` 有测试钉住往返一致。
2. **两个面板互相同步必然要过滤回声。** `revealRange` 会触发它自己的
   `onDidChangeTextEditorVisibleRanges`，不认出来就是两个面板乒乓。记下「我刚请求的行」，
   下一帧 ±1 行内的回调算自己的回声丢掉。
3. **`TreeView.reveal` 需要对象同一性。** 它按元素引用走到根，所以 `getChildren` 必须
   **缓存并复用** item 对象，还得实现 `getParent`。每次返回新对象的话，`reveal` 会
   「成功但什么都没发生」。
4. **`refresh()` 不能无条件发事件。** 大纲现在每帧都可能被刷新，无条件 fire 会让高亮
   在滚动时闪；文档没变时刷新必须是静默 no-op。

**Why:** 用户的原话是「其实有三处焦点需要同步，1. 大纲章节，2. 渲染编辑区，3. 源码区，
任一个改变位置，其他需要对齐」。

**How to apply:** 再加跟随者时，接到 `ViewportHooks.additionalFollower` 与
`onViewportLine` 两个钩子里，不要在 provider 里直接引用树视图——树视图归 `index.ts`。
行号一律按文件行收发。

### 滚动时源码区一闪一闪、大纲不动（2026-12-07 续四十一）

上一版（续四十）把三处联动做成「渲染层报视口行 → 宿主分发」，但真机一滚就暴露两个
纯靠单元测试和宿主 smoke 看不出来的问题——两者的桩件都是**直接调 `postMessage`**，
看不到「真滚一下会不会触发上报」。

**症状一：源码区一闪一闪不跟进。** 滚动编辑区时每帧发一次 `revealRange`，而回声判定
只比对**最新**那一次请求的行号。某一帧的回声对上的是上一帧请求的行，于是被判成
「用户在滚源码区」，宿主反过来把编辑区推回去——两个面板互相推，看起来就是不停闪。
修法：把「刚请求过的行」记成**一段区间**（`paneRequested {min,max,at}`），落在区间内
且时间窗未过的回声一律认作自己的；同时同一行不重复 `revealRange`（没移动就没有重画
的理由）。

**症状二：大纲从头到尾不动。** 大綱高亮走的是 `viewport.line`，而这个行号取自
`posAtCoords(hostRect.top + 1)`。`.mle-host` 有 `padding: 1.5rem 2rem 4rem`，**滚动到
顶部时那一点落在内边距里**，`posAtCoords` 返回 null → 文档第一块从来没被上报过。
往下滚之后又能报了，于是表现成「大纲一开始不动、后来才偶尔动」。修法：探针点取
`max(hostRect.top + 1, contentRect.top + 1)`，落在内容里。

**教训**：这类 bug 的共性是「桩件比真机少一层」——smoke 里 `postMessage` 被直接调，
所以「上报会不会被触发」这一层根本没被测到。为此新增
[`scripts/probe/viewport-sync.mjs`](scripts/probe/viewport-sync.mjs)：起真 Chrome 加载
真产物、设真 `scrollTop`、看渲染层到底报了什么。它加上后立刻抓到了症状二。

**How to apply:** 改视口/滚动相关的逻辑，跑 `npm run build && npm run probe:viewport`；
只在宿主 smoke 里绿了不算数。

### 源码区跟不上编辑区（2026-12-07 续四十二）

大纲修好之后用户反馈：「大纲映射很流畅，但源码还是有点卡顿」。两个面板走的是同一条
`viewport.line`，差别只在**宿主对它做了什么**——大纲只在**章节变化**时 `reveal`，
而源码区被要求跟随**每一行**。

根因两条，都在宿主侧：

1. **每帧一次 `revealRange`。** 渲染层每个动画帧报一次，宿主就每个动画帧重画一次源码
   面板（60 次/秒）。而 `revealRange` 带平滑滚动动画，动画途中又来一次新的会**重启
   动画**，看起来就是抖。修法：加最小间隔 `PANE_REVEAL_MIN_INTERVAL_MS = 60`，首帧
   立即生效（leading edge），期间的请求合并成一次并落到**最新**行（trailing）。被丢掉
   的中间行没有代价——等面板画得出来时它们早就过时了。

2. **回声判定按行号匹配，天生漏两种情形。** 上一版用「落在刚请求过的行区间内」判自己
   的回声。但宿主自己移动面板时会产生的事件里，有两类行号根本对不上：
   - 平滑滚动会连着发一串**中间态**事件，只有最后一个才等于请求的行；
   - **文末**没法把目标行放到顶部（VS Code 不会滚过文档末尾），诚实回报的行号必然不同。
   
   这两类都被当成「用户在滚源码区」，宿主于是反推编辑区，两个面板互推。
   
   修法：不再猜行号，改成**「谁在驱动」**——我们自己移动面板时打一个时间戳
   （每次 reveal 刷新，所以一个窗口覆盖整段滚动手势），窗口内面板报什么一律不闻。
   用户真滚动是一串事件，丢开头一两个没有影响。

**教训**：两个跟随者走同一条消息，但它们的**节流需求完全不同**——大纲按「章节」变化，
源码区按「行」变化。把「谁来节流」这件事留在宿主侧、并让两个跟随者各自决定，比在渲染
层统一限流更准。另外「按值匹配自己的回声」永远会漏掉「值被夹取」和「动画中间态」，
判断**因果**（谁驱动的）比判断**结果**（行号是否相同）可靠。

**How to apply:** 宿主 smoke 现在钉住三条：同帧重复请求合并成一次且落到最新行；
我们驱动面板时它的可见范围事件不反推编辑区；时间窗过后用户滚动照常生效。

### 公式编辑对齐 mermaid，面板里加删除（2026-12-07 续四十三）

**用户诉求**：「数学公式修改的页面能否对齐 mermaid 修改」+「修改的面板里可以添加一个
删除，mermaid 也是」+「这样数学公式里就不需要选中了」。

原先两处手势不一致：mermaid 是**就地展开源码面板**（图在上、源码在下，工具条 + Esc +
完成），公式是**浮动输入框**（贴着光标弹出，确定/取消）。同一类操作（双击改源码）两条
不同的交互，用户每次都要重新认一遍。

**改法**：抽出一个共享模块 `extensions/sourceEdit.ts`，把「谁在编辑、Esc 关谁、工具条
长什么样」这三件两处都要有的事放在一份实现里。

- **块公式**：双击 → 公式下方就地展开面板（`textarea` + 工具条 + Esc + 完成 + 删除公式），
  与 mermaid 的源码区是同一套类名（`.is-editing/.is-preview`）与同一个 `.mle-source-bar`。
  面板里输入时**实时重排预览**，收起时写回节点（一次 `setNodeMarkup`，所以撤销是一步，
  不是每个字符一步）。
- **行内公式**：仍然走浮动输入框。它在句子里，就地撑开面板会把用户正在读的那一行挤走；
  浮动框同样带 完成 / 删除。
- **删除**：两处面板都加了删除按钮（图表「删除图表」、公式「删除公式」），删除色用
  error 色与「完成」分开。既然删除在手边，**单击选中整块**就没有意义了，一并去掉——
  单击不再改选区，用户只是看一眼公式时不会闪一次选中框。

**踩到的三个坑**：

1. **Esc 在 textarea 里到不了 ProseMirror 插件。** mermaid 的焦点在 contenteditable
   根上，插件收得到；公式的焦点在 `textarea`（面板的输入框）里，而输入框为了「别把
   LaTeX 打进文档」对每个键都 `stopPropagation`，Esc 就被自己吞了——面板只剩按钮能关。
   修法：在输入框自己的 keydown 里处理 Esc。
2. **收起时先翻标志位会把改动丢掉。** `setMode(false)` 先把 `editing` 置 false 再调
   `commit()`，而 `commit` 的守卫读的就是 `editing` —— 用户的编辑被静默丢弃。
   修法：进入前先捕获 `wasEditing`。
3. **登记表要按视图隔离。** 表是模块级的（键处理器必须如此），但一个 webview 里可以有
   不止一个 EditorView（自检用的 scratch 编辑器）。不隔离时，另一个视图里残留的登记项
   会被当成「用户正在看的那一个」，Esc 关错面板或干脆关不掉。修法：登记项记 `view`，
   Escape 只在本视图内找。

**新增探针** `scripts/probe/math-panel.mjs`（`npm run probe:math`）：jsdom 测不到布局与
真实 Esc 冒泡，这条链的错误全部表现成「点了没反应」。探针起真 Chrome，双击展开、改
LaTeX 看预览、Esc 收起重排、点删除看整块消失，并校验 mermaid 面板同样有删除按钮。
它当场抓到了坑 1（Esc 点了没收起）。

**How to apply:** 再加「双击改源码」的节点时，用 `sourceEdit.ts` 的 `buildSourceBar` +
登记表，不要各写一套；焦点若落在自己的输入控件里，Esc 必须由该控件自己处理。

### 源码区跟随精度：底本 + 块内插值（2026-12-07 续四十四）

**用户诉求**：「源码与渲染区的滚动同步能更精确些嘛」。先量后改——新增
`scripts/probe/scroll-precision.mjs`（`npm run probe:precision [文档]`），把精度拆成两个
误差源分别量，结果和当初的假设**不一样**：

**① 底本选错是主因，且随表格数量线性增长。** `sourceAnchors()` 在 `editor.getMarkdown()`
（渲染器自己的序列化）上做块→行的文字匹配，却把结果当作**文件行**交给宿主。
`sourceAnchor.ts` 的注释断言「与磁盘只差 front matter」——**这个断言是错的**：序列化器
每张表格前后各多插一个空行（实测 ≈2 行/表），还会重排单元格宽度、重写链接、给 `~`
加反斜杠。偏差异步于表格数，实测两篇：本仓 README（13 表）平均 |偏差| 13.3 行、最大 26；
一篇表格密集的长文档（3936 行、99 表）109.7 行、最大 228——源码区被停到离读者五分之一
篇文档的地方。

**② 块内粒度是次因。** 报告粒度只到「块」，块内滚动静默：一个跨几十行的表格会让源码区
整屏不动然后突然跳。按块高加权的平均落后量：README 4.7 行、那篇长文档 11.8 行。

**修法两条**（都不改协议方向，只改精度）：

- **底本换成文件自己的字节。** 宿主新增 `anchor.basis` 消息，把 `document.getText()` 推给
  渲染层。**不能走 `sync`**：`sync` 会重建文档、销毁所有 NodeView，正是打字路径上最不能
  做的事；`anchor.basis` 只换底本、不碰文档。发送时机三处——`updateViewportWatch` 打开
  跟随（**先于** `viewport.watch`，否则首次上报用的是旧底本）、每次写盘被接受之后、以及
  `init` 本身（它的 content 就是文件字节）。没人在跟随、或字节没变时不发（同一份字节
  重复推是每个按键突发一整篇文档的代价）。代价实测：13 KB 文档 0.005 ms/条、373 KB 文档
  0.25 ms/条（只算解码与失效缓存；随后那一帧的映射重算约 15 ms，但那本来就是编辑后必然
  要付的一次）。
- **块内按比例插值。** `topVisibleSourceLine` 用该块 DOM 高度的比例，映射到它源码跨度的
  同一比例；反方向 `reveal.line` 用同一套比例（`sourceLineToSpot` 返回 fraction）。
  两个方向必须同比例，否则互为镜像的两个操作会互相拉扯。「块跨 N 行、块内走 p」
  → 行号 = 块首 + p × N，落在同一行则静默（不到半行不发消息），抖动仍然为零。

**实测**（`npm run probe:precision`，改前 → 改后）：

| 文档 | 底本偏差 | 块内往返残差 |
|---|---|---|
| README（13 表） | 13.26 → 0.38 行 | — → 0.17 行 |
| 表格密集的长文档（3936 行 / 99 表） | 109.69 → 0.32 行 | — → 0.00 行 |
| 合成文档（代码块+表格+列表） | 3.27 → 0.28 行 | — → 0.00 行 |

**探针口径**（写下来，否则下次又会拿错东西当真值）：真值只能取「文字在文件里**唯一**
命中的块」——那必然是单行块。块内已经插值，所以不能拿采样点直接比块首行；改成把块内
采样点对 `fraction` 做**最小二乘**，**截距**才是块首行。块内插值本身没有独立真值
（「代码块第三行该落在屏幕哪」是取舍不是事实），所以量可观测的两件事：长块内行号是否
在推进、以及 `reveal.line N` 之后报回来的是不是 N。

**教训**：`test/sourceAnchor.test.mjs` 一直是 100% 精确、从没红过，因为它拿**原始 body**
当底本——那正是产品**没有**用的那个底本。测试与产品喂了不同的输入，映射算法本身没错，
错的是坐标系。凡「富文本 → 源码位置」的映射，先问一句：**底本与目标是不是同一份字节**。

**How to apply:** 改视口/滚动相关逻辑，跑 `npm run build && npm run probe:precision`；
只在宿主 smoke 里绿了不算数（smoke 的 `postMessage` 是直接调用的，看不到真布局）。

### 查找替换 + 源码面板的编辑功能（2026-12-08 续四十五 ~ 续四十八）

用户一次报了三件事，加上两条界面要求。前两件是**真 bug**，第三件是缺失功能。

**① 文档没有搜索和替换。** VS Code 的查找框只服务文本编辑器；自定义编辑器是 webview，
`registerCustomEditorProvider` 的 options 里根本没有 `enableFindWidget`（1.90 的类型定义
只有 `retainContextWhenHidden` / `supportsMultipleEditorsPerDocument`），没有开关可拨。
所以面板自己画（`webview/searchPanel.ts`）：编辑区右上角、`Ctrl+F` / `Ctrl+H`、`3/17`
计数、`Aa` / `W` / `.*` 三开关、替换可一次撤销。

动手前先**实测了键能不能到达**（`scripts/probe/search-panel.mjs` 的前三条）：Ctrl+F /
Ctrl+H **能**进渲染层的 keydown，不像 `Ctrl+.` 那样被工作台认领 —— 所以不需要走宿主
keybinding 转发那条路。这一步省掉了一整套本来会白写的宿主侧代码。

搜索不查 DOM，而是把文档拍平成「字符 → 文档位置」的索引（`webview/searchIndex.ts`）：
查 DOM 会把 mermaid 预览里的 SVG 文字、`[toc]` 列表、表格控制条一起搜进来。跨块的命中
（「文档」接「内容」被当成一个短语）直接丢掉 —— 替换它会把两段合成一段，那是用户没要求
的结构性改动。

**教训**：`\b` 是相对 `\w` = `[A-Za-z0-9_]` 定义的。`\b范围\b` 对中文**永远不匹配**
（两个汉字之间没有词边界），所以「全词」开关对中文查询必须原样放行，否则它会把一篇好
文档报成「无结果」。中文本来也没有空格分词。

**② mermaid 编辑框里打一个字就跳到结尾。** 根因是渲染失败分支：图语法非法时
`catch` 里调 `setMode(true)` 展开源码，而 `setMode(true)` 里有
`setTextSelection(pos + nodeSize - 1)` —— 那是**源码末尾**。改源码的绝大多数中间状态都是
语法非法的，于是「每敲一下光标就飞到结尾」。修法：只在**状态真的从预览变成编辑**时才搬
光标（`wasEditing` 守卫）。

**③ 编辑框里不能输入 Tab。** contenteditable 的默认 Tab 是「焦点移到下一个可聚焦元素」，
在 mermaid 面板里那个元素就是「完成」按钮 —— 实测 `activeElement` 变成 `mle-source-done`、
源码一个字没改。公式面板的 textarea 同样会把 Tab 送给下一个控件。修法：两个面板都认领
Tab / Shift+Tab（`webview/sourceIndent.ts` 出算术，`sourcePanelKeys.ts` 接到编辑器上）。

插入的是**空格，不是制表符**（用户后续要求：「mermaid 编辑时，缩进其实不是 tab 是空格，
把 tab 默认替换成缩进的空格数，这样编辑时比较方便对齐，免得打多个空格」）。制表符会跳到
下一个制表位，要把标签对齐到某个节点下面就得自己数格子；整数个空格才数得清。实测
mermaid 12 两种都接受，所以这是纯粹的「文件里该长什么样」取舍 —— 而图自己的源码本来就是
用空格写的。

宽度只存**一处**（`sourceIndent.ts` 的 `indentWidthFor`，两个面板、Tab 的两个方向都问它）：
一次 Tab+Shift+Tab 往返必须回到原处，那正是「两份手写实现分叉」的形状。反缩进优先吃掉
**一个制表符**（无论宽度是几，一个制表符就是一个层级），旧文档里的 `\t` 缩进因此照样删得掉。
（宽度一开始是个设置项 `mdman.mermaid.indentSize`，下一节把它换成了「看这张图自己用什么」。）

顺手修掉同一条路径上的另一个 bug：**源码中间按回车，源码一个字没变、图却报错了**。
ProseMirror 的默认 Enter 会把当前文本块**切开**，mermaid 节点被切成两块、第二块掉到围栏
外。`stopEvent` 挡不住它 —— Enter 的 target 是 contenteditable 根（`view.dom`），也就是
`eventBelongsToView` 那个循环的终点。

「把原生换行还给浏览器」**试过，更糟**：contenteditable 的原生 Enter 会切开文本节点并塞一个
`<br>`，ProseMirror 的 DOM observer 再把那个形状读回成文档改动。实测（源码 22 字符、光标在
行中）：文本变成 `flowchart LR\n flowchart LR\n \n A --> B` —— 整段被复制了一遍，`<br>` 变成了
空行（子节点 `[14, BR, 23]`）。所以 Enter 由扩展自己处理，就是插一个 `\n` —— 源码里的换行
本来也就是这个字符，节点内容是 `text*`，不涉及任何结构改动。

**④ 大纲的两处界面要求。** 去掉每级一个 codicon（层级本来就由缩进与折叠箭头表达）；标题
文字按 CommonMark 展开反斜杠转义显示 —— `## 1\. 范围` 在富文本视图里是「1. 范围」，大纲
里却是「1\. 范围」，同一个标题在一个窗口里两种读法。`Heading.text` 仍是**原始源码行**，
因为 `[toc]` 的锚点 slug 与导出时的「已带编号」判断认的都是文件里的字节；变的只是显示层。

**教训**（这一条值得单独记）：`unescapeHeadingText` 只吃 ASCII 标点前的反斜杠。图省事写成
`\\(.)` 会把 `C:\Users` 吃成 `C:Users` —— CommonMark 规定反斜杠只转义标点，路径里的反斜杠
是字面字符。

**探针**：新增 `scripts/probe/search-panel.mjs`（`npm run probe:search`），一次浏览器里
跑完「面板开关 / 计数 / 高亮 / 跳命中 / Tab 与 Shift+Tab 往返 / 渲染失败不搬光标 /
mermaid 吃空格也吃制表符」等十一组用例。**写这个探针时又踩了一次冷启动**：每个用例起一个
浏览器时，8 秒窗口不够，两次运行给出了**互相矛盾**的结论；改成一篇文档里逐块验证才稳定。
第二个浏览器里直接 `evaluate` 也拿到过 `undefined` —— 入口模块还没执行完，得先 `waitFor`
编辑器挂载。

**探针也会错**，这一轮错了两次，两次都伪装成产品 bug：给 `keyName()` 喂自制对象（于是每条
都归一化成裸键、报「binding=(无)」）；以及用 `{ shift: true }` 当 CDP 的修饰键（那个 API
只认位掩码 `8`，于是 Shift+Tab 实际发出去的是裸 Tab、又缩进了两格）。两次的读数都很像
「功能坏了」，区别在于前者与产品无关、后者是探针自己按错了键。

**How to apply:** 改面板相关逻辑，跑 `npm run build && npm run probe:search`；纯算术
（`searchQuery` / `searchIndex` / `sourceIndent`）另有 `node --test` 覆盖，跑得快得多。

### `isActive` 的对象形式在 TipTap 3 里是静默失效的（2026-12-09 续四十九）

**用户诉求**：「Ctrl+- 降低标题级别没有生效」。

根因不在那个命令，而在它**先问的那句话**。`headingLevel()` 用
`editor.isActive({ heading: { level } })` 取当前级别，而 TipTap 3 的 `isActive`
签名是 `(name, attributes)`，实现里第一行就是：

```js
if (!name) return isNodeActive(state, null, attributes) || isMarkActive(state, null, attributes);
```

单对象形式进去时 `name` 是 `null`，于是 `{ heading: { level: n } }` 被当成**属性包**，
去匹配任意类型节点上名为 `heading` 的属性 —— 没有节点有这种属性，**恒为 false**。
实测：同一个光标位置，单对象形式六种级别全
`false`，两参形式恰好命中真实级别。

失败形状值得记：命令**被调用、按键被消费、什么都没改**。`Ctrl+=` / `Ctrl+-` 两条
都先问这句，于是两条一起变成空操作；同一句还让工具栏的 H1/H2/H3 按钮永远不亮。
`dispatchShortcut` 里那个 `try/catch` 也帮了倒忙：它把抛异常变成「已消费」，所以
任何在此路径上炸掉的东西看起来都只是「按了没反应」。

修法：`isActive('heading', { level })`。查了一遍全仓，同一类写法只有这两处
（`shortcuts.ts` 的 `headingLevel`、`main.ts` 的 `tbHeading`），已全部改成两参形式。

**顺带抓到的第二个静默失效**：`Ctrl+]` / `Ctrl[` 的守卫写的是
`editor.isActive('list')` —— schema 里**没有**名为 `list` 的节点（只有
`bulletList` / `orderedList` / `taskList` 与 `listItem`）。`isActive` 对未知名字返回
false 且不报错，所以两个缩进键同样是空操作；而 `sinkListItem`/`liftListItem` 本来
就在问 `listItem`，只有守卫用错了名字。改成 `isActive('listItem')` 后两条都通。

**教训**：`isActive` 的假阴性**不带任何错误**。凡是「按了没反应」的键，先量
`isActive` 到底说了什么，再怀疑命令本身。另外：全选式测试测不出这个 bug —— 全选时
选区覆盖整篇，守卫恒不成立，命令会走「不是标题 → 设成 H1」那条分支而"看起来成功"。
所以回归测试必须把光标**放进标题里**（`test/shortcuts.test.mjs` 新增的两条）。

**How to apply:** 改这一类守卫，跑 `node --test test/shortcuts.test.mjs`；
新写 `isActive` 一律用两参形式 `isActive('name', { attrs })`，不要用单对象形式。

### 缩进宽度自己看出来，设置项撤掉；Tab 在空行上不再空转（2026-12-09 续五十）

用户先报一条真 bug，再提一个更好的做法，两条都落在这里。

**① 新起一行按 Tab 没反应。** 上一节把 Tab 接上了，但 `indentLines` 刻意跳过**空行**
（「空行不留行尾空白」）。而**回车新起的那一行正是空行** —— 于是最常按 Tab 的时刻恰好
一次都不生效：源码一个字节没变，按键还被吃掉（所以连「Tab 跳走了」这个线索都没有，看
起来就是「按了没反应」）。原注释里的理由是「不留行尾空白」，但它其实只对**多行选区**成
立：光标落在一行上时，用户正要在这行打字，缩进不是残留而是本意。判据因此是
`from === to`（光标 vs 有选区），不是「行是否为空」。

（这一条后来被 ③ 取代了大半：回车自己就把缩进带过来了，所以「回车再 Tab」不再是必经
路径。空行上的 Tab 仍然要修 —— 手动清空一行、或想把继承来的缩进再加一层时都会用到。）

**② 宽度不再是个设置，改成看这张图自己用什么。** 用户的原话：「mermaid 里面第一行其实是
这个图的类型，一般是顶格，第二行自动缩进，所以其实可以看出来当前 mermaid 的缩进多少空格…
如果不能识别的情况下，默认 2 个空格，这样少敲空格次数。这样是不是比刚才的固定默认值更好。」
是更好，所以 `mdman.mermaid.indentSize`、`configureIndentSize` 与渲染层选项里的
`mermaidIndentSize` 全部删掉（`sourceIndent.ts` 的模块状态也随之消失）—— 一个能盖住文件
实际写法的设置项，除了「设置说 2、行为是 4」这类对不上之外什么也没换来。

读法就是用户说的：**最小的正缩进**是一个层级（更深的行是同一个单位重复）。三条不算证据：
**制表符**（宽度属于编辑器不属于文件）、**只有空白的行**、**超过 8 格的缩进**（更像手工
对齐的续行）。

**正在编辑的那些行也不算证据** —— 这一条不是洁癖，是往返无损的前提。若把光标所在行也当
依据，Tab 会把自己上一笔读回来：`flowchart LR` / `  A --> B` 连按 Tab 会走 2 → 4 → 8，
而一次 Tab+Shift+Tab 不再回到 2 而是删掉 4（实测）。排除之后答案只由「这次不会碰到的行」
决定，改前改后同一个数，往返才成立。代价是一张**只有一行缩进**的图读不出宽度、退回默认
2 —— 这恰好就是用户要的那条「不能识别就默认 2」。

**③ 回车换行继承上一行的缩进。** 用户接着提：「其实可以再智能点，回车换行时，继承上一行
的缩进」。复制的必须是**这一行自己的前导空白**，不是「一个层级」：上一行可能本来就在两层
里（`subgraph` / `loop` 体内），加一层会得到比上一行浅的新行 —— 而用户要的是「接着上一行
写」。同理，一个用制表符缩进的旧文件，新行也跟着用制表符。光标在行中间时也复制整行缩进
（不按列切）：否则 Enter 的行为会随「你在这行哪个位置按的」变脸。

两个面板共用这一个键。mermaid 那边本来就得自己插换行（PM 的默认 Enter 会切开文本块），
公式的 `textarea` 本来可以用原生 Enter —— 但它**没有缩进**，而且原生 Enter 看不见「这一行
用几格」这件事。所以两边都走 `newlineIndentAt` + `insertTextAt`：同一个手势在两处给同一个
结果，而公式那边走 `applyPatchToField`（`execCommand`），Ctrl+Z 仍然撤得掉。

**④ 中文输入法确认候选词的 Enter 不能被当成换行。** 顺手查出来的：面板认领 Enter 之后，
在源码里用拼音打字、按 Enter 选词，会**一边确认候选、一边插进一个换行**（Esc 那一条更糟，
它还会把面板关掉）。判据是 `event.isComposing`。

**这里有个坑，量出来了才敢写**：光看 `event.isComposing` 不够。ProseMirror 自己是用
`view.composing`（由 `compositionstart` 置位）来挡住组字期间的按键的，两个信号可以只来一个。
实测（`scripts/tmp` 里的一次性探针）：只给事件加 `isComposing`、不派发 `compositionstart`，
本扩展确实放行了，**但 PM 的默认 Enter 照样把文本块切开**（源码变成 `flowchart LR\n\n  A --> B`）
—— 「我不管了」并不等于「什么都没发生」。补上 `view.composing` 之后两个处理器都不动，源码
字节不变。所以 mermaid 那边两个信号都读；公式是真正的 `textarea`，浏览器自己会在事件上带
`isComposing`，一个就够。

**这一轮暴露的一件事**：`Shift+Tab` 那条测试立刻就红了 —— 第一版 `indentWidthFor` 只收
文本、不收选区，识别逻辑与往返无损是同一件事的两面。所以测试里那几条「宽度取自别的行」
不是补充说明，而是这个函数的**规格**：它必须知道自己在改哪几行。

**How to apply:** 改缩进算术跑 `node --test test/sourceIndent.test.mjs
test/sourcePanelKeys.test.mjs test/math.test.mjs`；改面板按键与真实按键路径跑
`npm run build && npm run probe:search`。再加同类源码面板时复用 `indentWidthFor` 与
`newlineIndentAt`，不要在面板里另写一套缩进识别。

### 导出偶发「没能量到 SVG 尺寸」：导航与读取的竞态（2026-12-09 续五十一）

**用户报**：「导出 docx 失败，提示不让缺图文档溜出去」。那条提示来自
`md2docx.mjs:179`（mermaid 渲染失败就中止），所以问题在 `render-mermaid.mjs`。

复现：拿用户那份 23 张图的文档连跑，**约每 10 次有 1 次**整篇导出中止，报
「没能量到 SVG 尺寸（mermaid 语法或渲染失败）」—— 而那张图单独渲染得好好的。
挂上探针抓到真凶：**`navigateTo` 在 `Page.navigate` 之后立刻读 `#probe`，而那一下
`Page.navigate` 只保证「开始导航」，不保证「新文档已解析」**。

两种落空都会发生：读到**上一页**（`#probe` 里还是上一张图的结果），或读到**尚未解析**
的文档（`document.getElementById('probe')` 是 null）。后者尤其阴：CDP 把**抛出的异常**
放在 `exceptionDetails` 里、而不是协议错误，所以 promise 照常 resolve，`r.result.value`
是 `undefined`；老代码的 `r.result.value || ''` 把它变成 `''`，`'' !== 'PENDING'` 于是
**第 0 次循环就当作结果返回**，调用方拿空字符串去 match `SIZE:`，报了一个从没等过的
「渲染失败」。实测读数：`exit at i=0 reads={"exc":true} text=""`。

修法：给每一页一个 **token**，写进 probe 时带上；只认带**本次** token 的读数。旧页
（token 不匹配）与未解析页（抛异常）都会让循环继续等，而不是被当成答案。顺带两处：
探针读取加 `?.` 与 `exceptionDetails` 守卫；**截图前那一遍导航的结果不再丢弃** ——
截图取的是「当下加载着的那一页」，若那一刻上一页还在，就会把 A 图的像素配到 B 图的围栏上
（静默串图，比报错难查得多），所以现在它也必须等到自己的 token，没就绪就跳过。

**验证**：改前 19 次里 3 次假失败 → 改后 10 次全过；**产出与改前的正常轮次逐字节相同**
（23/23 sha256 相等）—— 改的是「等」，不是像素。端到端 `md2docx` 一次通过，报告
`blocks/rendered/images = 23/23/23，failed=[]`，`opcx.media=23`。

**教训**：CDP 的 `Runtime.evaluate` 抛异常**不是** reject。任何
`(await send(...)).result.value` 都必须先问 `exceptionDetails`，否则「脚本没跑成」会被
读成「脚本返回了 undefined/空」—— 与这一仓库其他静默失败同型。

**How to apply:** 改这条管线跑真文档，一次不够（1/10 的概率，单次绿说明不了什么）；
一次性探针别留在 `scripts/`（这次用完已删）。

### 死码清理与四处重复合并（2026-12-10 续五十二）

用户问「能不能重构减 1/5」。先量再答：**src + docx 管线共 19,403 行，其中代码 12,560、
注释 5,403（28%）**。要减 1/5 就得删掉全部注释的 58% —— 而注释是这个仓库的承重墙，
CHANGELOG 顶上那句「只保留为什么这么做和结论，逐条实现细节看代码注释」就是靠它成立的。
所以按「安全可减」做，不做行数表演。

两次独立测量都指向「没有大块重复」：全仓**逐字出现在两个以上文件的 45 字符以上代码行
只有 32 行**；另跑一遍独立审计的结论是「realistic net savings 约 70–90 行，不到 1%」。
最终落地六条：

**① 五个死函数**（全仓零引用，逐个 grep 过 src / test / scripts）：`isTocText`（与
`markdownTokenizer` 里那条正则重复，而那条才是真正生效的）、`hasFrontMatter`
（`splitFrontMatter` 已够用）、`mathEscapePlugin`（`sourceEditEscapePlugin` 的三行别名，
节点本就直接注册后者）、`outlineDepth`（树视图改层级后没人再调），以及 `outline.ts` 里
那一行 re-export。`deactivate` 保留：那是 VS Code 的模块契约，删掉是错的。

**② provider 三个自检方法合成一个 `runSelfTest<T>`**：三份 11 行骨架逐字相同（连
`no ready MDMan view for this document` 这条错误文案都一样），只剩 prefix /
消息构造 / waiters / 读哪个字段 / 超时不同 —— 这些正好是参数。泛型让 `resolve` 不必再
`as never`。

**③ main.ts 三处离屏 scratch editor 合成 `scratchEditor(withHost)`**：五行样板逐字复制
三份；`withHost=false` 给按键自检（它只派发 keydown，不需要宿主桥）。

**④ 活动标签页取 URI 合成 `activeTabUri()`**：`index.ts` 里 `diagnostics` 与
`quickFixSpelling` 两处逐字相同，加上 `activeMarkdownDocument` 共三份。

**⑤ provider 两条拒绝分支合成 `refuseInTextEditor(panel, uri, message)`**：两条的
「警告 + 在文本编辑器中打开」五行块逐字相同，只有文案不同。

**⑥ `EXT_BY_MIME` 收进 `shared/protocol.ts`**：`extension/imageNames.ts` 与
`webview/main.ts` 各存一份逐字相同的表，而这张表决定「磁盘上那个文件的扩展名」——
两边不一致就是「扩展名与字节不符」的文件。放 `shared` 是因为 `imageNames.ts` import 了
Node 的 `path`，webview 包不能沾它。

验证：typecheck 干净；**541 个测试 + 宿主 smoke 全绿**；改动规模 `+160 -153`，
**代码行净减 24**。

**为什么行数只降这么点**：这不是失败，是仓库本来就干净。`createId` / `sameText` /
`splitFrontMatter` / `sourceEdit` / `sourceIndent` / `TABLE_ACTIONS` / `docKey` 这些单一
真相源早就在了 —— 换句话说，**没有 1/5 的空间，而这个结论本身比省下的 24 行更值钱**：
它说明该做的是别把注释当负债。

**How to apply:** 再问「能不能减一半代码」时，先数一遍「45 字符以上、跨文件逐字重复」
的代码行 —— 比读代码快得多，也直接给出上界。

### main.ts 拆出自检：200 行诊断代码移出产品入口（2026-12-10 续五十三）

上一节的评估结论是「`main.ts` 是唯一真正需要动的结构问题」。动的是**最有理由动的部分**：
三个自检（typing / keys / mermaid）共 200 行，产品路径一次都不调用它们 —— 只有
`npm run test:integration` 经宿主命令会走到。

拆成 `webview/selfTests.ts`，三件事：

**① 依赖注入，不反向 import。** `selfTests.ts` 需要 `createEditor`、当前 `options` 和
`hostBridge`。直接 `import` `main.ts` 会让产品入口变成被依赖方（还会形成循环），所以改成
入口传一个 `SelfTestDeps`：`{ post, options, host }`。这样 `main.ts` 一个符号都不用导出。

**② 懒加载。** 消息分支改成 `import('./selfTests').then(...)`。实测产物里它变成独立的
`chunk-selfTests-*.js`，**入口从 645 KB 降到 52 KB + 一个静态 chunk（合计 642 KB，与拆之前
基本持平）** —— 收益不是首屏变小，而是「诊断代码不进入口模块的解析与执行路径」，而且普通
用户永远不会下载它。这和仓库里 mermaid / katex / lowlight / 词典的懒加载是同一条理由。

**③ 一个既有的小毛病顺手修掉。** `main.ts` 里有一段孤立注释：`Typing self-test.` 的 JSDoc
后面紧贴着 `scratchEditor` 的 JSDoc，两个 `/** */` 连在一起、前一个什么都不说明。拆出去时
它自然消失了。

验证：`npm run typecheck` 干净；**541 个测试 + 宿主 smoke 全绿**；`npm run probe:search`
（真 Chrome、真按键）全部满足 —— 这一条尤其要跑，因为自检的懒加载改的正是消息分支。

`main.ts` 从 2,070 行降到 1,879 行。

**How to apply:** 继续拆 `main.ts` 时沿用这个形状 —— **先找「产品不调、只有测试调」的
那块移走**（收益确定、风险最低），再考虑按消息域拆 `hostMessages.ts`。不要为了行数把
`main.ts` 里真正共享的模块级状态（`options` / `editor` / `sync` / `hostBridge`）也往后搬：
那些搬出去就得造一个全局上下文对象，耦合反而更重。

### 图片管线拆出 main.ts（2026-12-10 续五十四）

上一节说「继续拆要按耦合从低到高」：这一节拆的是**唯一还够资格的那块**。

`main.ts` 里图片粘贴/拖拽那一整套（`pendingImages` / `fileToBase64` / `insertImageFile` /
`dropPosition` / paste 与 drop 两个监听 / `handleImageSaved`）共 90 行，移进
`webview/imagePipeline.ts`。和自检那次同一个形状：**依赖注入，不反向 import** ——
`createImagePipeline({ editor, post, outOfSync })`，`main.ts` 照样一个符号都不用导出。
唯一的状态 `pendingImages` 本来就是它私有的，搬走不需要造任何共享上下文。

**为什么不拆消息 switch（上一节问的那个）**：它 99 行里 87 行是代码，但里面有 **6 处写**
模块级状态（`options` / `documentVersion` / `viewportWatch` / `lastPostedLine`），而这些状态
**被 `main.ts` 里 30 多个函数读**。拆出去要么加一层 setter 间接，要么造一个 `HostContext`
全局对象 —— 后者正是这一轮一直在避免的东西。**少 87 行、多一个跨文件共享对象，是变重不是
变轻**，所以不做。

**还剩什么**：`createMathNode`（371 行）与 mermaid 的 `addNodeView`（322 行）都是闭包工厂，
读起来要一路展开；两者共享的只有 `sourceEdit.ts` 那套登记表（已经在共用）。它们**不是重复**，
是各自的内聚逻辑，硬拆只会把闭包捕获的变量变成参数列表。判断是**不动**。

`main.ts` 从 1,879 行降到 1,815 行；累计三笔（1a6dcec / 85b7a2e / 本节）从 2,070 降到 1,815。

验证：typecheck 干净；**541 个测试 + 宿主 smoke 全绿**；`npm run probe:search` 全部满足。

### 一个文档两个窗格：关掉哪个都不丢内容，宿主保存前先等渲染器（2026-12-11 续五十五）

用户报的：「富文本框和源码框是两个编辑器，关掉其中一个会问我保不保存；点不保存，
另一个框里的内容就没了。」

**① 根因是「两个标签页、一个 TextDocument」。** VS Code 的保存询问是**按标签页**问
的，而这两页共享同一个缓冲区 —— 对其中一页回答「不保存」，回滚的是**共享缓冲区**，
所以留在屏幕上的那一页也跟着空了。这不是渲染器的 bug，谁也没写错内容。

**② 规则：还有一个编辑器在，就静默保存；只剩最后一个，交给 VS Code 自己问。** 
`panel.onDidDispose` 与源码窗格关闭监听都调 `persistIfStillShown`：还有别的标签页 → 
`document.save()`，关一个窗格不该是一次关于文件的决定；这是最后一个 → 什么都不做，
原生询问就是提醒。未命名缓冲区（`scheme !== file`）跳过：`save()` 会为每次切窗格弹
系统另存对话框，而内容本来就在共享缓冲区里。

**③ 宿主保存前必须先问渲染器要回它手里的字节。** 渲染器有最多 400 ms 的防抖窗口，
那段时间的按键**只存在于 webview 里**；`coordinator.flush()` 只等「已经发出去的编辑」，
对还没发的防抖毫无办法。所以新增 `save.flush` / `save.flushed` 一对消息：宿主先
`askRendererFlush`（按 requestId 等 ack，1 s 上限，卡死的渲染器不能把保存拖死），
再排空编辑队列。渲染器侧 `flushForHost` 只在 `pending`、`timer`、`dirtyWhilePending` 
**全部清空**时才回调 —— 和渲染器自己 Ctrl+S 走的判据是同一个。

**④ 渲染器在离开视线时就主动交出去。** `blur` / `pagehide` / 
`visibilitychange(hidden)` 三处都调 `flushForHost`。只有 `beforeunload` 不够：正在关闭
的 webview 的消息不保证送达，而 `blur` 在标签页隐藏或销毁之前一定先到。

**⑤ 顺手修掉一个白等一轮的逻辑。** `flush("save-policy")` 从前会在「已有编辑在飞」
时把 `dirtyWhilePending` 置位，于是每次宿主 flush 都要多一轮「再发一遍同样的内容」。
那个标记本来就由 `markDirty` 在**文档真的变了**时置位，这里不该重复置；去掉之后
Ctrl+S 与关闭窗格都少一次往返回合。

验证：typecheck 干净；**551 个测试 + 宿主 smoke 全绿**。新增 `test/syncFlush.test.mjs` 
6 条（空闲立即回调、防抖内容立即推出且确认后才回调、两个等待者都不丢、被拒后不把宿主
卡死、渲染器 Ctrl+S 仍是排空后才请求保存），以及宿主 smoke 里一条 `save.flush` 全链
（先要字节、requestId 对不上不算数、隐藏的 webview 不发）。

### 模板分两套库：全局默认、项目随仓库；同名项目优先（2026-12-11 续五十六）

用户提的：「新建模板默认放全局，也可以在项目里建；导出时两套都列出来。」

**① 两套库，各答一个问题。** 全局库（扩展 globalStorage 下的 `.mdman/templates`）回答
「这台机器上所有项目共用什么」—— 公司页眉页脚在每个仓库里都是同一套，从前每开一个工作区
都要重抽一次，这正是用户报的重复劳动。项目库（工作区里的 `.mdman/templates`）回答「这个
仓库自带什么风格」—— 它跟文档一起进 git，团队改一次全员生效。目录规则抽进新文件
`src/extension/templateLocations.ts` 并导出给单测；旧设置 `mdman.docx.templateFolder` 保留为
**项目库**目录名，老工作区的模板原样还能用。

**② 同名时项目库优先，而且要**说出来**。** 合并清单只列一份，取项目库那份：仓库里提交的
模板是**为这个项目写的**，机器上那份只是「没更具体的东西时」的后备；反过来（全局优先）会让
同事提交的样式被某个更早的全局副本悄悄盖掉。但「挡住一个文件」不能瞒着用户，所以
`shadowedTemplateNames` 单独报出来，对话框与管理命令都会明说「全局库里同名但未列出」。

**③ 模板身份从名字变成 `scope:name`。** 从前「删除」按名字找文件 —— 两套库里有同名模板时，
它可能删掉用户**没有在看的**那份。现在下拉框的 value、删除动作、新建后自动选中，全部走
`scope:name`；`parseTemplateKey` 在宿主侧重新校验名字（它最终会变成文件名，`../evil` 必须
挡在这里），不接受没经过校验的 key。

**④ 新建模板要问「保存到哪」，默认全局。** 对话框的新建步骤多一行单选；没有打开工作区时
「项目」是禁用的（不拿全局库冒充项目库）。名字冲突**只拒绝一个方向**：往**全局**库写一个
已被项目库占用的名字 → 拒绝并说明（合并时它永远轮不到，等于造一个看不见也删不掉的文件）；
往**项目**库写一个与全局同名的模板 → 允许，那正是「项目库优先」的用法。同一套库里重名仍然
是覆盖，照旧弹模态确认（会连 `.page` sidecar 一起替换）。

**顺带修掉的既有缺陷（smoke 里一直静默跳过）**：`smoke-host.mjs` 里那条「新建模板全链路」
用 md2docx 造源 docx 时没有传 `--no-style`，而管线在没有同名 `.style.json` 时**直接退出**，
于是它每次都 `SKIP 造不出源 docx` —— 这条全链路其实很久没跑过了。补上 `--no-style` 后
真跑通。**这是第二次遇到「测试自己把失败读成跳过」**，和探针那条假中止同型：跳过不是通过。

验证：typecheck 干净；**551 个测试 + 宿主 smoke 全绿**；新增 10 条测试（`test/docxCore.test.mjs` 里两套库的落点、合并优先级与 key 校验 2 条，`test/exportDialog.test.mjs` 里「保存到」单选与无工作区回落 2 条，`test/syncFlush.test.mjs` 6 条）。

### 设置项与快捷键审计：三个假选项、两个静默空操作（2026-12-14 续五十七）

用户问：「检查设置项是否有真的意义，比如旧的快捷键开关，没有第二种快捷方式了吧？
检查快捷键是否有真的意义和实现，没用的删除。」逐条查完，结论是**三个设置值根本没有
实现，两个快捷键是静默空操作**。

**① 旧的快捷键开关删掉。** 它的说明写着「关掉则回到 TipTap 默认与 VS Code
键位」，实测不成立：关掉之后只剩编辑器自带的 Ctrl+B / I / U / E（其中 Ctrl+E 还是
TipTap 自己的行内代码），Ctrl+1~6、Ctrl+Shift+Q、Ctrl+/ 等**全部变成空操作** ——
webview 是按键孤岛，自定义绑定停用后这些键不会「落到 VS Code」，而是谁都不管。
既然本扩展只有一套键位、关掉只有一个「全都没有」的结果，这个开关就是纯负债：删掉选项、
连同 `EditorOptions` 里的旧开关字段、`editor.ts` 里的短路分支、探针里的占位字段一起删。

**② `mdman.mermaid.look` 的枚举里两个值不存在。** mermaid 12 的 `LOOKS` 集合是
`classic` / `handDrawn` / `neo`，而枚举里写的是 `classic` / `neo` / `neobrutalism` /
`redux` —— 后两个 mermaid 不认识，`readAppearance` 会把它判成不可用并**静默回落到默认**。
选了它们看起来就是「设置没生效」。已按 mermaid 的真实取值改正，补上真正存在的
`handDrawn`（rough.js 手绘），并把类型里的 `neobrutalism` / `redux` 一并去掉。

**③ `mdman.docx.numbering` 的 `ask` 删掉。** 说明写「ask=每次导出前问」，但全仓没有
任何一处读这个值去弹询问 —— 对话框里的「章节自动编码」复选框本来就每次都问。实现只有
`settings.numbering === 'off' ? 'off' : 'auto'`，所以 `ask` 与 `auto` 完全等价。
枚举收成 `auto` / `off`，默认值从 `ask` 改成 `auto`（行为不变），说明改写为「对话框里
那个复选框的默认勾选状态」。

**④ `NEVER_HANDLED` 是死代码。** 它列着 11 个「必须留给 VS Code」的 chord（Ctrl+P、
Ctrl+W、F1…），但绑定表里**一个都没有** —— 不在表里的键本来就不会被消费，
`lookupBinding` 永远查不到。集合与绑定表零交集，等于从未生效过。删掉，测试改成
**行为断言**：这些键按下去不被 `preventDefault`（并补上 F1）。

**⑤ Alt+← / Alt+→ 换列一直是空操作，两个 bug 叠在一起。**
第一个：`selectCell` 用 `cellPos + 1` 建 `CellSelection`，而它要求的是**行级**位置
（构造里 `node(-1)` 取表）；传格内位置后 `node(-1)` 变成 `tableRow`，`TableMap.get`
抛 `Not a table node: tableRow`。第二个更隐蔽：列号是从 `selectionCell` 的解析位置往上
走 children 数出来的，但 `selectionCell` 返回的位置本来就停在**行**这一层，于是「行在表里
的序号」被当成列号 —— 恒为 0。右移看起来能用（它把第 0 列往右挪），左移算出 `to = -1`
就直接放弃。现在直接用 `selectedRect(state).left`，两个方向都真的换列。

**⑥ `dispatchShortcut` 先 `preventDefault()` 再执行绑定。** 绑定拒绝执行时（表格外的
Ctrl+Enter、非标题上的 Ctrl+-、非列表里的 Ctrl+]）按键**已经被吃掉**，绑定又返回 false，
两头都不管：`Ctrl+Enter` 的硬换行因此永远出不来。改成**先执行、成功才 preventDefault**，
「拒绝」与「已处理」从此是两个结果。

**顺手删的**：`syncController.hasPendingEdit()`（零引用）、`selectionCell` 的 import
（改完 ⑤ 之后不再用）。

验证：typecheck 干净；**552 个测试 + 宿主 smoke 全绿**（新增 2 条：表格换列两方向、
绑定拒绝时放行按键；替换了原来那条快捷键开关测试）。

### 关窗格的两条契约 + mermaid 只转第一张（2026-12-14 续五十八）

用户报的第二轮：「两个都关了，都没有提醒保存」和「导出 docx 时只有第一个 mermaid 变成图片」。
两件事都是真缺陷，分开说。

**① 保存提醒：上一版把规则改错了，这一版按用户要的语义重做。**
用户要的是：「两个编辑区（富文本 + 源码）都开着时，关一个不提醒；只有两个都关时提醒；
只开一个时关闭也要提醒」。上一版（续五十七之后那笔）用「两窗格时自动存盘」来实现，
结果把脏状态提前清掉，**最后关闭也不提醒**、还背地里存了盘——这正是用户说的「改过头了」。
那笔已整体回滚。

实测（1.150，真机扩展宿主）确认的事实：VS Code 的关闭询问**按标签页**、用 `isDirty()` 在
`onDidDispose` **之前**判定，且 `tabGroups` 没有任何 will-close 否决钩子；富文本窗格与源码
窗格是两种编辑器输入，所以「同一文件开在别处」的原生免询问规则不适用——关任意一个都会问，
而「不保存」调用的是**共享缓冲区**的 `revert()`，另一个窗格的内容就这样被清掉。

所以现在的做法是：**保留原生询问，只撤销它最坏的那个答案**。`onDocumentChanged` 里识别
「缓冲区变成干净、且内容恰好等于磁盘、且同一文档还开着第二个标签页」这一组合——那就是
「关窗格时点了不保存」：把 `lastGoodText`（渲染层最后确认的字节，随 `init`/`sync`/
`anchor.basis`/写回/保存/每次内容变更刷新）写回去，缓冲区因此重新变脏。于是：

  - 两个窗格时关一个 → 内容还在，**没有偷偷存盘**（磁盘不变），缓冲区仍是未保存；
  - 再关最后一个 → 原生询问照常出现，答「不保存」这次被尊重（只剩一个窗格，不再恢复）；
  - 只开一个窗格 → 询问照常，行为与原生完全一致。

判据用「另一个标签页是否还在」，是因为「用户自己 Ctrl+Z 撤回到已保存状态」也会让缓冲区
变干净、等于磁盘；那种情况如果没有第二个窗格，绝不去动它。

`persistIfStillShown`（上一版留下的「悄悄 save()」）已删除——它在关闭路径上早于询问执行不了，
在别的路径上又违背「不背着用户存盘」。

**② 导出 docx 只有第一个 mermaid 变图片。** 根因是 `md2docx.mjs`（数块 + 替换）与
`render-mermaid.mjs`（抽块渲染）**各写了一条正则**，都只认「顶格或 ≤3 空格缩进」的反引号围栏。
列表项里缩进 4 格的 mermaid 块**两边都匹配不到**：既不渲染也不替换，源码原样进 Word；而
「块数与图片数不一致就中止」的守卫拿的是同一个错误计数，所以它永远不会触发。

修法是把围栏识别收进一个共享模块 `scripts/lib/mermaid-fences.mjs`，两个脚本都只走它，
**计数与替换出自同一次扫描**。按 CommonMark 的围栏语义实现：不限制前导缩进（覆盖列表项）、
剥掉引用前缀（`> ```mermaid`）、四反引号与波浪线围栏、语言名大小写不敏感、CRLF。未闭合的
围栏现在会明确报错并中止（原文会延伸到文末，替换成图片会吞掉后面的正文），不再静默输出。

实测复现与修复：一篇「顶格 + 列表内缩进 + 序列图」的文档，修复前产出 2 张图且 Word 里残留
`graph LR; C-->D`；修复后 3 张图、无残留源码。

验证：typecheck 干净；**565 个测试 + 宿主 smoke 全绿**；新增 `test/mermaidFences.test.mjs`
13 条（各种围栏写法、计数=替换、普通代码块不受影响、未闭合、缩进剥离）；真机集成新增
`test/integration/paneClose.mjs` + `runPaneClose.mjs`，三条契约各自断言（关一个不丢内容/不
存盘/仍脏、关最后一个提示生效、单窗格提示生效）。

### 点大纲不居中 + 空行改动被吞（2026-12-15 续五十九）

用户报了两件事，看着无关，修下来都落在「位置/改动去哪了」上。

**① 点大纲里的章节，标题不在屏幕中间。**
`revealHeading` 原来的写法是先 `chain().focus()` 再 `dom.scrollIntoView({block:'center'})`。
第二步本身没错，错在第一步：tiptap 的 `focus()` 会在**下一帧的 rAF** 里再跑一次
`view.scrollIntoView()`，那是「最近边缘对齐」而不是居中，并且**晚于**我们写下的滚动执行。
于是平滑滚动被打断，落点被拉回视口边缘。

真浏览器探针（`scripts/probe/reveal-center.mjs`，`npm run probe:reveal`）复现：500px 高的
窗口里点第 3 章，标题停在距宿主顶边 305px 处，而可视区只有 346px 高——基本等于「贴在最上面」。
点靠下的章节时边缘对齐恰好接近中心，所以这个 bug 看起来「有时好有时坏」。

修法两半：`focus(null, { scrollIntoView: false })` 关掉那次竞争滚动；位置自己算——
把标题块的中点对到 `.mle-host` 可视区中点，写进 `scrollTop`（新模块
`webview/scrollBlockToCenter.ts`，与打字机模式、源码行回显同一套 rect 换算口径）。
文档内 `[toc]` 块里的标题点击是**一模一样的两步**（`focus()` + `scrollIntoView`），
同一个缺陷，一并改掉。

已知边界：点**文档末尾**的章节时，标题下面没有足够内容能滚上来，会被滚动容器夹在底部。
这是浏览器的硬约束，不是这次引入的。

**② 富文本里删了空行，tab 上没有脏标记，Ctrl+S 也存不下来。**
用户原话：「为什么富文本编辑区，修改后，tab 上没有脏标记？尤其是有时候删了空行，没有脏标记，
然后 CTRL+S 存了，也没有反应，打开还是有空行」。

根因在 `sync/blockStitch.ts`：它负责「只写回你改过的块」，为了不产生 diff 噪音，
**无条件保留原文件中块与块之间的字节**。但富文本 schema 里根本没有「两块之间有 N 个空行」
这个概念——空行被存成**空段落节点**，序列化器再输出它自己的规范间距。于是一个只删空行的编辑：

1. 删空行 → 序列化器输出「A / 1 空行 / B」
2. 缝合时，「1 空行」被原文件的「3 空行」覆盖回去
3. 缝合结果与原文件**逐字节相同**
4. 上层判定为「纯排版往返」→ 抑制写回 → 缓冲区不变脏 → Ctrl+S 没有东西可存

实测确认：`"A\n\n\n\nB"` 删掉空段落，旧代码写回结果与原文件一模一样。

修法：空行不再无条件取原文件，而是比较两边的**空段落节点数**。换算实测自真序列化器：
1-2 个空行 = 0 个空段落，3-4 = 1 个，5-6 = 2 个（`blankLineLevel`）。节点数相同 → 用户没动，
保留原字节（原来的正确行为，也就是「不产生 diff 噪音」的来源）；不同 → 用户加了或删了，
采用新的。首尾两段没有相邻块终止换行，用另一套换算（`edgeBlankLineLevel`）。
序列化器给表格前后补的空行不会被误判（`vOf(1)=vOf(2)=0`、`vOf(3)=vOf(4)=1`），
所以「未编辑的表格一个字节都不动」仍然成立。

**一个明确的限制**：只在**文档最末尾**加空行仍然不写回。引用块、表格序列化后本来就会补尾部
空行，文本上无法和「用户末尾加了个空段落」区分（编辑消息只带文本、不带节点结构）。
两害相权——猜「用户改了」会让每个以引用块/表格结尾的文档每次保存都变脏；保留原字节只丢失
一个末尾空行。测试里这条显式钉成了已知限制。

验证：typecheck 干净；**580 个测试 + 宿主 smoke 全绿**；新增 `test/blankLineLayout.test.mjs`
8 条（走真序列化器，不手写预期）+ `test/scrollBlockToCenter.test.mjs` 7 条；新探针
`scripts/probe/reveal-center.mjs`，修复前明确失败（靠上的章节偏离 152.8px），修复后
三个位置 + 缩放 200% 全部 ≤0.2px。

### 撤销后指出「刚才动了哪里」（2026-12-15 续六十）

用户报：「CTRL+Z 撤销时，能否跳转并高亮对应修改的地方，不然不知道发生了什么」。
长文档里撤销之后除了光标什么都没留下，既不知道撤掉了什么，也不知道它在哪。

**信息从哪来。** prosemirror-history 撤销时 dispatch 的是普通事务，但它的 step 是
**逆 step**，`from`/`to` 就是要被抹掉的那一段。不需要自己存快照或做文本 diff。

**一个必须踩过的坑：坐标属于哪个文档。** 逆 step 的 `from`/`to` 是**撤销前**的坐标；
撤销之后那段内容已经不在了，同一个位置在结果文档里是空的。实测：在「第一段文字」后插入
「，插入了这些字」再撤销，step 是 `{from:10, to:17}`，而撤销后 `textBetween(10,17)`
拿到的是 `"\n第二段文字"`——直接拿去画高亮会标到下一段。正确做法是用 mapping 把落点映到
结果文档（`mapping.map(from)`），再在落点附近取**仍然存在**的文字标出来，宽度封顶
（撤销一大段不至于整篇点亮）。

**居中而不是「滚进可见区」。** 直接对位置调 `scrollIntoView` 是「最近边缘对齐」，与
大纲点击踩过的是同一个坑。先解析到改动所在的**顶层块**再居中；这里又踩了一次：
`nodeDOM(内联位置)` 拿到的是文字自己的包装节点而不是段落，拿它居中实测偏 192px。

**高亮用装饰器**（与查找高亮同一个插件，新增 `flash` 字段），因此不进 Markdown、不进
撤销栈，打字时随 step map 自动重定位；1.6 秒淡出、1.8 秒后由定时器删掉装饰，不常驻。

验证：typecheck 干净；**593 个测试 + 宿主 smoke 全绿**；新增
`test/undoHighlight.test.mjs` 8 条（坐标映射、落点取宽、越界夹取、块解析、真实撤销范围
不落到相邻段落）；新探针 `scripts/probe/undo-flash.mjs`——撤销后高亮出现在原段落、
视口中线偏离 0.8px、2 秒后自动消失、普通打字不触发。

### 查找命中滚到屏幕正中（2026-12-15 续六十一）

用户报：「查找的时候，对象没有居于屏幕中央，有时候屏幕中找不到」。

旧逻辑只在命中**快要出屏**时才滚：距容器边缘 40px 以内才动，否则一律不动。于是
「离边缘还差一点点」的命中完全没滚，用户在屏幕上看不到它，而程序认为「已经可见」。
这正是「有时候找不到」——取决于命中离边缘多远，所以时好时坏。

改成一律居中：取命中两端 `coordsAtPos` 的中点，对到 `.mle-host` 可视区中线
（新 `scrollToCenterY`，与大纲、撤销高亮共用同一套 rect 换算）。居中也比贴边好找：
眼睛自然落在屏幕中间，不用沿着边缘找。

**探针里踩到的两个坑**（都是「测了个寂寞」）：

1. 原来的查找探针文档只有十几个块，一屏装得下——「居中」与「不滚动」在结果上完全
   一样，断言能过但什么都没验证到。扩到三屏以上才看得出差别。
2. 第一处命中原本就在文档开头。把开头的内容居中会被滚动容器夹在 0（没有地方可滚），
   于是两种实现又得到同一个结果。把命中挪到文档靠下处，scrollTop 才真的从 0 变成
   39，偏离从 -247px 变成 0px。

验证：typecheck 干净；**593 个测试 + 宿主 smoke 全绿**；`test/scrollBlockToCenter.test.mjs`
新增 5 条（含「命中在屏幕上方、旧逻辑完全不滚」那一例）；`scripts/probe/search-panel.mjs`
新增「命中停在屏幕中间」断言，实测偏离 0px。

### 查找结果落在 mermaid 源码里时看不见（2026-12-15 续六十二）

用户报：在一份规格文档里搜一个英文缩写，显示有 1 个匹配，但没有高亮。

那个词唯一出现的地方是 mermaid 的 `participant ...` 一行 —— 一段源码。查得到是
对的：查找索引读的是节点的**文本内容**，mermaid 节点的文本就是它的源码。但默认视图把
源码设成 `display: none`（只看图，双击才展开），于是高亮装饰画在一个看不见的元素上。
计数说「找到了」，眼睛说「在哪？」。

修法放在 CSS 里，不动索引也不加 JS 状态：

```css
.mle-mermaid-wrap.is-preview:has(.mle-mermaid-source .mle-find-hit) .mle-mermaid-source {
  display: block;
}
```

装饰已经由 `setSearchHighlights` 画进文档了，用 `:has()` 看一眼源码区里有没有命中即可。
这样不需要维护一份「哪些图要展开」的状态，也就不会和查找面板的开合产生同步问题；
查找结束（装饰清空）时规则自然失效，源码自动收回。顺带给整张图加了一圈提示边框，
让用户在图上也知道「命中在这张图里」。

也确认了公式块没有同样的问题：公式节点是 `atom: true`、没有文本内容，索引根本不会
命中它，所以不存在「搜得到却看不见」。

验证：typecheck 干净；**593 个测试 + 宿主 smoke 全绿**；新探针 `scripts/probe/find-in-mermaid.mjs`——
计数 `1/2`、源码 `display: block`、高亮 rect 有高度、清空查询后源码收回并清掉装饰，
全部满足。另在用户报的真实文件上复核：`1/1`，命中在 mermaid 源码里且可见。

### mermaid 源码面板加行号（2026-12-15 续六十三）

用户要的：「那个 mermaid 编辑视图里加下行号，方便定位问题」——mermaid 的语法错误
报的是「第 N 行」，没有行号就得自己对着代码数。

**行号不能放进 `code` 里。** 源码在 DOM 里是一整个文本节点
（`sequenceDiagram\n    participant A\n…`），不是一行一个元素，CSS 计数器无从数起；
也不能每行包一个 `<span>` —— `code` 是 NodeView 的 `contentDOM`，由 ProseMirror
直接管理，切碎文本节点会让光标与选区错位。所以行号是 `code` **外面**的一个
`<div>`，靠 `ignoreMutation: () => true` 让 PM 不管它。

代价是**对齐要靠自己保证**，而且错了很难看出来：第 N 个数字落到第 N+1 行上，
画面只是「数字略歪一点」。踩到三处，每一处都会逐行累积：

1. **字号**。`.mle-content pre code` 是 `0.9em`，嵌在 `.mle-mermaid-source` 的
   `0.85em` 里，`code` 实际是 0.85×0.9em；行号列不是 `code` 的子元素，不继承这一层
   乘法。对不上时每行累积约 2px（5 行就差 9px）。
2. **折行**。源码原来是 `white-space: pre-wrap`，长标签折成两行后，它下面所有行号
   整体高出一行（实测偏 18px）。改成 `white-space: pre` + `overflow-x: auto`：
   与 VS Code 一致，「第 N 行」与眼睛看到的那一行严格一一对应，横向滚动只作用在
   `code` 上，行号列不动。这条是加探针时顺手量出来的——不多量一次就漏了。
3. **数错了源**。`update` 回调在 ProseMirror 把新内容写进 `contentDOM` **之前**调用，
   那一刻读 `code.textContent` 拿到的是上一轮文本（实测：回车增行后源码 6 行、
   行号还停在 5）。改读 `currentNode.textContent`——节点文本总是新的，创建时也
   算得对（那时 `code` 还是空的）。

**布局从 `block` 改成分栏是一处连带风险。** 源码区里除了行号与源码还有个工具条
（提示语 + 完成/删除按钮）。用 flex 时它被当成第三栏挤到左边，「删除图表」跑到源码
左侧；改用两列网格 + `grid-column: 1 / -1` 让工具条独占第一行。查找命中把源码区
临时露出来的那条 CSS 规则原本写的是 `display: block`，也得跟着改成 `grid`，
否则搜索时行号整段堆到源码上方。

验证：typecheck 干净；**593 个测试 + 宿主 smoke 全绿**；新探针
`scripts/probe/mermaid-line-numbers.mjs`——行号个数 = 源码行数且从 1 连续、**逐行量
每个数字与它那一行源码的竖直偏差（全部 0px）**、工具条横跨面板不入栏、行号不参与
文本选择、回车增行后行号跟着加、超长行不折行（附一条「长行确实超出面板」的对照量，
否则这条断言什么都没验证到）。顺带在 `find-in-mermaid.mjs` 里补了「查找露出源码时
行号仍在左侧」。

### 源码面板的开合抽成一份（2026-12-15 续六十四）

mermaid 与公式两个面板各写过一套「进/出编辑态要做的事」，然后**漂了**：

- 公式用局部布尔 `editing`，并且**先存旧值再翻转**——关闭时 `wasEditing` 还是
  `true`，`commit()` 才会跑。第一版没存，Esc 直接把用户的修改丢了。
- mermaid 改成读 `dom.classList.contains('is-editing')`。它能用，但那是「向 DOM
  问一个我们自己已经知道的事实」，而且**关闭时拿不到「关之前」的状态**。

同一件事两种写法，第三种面板要是照 mermaid 抄，就会抄到会丢编辑的那一版。
所以抽成 `createSourcePanel`（`sourceEdit.ts`），一个状态机管住：class 翻转、
登记表挂摘、`onEnter` / `onLeave` 回调，以及「捕获翻转前状态」这条规则。

`onEnter` 收到 `wasEditing`：mermaid 靠它跳过「每次渲染失败都把光标搬到源码末尾」
（那条路径每敲一个字都会调 `open()`，实测光标从 22 跳到 31，用户看到的是
「打一个字就跳走」）。`onLeave` 也收到 `wasEditing`：公式靠它决定要不要提交。

**`destroy()` 不是 `close()`**：NodeView 被销毁时节点已经不在文档里，写回去是错的，
所以 `destroy` 只摘登记项、不触发 `onLeave`。

顺带把两处都用 `isEditing()` 取代 `classList.contains('is-editing')`（公式的
`update` 也这么改）——状态只有一个来源。

验证：typecheck 干净；**601 个测试 + 宿主 smoke 全绿**（593 + 新增 8）；
新 `test/sourcePanel.test.mjs` 8 条——首次打开报 `wasEditing=false`、关闭报 `true`
（就是丢编辑那条 bug 的形状）、重复 open 不重复登记也不重复搬光标、重复 close 只
结算一次、未打开就 close 幂等、`destroy` 不提交、`destroy` 后 close 不会复活、
两种 kind 分开计数。探针 `math-panel` / `search-panel` / `mermaid-gestures` /
`find-in-mermaid` / `mermaid-line-numbers` 全部重跑通过。

> 写测试时踩到一次：登记表是模块级的，前面用例没关的面板会漏到后面——「两种 kind
> 分开计数」第一次读到 3 而不是 1。加了 `afterEach` 统一 `destroy()` 并断言登记表
> 为空。这个坑本身也说明登记表是全局状态，用例之间必须自己收尾。

### DOCX 命令拆成四层（2026-12-15 续六十五）

`registerDocxCommands` 原来是**一个 535 行的函数**，里面同时装着：跑 pandoc 的管线、
模板库的读写、以及所有命令与对话框的接线。三者变更的理由完全不同，却只能顺着一个
屏幕装不下的函数往下读。

拆成单向依赖的四层：

| 模块 | 行数 | 职责 |
|---|---|---|
| `docxCommands.ts` | 729（函数 375） | 命令注册、对话框通道、公告 |
| `docxPipeline.ts` | 254 | 跑 pandoc、解析报告、推导导出结论 |
| `docxTemplates.ts` | 227 | 两套模板库的读写、创建/删除 |
| `docxShared.ts` | 78 | 三者共用的类型（避免循环依赖） |
| `docxRun.ts` | 51 | 起子进程 |

依赖方向 `commands → pipeline → templates → run → core`，没有回头箭头。

**拆的过程中发现并修掉一个真循环。** 模板创建要调用 `runScript`（抽样式），导出也要
调用它，两边各自持有就形成 `docxTemplates ⇄ docxPipeline`。把 `runScript` 下沉到
`docxRun.ts` 才解开——这正是「拆模块」比「把函数挪到别处」多出来的那一步。

**为什么没有一步到位全拆。** 第一次拆完 `registerDocxCommands` 还剩 375 行：
对话框通道处理（`handleDialog`，约 190 行）仍然在里面。它和 `liveExports`、`revisions`
两张表以及八个消息分支耦合紧密，再拆需要把状态一起搬走；而这一层**没有任何单元测试**
（只有 smoke 验证命令已注册 + 对话框状态），所以先停在「依赖解开、职责分明」这一步，
把有测试保护的边界划出来。剩下的 375 行是一个内聚的命令层，不是垃圾桶。

验证：typecheck 干净；**601 个测试 + 宿主 smoke 全绿**。

关键的是**等价性核对**：拆完用脚本把原文件里每个函数的函数体抽出来，与拆分后的对应
函数逐 token 比对——**21 个函数完全一致**，唯一不同的是 `registerDocxCommands` 本身
（那正是要拆的）。这比「测试通过」更强：测试只覆盖了走的路径，比对覆盖了所有代码。

> 中途踩到一次真实的险：第一次迁移 `createTemplateFromSource` 时我凭记忆重写，丢了
> 「跨库重名拒绝」「同库重名要二次确认」「进度条与中止提示」三条逻辑，而这层没有测试
> 会红。发现后改成**从原文件按行号整段搬运**，再用上面的比对确认一致。教训是搬代码
> 不要重写，尤其是没有测试兜底的地方。

顺带收敛了几处导出：`buildDialogState` 与 `folderForScope` 只在模块内用，去掉了
`export`；`docxCommands` 里一个已失效的 `folderForScope` 导入也删了。

### 打开导出的 Word 快 3 秒；导出按钮不再卡（2026-12-15 续六十六）

用户反馈：「导出和导出完成点打开文件变慢了，检查下有优化空间没有？」

先做了一件该先做的事：**确认是不是我们改慢了**。用脚本把拆分前 `openOutputFile`
的函数体抽出来逐 token 比对——**逐字一致**。所以「打开文件」慢不是拆分造成的，
而是它一直以来就这么慢。于是转去量它到底慢在哪。

**① 打开文件：4.8 秒 → 1.7 秒。**

量了四种打开方式（每种三次，数「Word 进程出现」）：

| 打开方式 | 均值 |
|---|---|
| `rundll32 url.dll,FileProtocolHandler`（原来的） | 4839 ms |
| `explorer.exe <path>` | 4832 ms |
| `"…\WINWORD.EXE" /n <path>` | 1789 ms |

慢的 3 秒全在 **Shell 交接链路**上，不在我们的代码里。于是改成「按用户自己的文件
关联直接起那个程序」：

```
HKCU\...\FileExts\.docx\UserChoice → ProgId   （用户显式选过的，优先）
HKCR\.docx 默认值                 → ProgId   （回落）
HKCR\<ProgId>\shell\open\command  → 命令行
```

**不硬编码 WINWORD。** 别的用户可能用 WPS / LibreOffice，Store 版 Word 还在
`WindowsApps` 沙箱里；跟着关联走，谁关联就用谁，用户换关联我们也跟着换。

顺带把命令行里的 `%u` 剥掉：本机关联是 `/n "%1" /o "%u"`，实测带 `/o "%u"` 要
2660ms、只留 `/n "%1"` 是 1789ms。`%u` 是 URL 形参，本地路径 `%1` 已经给全了。

**这是加速尝试，不是替换**：解析不到、exe 不存在、spawn 失败，任何一步不行都退回
`rundll32`——那条路一直有效，只是慢。最坏情况与改动前完全一致。解析结果按扩展名
缓存（一次解析两三次 `reg.exe`，异步约 172ms；从第二次起只剩启动本身）。

**② 点「导出」时主线程被同步阻塞两次。**

`pandocAvailable()` 用的是 `spawnSync`，实测单次 71~160ms，而一次点导出会连问两次：
`exportBlocker()` 一次，对话框的提交分支又一次。改成**异步 + 缓存成功结果**，
第二次命中缓存；同时删掉提交分支里那次重复探测（`exportBlocker` 已经问全了）。

只缓存成功：没装 pandoc 的用户装完回来，下一次点击必须能看见变化。

**没改的地方。** `furnitureTags()` 每个模板要一次 `readdirSync`，看着像隐患；实测
20 个模板合计 3.5ms，不是瓶颈，所以没动。

验证：typecheck 干净；**616 个测试 + 宿主 smoke 全绿**（新增 9 条关联解析测试 +
6 条 pandoc 探测测试）。关联解析的测试覆盖本机真实形状、WPS 形状、环境变量展开、
缺 `%1` 时补路径、引号不闭合返回 null——这个仓库在「打开器命令形状」上已经出过两次
真 bug（cmd 的 `\"`、explorer 的逗号），形状必须逐条钉住。端到端实测：解析 172ms
→ Word 1499ms → 合计 1671ms。

### 在查找露出的 mermaid 源码里改字，面板不能自己收起（2026-12-15 续六十七）

用户报的：「搜索内容到了 mermaid 编辑区，修改，没修改完，但因为没匹配了，直接关了
mermaid 编辑器，都找不到刚才在那修的。」

**根因是上一轮那个修复的副作用。** 续六十二 为了让「搜得到却看不见」的命中显示出来，
加了一条纯 CSS 规则：

```css
.mle-mermaid-wrap.is-preview:has(.mle-mermaid-source .mle-find-hit) .mle-mermaid-source {
  display: grid;
}
```

命中一消失，`:has()` 就失效，源码区 `display: none`。而用户的操作恰好就是**让命中
消失**——把搜到的那个词改掉。于是：改第一个字 → 不再匹配 → 装饰清空 → 源码区在用户
没按 Esc、没点「完成」的情况下自己收了。探针实测更糟：DOM 确实还在，但**光标被踢出**，
三个字母只进去一个（`HPC / A`）。

**修法：把「查找临时露出」升格成真正的编辑态。** 不是把规则改成「聚焦就显示」——那会
让面板的显隐依赖焦点，点一下别处就消失，变成另一种丢内容的形态。而是让**第一次交互**
就把状态定下来：用户在源码区按任意键、点进去、或聚焦进来，`createSourcePanel` 收到
`promote()`，加上 `is-editing` 之后露出与否不再取决于查找结果，只有 `Esc` /「完成」
能收。

`promote` 与 `open` 的区别是**不碰光标**：用户点/敲在哪个位置就是哪个位置。这条写在
`onEnter(wasEditing, reason)` 的 `reason === 'promote'` 分支里——mermaid 原来那段
「展开时把光标搬到源码末尾」的逻辑，对升格必须整段跳过。

**顺带修正了一处测试手法。** 第一版探针用手工 `sel.addRange()` 把光标塞进源码，结果
第一个字符就把选区弄丢（后续按键落到文档别处），断言「源码被收起」看着红、其实测的不是
用户遇到的场景。改成**真实鼠标点击**源码区让 ProseMirror 自己放光标，再用真实的
`keyDown`（带 `text`）输入——`'char'` 类型的 CDP 事件不产生 `keydown`，监听一次都不
触发。改对之后先验证探针抓得住 bug：临时禁掉 `promote()`，三条断言立刻变红。

验证：typecheck 干净；**620 个测试 + 宿主 smoke 全绿**（`sourcePanel` 新增 4 条：
升格收到 `reason=promote`、幂等、升格后 Esc 仍可收、升格进登记表）；新探针
`scripts/probe/search-edit-keeps-panel.mjs`（`npm run probe:search-edit`）——
查找露出源码后改掉命中的词，源码区仍可见、光标仍在源码里、刚改的内容还在，按 Esc 才收回。


### 光标在表格里粘贴表格，产生「一个表格两个表头」（2026-12-16 续六十八）

用户报的：「从其他 markdown 复制一个表格，贴到现有表格上面，复制过来的内容第一行会
使用表头的样式，结果就是一个表格，有两个表头了，并且第二个表头还在表格内部。」

**复现花了很久，因为前几次都测错了路径。** 先按用户描述在 jsdom 里搭复现，八种剪贴板
HTML 形状全部「通过」——那反而不对。后来发现第一次能复现是我把选区设置写错了
（`TextSelection` 构造抛错），jsdom 里根本没有走真实粘贴管线。改用真实 Chromium +
真实 `ClipboardEvent`，又发现探针取 `EditorView` 的方式有误（ProseMirror 的 view
在 DOM 元素上不可枚举，遍历 `Object.keys` 抓到的是错的对象）。finally 靠
`dom.editor.view`（tiptap 的公开挂载点）才取对。

**真正的最小复现只有两句：光标在「表格内」+ 粘贴内容含「一个表格」。**

| 光标位置 | 粘贴内容 | 结果 |
|---|---|---|
| 表格外 | 1 个表格 | 1 个表格、1 个表头行 ✅ |
| **表格内** | 1 个表格 | 1 个表格、**2 个表头行** ❌ 形状 `HHr` |

表格数越多越隐蔽：两个表格时探针显示 `[Hr,Hr,Hr]` 看着正常，其实第三个表头
已经挤进第二个表格里。

**根因在 ProseMirror 的插入阶段，不在 HTML。** 试过在 HTML 里插分隔段落、插注释、
换 `<div>` 包裹——全无效：`replaceSelection(slice)` 把一个 table 插进另一个 table
的单元格时，外层表格会把粘贴进来的行**展平**进来。这也解释了为什么 jsdom 测不出来：
那条路径与 contenteditable 的真实输入管线不是一回事。

**修法**：在 `editor.ts` 加 `handlePaste`——粘贴内容含 table 且选区在表格里时，
先把落点挪到**当前表格之后**再粘。与用户意图一致（想要一个新表格，不是一个更大的
表格）。只在这个组合下生效：往表格里粘贴普通单元格内容仍然正常合并。

验证：typecheck 干净；**624 个测试 + 宿主 smoke 全绿**（`pasteOffice` 新增 4 条：
表格内粘一个表、粘多个表、表格外粘表行为不变、往表格里粘纯文字不触发跳出）；
新探针 `scripts/probe/paste-table-header.mjs`（`npm run probe:paste-table`）覆盖 15 种
剪贴板形状，并且**先验证过它抓得住 bug**：临时禁掉 `handlePaste` 的修复，5 条立刻变红、
形状正是 `[HHr]`。

> 顺带修回一处被破坏的文件：`scripts/probe/README.md` 在本机被 E-SafeNet 加密过
> （非白名单进程写入的文本会被加密），`git checkout` 恢复后改用 node 写入。

### 表格表头唯一化；关窗格选「不保存」不再刷新渲染区（2026-12-16 续六十九）

用户接着报了两件事，一条是上一轮修复的回退，一条是更早没被解释的现象。

#### 一、表格表头：修正上一轮改坏的地方

上一轮为了修「粘贴表格出现双表头」，在 `handlePaste` 里自己重建 slice、自己
`replaceSelection`、然后 `return true`——**接管了插入过程**。用户随即反馈：

> 「选择了四列一行的表格片段，复制到另一个表格相同的区域，没有完整覆盖，表格乱了。」

表头是没了，但覆盖范围坏了。原因：ProseMirror 的粘贴靠 slice 的 `openStart` / `openEnd`
决定「插在光标处」还是「替换选中的那部分」，而我重建 slice 时没接住这两个值。

改用 `transformPasted`——PM 专门为「只想改 slice、不想改插入」提供的钩子：它在解析之后、
插入之前运行，返回新 slice，插入仍由 PM 完成。降级表头的逻辑挪到这里，`openStart` /
`openEnd` 原样返回。`handlePaste` 只保留「整表粘贴时挪到表外」这一个职责（那是换落点，
不是改 slice）。

用户随后补充了一条决定性观察：

> 「当时显示两个表头，如果我保存，重新打开，就变成一个表格了，感觉纯粹是渲染的问题。」

这条把整件事说清楚了：**Markdown 只能表达一个表头**。当时内存里是一个表格、两行都是
`tableHeader`——ProseMirror 允许、GFM 表达不了的结构。渲染层照实画出两个表头；存盘时
第二行被写成数据行；重开就「正常」了。磁盘上从来没有过双表头。

所以修法不能只挡粘贴入口。新增 `tableHeaderNormalize.ts`：在 `appendTransaction` 里保证
**每个表格只能有一个表头行、且在首行**，多出来的降级、缺的补上。这与 `mermaidNormalize.ts`
同一个理由——粘贴只是产生非法结构的一条路径，外部推入、撤销重做同样可能造出来。

#### 二、关窗格选「不保存」时，渲染区被刷新

用户：「源码修改后提醒保存时取消，渲染区的内容没有回滚，但感觉内容还是有刷新过，有时候
下面会有 mermaid syntax 的问题。」

**先回答架构问题**：源码区与渲染区确实是两套对象——源码区是 VS Code 原生 `TextEditor`，
渲染区是 webview 里的 ProseMirror。这是扩展模型的硬约束，webview 拿不到 `TextDocument`。
但两者绑的是**同一个** `TextDocument`，所以「共用数据源」已经是现状，只是中间有同步层。

**找到的真实缺陷在顺序上**。`handleContentChange` 原来无条件先执行
`lastGoodText.set(key, 当前文本)`，**然后**才判断这是不是回滚。而回滚后的文本正是磁盘上的
旧内容，于是：

1. 回滚 → 基线被污染成磁盘版本；
2. 还原逻辑对比「已知」和「当前」，一样 → 判定「没什么要还原」，直接返回；
3. 用户的修改**静默丢失**，同时推了一次 sync——就是用户看到的「刷新了一下」。

改成**先识别回滚、再决定是否刷新基线**。还原那次写入补上 echo guard
（`lastAppliedSource` 标成哨兵值 `restore-revert-buffer`），`applyEdit` 触发的变更不再
推给 webview——用户看到的「刷新」和 mermaid 闪语法错误都来自这次多余推送。

**关于「关一个不提醒保存」**：做不到。VS Code 只在**同一编辑器类型**的多视图之间自动
抑制保存提示；自定义编辑器 + 文本编辑器这个组合它照样问（1.150 实测，写在代码注释里）。
扩展没有拦截原生提示的 API，只能事后把内容恢复回去。

验证：typecheck 干净；**629 个测试 + 宿主 smoke 全绿**。新增：

- `test/pasteOffice.test.mjs` 3 条：两行表头只保留第一行、无表头补出表头、**选中整行粘贴后
  旧内容真的被替换**（这一条正是上一轮改坏的形状）
- `scripts/regress-close-revert.mjs`（`npm run test:close-revert`）3 条断言：改动被还原、
  **还原那次不推 sync**、提示「不保存被撤销」。写好后先验证它抓得住 bug——去掉修复立刻
  报「实际写回：null」
- 探针 `paste-table-header.mjs` 扩到 19 种剪贴板形态（含「只复制一行」「只复制 tbody」）

> 两次踩到同一个坑：**测试桩与真机不同形**。`TabInputText` 的真实形状是 `{ uri }`，桩里
> 写成了裸 uri，于是 `paneCountFor` 恒为 0、还原逻辑永远不触发——测试假绿。探针那边则是
> `EditorView` 取法有误（ProseMirror 的 view 在 DOM 元素上不可枚举）。两处都是「测错了」
> 而不是「功能错了」，正是这个仓库一直在防的那类假信号。

### 文档关闭后大纲还留着内容（2026-12-16 续七十）

用户：「当文档关闭时，大纲窗口和内容都还在」。

根因很简单：**代码里没有任何地方监听 `onDidCloseTextDocument`**。`OutlineProvider`
一直握着最后一份 `this.document`，面板就照着它渲染。

两个坑，都不是「加个监听」能绕过的：

1. **`OutlineProvider` 是单例**，服务所有文档。若「关闭任意文档就清空」，开着 A 和 B
   时关掉 B，A 的大纲也会跟着消失——那是更糟的 bug。所以判据是「面板当前指向的是
   不是被关掉的那一个」（新 `isShowing()`）。
2. **不能复用 `refresh(undefined)`**。它的契约是「没有新文档就别动」——滚动时每一帧
   都会调它，把 `undefined` 当成「清空」的话，滚一下就空了。所以新增语义相反的
   `clear()`，两个方法各管一头，调用点一眼能分清意图。

验证：typecheck 干净；**635 个测试全绿** + 宿主 smoke 通过。新增
`test/outlineClose.test.mjs` 6 条：指向后能列出标题、`refresh(undefined)` 保留当前
文档（这条是防回归的对照量）、`clear()` 真的清空、**关 B 时 A 留着**、`clear()` 幂等、
`clear()` 必须触发 `onDidChangeTreeData`（否则 UI 不重画）。

> 顺带修了测试基础设施：`build-tests.mjs` 把 `vscode` 标成 `external`，于是 ESM 在
> 运行时去找真实包（测试进程里没有），报 `ERR_MODULE_NOT_FOUND`。`Module._load`
> 拦截对 ESM 无效——那条路只对 CommonJS 生效。改用 esbuild 的 `alias` 指到
> `test/fixtures/vscode-stub.mjs`，在打包期解析掉。以后给 host 侧模块写测试都会遇到。
### 标题自动编号：编辑区、大纲、导出统一（2026-12-20 续七十一）

经典编辑器的「标题自动编号」能在编辑区、大纲和导出里看到同一套 `1 / 1.1 / 1.1.1`；
mdman 之前只有导出 Word 时加号，编辑区和大纲不显示。现在三处统一：

- **一份规则**：编号规则抽到 `src/shared/headingNumbers.ts`（`computeNumbers` /
  `hasLeadingNumber` / `unescapeHeadingText`），编辑区装饰、大纲标签、DOCX 导出
  共用同一份实现，不再各算各的。
- **编辑区是装饰，不是文本**：新增 `HeadingNumbering` 扩展，把编号放在
  ProseMirror 装饰的 `data-heading-number` 属性上，由 CSS `::before` 画出来；
  文档内容、撤销栈、写回的 Markdown 都不含编号。设置切换时只重建装饰（meta
  transaction），不产生编辑。
- **大纲同口径**：`OutlineProvider` 按设置计算标签，已带编号的标题不重复显示
  （但仍占编号序列的位置，与导出一致）；新增 `refreshNumbering()`，改设置后
  不依赖文档变化也能重建标签，并复用同一标题项以保留选中状态。
- **导出**：`applyNumbering` 改为复用 `extractHeadings`（围栏、front matter、
  setext 都能识别），setext 标题也会编号；「已带编号」判断改用读者看到的文字
  （`## 1\. 范围` 不再被当成未编号而加第二个号）。
- **设置合并**：`mdman.docx.numbering` 移除，改为 `mdman.headingNumbering`
  （`off` 默认 / `auto`）：同时控制编辑区、大纲显示与导出时的章节编号。
- **导出对话框去掉「章节自动编码」复选框**：导出直接跟随当前文档的标题编号开关
  （按文件覆盖优先，其次设置），在导出那一刻由管线读取；`lastChoices` 不再记
  编号，旧记录里的 `numbering` 字段被忽略。
- **工具栏「编号」按钮（按文档记住）**：与拼写开关、缩放同一套 webview state
  机制；点一下只切当前文档，写进该文件的状态并记住。渲染层通过新消息
  `headingNumbering.set` 把覆盖值告诉宿主，宿主按文档记在内存里并刷新大纲，
  所以同一窗口里 A 文件关掉编号不影响 B 文件；没切过的文件继续跟随
  `mdman.headingNumbering`。
- **空标题**：`computeNumbers` 跳过空标题，不再占号（与导出此前行为一致）。

验证：typecheck 干净；新增 `test/headingNumbering.test.mjs`（装饰不进 Markdown、
设置实时切换、引用内标题不编号等 6 条）、`test/outlineNumbering.test.mjs`
（大纲编号、设置切换复用标题项等 4 条）；`test/numbering.test.mjs` 补空标题、
setext、转义已编号 3 条。

### 自动配对：括号与引号（2026-12-20 续七十二）

经典编辑器的「自动配对括号和引号」mdman 之前没有。现在补上，默认开启（`mdman.autoPair`）：

- **新建 `AutoPair` 扩展**（`src/webview/extensions/autoPair.ts`），只做输入层：
  配对出来的括号/引号是真实文档文本，走普通事务，撤销和打字一样。
- **只配 `(` `[` `{` `"` `'`**：不配 `*`、`` ` ``、`~` 等 Markdown 语法字符——否则会和
  `**粗体**` / `` `代码` `` 的输入规则打架；也不配全角中文括号/引号，中文输入法自己会配对，
  再配一次会变成双份。
- **键入行为**：输入左半边自动补右半边、光标停在中间；选中文字再敲配对符把选区包起来并保持
  选中（跨块选区不包裹，交回默认替换）；光标后已经是同一个右半边时再敲会跳过去而不是插第二个；
  空配对中间按退格左右一起删；反斜杠转义后的字符不配对，`don't` 这类词后撇号不配对；输入法
  组合态（`view.composing`）不介入。
- **设置实时生效**：`mdman.autoPair` 默认 `true`，每次按键现读开关，改设置不用重开编辑器。
- **协议与宿主**：`EditorOptions` 加 `autoPair`，`provider.options()` 读 `mdman.autoPair` 下发。

验证：typecheck 干净；新增 `test/autoPair.test.mjs` 11 条（括号/引号配对、右半边跳过、选区包裹、
空配对退格整对删、非空配对退格不接管、撇号、反斜杠转义、关闭设置、实时切换、不干扰 `**粗**` 输入规则）。

### 字数统计：字数 / 字符 / 行数与选中范围（2026-12-20 续七十三）

状态栏实时显示当前 MDMan 文档的统计，「字数统计」补上：

- **计数规则**（`src/shared/textStats.ts`，宿主与渲染层共用）：字数按中文逐字、
  英文/数字按词（词内撇号与连字符不拆，`don't` / `well-known` = 1）；字符不计换行
  （含空格与标点）；行数为 Markdown 源文件行数（末尾换行不产生额外空行，空文本 0 行）。
- **渲染层统计正文**（`src/webview/wordCount.ts`）：从 ProseMirror 文档取读者可见的
  文本，不数 Markdown 语法；mermaid、原始 HTML 块、`[toc]`、公式原子节点跳过（源码
  不算正文）；代码块按文字计。选区统计同一口径，跨块选区按内容行计行数。
  统计以 100ms 节流通过新消息 `stats` 上报，不随每次按键/拖选发送。
- **宿主状态栏**（`src/extension/wordCount.ts`）：`WordCountStatus` 创建右侧状态栏条目，
  行数从 `TextDocument` 源文件计算；无选区显示「字数 N · 字符 N · 行 N」，有选区显示
  「选中 N 字 · N 字符 · N 行（全文 …）」。跟随焦点标签显隐：切到普通文本编辑器隐藏，
  切回 MDMan 标签立即恢复上次统计（不必等下一次按键）；文档关闭后清掉旧统计。
- **点击查看详情**：状态栏条目绑定 `mdman.wordCountDetails` 命令（也在命令面板），
  弹出全文/选中明细与计数口径。
- **协议与宿主**：`StatsMessage` 加入 `WebviewToHost`；`ViewportHooks` 新增 `onStats`，
  provider 把 `stats` 消息交给状态栏模块。

验证：typecheck 干净；新增 `test/textStats.test.mjs`（计数规则与文案 9 条）、
`test/wordCount.test.mjs`（真实编辑器：全文/选区统计、Markdown 语法与图表/HTML/公式源码
不计、代码块计字等 6 条）；`scripts/smoke-host.mjs` 增补 `stats` 消息 → 状态栏显示、
行数取源文件、选中文案、详情命令、切标签隐藏/恢复的断言。

### 架构整理：清理未用符号、统一解析与拆分大文件（2026-12-20 续七十四）

行为不变的结构整理，按先易后难分五步：

- **清理未用符号**：`tsc --noUnusedLocals --noUnusedParameters` 报出的 28 处全部清零
  （未用导入/局部变量/未用参数加 `_` 前缀），typecheck 干净。
- **统一活动标签解析**（`src/extension/activeDocument.ts`）：`index.ts`、`docxCommands.ts`
  里各自遍历 `tabGroups` 的四处逻辑合并为 `activeTab` / `activeTabUri` /
  `openDocumentFor` / `activeCustomEditorUri` / `activeMarkdownDocument` /
  `resolveDocument`。
- **统一字数统计类型**（`DocumentCounts`）：渲染层与宿主不再各持一份统计结构，
  `StatsMessage = DocumentCounts & { type: 'stats' }`，删掉 `SelectionStats` /
  `EditorStats` / `RendererStats`。
- **`slugify` 移入 `shared`**：从 `extension/sync/headings.ts` 移到
  `shared/headingNumbers.ts`，渲染层 `tableOfContents.ts` 改从 shared 引入，
  去掉 webview → extension 的跨层引用。
- **拆分 `main.ts` / `provider.ts`**：按职责抽出四个模块，行数基本只是搬家：
  `webview/searchBridge.ts`（查找替换面板与编辑器之间的读写桥）、
  `webview/zoomController.ts`（缩放档位会话状态 + Ctrl+滚轮 + 持久化）、
  `webview/viewportReporter.ts`（视口行号上报与按帧合并）、
  `extension/sourcePane.ts`（源窗格双向跟随，状态按视图存 WeakMap）。

验证：typecheck 干净；`npm run preflight` 全绿（688 测试 + 宿主 smoke + 隐私 + 冗余 + 卫生）；
已重新打包安装 `charxu.mdman@0.9.6`。

### 分页符改为独立标记，`---` 回归分隔线（2026-12-20 续七十五）

Markdown 规范没有分页符，`---` 是主题分隔线（`<hr>`）。此前导出 DOCX 时把上下空行的
`---` 当分页符，和分隔线语义冲突，现改为独立的自定义标记：

- **语法**：独立一行的 `<!-- pagebreak -->`（大小写与标签内空白宽松，保存时归一成规范写法）。
  在标准 Markdown 阅读器里它是 HTML 注释、不显示；`---` 恢复原义，导出 Word 时由 pandoc
  输出成横线。**旧文档里用 `---` 当分页符的地方，需要改写成 `<!-- pagebreak -->` 才会分页。**
- **编辑区**：新增 `PageBreak` 节点（`src/webview/extensions/pageBreak.ts`），显示为带
  「分页符」字样的虚线块；工具栏「插入」组新增「分页」按钮，`/` 菜单新增「分页符」；
  手敲整行标记也会立刻转成节点；序列化原样写回，不参与字数统计。
- **导出**：`md2docx.mjs` 用 `lib/page-breaks.mjs` 把标记行换成哨兵段落，再把该段落替换为
  `<w:br w:type="page"/>`；代码围栏（``` / ~~~）里的同名行不算分页符。去掉旧的 `--hr-as-line`
  开关（已无意义）；`pageBreaks` 报告改为实际应用的分页符数量，哨兵没匹配上会写进 warnings。

验证：新增 `test/pageBreak.test.mjs` 8 条（解析/往返、`---` 仍为分隔线、普通注释不受影响、
编辑区显示、手敲输入规则、字数统计、`replacePageBreaks` 代码围栏、真实导出 DOCX 检查
`<w:br w:type="page"/>` 与横线）；往返测试加入「分页符与分隔线」样本。

### 平铺显示：正文撑满窗口宽度（2026-12-25 续七十六）

工具栏「视图」组新增「平铺」按钮（默认关，按文件记在 webview state 的 `fillWidth` 键里）：
开启后正文不再被 820px 的居中窄栏限制，撑满滚动容器的可用宽度，左右只留 16px 呼吸边距，
表格 / 图片 / Mermaid 图随正文一起变宽；纵向排版（段距、行高、字体）完全不变。关闭即回到
默认的居中窄栏。

- **只加覆盖规则**（`src/webview/theme.css`）：`.mle-host.is-fill-width` 左右 padding 16px，
  `.mle-content` 在该类下 `max-width: none`、`margin-left/right: 0`；不改默认 `.mle-content`
  （820px 居中）的任何一条，开关纯靠宿主类（`src/webview/fillWidth.ts` 的
  `applyFillWidth` / `isFillWidthOn`，常量 `FILL_WIDTH_PAD = 16` / `FILL_WIDTH_CLASS`）。
- **状态与恢复**：按钮与「编号」「拼写」同一套（`tbFillWidth` / `setFillWidth`）；
  `setupToolbar()` 之后、以及 `init` 消息里都按 `fillWidthOn()` 对齐一次类，切标签回来保持。
- **中心点口径**：`zoomController.ts` 的缩放锚点与 `main.ts` 的视口采样原来写死
  `min(host.width, 820) / 2`，平铺时会偏到左半边；改成取内容根实际中心
  （`contentRect.left + contentRect.width / 2`），默认与平铺两种模式都成立。
- **不碰文档**：不改 Markdown、不进撤销栈、不触发写回；只是显示开关。

验证：typecheck 干净；新增 `test/fillWidth.test.mjs` 6 条（常量、默认关的容错读取、
类开/关/幂等、CSS 宿主 16px 与 `FILL_WIDTH_PAD` 同值、平铺态 `max-width: none` 与
margin 归零、默认窄栏仍在）；`npm run build` 后探针 `npm run probe:fill-width` 13 条在
无头 Chrome 真布局下全过（默认 820 居中窄栏 → 平铺后宿主 padding 16、内容根宽 =
宿主宽 − 32、gapL/gapR 均为 16、表格宽 952 > 820 → 再点回到 820 居中）；
`npm test` 758 条单元 + 宿主 smoke 全绿。

### Mermaid 放大查看层：顶部居中工具条（编辑 / 复制 / 删除 / 退出）（2026-12-25 续七十七）

用户 2026-12-25：「mermaid 图片放大的时候，能不能增加复制 mermaid 图片的能力？应该有退出、复制、
删除的按钮，放最上面两角，感觉操作不是很方便，看能不能优化下」，随后追加「可以再加个编辑按钮，
然后退回 mermaid 编辑状态」。

- **居中工具条**（`webview/extensions/diagramViewer.ts` + `theme.css`）：原来「删除图表」钉在左上角、
  「×」钉在右上角（两个对角，离图中心远）；改为 `.mle-diagram-chrome` 固定在顶部 14px 水平居中，
  按钮按 **编辑 → 复制 → 删除 → 退出** 一排（同一套 `.mle-diagram-btn` 基础样式；删除用
  `errorForeground` 红、退出左侧加分隔线并放最右）。新增 `mle-diagram-edit` / `mle-diagram-copy`；
  退出的类名仍是 `.mle-diagram-close`（文案由 × 改成「退出」，title「退出查看 (Esc)」）。
- **复制**（新 `webview/extensions/diagramCopy.ts`）：把查看层显示的那份 SVG 克隆 → 补 `xmlns`、
  写死像素宽高、去掉 `style`（防 `max-width` 把它缩回编辑区宽）→ `2x` 画布、**白底** PNG →
  `navigator.clipboard.write([ClipboardItem({ 'image/png': Blob })])`；白底是因为 redux-color
  主题节点底色是白、文字深色，透明底贴到深色窗口会看不清字。PNG 路径失败（无 canvas /
  无 ClipboardItem / 权限被拒）退回 `navigator.clipboard.writeText(SVG 文本)`；两条都失败返回
  `'failed'`，不抛错。按钮就地反馈：复制中… →「已复制」/「已复制 SVG」/「复制失败」，1.6s 后复位；
  查看层关闭时清掉定时器。
- **编辑**：`ViewerOptions.onEdit` → `mermaid.ts` 里 `setMode(true); schedule();` —— 退出查看层、
  展开源码面板、光标落进源码，与双击图同一目的地；现在入口是可见的按钮。
- **不改文档**：复制只读克隆出来的 SVG；编辑按钮与双击等价；按钮点击走 `chrome.contains` 分支，
  mousedown 不会提前关掉查看层。

验证：typecheck 干净；新增 `test/diagramCopy.test.mjs` 7 条（像素尺寸 / SVG 文本去 style 补 xmlns /
PNG 路径 2x 与 image/png / 失败退回 SVG / 两条都失败 / 无 ClipboardItem 走文本 / CSS 居中工具条与
旧两角规则已移除）、`test/diagramViewer.test.mjs` 补 2 条（工具条按钮顺序、点编辑关闭查看层并触发
onEdit）；`npm run build` 后探针 `npm run probe:diagram-toolbar` 9 条在无头 Chrome 真布局 + 真实
CDP 点击下全过（居中 top=14、中心 592=窗口中心、四按钮一排；CDP 真实点击「复制」终态「已复制」=
PNG 路径成功；「编辑」关闭查看层并进入 `.is-editing`；「退出」只关层不进编辑态）；`npm test`
767 条单元 + 宿主 smoke 全绿。

### 清除格式按钮、表格控制条移到右侧、快捷键功能修订（2026-12-25）

- **清除格式按钮**：工具栏「格式」组新增「清除格式」按钮，复用已有的 `Ctrl+\` 绑定
  （`clearNodes().unsetAllMarks()`：去掉字符样式并回到段落）。
- **快捷键功能修订（合并记录：默认键位、自定义、冲突校验、主菜单提示、命名清理）**：
  - **最终默认键位**：格式 `Ctrl+B/I/U`、删除线 `Alt+Shift+5`、行内代码 `Ctrl+Shift+\``、清除格式 `Ctrl+\`；
    标题 `Ctrl+1`…`Ctrl+6` / 段落 `Ctrl+0`、升降级 `Ctrl+=` / `Ctrl+-`；列表有序 `Ctrl+Shift+[`、
    无序 `Ctrl+Shift+]`、任务 `Ctrl+Shift+X`，缩进 `Ctrl+[` / `Ctrl+]`；代码块 `Ctrl+Shift+K`、
    公式块 `Ctrl+Shift+N`、图表 `Ctrl+Shift+M`、引用 `Ctrl+Shift+Q`、表格 `Ctrl+T`；链接 `Ctrl+K`、
    插入图片 `Ctrl+Shift+I`；表格内 `Ctrl+Enter` 加行、`Ctrl+Shift+Backspace` 删行、`Alt+←/→` 移列、
    `Alt+↑/↓` 移行/移块；选择 `Ctrl+D/L/E/Alt+P`；源码 `Ctrl+/`、专注 `F8`、打字机 `F9`、
    工具栏 `Ctrl+Alt+H`、侧栏 `Ctrl+Shift+L`（独立大纲快捷键与侧栏结果重叠，已合并去重并移除
    `outline` 动作 ID）。`Ctrl+Shift+S` 保持保存拦截，`Ctrl+X` 剪切与 `Ctrl+[` / `Ctrl+]` 缩进不被占用。
  - **自定义与面板**：新增 `mdman.shortcuts`（动作 ID → 组合键，空 = 禁用）与右键「快捷键设置…」面板
    （列出全部动作、按键录入、恢复默认、清空禁用、保存只写覆盖项）；`shortcuts.set` 写入宿主全局配置，
    `options` 消息热更新并重建工具栏。
  - **冲突校验**：面板保存与配置解析都拒绝与本插件其他动作重复、以及与系统 / 浏览器 / 编辑器默认快捷键
    冲突的键位（复制、粘贴、剪切、全选、撤销/重做、查找、替换、保存/另存、打开/新建/关闭、标签切换、
    开发者工具、光标移动与选择等）；非法/冲突项忽略并保留默认，配置警告写入输出通道。
  - **主菜单提示**：工具栏所有按钮（含「公式」按钮、隐藏工具栏按钮）的悬停提示都取当前生效快捷键；
    自定义快捷键保存后重建工具栏并刷新提示。
  - **命名清理**：移除全部第三方编辑器名称引用（代码、注释、文档、脚本、测试与文件名）；绑定常量改名
    `SHORTCUT_BINDINGS`、字段改名 `shortcut`，测试文件改名 `test/shortcuts.test.mjs`。
  - README 快捷键表、`mdman.shortcuts` 配置说明（动作 ID 与冲突规则）、快捷键设置面板与测试全部同步。
- **Mermaid 图表块入口**：工具栏「插入」组新增「图表」按钮；插入逻辑抽成
  `insertMermaid()`，工具栏、快捷键与 `/` 菜单共用同一份示例内容。
- **粘贴为纯文本**：新增 `Ctrl+Shift+V`（右键菜单也有「粘贴为纯文本」）。只取剪贴板的
  `text/plain`，不解析 Markdown、不继承光标处的加粗等样式，按换行切成普通段落；
  keydown 只打标记放行原生 paste 事件，不需要额外剪贴板权限。实现见 `webview/plainPaste.ts`。
- **公式按钮**：工具栏「插入」组新增「公式」按钮，插入示例公式 `y = \sin(x)` 并直接展开
  源码编辑区；`sourceEdit.ts` 增加「打开入口」注册表 `openSourceEditAt()`，`math.ts` 暴露
  `insertBlockMath(editor, latex, openEdit)`（工具栏与测试共用）。
- **表工具栏与行列移动**：移除「表头 / 切换表头行」动作（Markdown 只允许第一行做表头，
  `TableHeaderNormalize` 会把切换结果抵消，按钮实际无效）；`Alt+↑ / Alt+↓` 支持移动当前行或
  选中的多行：表格内整组移动多行（保持多行选区），正文里按「同级兄弟」移动顶层块 / 列表项 /
  引用里的段落（选区跟着走）；`Alt+← / Alt+→` 继续移动当前列；顺手修复 `moveBlock` 顶层块
  偏移从 1 起算导致表格外 Alt+↑/↓ 静默失效的旧 bug。
- **表格控制条隐藏按钮**：表格上沿控制条的第一个按钮改为「隐藏」，点击后收起控制条；
  再次点击表格（选区回到表格）会重新显示。
- **主工具栏隐藏按钮与快捷键**：主工具栏最后一个按钮改为「隐藏」（`.mle-tb-hide`，与其他按钮
  一起居中），右键编辑器「显示编辑工具栏」保持不变；快捷键 `Ctrl+Alt+H` 见上。
- **架构与注释清理**：列编辑收敛为单一 `replaceColumn`（空文本即删除），移除未使用的多光标退格分支；
  删除已无调用方的 `focusOutline` 宿主桥接、协议分支与 mock；代码/测试注释统一改为只描述当前设计与约束，
  不记录变更历史（历史只保留在本文件）；README 去除历史对比表述。
- **公式输入区白底**：块公式 `.mle-math-input` 与 anchored prompt 输入框改为白底深字 + 显式光标色/选区色，
  与表头底色的编辑面板形成明确层次，输入区一眼可见。
- **模式说明**：`F8` / `F9` 切换时弹出简短提示（专注模式只突出当前段落；打字机模式把当前段落保持在视口中间）；
  README 增补专注模式、打字机模式、`Ctrl+E` 选中样式域的作用说明。
- **公式编辑窗样式**：块公式编辑态底色与边框直接复用表头同一套
  （`--vscode-editor-hoverHighlightBackground` + `1px solid --vscode-widget-border`），预览与源码区同底色、
  虚线分隔，不深也不与页面混在一起；输入框聚焦时 1px 细边框、显式 `caret-color`（编辑器光标色）与
  选区配色，光标清晰可见；行内公式等 anchored prompt 同步减淡背景、细边框、透明输入框与光标色。
- **列编辑模式**：按住 `Alt` 拖选正文，按字符矩形计算每视觉行的同列文字范围并高亮（独立高亮层
  `.mle-col-overlay`，半透明底色 + 细描边 + 每行左缘光标线，不遮文字）；松手后在选区旁弹出
  **就地输入条**并自动聚焦（原生 `<input>`，光标与输入文字清晰可见，中文输入法 / 粘贴完整可用），
  `Enter` /「替换」整列替换，`Delete` 按钮 / 留空回车 / 空输入框 `Backspace` 整列删除，
  `Esc` /「取消」/ 普通点击退出；输入条自动聚焦，松开 Alt（包括先松鼠标再松 Alt）时多拍确认焦点
  回到输入框，blur 被系统菜单抢走也会自动拉回；点输入条与编辑器之外退出。
  旧版把输入绑在 window keydown / composition 上自己写回文档，
  出现「选中输入无反应、光标不知道在哪」的问题，已整体替换。实现见 `webview/columnEdit.ts`。

验证：typecheck 干净；快捷键测试与
集成脚本更新为新键位；新增 `test/plainPaste.test.mjs` 4 条（纯文本片段、忽略 HTML、多行分段、
不继承加粗）；`test/math.test.mjs` 增补公式按钮插入示例并展开编辑区 1 条；快捷键测试增补
表格内 Alt+↑/↓ 移行、表外移块与多块/多行/列表项整组移动 2 条；表格菜单测试增补控制条隐藏/点击表格重显 1 条；
快捷键测试增补 `Ctrl+Alt+H` 切换工具栏 1 条、键位无重复且 README 全部记录 1 条、自定义快捷键覆盖/禁用/拒绝系统默认键与重复键 2 条；新增 `test/shortcutDialog.test.mjs` 4 条（列表与按键录入、拒绝复制/粘贴/查找/保存等系统键、拒绝插件内重复、清空禁用）；`test/columnEdit.test.mjs` 6 条（视觉行合并、
整列替换/空文本删除与结果光标、Alt 拖选弹出输入条回车替换、删除按钮/空输入框 Backspace、Esc 取消、
松开 Alt 后焦点回到输入框）；工具栏测试增补隐藏按钮提示随自定义快捷键变化 1 条；快捷键测试增补每个绑定都有语义动作 ID 且 README / package.json 全部记录 1 条；`npm run preflight`
全绿（791 测试 + 宿主 smoke + 隐私 + 冗余 + 卫生）。

### 关闭源码窗格选「不保存」不再丢失编辑区修改（2026-12-26）

- **现象**：编辑区有未保存修改 → 打开源码窗格 → 关闭源码窗格 → 提示选「不保存」后，编辑区修改丢失。
- **原因**：关闭源码页签时 VS Code 先移除页签、再对共享 `TextDocument` 执行 revert，此时剩余页签数已经是 1；
  原有回滚还原逻辑要求「另一个页签还在」按 `paneCountFor >= 2` 判断，于是跳过还原，还把
  `lastGoodText` 覆盖成磁盘旧文本并向富文本区推送 `sync`，修改被冲掉。
- **修复**（`src/extension/provider.ts`）：
  - 通过 `tabGroups.onDidChangeTabs`（closed 页签）与源码窗格 `onPaneClosed` 记录最近关闭窗格的文档
    （2 秒窗口）；`shouldRestoreAfterRevert` 在「仍有至少 1 个页签显示文档」且「页签 ≥ 2 或刚关闭过窗格」时
    判定为关闭提示回滚，还原 `lastGoodText` 并保持未保存；最后一个页签关闭后页签数为 0，不触发还原，
    用户对整份文件的「不保存」保持有效；单页签下显式 Revert File 也不会被误还原。
  - `lastGoodText` 在富文本视图关闭但源码页签仍显示文档时保留，文档真正关闭时由
    `onDidCloseTextDocument` 清理；`onDocumentChanged` 在无富文本视图但刚关闭过窗格时仍处理回滚。
  - 新增 `restoring` 并发保护，避免多个事件同时触发重复 `WorkspaceEdit`（消除 VS Code
    "has changed in the meantime" 日志）；`restoreRevertedBuffer` 移除未使用的 `views` 参数。
- **竞态根因（渲染层仍被刷回旧内容）**：revert 会先后触发 content change 与 dirty-state 两条事件，
  两条事件并发进入还原；还原进行中时后续事件落入普通同步分支，把磁盘旧文本 `sync` 给渲染层并覆盖
  `lastGoodText`。真实输入路径下渲染层的 `lastProposed` 等于还原后的文本，还原后的 echo 分支因此跳过
  回推，编辑区就停在旧内容；集成脚本用外部 `WorkspaceEdit` 改文档，`lastProposed` 为空反而收到回推，
  掩盖了这个问题。
- **补全修复**：`restoreRevertedBuffer` 改为返回布尔值，识别为关闭提示回滚（含另一条还原正在进行）时
  返回 true，调用方绝不刷新基线或推送磁盘旧文本；新增 `isRevertPending` 拦住 `onDidChangeViewState`
  旁路在还原完成前推送旧文本；普通编辑事件在还原判定返回 false 时继续刷新 `lastGoodText`，不再因
  事件期间 `isDirty` 翻转而提前返回。
- **测试**：`test/integration/paneClose.mjs` 新增场景 1b（关闭源码窗格后编辑区内容保留、磁盘未改写、
  缓冲区仍未保存，随后关闭最后一个窗格时「不保存」正常回滚）；`scripts/smoke-host.mjs` 新增宿主级回归，
  走真实渲染层 `edit` 消息路径（设置 `lastProposed`）并模拟页签关闭、revert 与面板可见性变化，断言
  共享缓冲区恢复且没有任何磁盘旧文本 `sync` 发给渲染层；真实 VS Code 集成探针全部 PASS；
  `npm run preflight` 全绿（791 测试 + 宿主 smoke + 隐私 + 冗余 + 卫生）。

- **引用与行内代码快捷键调整**：引用块由 `Ctrl+Q` 改为 `Ctrl+Shift+Q`（避免与系统 / 其他快捷键冲突）；
  行内代码由 `Ctrl+\`` 改为 `Ctrl+Shift+\``；工具栏提示、README、快捷键设置默认值与测试同步。

### 提交前预检升级：类型 / 架构 / 注释历史 / 隐私（2026-12-26）

- **类型与未使用符号**：`tsconfig.json` 启用 `noUnusedLocals` / `noUnusedParameters`，预检新增
  `npm run typecheck` 关卡；顺手清理 `provider.ts` 中 `onPaneClosed` 未使用的 `view` 参数。
- **架构检查**：新增 `scripts/check-architecture.mjs`（`npm run check:arch`），扫描 `src/**/*.ts`
  的相对 import：校验 `src/shared` 只依赖 shared、`extension` 不依赖 `webview`、`webview`
  不依赖 `extension`，并用 DFS 拦截循环依赖。
- **隐私检查增强**：`scripts/check-privacy.mjs` 在原有本机路径 / 用户名 / IP / 邮箱 / 令牌之外，
  新增当前主机名、WSL 路径（`/mnt/<drive>/Users/...`）、中国大陆手机号与带校验位的 18 位身份证号；
  保持回环地址与示例邮箱域名放行。
- **变更卫生增强**（`scripts/preflight.mjs`）：
  - 检查范围：提交时检查暂存区 diff；手动 `npm run preflight` 时检查工作区 diff 与未跟踪文本文件。
  - 新增注释规则（`src/`、`test/`、`scripts/` 下的 ts/mjs/js/css）：禁止注释记录变更历史
    （中英文历史措辞如「曾经 / 原来 / 旧实现 / 上一版 / 已改为 / 回归 / previously / used to / old
    implementation / was changed / regression」等）、禁止注释掉的代码、禁止相邻重复注释；
    另检测相邻重复代码行。原有 `debugger` / `.only` / `src` 调试输出 / 空白错误 / 待办标记提醒保留。
  - 预检汇总输出更新为：构建、类型、架构、用例、隐私、冗余与代码卫生。
- **文档与约定**：`.githooks/pre-commit` 注释与项目记忆同步更新；`package.json` 增加 `check:arch`。

### 表格控制条右对齐表格顶边（2026-12-26）

- `placeTableBar` 的水平锚点从表格左边缘改为右边缘：`left = clamp(table.right - bar.width, EDGE_PAD, viewport.width - bar.width - EDGE_PAD)`，控制条贴在表格上沿上方并靠右对齐；表格右边缘内收、贴右视口或窄视口时仍夹在视口内。
- 同步 `test/tableBarPlacement.test.mjs` 与 README 表格说明。
- **删除线快捷键改回**：`Ctrl+Shift+5` → `Alt+Shift+5`；工具栏提示、README、快捷键设置默认值与测试同步。

### `Ctrl+/` 再次按下关闭源码窗格（2026-12-26）

- `SourcePaneSync` 新增 `toggle()`：源码窗格开着时通过 `tabGroups.close` 关闭对应页签，关着时打开；
  `toggleSourceMode` 改走 `toggle()`，`mdman.openSource` 命令仍保持只打开。
- 关闭前先摘除监听并通知宿主 `onPaneClosed(..., 'toggle')`：共享缓冲区若因关闭被回滚，宿主静默还原、
  不弹「不保存被撤销」提示，编辑区内容与未保存状态保持不变；焦点仍留在富文本视图。
- 右键菜单项文案改为「打开/关闭原始源码」；README 源码模式说明同步。
- `scripts/smoke-host.mjs` 新增开关回归：打开 → 关闭源码页签 → 再打开。

### 自动配对与目录交互修订、文首文末快捷键、构建清理（2026-12-26）

- **自动配对**：支持全角中文括号与引号（`（` `【` `《` `「` `『` `〈` `〔` `［` `｛` `“` `‘`），
  输入法以组合输入提交全角标点时在 `compositionend` 后补全右半边 / 跳过已有右半边，输入法已自行
  补全时不重复补；`](` 开头不自动补右括号，避免 Markdown 图片输入规则转换后残留多余的 `)`；
  快捷键面板与配置解析把 `Shift+5` 上报的 `%` 等符号折叠回物理键（`Alt+Shift+%` → `Alt+Shift+5`）。
- **`[toc]` 目录**：手敲整段 `[toc]` 且光标位于段末时直接转为目录原子块（不再转义成 `\[toc\]`）；
  目录块内不显示 `[toc]` 字样，标题行右侧提供「删除」按钮删除整个目录块；标题新增、修改、删除时
  目录列表随编辑器 `update` 实时刷新。
- **跳到文首 / 文末**：`Ctrl+Home` / `Ctrl+End`（`docStart` / `docEnd`）与笔记本可用的
  `Ctrl+Alt+↑` / `Ctrl+Alt+↓`（`docStartAlt` / `docEndAlt`）；`normalizeShortcut` 支持
  `Home` / `End` / `PageUp` / `PageDown` 录入。
- **webview 资源缓存**：`renderWebviewHtml` 给 `webview.js` / `webview.css` 的 URL 附加每次创建
  不同的 `?v=` 查询串，避免同版本重装后继续加载旧脚本。
- **构建清理**：`esbuild.mjs` 不再整体清空 `dist`，复用本次构建产物，仅把不再产出的过期文件挪到
  `node_modules/.cache` 下永久删除（不再产生回收站条目）；`--watch` 行为不变。
- **测试**：单元测试补自动配对（含组合输入）、目录转换/刷新/删除按钮、文首文末快捷键、Shift 符号
  规范化；真机集成测试补 `[toc]`、`（甲）`、`Ctrl+Home` / `Ctrl+End` 并修正图片断言；
  `npm run preflight` 全绿（803 测试 + 宿主 smoke + 类型 + 架构 + 隐私 + 卫生）。

### 阅读增强、图表编号与引用、文档体检与元数据面板（2026-12-27）

- **只读预览**：工具栏新增「只读」按钮与 `Ctrl+Alt+R`（`readOnly`）；工具栏按钮 `data-id` 改用唯一语义动作 ID，修复 `Mod+Shift+[` / `Mod+Shift+]` 等按钮 id 重复导致只读时列表按钮未置灰的问题；只读时编辑器不可编辑、编辑类快捷键与工具栏编辑按钮被拦截，并由 ProseMirror `filterTransaction` 兜底拒绝一切文档修改事务（外部内容替换除外），保留复制、查找、折叠、图表查看、大纲/TOC 跳转与源码切换。
- **外部更新保护**：外部写入（AI/工具直接写文件）时按顶层块做 diff，保留当前阅读块与视口偏移、短暂高亮变化块并提示「外部更新：已更新 N 块」；只处理单次写入，不做跟随/暂停开关。
- **章节折叠**：标题左侧折叠箭头（▾/▸）折叠下级章节，右键菜单支持折叠/展开全部；只影响显示不改 Markdown，光标进入隐藏块自动展开。
- **图表索引**：侧栏新增「图表」视图，分别列出 Mermaid 图与表格并编号，点击定位到对应块并高亮；文档变化时自动刷新。
- **表格阅读**：表头吸顶（不透明表头底色 + 底部分隔线，不透明遮挡滚动内容）、首列固定、宽表横向滚动；表格控制条/右键菜单新增「复制为 CSV」「导出为 CSV 文件…」。
- **文档体检**：工具栏「文档体检」按钮与 `mdman.lint` 命令打开面板，检查标题跳级（可一键修正）、重复标题、表格列数不一致、空图片地址、占位/待办内容、Mermaid 渲染错误与相对链接/图片文件缺失；点击条目定位并高亮，修复进入正常撤销栈。
- **图表编号与图目录**：图（Mermaid 图 + 独立图片段落）与表格按文档顺序分别编号（图 N / 表 N，仅显示与导出时计算，不写入 Markdown）；标题规则统一为**表上、图下**（`表: 标题` 在表格前、`图: 标题` 在图后；无标题时对应位置显示「表 N ＋标题 / 图 N ＋标题」，点击后原地变为可编辑标题行（占位标签立即消失，不出现两行）；点击编号/标题把光标放进标题文本，中文输入法组合输入不会把拼音字母写入文档）；侧栏「图表」索引、图目录/表目录优先显示标题（无标题回退到图类型/表头摘要）；支持 `[figures]` / `[tables]` 生成图目录/表目录；导出 Word 同步编号、标题、`[figures]` / `[tables]` 目录与独立图片编号（`--no-figure-numbering` 可关闭）。
- **图表引用**：新增 `{{图:标题}}` / `{{表:标题}}` 引用（Markdown 原样保存，编辑区显示可点击的「图 N / 表 N」芯片，点击跳转高亮，编号随图表自动重排）；输入 `{{`（自动去掉自动配对留下的 `}`）、`/` 菜单「引用图表」或右键「插入图表引用…」打开选择器按编号/标题筛选插入；导出 Word 解析为「图 N / 表 N」；文档体检检查重复标题、断引用与标题位置错误。
- **文档属性面板**：工具栏「属性」/ 右键「文档属性…」表单编辑 front matter 的 `title` / `author` / `version` / `status` / `reviewer`，保留其他字段与注释；无 front matter 时保存自动创建；导出 Word 沿用 title/author/version 元数据。
- **测试**：补充外部更新块级 diff/位置保持、章节折叠、图表提取、表格 CSV、文档体检、只读快捷键、图表编号/图目录与 Word 编号、front matter 表单测试。

### PlantUML 图与图表 NodeView 抽取（2026-12-28）

- **PlantUML 图**：```` ```plantuml ```` / ```` ```puml ```` 围栏用打包的 `@plantuml/core`（TeaVM 构建的 PlantUML 引擎，无需本机 Java / Graphviz / 联网）在编辑区渲染；引擎是独立 chunk，按需加载，文档里没有 PlantUML 块时不加载。手势与 Mermaid 共用一套：单击放大查看（同一条工具条：编辑 / 复制 / 删除 / 退出）、双击就地展开源码、`Esc` 或「完成」收起、渲染失败自动展开源码并显示错误；图表编号与图目录、侧栏图表索引、文档体检、字数统计（不计源码）与 `/` 菜单「PlantUML 图」（关键字 plantuml / puml）同步接入。
- **快捷键**：`Ctrl+Shift+U` 插入带示例内容的 PlantUML 图块（动作 ID `plantuml`）；README 快捷键表与动作 ID 列表、`package.json` 的 `mdman.shortcuts` 描述同步。
- **图表节点共用 NodeView**：Mermaid 的 NodeView 逻辑（防抖渲染、单击延迟开、双击取消待开、查看层、源码编辑、删除）抽到 `src/webview/extensions/diagramNodeView.ts`，`mermaid.ts` 与 `plantuml.ts` 共用；`mermaid.ts` 只留 Mermaid 的加载、配置与节点定义。
- **SVG 净化**：`svgSanitize` 解析前先去掉重复属性（`dedupeTagAttributes`）：PlantUML 输出的 `<svg>` 会把 `xmlns` 写两遍，XML 解析器直接报错、净化「失败关闭」成空串，预览就成了空白。
- **构建**：`scripts/check-dist.mjs` 体积预算 12MB → 15MB（PlantUML 引擎 chunk 约 3.1MB）；`package.json` 的 `untrustedWorkspaces` 描述补上 PlantUML。
- **测试**：新增 `test/plantuml.test.mjs`（围栏解析 / `puml` 别名 / 普通代码围栏不误判 / `Ctrl+Shift+U` 插入 / 绑定与动作 ID / 斜杠菜单项 / 图表索引摘要跳过 `@startuml` 与注释），`security.test.mjs` 补重复属性净化用例，`roundtrip.realEditor.test.mjs` 补 PlantUML 文档；`diagramViewer.test.mjs` 的双击窗口断言改为指向抽取后的 `diagramNodeView.ts`；`shortcuts.test.mjs` 的自定义键用例改用不冲突的 `Ctrl+Alt+U`。
- 验证：`npm run preflight` 全绿（836 测试 + 宿主 smoke + 类型 + 架构 + 隐私 + 卫生）。
- 已知边界：导出 Word 时 PlantUML 围栏按代码块原样进入文档（docx 管线只渲染 Mermaid）；README §2 与 §5.6 已写明。

### 独立运行、只读折叠、标题清理与菜单工具栏优化（2026-12-28）

- **只随扩展打包 docx 管线**：删除 `mdman.docx.skillPath` 设置以及 `MDMAN_DOCX_SKILL`、`~/.pi/agent` 外部技能回退，`docxCore` 只解析扩展自带的 `resources/docx-pipeline`（`findPipelineScripts`）。内置管线缺失时导出提示改为「重装扩展」，并移除配套的「打开设置」占位界面与协议动作；README 设置表与 `resources/docx-pipeline/README.md` 同步。
- **章节折叠收归只读预览**：`Ctrl+Alt+R` 进入只读后才显示标题左侧折叠箭头与右键「折叠/展开全部章节」，退出只读即清空折叠状态、恢复普通编辑（编辑模式下折叠命令不生效）。只读切换时刷新折叠装饰，右键菜单的折叠项仅在只读时出现。
- **右键菜单分组与子菜单**：右键菜单支持子菜单（悬停或 `→` / `←` 展开收起、`Esc` 逐级关闭、禁用项跳过、贴边自动翻转），并把平铺入口收为固定分组——表格操作收进「表格 ▸」、拼写建议与忽略收进「拼写建议 ▸」、两个导出项收进「导出 ▸」、原始源码/文档体检/文档属性/快捷键设置/显示诊断收进「更多 ▸」、只读模式下的折叠全部/展开全部收进「折叠 ▸」。
- **右键复制格式明确化**：顶层「复制」与 `Ctrl+C` 一样写入 `text/html` + `text/plain`；新增「复制为 ▸ 纯文本 / Markdown」，Markdown 按当前选区序列化（保留粗体、行内代码、列表、多段空行等标记）。
- **移除图表自动编号与标题**：删除编辑区的自动编号、「＋标题」题注编辑、图表目录/表目录、`{{图:标题}}` 引用与对应体检，以及斜杠菜单「引用图表」、引用选择器、Word / HTML / EPUB 导出时的自动编号/补标题/目录/引用改写和 `--no-figure-numbering` 选项；导入与渲染也不再给图片补序号标题或改写引用。侧栏「图表」导航保留：只读列出图与表格，已有 `图: 标题` 或 `图 1 标题` 标题行作为显示名，不再显示序号；文档内容与既有标题原样保留。
- **工具栏图标化**：顶部工具栏按钮改成紧凑图标（字母/符号与线描 SVG），其中 Mermaid 用流程图节点与菱形判断、悬停提示直接写 `Mermaid`，「PlantUML」用 `UML` 文字标识；悬停提示仍显示按钮名与快捷键；隐藏按钮改成收起箭头图标，按钮宽度固定、整体占用大幅收窄，缩放百分比按钮保持文字显示。
- **导出图片完整显示**：图片段落强制关闭网格对齐、显式设置行高为「最小值 atLeast ≥ 图片实际高度（twip）」、缩进清零并居中，避免模板的固定行距把 Word 内嵌图片裁成一条或向上溢出遮住前文；超过页面可显示区域的图片按宽高比缩小（同步更新 `wp:extent` 与 `a:ext`），长图在 Word 里整张可见。
- **公式导出**：Word 导出启用 `gfm+tex_math_dollars`，行内 `$...$` 与块级 `$$...$$` 转为 Word 原生公式（OMML）；HTML / EPUB 输出 MathML（行内与块级均不再留 TeX 源文）。
- **EPUB 排版样式重做**：参考 Readium CSS（Thorium Reader 的 EPUB 参考样式：1.2 类型比例、相对字号、垂直节奏）与 Koodo Reader 的阅读默认思路重写 `styles/epub.css`：去掉生硬灰线、中性透明色适配深浅主题、不覆盖阅读器字体选择，统一标题/正文/列表/引用/代码块/表格/导航样式；超长图限制 `max-height: 88vh` 等比缩放；文档无一级标题时去掉 pandoc 自动插入的文件名书名 h1 与空壳 section，不再把 `hello` 之类文件名当可见正文标题。
- **HTML / EPUB 标题计数**：源端标题统计补齐 setext 标题、引用块与列表项内标题、原始 HTML `<h1>`–`<h6>`；文档没有一级标题时 pandoc EPUB 自动插入的书名 h1 不计入自检统计——不再把合法文档误报为「标题数与源文件不一致」。
- **PlantUML 引擎构建修复**：webview 构建关闭 esbuild 语法压缩（`minifySyntax`），保留空白与标识符压缩——TeaVM 生成的标签语句被语法压缩后变成非法 JS（动态导入即报 `SyntaxError: Undefined label`），插入的 PlantUML 示例也显示 `PlantUML: Undefined label 'l'`。修复后示例在真实 Chromium 中正常渲染为 SVG。
- **PlantUML 参与 DOCX / HTML / EPUB 导出**：新增 `render-plantuml.mjs`（本地 Chrome/Edge + 内置 `@plantuml/core` 引擎渲染 PNG）；`md2docx.mjs` 与 mermaid 共用同一份围栏扫描和按原文位置合并替换（支持 `--no-plantuml` 保留代码块）；`esbuild.mjs` 构建时把引擎复制到 `resources/docx-pipeline/vendor/`；HTML / EPUB 导出同样把 PlantUML 渲染成图片（HTML 内嵌、EPUB 打包）。
- **导出 HTML / EPUB 3**：编辑区右键「导出 ▸」与命令面板新增导出入口；新增 `md2html.mjs` / `md2epub.mjs`（复用 Mermaid/PlantUML 渲染与章节编号）与内置 `styles/html.css` / `styles/epub.css`：HTML 为单文件自包含（CSS/图片/Mermaid/PlantUML 全内嵌），EPUB 为 EPUB 3（OPF/nav/正文 XHTML + 元数据，Mermaid/PlantUML 渲染为图片打包）；支持 `[toc]` 锚点目录、MathML 公式、分页符、front matter 元数据；缺 pandoc / 管线时复用现有前置提示；导出成功通知的「打开文件」按平台调用系统默认程序（Windows 文件关联 / rundll32、Linux xdg-open / gio open / wslview、macOS open），本地路径原样传递，不经 `openExternal` 的百分号编码；Chromium 关联命令里的 `--single-argument` 开关不再传给子进程，避免 Node 给带空格路径加引号后被 Chrome 当 URL 打开成 `http://"d/...`。
- **干净检出构建**：`typecheck` / `package` / `watch` 脚本先运行 `build-spell.mjs` 生成 `resources/spell/words.min.json`，避免未先构建词表的检出环境在类型检查或打包时找不到词典模块。
- **DOCX 导入表格列表修复**：表格单元格内带直接 `<w:numPr>` 的列表在按缩进重写 `ilvl` 时取错原始片段，导致批量导入直接报 `Cannot read properties of undefined (reading 'replace')`；现使用解析结果里的原始 `<w:numPr>` 片段，并补表格单元格列表回归测试。
- **图表导航标题识别**：侧栏图表索引支持中英文标题前缀（`图` / `表` / `Figure` / `Fig.` / `Table` / `Tab.`，可带编号、附录字母编号如 `图A.1` / `表A.1`、分隔符与 Markdown 强调），图表上下方均可识别（图优先下方、表优先上方，另一侧回退），并避免同一标题被相邻图表重复占用；导航标签显示标题里的序号（如 `图 A.1 · 标题` / `表 1 · 标题`）；独立图片显示名按「上下标题 > `alt` > 文件名」取值；标题仍是普通段落，导航条目行号始终指向图/表本体，点击高亮图/表，删除标题后撤销高亮恢复的标题。
- **撤销高亮定位**：撤销/重做高亮按 step 类型区分插入与删除——撤销删除时直接标恢复出的内容，不再一律往落点左侧取字符；删除 mermaid 下方文字后撤销会高亮恢复的文字与所在段落，而不是上面的图。
- **测试**：`docxCore.test.mjs` 改断言只认扩展包内管线、缺失时不回退外部路径；`exportDialog.test.mjs` 改验缺管线提示不出现设置按钮；`headingFold.test.mjs` 补编辑模式无折叠与只读切换（进入显示箭头、退出清空）用例；新增 `contextMenu.test.mjs`（子菜单点击/悬停/键盘/禁用项）与 `markdownCopy.test.mjs`（选区 Markdown 片段）；`toolbar.test.mjs` 补图标按钮与动态提示用例；`plantuml.test.mjs` 补构建产物里的 PlantUML 引擎 chunk 可被 JS 解析用例，`mermaidFences.test.mjs` 补 PlantUML 围栏扫描用例；新增 `webExport.test.mjs`（CLI 参数/报告解析 + 真实 pandoc 的 HTML/EPUB 端到端导出、双图渲染、标题计数、未闭合围栏报错）、`plantumlDocx.test.mjs`（PlantUML 与 Mermaid 混排的 DOCX 端到端）、`docxImageFit.test.mjs`（图片段落行高与超高图等比缩放）、`docxMath.test.mjs`（OMML 公式）、无一级标题 EPUB 自动书名 h1 不误报用例；删除图表编号/引用测试，侧栏导航测试补已有 `图 N 标题` 显示名用例；`package.json` 的 `npm test` 加 `--test-concurrency=4 --test-force-exit`，857 条用例全过。

### P0 能力扩展：PDF、批注评审、资源管理与外部改动快照（2026-12-29）

- **PDF 导出**：新增 `md2pdf.mjs`，复用单文件 HTML 管线与本机 Chromium `Page.printToPDF`；支持 `mdman.pdf.pageSize` / `margins` / `pageNumbers`，右键「导出 ▸」与命令面板均可导出，补齐打印分页/表格表头/代码块避断规则。
- **批注与回复**：选中文字或块右键「添加批注…」，工具栏「批注」按钮一键打开右侧批注面板（高对比度、按文档顺序排列，支持定位、回复、编辑、解决/删除）；点击正文高亮可打开批注弹层；批注存 `<文档目录>/.mdman/reviews/<文档名>.json` sidecar，不修改 Markdown；支持 Word 批注导入（含 commentsExtended 已解决状态与回复）、导出 Word 时写回原生 comments 与 commentsExtended 已解决状态（跳过未匹配锚点的条数会在导出结果提示）；批注 sidecar 损坏时备份并提示；可导出评审批注报告。
- **图表标题 DOCX 往返**：导入时 `figure/figcaption` 图注还原为独立标题段落，不再只写进图片 alt；导出 Word 时紧邻图片/表格的 `图/表/Figure/Table` 标题套用 Word `Caption` 样式，纯数字编号生成 Word `SEQ` 题注域，附录/字母编号保留字面文字；修订删除的整段 `~~...~~` 标题不再触发 lint 重复锚点，避免 DOCX 导入被误中止。
- **图片/附件管理与外部图片**：侧栏「资源」列出本地/缺失/远程/内嵌引用；远程图片可一键下载到 `mdman.imageFolder` 并改写引用；新增 `mdman.image.allowRemote`（默认关）控制是否允许编辑区直接加载 https 图片。
- **AI 外部改动快照**：外部写入前自动保存 `<文档目录>/.mdman/history/<文档名>/` 快照（保留最近 10 份），右键「更多」可查看历史快照列表、与当前文档 diff、恢复所选快照或按块恢复快照旧内容。
- **测试**：新增资源索引、历史快照、批注 sidecar 与 PDF 端到端测试；预检全绿（890 测试 + 宿主 smoke）。

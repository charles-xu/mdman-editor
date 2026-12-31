# MDMan Editor

在 VS Code 里进行 WYSIWYG Markdown 编辑、规范编写与 Word / HTML / EPUB / PDF 发布。

> **只改你真正编辑过的块。没动的块，字节不变。**
> 文件始终是可维护的 Markdown 源文，不引入私有格式；批注放在 `.mdman/` sidecar 中，不污染正文；参考文献直接写在正文的「参考文献」章节。

---

## 快速上手

1. 安装扩展后，在资源管理器里右键任意 `.md` / `.mdtxt` 文件 → **Open With…** → **MDMan Editor**。
   - 也可以在命令面板执行 `MDMan: Open With Live Editor`。
   - MDMan **不抢默认编辑器**，文件默认仍用 VS Code 文本编辑器打开。
2. 编辑区顶部是格式工具栏；右键正文有常用操作；`Ctrl+/` 可并排打开原始源码。
3. 左侧 **MDMan** 侧栏包含：**大纲、图表、资源**；批注使用编辑区右侧批注面板（工具栏「批注」按钮）。
4. 导出：右键正文 → **导出 ▸**，或命令面板搜索 `MDMan: 导出为…`。

### 环境依赖

- 编辑、查找、拼写、大纲、批注、资源管理：**不需要外部依赖**，离线可用。
- 导出 Word / HTML / EPUB / PDF：需要本机安装 **pandoc 3.x**。
- 渲染 Mermaid / PlantUML / PDF：需要本机 **Chrome 或 Edge**（扩展内置图表引擎，不联网、不依赖 Java/Graphviz）。
- 不支持 Remote-SSH / vscode.dev 等远程或虚拟工作区；不支持不受信任工作区。
- 自动化测试与 CI 目前只在 Windows 上运行；Linux / macOS 的文件打开与导出路径已实现，但尚未纳入 CI 验证。

---

## 功能总览

| 类别 | 功能 |
|---|---|
| **即时渲染** | 标题、列表、任务列表、引用、代码高亮、表格、脚注、行内/块级数学（KaTeX）、Mermaid / PlantUML 图、HTML 块与注释原样保留、`[toc]` 目录 |
| **编辑辅助** | `/` 斜杠菜单、表格控制条与右键菜单、列编辑模式（`Alt+拖选`）、自动配对、粘贴为纯文本、链接 `Ctrl+Click`、结构化选择、图片粘贴/拖拽落盘 |
| **源码与导航** | 源码并排模式（`Ctrl+/`）、大纲、图表索引、资源视图、图表标题识别、三处滚动/定位联动 |
| **阅读模式** | 只读预览（`Ctrl+Alt+R`）、章节折叠、专注模式（`F8`）、打字机模式（`F9`）、平铺显示、缩放（`Ctrl+滚轮`） |
| **查找与统计** | 编辑区查找替换（`Ctrl+F` / `Ctrl+H`，支持大小写/全词/正则）、字数/字符/行数统计、英文拼写检查 |
| **文档质量** | 文档体检（标题跳级、重复标题、表格列数/重复表头/全空列、空图片、占位内容、图表渲染错误、缺失链接/图片、内部锚点不存在、图表编号重复）、文档属性面板 |
| **AI 协作** | 外部写入保留阅读位置并高亮变化块；批注与回复 |
| **Word 管线** | DOCX 导入（含图注/批注/公式/图片/表格/自动编号）、批量导入、模板库、DOCX 导出（模板页眉页脚、章节编号、目录域、图表、公式、批注、图注） |
| **Web 发布** | 单文件自包含 HTML、EPUB 3、PDF 导出；支持图片/图表/公式内嵌、TOC 锚点、页码 |
| **资源管理** | 图片/附件引用清单、本地/缺失/远程状态、远程图片本地化、重新链接/移除缺失引用、重命名、清理未引用资源 |
| **批注评审** | 选中文字添加批注、工具栏「批注」一键打开右侧批注面板（列表、定位、回复、编辑、解决/删除）、点击高亮弹层操作、导出批注报告；Word 批注导入导出 |

---

## 1. 编辑与渲染

### 打开文件

- 右键 `.md` → **Open With… → MDMan Editor**，或命令 `MDMan: Open With Live Editor`。
- 支持语言模式为 Markdown 的文件（`.md`、`.markdown`、`.mdtxt`、`.mdown`、`.mkd`、`.mdx`、`.rmd` 等）；可通过 `mdman.markdownLanguages` 增加后缀。
- 不是 Markdown 语言的文件会拒绝打开，不会半工作。

### 保源文编辑

- 未编辑的块保持原始字节；保存时只写回真正改动的块。
- 源码并排模式：`Ctrl+/` 打开/关闭右侧源码窗格，两边操作同一份文件；编辑区与源码区滚动/定位联动。
- 外部工具或 AI 直接写入文件时，编辑区保留当前阅读块与视口位置，短暂高亮变化块并提示更新数量。

### 支持的内容

- 标题、列表、任务列表、引用、代码块（语法高亮）、表格（增删行列、对齐、表头固定、首列固定、横向滚动）。
- 数学公式：行内 `$...$`、块级 `$$...$$` 实时渲染；双击编辑 LaTeX。
- Mermaid / PlantUML：围栏块渲染成图；单击打开放大查看（缩放/平移/复制/删除），双击进入全窗口分屏源码编辑（左侧预览、右侧源码，支持高亮、补全、撤销重做和错误行提示）；编辑窗口通过「完成」或「取消」退出，`Esc` 只关闭补全候选，不退出编辑窗口。
  - 编辑区主题由 `mdman.mermaid.theme` / `mdman.mermaid.look` 控制。
  - 导出 DOCX/HTML/EPUB/PDF 使用导出管线基线（`redux-color` + `neo` + ELK）；需要跨环境保持主题时，可把主题写进图源码的 Mermaid 配置中。
- HTML 块与注释原样保留；无法保真表示的行内 HTML 会在顶部显示黄色警告并可对比源码。
- 脚注：`[^id]` 引用与 `[^id]: 定义`。
- `[toc]`：在编辑区整行输入 `[toc]` 生成目录块，标题变化时自动更新，可点击跳转。
- 分页符：独立一行 `<!-- pagebreak -->`，Word/PDF 导出为真正分页；`---` 仍是普通分隔线。

### 编辑辅助

- **表格**：单元格右键或表格上沿控制条可插删行列、对齐、删除表格、复制为 CSV、导出 CSV；`Tab` 在最后一格自动加行。
- **列编辑**：`Alt+拖选` 跨行选中同列文字，在弹出输入条中整列替换或删除。
- **自动配对**：括号与引号自动补全，选中文字包裹，右半边跳过，空配对退格整对删；不配对 Markdown 语法字符。
- **`/` 斜杠菜单**：行首输入 `/` 插入标题、列表、代码块、数学、Mermaid、PlantUML、思维导图、表格、图片、分页符、日期等，支持中文/英文/拼音过滤。
- **内部锚点跳转**：`[文字](#标题)` 跳转到当前文档标题，`[文字](./other.md#标题)` 打开目标 Markdown 并定位标题；标题按 GitHub 风格 slug 匹配（支持中文、重复标题 `-1` 后缀）。
- **图片粘贴/拖拽**：保存到 `mdman.imageFolder`（默认 `assets/`，支持 `${projectRoot}/assets`），自动生成相对路径并避免同名冲突。

### 查找、拼写、字数

- **查找替换**：`Ctrl+F` / `Ctrl+H`，编辑区右上角面板；高亮、命中计数、大小写/全词/正则；替换可一次撤销。
- **拼写检查**：工具栏「拼写」按钮开启，仅英文；`Alt+.` 或右键选择建议/忽略；支持 `mdman.spell.words` / `mdman.spell.flag`。
- **字数统计**：状态栏实时显示字数/字符/行数；有选区时显示选中统计；点击查看口径。

---

## 2. 导航与阅读

### 侧栏

- **大纲**：按标题层级展示，点击跳转；当前章节随滚动高亮；支持标题自动编号显示（`mdman.headingNumbering`）。
- **图表**：列出 Mermaid / PlantUML、独立图片、表格；优先识别图表上下方的中英文标题（`图` / `表` / `Figure` / `Fig.` / `Table` / `Tab.`，可带编号、分隔符与 Markdown 强调）；没有标题时图片回退 `alt` / 文件名，图回退类型，表回退表头。标题仍是普通段落，点击条目高亮图/表本体。
- **资源**：列出图片/附件引用，显示本地/缺失/远程/内嵌状态；支持引用式图片、HTML `<img>`、`file:` URI；右键可本地化远程图片、重命名本地资源、重新链接或移除缺失引用。

### 阅读模式

- **只读预览**：`Ctrl+Alt+R` 锁定编辑，保留复制、查找、折叠、图表查看、TOC/大纲跳转；外部更新保留阅读位置并提示变化块。
- **章节折叠**：只读预览下标题左侧出现折叠箭头，右键可折叠/展开全部；只影响显示不改 Markdown。
- **专注模式（`F8`）** / **打字机模式（`F9`）**：调暗非当前段落 / 输入时把当前段落滚到视口中线。
- **平铺显示** / **缩放**：工具栏按钮或 `Ctrl+滚轮`；缩放按文件记住。

---

## 3. 文档体检与属性

### 文档体检

工具栏「文档体检」或命令 `MDMan: 文档体检` 打开面板，检查：
- 标题跳级（可一键修正）
- 重复标题
- 表格列数不一致
- 空图片地址
- 占位/待办内容
- Mermaid / PlantUML 渲染错误
- 相对链接/图片文件缺失
- 内部锚点不存在（`#标题`）
- 图表编号重复（如两个「图1」/「表1」）
- 表头重复、整列为空

点击条目跳转并高亮；修复操作进入正常撤销栈。

### 文档属性

工具栏「属性」或右键「文档属性…」编辑 front matter 的 `title` / `author` / `version` / `status` / `reviewer`；其他字段与注释保持原样；无 front matter 时保存会创建。

---

## 4. AI 协作与批注

### 批注评审

- 选中文字 → 右键 **添加批注…** → 输入意见（未选中文字时会提示先选择；Word 导入的批注保留原 Word 锚点范围）。
- 工具栏「批注」按钮一键打开右侧批注面板，列出全部批注；点击条目定位高亮，面板内可直接回复、编辑评论、解决/重新打开、删除；点击正文紫色高亮也可打开锚定弹层。
- 批注保存在文档同目录的 `.mdman/reviews/<文档名>.json`，不写入 Markdown 正文。
- 支持锚点上下文（quote + prefix/suffix）匹配；找不到锚点时保留批注并在定位时提示。
- 批注 sidecar 损坏时会自动备份为 `.corrupt-<时间>` 并提示。
- `MDMan: 导出评审批注报告` 生成 Markdown 评审报告。

### Word 批注往返

- **导入 DOCX**：`docx2md.mjs --reviews=<json>` 从 `word/comments.xml` 抽取批注到 sidecar；支持 `commentsExtended.xml` 的已解决状态与回复；扩展导入自动传入该参数，正文只保留被批注的原文，不生成脚注。
- **导出 DOCX**：`md2docx.mjs --reviews=<json>` 将 sidecar 批注写回 Word 原生 comments（`comments.xml`、`commentRangeStart/End`、`commentReference`、关系与内容类型）。导出结果会提示写入数量和未匹配锚点数量。
- 导出会写回 `commentsExtended.xml` 的 `done`（已解决）状态；同一条批注的多条回复合并为一条批注正文，不生成独立的 Word 回复；同一 quote 多处出现时默认锚到第一处。

---

## 5. 资源管理

- 侧栏「资源」列出图片/附件引用及状态；缺失资源会在导出前弹出清单，可继续或取消。
- **远程图片**：默认不加载（CSP 限制 `img-src`）；可执行 `MDMan: 下载远程图片到本地…`，保存到 `imageFolder` 并改写同一 URL 的所有引用。
- 可设置 `mdman.image.allowRemote`（默认 `false`）允许编辑区直接加载 `https:` 图片（会联网，修改后需重新打开编辑器标签）。
- 本地资源支持：重命名（更新当前文档引用，失败回滚）、重新链接缺失资源、移除缺失引用。
- `MDMan: 清理未引用资源…`：扫描工作区 Markdown 引用，列出 `imageFolder` 中未引用文件，多选确认后删除。

---

## 6. 导出与导入

### 导出 Word（DOCX）

- 右键 `.md` 或编辑器正文 → 导出为 Word…；或命令面板 `MDMan: 导出为 Word…`；`MDMan: 再导出 Word` 用上次设置。
- 模板库：全局库（`mdman.docx.globalTemplateFolder`）与项目库（`mdman.docx.templateFolder`，默认 `.mdman/templates`）；项目库优先；可从 DOCX 抽取模板。
- 模板目录：每个模板一个独立目录 `<模板名>/`，内含 `style.json`（版式档案）和可选的 `page/`（页眉、页脚、背景水印 sidecar）。
- 支持：Mermaid / PlantUML 渲染为 PNG、公式 OMML、模板页眉页脚/背景水印、章节编号、目录域、批注、图表标题 `Caption` 样式。
- 版式覆盖：`mdman.docx.*` 显式设置覆盖模板，空值/0 表示跟随模板。
- 图表标题：
  - 导入 DOCX 时 `figure/figcaption` 图注还原为图片后的独立段落；
  - 导出时紧邻图片/表格的 `图/表/Figure/Table` 标题套用 Word `Caption` 样式；
  - 纯数字编号（如 `图 1` / `表 1`）会生成 Word `SEQ` 题注域，可在 Word 中更新域自动重排；附录/字母编号（如 `图A.1`）保留字面文字。

### 导入 Word / 批量导入

- 右键 `.docx` → **从 Word 导入 Markdown…**；右键文件夹 → **从目录批量导入 Word 为 Markdown…**。
- 处理标题层级/自动编号、图片抽取、表格、交叉引用、页眉页脚、批注 sidecar、图注、保真校验；加密/受保护 DOCX 给出可操作的中文提示。
- 批量导入保留相对目录结构，按文档名分资源目录，支持跳过/覆盖已有 Markdown。

### 导入 PDF / 批量导入

- **量胜于无，使用时请谨慎核对**，无法处理影印版、双列论文、加密/保护类PDF等，可能会生成半成品
- 右键 `.pdf` → **从 PDF 导入 Markdown…**；右键文件夹 → **从目录批量导入 PDF 为 Markdown…**。
- 只处理带文字层的 PDF：提取标题（按字号/层级）、段落、粗体、列表、表格、分割线、内嵌图片与矢量流程图（写入 `assets/`，流程图使用本机 Chrome/Edge 渲染）与页眉页脚清理；目录页直接忽略；输出含 front matter 的标准 Markdown，成功后自动用 MDMan 编辑器打开。
- 不抽取 PDF 模板；导入后的 Markdown 仍可使用现有 Word 模板导出 DOCX。
- 批量导入保留相对目录结构，支持跳过/覆盖已有 Markdown；失败明细按加密、扫描、无法读取、空文档分类。

### 导出 HTML / EPUB / PDF

- 入口：右键 **导出 ▸** 或命令面板 `MDMan: 导出为 HTML…` / `导出为 EPUB…` / `导出为 PDF…`。
- **HTML**：单文件自包含（CSS/图片/Mermaid/PlantUML/MathML 内嵌），支持 `[toc]` 锚点、分页样式。
- **EPUB 3**：OPF / nav / 正文 XHTML，元数据与图片/样式/MathML 打包，离线阅读。
- **PDF**：复用 HTML 管线 + 本机 Chrome/Edge `Page.printToPDF`；支持页面尺寸、页边距、页码：
  - `mdman.pdf.pageSize`: `a4` / `letter`
  - `mdman.pdf.margins`: `normal` / `narrow` / `none`
  - `mdman.pdf.pageNumbers`: 默认 `true`
- 导出前会检查缺失图片/附件；导出完成通知提供「打开文件 / 显示位置 / 复制路径」，跨平台调用系统默认程序。

---

## 7. 快捷键

所有快捷键可在右键 **更多 ▸ 快捷键设置…** 中自定义并校验冲突；`mdman.shortcuts` 也可直接编辑。

### 常用格式

| 快捷键 | 功能 |
|---|---|
| `Ctrl+B` / `Ctrl+I` / `Ctrl+U` | 加粗 / 斜体 / 下划线 |
| `Ctrl+Shift+\`` | 行内代码 |
| `Alt+Shift+5` | 删除线 |
| `Ctrl+K` | 超链接 |
| `Ctrl+Shift+I` | 插入图片 |
| `Ctrl+T` | 插入表格 |
| `Ctrl+Shift+K` | 代码块 |
| `Ctrl+Shift+Q` | 引用 |
| `Ctrl+Shift+[` / `Ctrl+Shift+]` | 有序 / 无序列表 |
| `Ctrl+Shift+X` | 任务列表 |
| `Ctrl+Shift+N` | 公式块 |
| `Ctrl+Shift+M` | Mermaid 图 |
| `Ctrl+Shift+U` | PlantUML 图 |
| `Ctrl+Shift+Backspace` | 删除表格行 |
| `Ctrl+Enter` | 表格下方加行 |
| `Alt+↑` / `Alt+↓` | 上移/下移当前行或块 |
| `Alt+←` / `Alt+→` | 左移/右移当前列 |
| `Ctrl+1` ~ `Ctrl+6` / `Ctrl+0` | 标题 1~6 / 正文 |
| `Ctrl+=` / `Ctrl+-` | 提升 / 降低标题级别 |

### 选择与视图

| 快捷键 | 功能 |
|---|---|
| `Ctrl+D` / `Ctrl+L` / `Ctrl+E` / `Ctrl+Alt+P` | 选词 / 选句 / 选样式域 / 选段落块 |
| `Ctrl+Home` / `Ctrl+End` | 文首 / 文末 |
| `Ctrl+F` / `Ctrl+H` | 查找 / 替换 |
| `Ctrl+/` | 源码模式切换 |
| `Ctrl+Alt+R` | 只读预览 |
| `Ctrl+Alt+H` | 隐藏/显示工具栏 |
| `Ctrl+Shift+L` | 切换 MDMan 侧栏 |
| `F8` / `F9` | 专注 / 打字机模式 |
| `Ctrl+滚轮` | 缩放 |
| `Alt+.` / `Ctrl+.` | 拼写快捷修复 |
| `Ctrl+Shift+V` | 粘贴为纯文本 |
| `Ctrl+Z` / `Ctrl+Y` | 撤销 / 重做（由编辑器历史处理） |

---

## 8. 设置

在 VS Code 设置搜索 `mdman`。

| 设置 | 默认 | 说明 |
|---|---|---|
| `mdman.imageFolder` | `assets` | 图片/附件落盘目录，相对当前文档；支持 `${projectRoot}/assets` |
| `mdman.image.allowRemote` | `false` | 是否允许编辑区直接加载 `https:` 图片（默认关，建议用远程图片本地化） |
| `mdman.blankLines` | `preserve` | `preserve` 保留未编辑空行；`normalize` 保存时压成单空行 |
| `mdman.mermaid.theme` | `redux-color` | Mermaid 主题（仅编辑区） |
| `mdman.mermaid.look` | `neo` | Mermaid 外观 `classic` / `handDrawn` / `neo`（仅编辑区） |
| `mdman.fontFamily` / `fontSize` / `lineHeight` / `paragraphSpacing` | 空 / 0 | 编辑区字体、字号、行距、段距 |
| `mdman.headingNumbering` | `off` | 标题自动编号默认值（`off` / `auto`），只显示不写入 Markdown |
| `mdman.autoPair` | `true` | 自动配对括号与引号 |
| `mdman.minimalEditThreshold` | `32768` | 达到字符数的大文件使用最小单区间写回 |
| `mdman.markdownLanguages` | `["markdown"]` | 允许富文本打开的语言 ID |
| `mdman.spell.words` | `[]` | 永不标错的词 |
| `mdman.spell.flag` | `[]` | 强制标红的词 |
| `mdman.shortcuts` | `{}` | 自定义快捷键（动作 ID → 组合键） |
| `mdman.pdf.pageSize` | `a4` | PDF 页面尺寸 `a4` / `letter` |
| `mdman.pdf.margins` | `normal` | PDF 页边距 `normal` / `narrow` / `none` |
| `mdman.pdf.pageNumbers` | `true` | PDF 是否显示页码 |
| `mdman.docx.templateFolder` | `.mdman/templates` | 项目模板库目录 |
| `mdman.docx.globalTemplateFolder` | 空 | 全局模板库目录（空 = globalStorage） |
| `mdman.docx.defaultTemplate` | 空 | 默认 Word 模板名 |
| `mdman.docx.toc` / `tocDepth` | `false` / `0` | Word 目录域与层级（0 = 跟随模板） |
| `mdman.docx.page` / `margins` | 空 | 页面尺寸/页边距覆盖（空 = 跟随模板） |
| `mdman.docx.bodyFontEastAsia` / `bodyFontLatin` / `headingFontEastAsia` / `bodySizeHalfPt` | 空 / 0 | Word 字体字号覆盖（空 = 跟随模板） |

---

## 9. Sidecar 数据与隐私

- `<文档目录>/.mdman/reviews/<文档名>.json`：批注与回复。
- `.mdman/templates/<模板名>/style.json`：项目 Word 模板版式档案。
- `.mdman/templates/<模板名>/page/`：模板的页眉、页脚、背景水印 sidecar（可选）。
- 所有数据都是本地文件；扩展不收集遥测、不上传内容、不使用 CDN。
- 损坏的批注 sidecar 会备份为 `.corrupt-<时间>`，不会静默覆盖；可把 sidecar 加入 `.gitignore` 或按团队约定提交。
- 编辑区默认不加载远程图片；开启 `mdman.image.allowRemote` 会联网，请按隐私要求决定。

---

## 10. 常见问题

- **导出提示找不到 pandoc**：安装 pandoc 3.x（`winget install --id JohnMacFarlane.Pandoc`），重开 VS Code。
- **Mermaid / PlantUML / PDF 失败**：确认本机有 Chrome 或 Edge；可设置 `MERMAID_BROWSER` / `PLANTUML_BROWSER` / `PDF_BROWSER` 指向浏览器路径。
- **DOCX 导入失败**：密码/RMS/IRM 加密文档需先解除保护另存；`.doc` 需先另存为 `.docx`；E-SafeNet/DLP 透明加密需把 node/pandoc 加入白名单。
- **批注 sidecar 损坏**：查看 `.mdman/` 下 `.corrupt-<时间>` 备份；修复 JSON 后重新打开。
- **图表标题编号更新**：纯数字标题导出为 Word `SEQ` 域，可在 Word 中按 `F9` 更新域；附录/字母编号保留字面文字。
- **远程图片不显示**：默认 CSP 禁止远程图片；右键资源 → 下载到本地，或开启 `mdman.image.allowRemote` 后重开标签。

---

## 许可

MIT。与任何第三方 Markdown 编辑器无关联，不使用其名称、代码或主题。

---

## 11. 设计约定与边界

MDMan 的核心约束是保源文：未编辑的顶层块在保存时保持原始字节，不会被格式化器或序列化器重排，因此 Git diff 只包含真正修改过的内容。

源码窗格与富文本视图共享同一份 TextDocument 缓冲区；任一侧修改都会同步到另一侧，关闭其中一个窗格时仍遵循 VS Code 原生的保存与不保存询问流程。

目录约定固定为两类：文档内容资源放在 `assets/`（由 `mdman.imageFolder` 控制，默认 `assets`），扩展自己的元数据一律放在 `.mdman/<功能>/` 下，不新增文档旁的顶层目录；后续功能也遵循这个规则。**单文档批注 sidecar 始终放在文档所在目录**：`<文档目录>/.mdman/reviews/<文档名>.json`，因此同一个文件单独打开或随文件夹打开都读写同一份记录，不会产生两份。**工作区共享的项目模板库**放在工作区根目录 `.mdman/templates/<模板名>/`，包含 `style.json` 与可选的 `page/`；全局模板库在 VS Code globalStorage 下使用同样的 `<模板名>/` 结构。如果团队希望共享评审数据，可以有选择地把文档目录下的 sidecar 提交到版本库。

导出 Word、HTML、EPUB 和 PDF 都依赖本机 pandoc 3.x；Mermaid、PlantUML 与 PDF 渲染还需要本机 Chrome 或 Edge，扩展不会联网下载浏览器或图表引擎。

编辑区的 Mermaid 主题由 `mdman.mermaid.theme` 和 `mdman.mermaid.look` 控制；导出管线使用固定的 `redux-color` 与 `neo` 基线，若需要跨环境保持一致，请把主题配置写进图源码本身。

PlantUML 引擎随扩展打包，支持离线渲染，但当前没有独立的主题设置项；图中的样式指令会随 PlantUML 源码一起交给内置引擎处理。

DOCX 导入时，Word 批注会抽取到评审 sidecar，正文只保留被批注文字，不会在正文中重复生成脚注定义。

DOCX 导出时，评审 sidecar 会写回 Word 原生批注；批注锚点按引用文字匹配，找不到锚点的批注会被跳过，并在导出结果中给出未写入数量。

DOCX 图表标题支持独立段落与 `figcaption` 两种来源；导入时图注会还原为独立段落，导出时紧邻图片或表格的标题会套用 Word 的 `Caption` 样式。

图表标题中的纯数字编号会导出为 Word 自动 `SEQ` 题注域，可在 Word 中更新域实现增删图后的自动重排；附录或字母编号仍保留字面文字。

参考文献直接写在 Markdown 的「参考文献」章节里，不需要额外文献库或 sidecar。

批注 sidecar 解析失败时，扩展会把损坏文件重命名为 `.corrupt-<时间>` 备份并提示用户，不会静默覆盖或永久丢弃原数据。

资源视图会区分本地、缺失、远程、内嵌和锚点引用；缺失资源会在导出前统一提示，并支持重新链接、移除引用以及本地资源重命名。

清理未引用资源会扫描当前工作区的 Markdown 引用后再列出候选文件，删除范围严格限制在 `mdman.imageFolder` 指向的目录内，并需要二次确认。

编辑区默认不加载远程图片；`mdman.image.allowRemote` 只是显式的联网开关，开启后需要重新打开编辑器标签，日常更推荐把远程图片下载到本地 assets。


当前版本不支持 Remote-SSH、vscode.dev 等远程或虚拟工作区；富文本视图会执行 Mermaid、PlantUML 与 KaTeX 渲染并读取工作区图片，因此要求工作区受信任。

扩展不包含遥测、不上传文档内容、不引用外部 CDN；拼写词典、KaTeX、Mermaid 和 PlantUML 都随扩展本地打包并按需加载。

文档体检只检查结构性与可定位问题，不会替用户判断业务内容是否正确；修复操作只修改明确可修正的结构问题并进入正常撤销栈。

Word 模板库分为全局库与项目库，同名模板项目库优先；版式设置采用空值表示未设置，只有用户显式填写时才覆盖模板档案中的对应字段。

PDF 导出复用 HTML 样式与图表渲染结果，再通过本机 Chromium 打印；页面尺寸、页边距和页码由 `mdman.pdf.*` 设置控制，当前不提供批量导出。

---

## 12. 快捷键与动作 ID 对照

| 快捷键 | 动作 | 动作 ID |
| --- | --- | --- |
| `Ctrl+B` | 加粗 | `bold` |
| `Ctrl+I` | 斜体 | `italic` |
| `Ctrl+U` | 下划线 | `underline` |
| `Ctrl+Shift+`` | 行内代码 | `inlineCode` |
| `Alt+Shift+5` | 删除线 | `strike` |
| `Ctrl+K` | 超链接 | `link` |
| `Ctrl+Shift+I` | 插入图片 | `insertImage` |
| `Ctrl+\` | 清除格式 | `clearFormat` |
| `Ctrl+1` | 标题 1 | `heading1` |
| `Ctrl+2` | 标题 2 | `heading2` |
| `Ctrl+3` | 标题 3 | `heading3` |
| `Ctrl+4` | 标题 4 | `heading4` |
| `Ctrl+5` | 标题 5 | `heading5` |
| `Ctrl+6` | 标题 6 | `heading6` |
| `Ctrl+0` | 段落 | `paragraph` |
| `Ctrl+=` | 提升标题级别 | `promoteHeading` |
| `Ctrl+-` | 降低标题级别 | `demoteHeading` |
| `Ctrl+T` | 插入表格 | `insertTable` |
| `Ctrl+Enter` | 表格下方加行 | `tableAddRow` |
| `Ctrl+Shift+Backspace` | 删除表格行 | `tableDeleteRow` |
| `Alt+Left` | 列左移 | `moveColumnLeft` |
| `Alt+Right` | 列右移 | `moveColumnRight` |
| `Ctrl+Shift+N` | 公式块 | `blockMath` |
| `Ctrl+Shift+M` | Mermaid | `mermaid` |
| `Ctrl+Shift+U` | PlantUML | `plantuml` |
| `Ctrl+Shift+K` | 代码块 | `codeBlock` |
| `Ctrl+Shift+Q` | 引用 | `blockquote` |
| `Ctrl+Shift+[` | 有序列表 | `orderedList` |
| `Ctrl+Shift+]` | 无序列表 | `bulletList` |
| `Ctrl+Shift+X` | 任务列表 | `taskList` |
| `Ctrl+]` | 增加缩进 | `indent` |
| `Ctrl+[` | 减少缩进 | `outdent` |
| `Alt+Up` | 上移行/块 | `moveBlockUp` |
| `Alt+Down` | 下移行/块 | `moveBlockDown` |
| `Ctrl+Home` | 跳到文首 | `docStart` |
| `Ctrl+End` | 跳到文末 | `docEnd` |
| `Ctrl+Alt+↑` | 跳到文首（方向键） | `docStartAlt` |
| `Ctrl+Alt+↓` | 跳到文末（方向键） | `docEndAlt` |
| `Ctrl+D` | 选中单词 | `selectWord` |
| `Ctrl+L` | 选中句子 | `selectSentence` |
| `Ctrl+E` | 选中样式域 | `selectScope` |
| `Ctrl+Alt+P` | 选中段落/块 | `selectBlock` |
| `Ctrl+/` | 源码模式 | `sourceMode` |
| `F8` | 专注模式 | `focusMode` |
| `F9` | 打字机模式 | `typewriterMode` |
| `Ctrl+Alt+H` | 隐藏/显示工具栏 | `toggleToolbar` |
| `Ctrl+Shift+L` | 侧栏 | `sidebar` |
| `Ctrl+Alt+R` | 只读预览 | `readOnly` |

自定义快捷键时在设置 `mdman.shortcuts` 中使用上表动作 ID；空字符串表示禁用该动作。

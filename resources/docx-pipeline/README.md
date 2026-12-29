# resources/docx-pipeline —— 内置 DOCX 导出管线

Markdown ↔ Word 双向转换的脚本与资产，随扩展打包，**无需任何外部安装**（除 pandoc 与 Chrome/Edge）。

## 它是什么

`MDMan` 的导出能力由这个目录驱动：Word 走 `md2docx.mjs`（mermaid/PlantUML → PNG、公式 → OMML、pandoc 转 OOXML、模板页眉页脚注入、目录域、结构自检）；HTML / EPUB 分别走 `md2html.mjs` / `md2epub.mjs`（mermaid/PlantUML → PNG、pandoc 输出、样式与元数据、结构自检）。

扩展在运行时通过 `findPipelineScripts` 定位脚本：只用随扩展打包的 `resources/docx-pipeline`，不读取任何外部 skill 路径或覆盖设置（插件独立运行）。

## 组成

| 路径 | 职责 |
|---|---|
| `scripts/md2docx.mjs` | 导出主入口：抽 front matter → mermaid 渲染 → pandoc → 页眉页脚 → 自检 |
| `scripts/docx2md.mjs` | 导入主入口（与 md2docx 成对）：修标题结构 → pandoc → 后处理 → 结构自检/保真校验 |
| `scripts/patch-document-xml.mjs` | docx2md 第 1 步：大纲级别/自动编号标题修成 Heading，保留分页符哨兵 |
| `scripts/normalize.lua` | docx2md 的 pandoc 过滤器：标题编号、图片属性清理、空 Div |
| `scripts/postprocess.mjs` | docx2md 第 3 步：图片重命名（保留已有图题）、表格/列表/交叉引用/ASCII 图整理 |
| `scripts/lint.mjs` / `fix-numbering.mjs` / `verify.mjs` | docx2md 的结构自检、编号体检、逐段保真校验 |
| `scripts/render-mermaid.mjs` | mermaid 块 → PNG（本地 Chrome/Edge 无头渲染，解析像素级质检） |
| `scripts/render-plantuml.mjs` | PlantUML 块 → PNG（本地 Chrome/Edge + 内置 `@plantuml/core` 引擎） |
| `scripts/md2html.mjs` | 导出单文件自包含 HTML（`lib/web-export.mjs`） |
| `scripts/md2epub.mjs` | 导出 EPUB 3（`lib/web-export.mjs`） |
| `styles/html.css` / `styles/epub.css` | HTML / EPUB 的内置阅读样式 |
| `scripts/build-reference.mjs` | style 档案 → reference.docx |
| `scripts/extract-style.mjs` | 从用户 DOCX 抽取 style 档案 |
| `scripts/make-reference.mjs` | 生成默认 reference.docx |
| `scripts/validate-docx.mjs` | OPC 结构自检 |
| `scripts/lib/` | 共享库：zip / page-furniture / docx-style / style-override / args |
| `templates/reference.docx` | 无模板时的默认 Word 模板 |
| `vendor/mermaid.min.js` | mermaid 运行库（**构建产物**：`esbuild.mjs` 构建时从 `node_modules/mermaid` 生成，不入库；版本跟随 `package.json` 的 `mermaid` 依赖） |
| `vendor/plantuml.js` / `plantuml-themes.js` | PlantUML 引擎与主题（**构建产物**：`esbuild.mjs` 从 `node_modules/@plantuml/core` 复制，不入库） |

## 来源与更新

这套脚本随扩展一起分发：无需任何外部 skill 或 `.pi/agent` 目录即可开箱导出，并允许在插件侧修 bug（例如缩进 mermaid 围栏）。

更新方式：从 skill 同步脚本时，把 `scripts/`、`templates/` 两个子目录整块替换，并**对照本 README 检查是否有新成员**。`vendor/` 不再从 skill 同步——它由扩展构建时从 `node_modules/mermaid` 生成（见下方差异说明）。改过脚本后必须跑：

```
npm run test:integration   # 真实 VS Code 里验证导出能用
```

> 警告：这些脚本不是本扩展的 TypeScript 源码，不会进 `npm run typecheck`。/ 修改后务必真机导出验证（模板 + 无模板都要）。

## 本目录特有的修改（与上游 skill 的差异）

- `render-mermaid.mjs` 与 `md2docx.mjs` 的 mermaid 围栏检测接受 `^[ \t]{0,3}````（带前导空格的缩进围栏），并在渲染前剥掉围栏自身的缩进——修复了曾有文档的 mermaid 图整个变成代码文本的问题。
- `md2docx.mjs` 的 **独立图片段落居中**：图片段落由 pandoc 产成 `<w:pStyle w:val="BodyText">`，模板的 BodyText 若带缩进或左对齐，图片会被推向右侧甚至超出页边（只显示一部分）。导出时把「只含图、不含文字」的段落改为去样式引用 + 显式缩进归零 + 居中（`<w:jc w:val="center"/>`）。表格内的图片段落不受影响（用占位符保护 `<w:tbl>` 区域）。
- **新增 `lib/style-override.mjs`**：把用户显式设过的字体 / 字号写进导出成品（设置覆盖模板那一档）。作用在**成品**而不是档案——档案是「这份文档本来长什么样」的记录，把临时偏好写进去会污染下次抽取。**关键约束**：OOXML 里 `<w:sz w:val="24"/>`（元素）是字号，而 `w:sz="4"`（属性）是表格边框粗细——一条通吃的正则会连边框一起改粗改细，且 Word 不报任何错。所以正则只认元素形态。
- **新增 `lib/args.mjs`**：6 个脚本共用的命令行登记表。此前各脚本各写一套解析，口径互不相同，共同后果是**不报错而静默跑默认值**（`--reference ref.docx` 里的值落成位置参数被丢掉，导出照样成功，只是用错了模板）。
- **mermaid 运行库改为构建产物**：上游 skill 用 `fetch-mermaid.mjs` 手工下载 `mermaid.min.js` 入库，版本号写死在脚本里，与扩展 `package.json` 的 `mermaid` 依赖是两份独立来源（曾出现 webview 12.2.0、导出 12.1.0）。本仓库删掉取库脚本与入库的 vendor，由 `esbuild.mjs` 每次构建时从 `node_modules/mermaid/dist/mermaid.min.js` 生成 `vendor/{mermaid.min.js,VERSION}`（已 gitignore，随包发布）。升级 mermaid 只需改 `package.json`。
- 重新同步上游时会覆盖这些修改，需留意。
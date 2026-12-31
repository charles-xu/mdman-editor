# resources/document-pipeline —— 内置文档转换管线

Markdown 与 Word / PDF / HTML / EPUB 之间的转换脚本与资产，随扩展打包、离线运行。DOCX 导出/导入需要 pandoc，图表渲染与 PDF 导出需要本机 Chrome/Edge；PDF 导入使用内置 PDF.js。

扩展通过 `findPipelineScripts` 定位脚本，只使用随扩展打包的 `resources/document-pipeline`，不读取外部 skill 路径或覆盖设置。

## 入口

| 路径 | 职责 |
|---|---|
| `scripts/md2docx.mjs` / `scripts/docx2md.mjs` | Markdown ↔ Word 主入口 |
| `scripts/pdf2md.mjs` | PDF → Markdown 主入口（文字层提取、版面重建、加密/扫描/损坏识别） |
| `scripts/md2html.mjs` / `scripts/md2epub.mjs` / `scripts/md2pdf.mjs` | HTML / EPUB / PDF 导出入口 |
| `scripts/render-mermaid.mjs` / `scripts/render-plantuml.mjs` | 图表块 → PNG（本地 Chrome/Edge 无头渲染） |
| `scripts/patch-document-xml.mjs` / `scripts/normalize.lua` / `scripts/postprocess.mjs` | docx2md 的预处理、pandoc 过滤器与后处理 |
| `scripts/lint.mjs` / `scripts/fix-numbering.mjs` / `scripts/verify.mjs` | 结构自检、编号检查与修正、逐段保真校验 |
| `scripts/extract-style.mjs` / `scripts/make-reference.mjs` / `scripts/build-reference.mjs` | 风格档案抽取、默认模板生成与档案重建模板 |
| `scripts/validate-docx.mjs` | OOXML/OPC 结构自检 |
| `styles/` | HTML / EPUB 内置样式 |
| `templates/reference.docx` | 无模板时的默认 Word 模板 |
| `scripts/lib/` | 共享库：参数解析、ZIP、样式/编号/批注、PDF 提取与版面、图表围栏、Web 导出等 |
| `vendor/` | 构建产物：Mermaid、PDF.js、PlantUML（由 `esbuild.mjs` / `scripts/vendor-pdfjs.mjs` 生成，不入库） |

## 约定

- 所有脚本为独立 Node ESM；命令行参数统一登记在 `scripts/lib/args.mjs`，由 `test/cliArgs.test.mjs` 校验注释与实现一致。
- `vendor/` 是构建产物，不在仓库中维护；升级依赖只改 `package.json`。
- 修改管线脚本后运行 `npm run preflight`；涉及 PDF 导入时同时运行 `pdf-import-audit.mjs` 与 `pdf-export-compare.mjs`。

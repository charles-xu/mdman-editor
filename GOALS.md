# Project Goals

How success is measured, overall and per subsystem. Every goal has a metric,
a baseline, a target, and a guardrail. Ordering = priority when goals conflict.

## Project goals

### G1 — 保源文编辑正确性

- **Metric:** 保源文相关测试（round-trip / block-stitch / minimal edit）通过率，以及 preflight 结果。
- **Baseline:** 100% 通过、0 失败（2026-12-30，`npm test` 全部通过）。
- **Target:** 每个发布版本保持 100% 通过，0 失败。
- **Guardrail:** `npm run preflight` 必须全绿；不得为通过新功能而删除或跳过已有保源文用例。
- **Method:** `npm test` 与 `npm run preflight`。

### G2 — 隐私与安全零回归

- **Metric:** 隐私扫描发现数（本机路径 / 用户名 / IP / 邮箱 / 令牌 / 禁止入库文件）。
- **Baseline:** 0 项 / 317 个文本文件（2026-12-30）。
- **Target:** 每个发布版本保持 0 项。
- **Guardrail:** SVG 净化、CSP、远程图片默认关闭等安全测试保持通过；禁止入库文件数为 0。
- **Method:** `node scripts/check-privacy.mjs` 与 `npm run preflight`。

### G3 — 首屏轻量与可回归

- **Metric:** 入口 JS/CSS 体积、dist 总预算、同机首帧耗时。
- **Baseline:** `webview.js` 101KB、`webview.css` 75KB、`extension.js` 262KB、dist 10.96MB/15.00MB；普通 Markdown 首帧 888.5ms、含 Mermaid 首帧 1220.8ms（2026-12-30，3 次中位数）。
- **Target:** dist 不超过 15MB 预算；入口 JS 不超过 120KB；重能力保持按需加载；同机首帧不显著退化（以基线为参照）。
- **Guardrail:** Mermaid / PlantUML / KaTeX / 拼写词典 / lowlight 不得进入首屏同步加载路径；`npm test` 与 `npm run preflight` 必须通过。
- **Method:** `node scripts/check-dist.mjs` 与 `npm run probe:open-latency`（同机、同文档、3 次中位数）。

### G4 — 架构可维护

- **Metric:** 循环依赖数、越层依赖数、核心大文件行数与拆分计划进度。
- **Baseline:** 0 循环依赖、0 越层依赖；132 个源码文件 / 283 条相对依赖；`main.ts` 1930 行、`provider.ts` 1300 行、`theme.css` 2564 行（2026-12-30）。
- **Target:** 循环依赖与越层依赖保持 0；按 `docs/REFACTOR-PLAN.md` 的里程碑推进（`main.ts` ≤700 行、`provider.ts` ≤900 行、`theme.css` 按功能拆分且单文件 ≤600 行）。
- **Guardrail:** 每次拆分后 `npm run preflight` 全绿；不得通过改变分层或引入新循环来换取行数下降。
- **Method:** `node scripts/check-architecture.mjs`、`wc -l` 与 `docs/REFACTOR-PLAN.md` 进度检查。

## Subsystem goals

### 文档同步与写回 → serves G1

- **Metric:** round-trip / block-stitch / minimal-edit 测试通过率。
- **Baseline:** 100% 通过（2026-12-30）。
- **Target:** 保持 100%，且写入失败/回滚路径有回归测试。
- **Guardrail:** 不改变 `acceptEdit` / `writeThrough` 的字节保真与回滚保护语义。
- **Method:** `npm test` 与 `npm run preflight`。

### 图表编辑与预览 → serves G3

- **Metric:** 图表相关测试通过率、入口是否加载 Mermaid/PlantUML、首帧耗时基线。
- **Baseline:** 图表测试全部通过；普通文档不加载 `mermaid.min.js`；普通/Mermaid 首帧为 888.5ms / 1220.8ms（2026-12-30）。
- **Target:** 保持测试全绿与懒加载边界，首帧不显著退化。
- **Guardrail:** 不把图表引擎移入入口同步路径；不破坏 Esc/完成/取消、撤销重做与错误行提示的既有交互。
- **Method:** `npm test`、`node scripts/probe/mermaid-gestures.mjs`、`npm run probe:open-latency`。

### 导出与 Word/Web 管线 → serves G1

- **Metric:** DOCX / HTML / EPUB / PDF 导出相关测试通过率与产物预算。
- **Baseline:** 导出相关测试全部通过；dist 10.96MB/15.00MB（2026-12-30）。
- **Target:** 每个版本保持测试通过且产物不超预算。
- **Guardrail:** 模板覆盖、图表/公式/批注往返与资源缺失提示不得退化。
- **Method:** `npm test`、`npm run preflight` 与 `node scripts/check-dist.mjs`。

## Met goals

- 2026-12-30 — G4 首轮拆分里程碑达成：`main.ts` 约 695 行（目标 ≤700）、`provider.ts` 约 897 行（目标 ≤900）、`theme.css` 拆为 8 个样式模块；循环依赖 0、越层依赖 0。

# 打开耗时基线

测量日期：2026-12-30
方法：`node scripts/probe/open-latency.mjs`
环境：Windows，真实 Chromium 无头模式（`scripts/probe/lib.mjs`），页面导航开始到编辑器首帧完成。

## 结果（3 次运行中位数）

| 场景 | 3 次结果 | 中位数 |
|---|---|---:|
| 普通 Markdown 文档首帧 | 888.5 / 884.6 / 1094.1 ms | **888.5 ms** |
| 含 Mermaid 图文档首帧（含按需加载与渲染） | 1207.0 / 1220.8 / 1239.2 ms | **1220.8 ms** |

## 产物体积基线

`node scripts/check-dist.mjs`：135/150 个文件，10.96MB / 15.00MB 预算。
入口：`dist/webview.js` 101KB、`dist/webview.css` 75KB、`dist/extension.js` 262KB。

## 使用约定

- 数字是**同机回归基线**，不是跨机器 SLA；换机器后重新记录。
- 优化前后使用同一命令、同一文档内容、至少 3 次取中位数，并同时报告产物预算与测试结果作为护栏。
- 当前未设置硬性耗时门禁；后续若引入性能目标，应同时写明目标、护栏和测量方法。

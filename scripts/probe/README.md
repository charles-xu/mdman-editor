# 探针（scripts/probe）

一次性手写探针反复出错，所以把「起浏览器 / 连 CDP / 解析 OOXML」固化在
[`lib.mjs`](lib.mjs)，业务探针只写「取什么值、怎么判定」。

> 与 `scripts/tmp/` 的区别：那里是草稿，不入库；这里是**长期保留的探针**，
> 改动产品后用它们复核。`scripts/**` 已被 `.vscodeignore` 排除，不会进安装包。

## 防错约定

这些约定是从真实错误里总结的：

1. **先自检，再判定。** 每个探针先确认「环境成立」（浏览器起来了、文件存在、
   目标元素找到了），不成立就抛错。绝不把「没测到」报成「不满足」——
   曾因为一个写错的正则把存在的 `Heading1` 判成不存在，还写进了变更日志。
2. **不拿正则断言 XML 结构。** Word 序列化会自由决定自闭合标签的空格
   （`<w:keepNext/>` 与 `<w:keepNext />` 都合法）。用 `styleXml()` 按
   `w:styleId` 定位，再用 `attrOf()` 取属性。
3. **真机交互用 CDP 真实输入**（`send('Input.dispatchMouseEvent', …)`）。
   合成事件（`dispatchEvent(new MouseEvent(...))`）到不了 `window` 上的监听，
   会给出假阴性。
4. **探针跑之前先 `node --check`**。以前在 heredoc 里现拼 JS，括号少一个、
   `const` 重复声明都发生过。
5. **判定函数返回布尔**，由 `report()` 统一打印；`finish()` 据失败数决定退出码。

## 现有探针

| 探针 | 用法 | 判据 |
|---|---|---|
| [`docx-align.mjs`](docx-align.mjs) | `node scripts/probe/docx-align.mjs [档案.json]` | 正文样式（Normal/BodyText/FirstParagraph）不得有 `<w:jc>`；档案给了 align 的标题级别要拿到同样的 jc；正文段落不得显式居中 |
| [`mermaid-gestures.mjs`](mermaid-gestures.mjs) | `node scripts/probe/mermaid-gestures.mjs` | 单击开放大层；双击进源码编辑且**不**开放大层 |
| [`viewport-sync.mjs`](viewport-sync.mjs) | `node scripts/probe/viewport-sync.mjs` | `.mle-host` 真是滚动容器；打开 watch 后顶部立刻报**文件行**；往下滚行号单调增大；滚到底落在文档后半段 |
| [`scroll-precision.mjs`](scroll-precision.mjs) | `node scripts/probe/scroll-precision.mjs [文档]` | 行号单调不减且每个采样点都落在某个块内；**底本**对（每块拟合出的块首行 = 它在文件里的真实行号，平均 \|偏差\| ≤ 1 行）；**块内跟随**（长块里行号确实在推进，且 `reveal.line` 往返残差 ≤ 3 行） |
| [`math-panel.mjs`](math-panel.mjs) | `node scripts/probe/math-panel.mjs` | 双击块公式就地展开源码面板；改 LaTeX 预览实时重排；Esc 收起并写回；面板里的删除连 `$$` 一起删；mermaid 面板有同样的删除 |
| [`reveal-center.mjs`](reveal-center.mjs) | `node scripts/probe/reveal-center.mjs` | 点大纲里的章节后，标题中线落在视口中线 ±24px（靠上 / 中间 / 靠下三处都测）；内容缩放 200% 时同样成立 |
| [`search-panel.mjs`](search-panel.mjs) | `node scripts/probe/search-panel.mjs` | `Ctrl+F` 打开面板并聚焦、输入后计数 `1/3` + 三处高亮 + 跳到第一个命中、`Enter` 走下一处、`Ctrl+H` 展开替换行、替换真的改到文档且**一次 Ctrl+Z 全退回**、`Esc` 关闭且焦点回编辑器、关掉后高亮清零；源码面板里 `Tab` 插入**两个空格**（不是制表符）且**不**跳到「完成」按钮、`Shift+Tab` 往返无损、`Enter` 插入换行且**不**把节点切成两块、公式框里同样；渲染失败时**不**把光标搬到源码末尾；mermaid 接受 2/4 空格与制表符缩进（旧文档照样渲染） |
| [`find-in-mermaid.mjs`](find-in-mermaid.mjs) | `node scripts/probe/find-in-mermaid.mjs` | 搜 mermaid 源码里的词计数命中、源码区被临时露出、高亮元素有可见高度、图上有命中边框；露出时行号仍在源码左侧（源码区是两栏网格，不是 `block`）、清空后源码收回且装饰清零 |
| [`paste-table-header.mjs`](paste-table-header.mjs) | `node scripts/probe/paste-table-header.mjs` | 光标在现有表格内粘贴表格时，每个表格必须**恰好一个表头行且在首行**，且粘贴的表格真的多出来（防「一个表格两个表头、第二个表头在表格内部」）；覆盖 15 种剪贴板形状 |
| [`search-edit-keeps-panel.mjs`](search-edit-keeps-panel.mjs) | `node scripts/probe/search-edit-keeps-panel.mjs` | 查找命中把 mermaid 源码露出来后，在源码里改掉命中的词：源码区**仍然可见**、光标仍在源码里、刚改的内容还在；按 Esc 之后才收回 |
| [`fill-width.mjs`](fill-width.mjs) | `node scripts/probe/fill-width.mjs` | 默认关时正文是 820px 居中窄栏（两侧 >16 留白）；点工具栏「平铺」后宿主 padding 16、内容根宽 = 宿主宽 − 32 且靠左（gapL/gapR = 16）、表格宽 > 820、状态写入 state；再点回到 820 居中 |
| [`diagram-toolbar.mjs`](diagram-toolbar.mjs) | `node scripts/probe/diagram-toolbar.mjs` | 查看层顶部居中工具条按 编辑→复制→删除→退出 排成一排（top=14、水平中心=窗口中心）；CDP 真实点击「复制」终态「已复制」（PNG 路径成功）；「编辑」关闭查看层并进入源码编辑态；「退出」只关层不进编辑态 |
| [`mermaid-line-numbers.mjs`](mermaid-line-numbers.mjs) | `node scripts/probe/mermaid-line-numbers.mjs` | 展开源码后行号个数 = 源码行数且从 1 连续；**每个行号数字的竖直位置与它那一行源码一致（偏差 ≤ 1px）**；工具条横跨面板并独占两栏上方（分栏不会把它挤成一栏）；行号不参与文本选择；回车增行后行号跟着加一个 |

`viewport-sync.mjs` 补的是宿主 smoke 测不到的那一段：桩里的 `postMessage` 是被直接
调用的，看不到「真滚一下会不会触发上报」。**顶部一行报不出来**这类 bug 只在真布局里
才现形——探针加上后立刻抓到过（`.mle-host` 有 1.5rem 内边距，probe 点在 padding 里
`posAtCoords` 返回 null，于是文档第一块从没被上报）。

`scroll-precision.mjs` 量的是**跟随精度**，两个误差源分开算：

1. **底本**。块 → 行的映射必须建在文件自己的字节上。真值取自「文字在文件里唯一命中的
   块」（即单行块），把块内采样点对 `fraction` 做最小二乘，**截距**就是块首行，拿它与
   真值比——底本选错会整体偏、且表格越多偏得越狠。曾经拿 `getMarkdown()` 当底本，实测
   两篇：本仓 README（13 表）平均偏 13.3 行；一篇 3936 行、99 张表的长文档偏 109.7 行
   （最大 228）。修好后是 0.2~0.4 行。
2. **块内粒度**。块内插值没有独立真值（「代码块第三行该落在屏幕哪」是取舍不是事实），
   所以量可观测的两件事：长块内行号是否在推进；`reveal.line N` 之后报回来的是不是 N
   （两个方向用同一套比例才自洽）。

这项指标**依赖 `dist/` 里的产物**，所以改完 `main.ts` 必须 `npm run build` 再跑。

不给档案时，`docx-align.mjs` 用一个「正文样本居中」的合成档案——那正是导致
「用模板导出全都居中」的输入，所以这个探针同时也是那条 bug 的回归检查。

## npm 脚本

```bash
npm run probe:align      # 导出对齐
npm run probe:gestures   # Mermaid 手势
npm run probe:viewport   # 三处联动的视口上报
npm run probe:precision  # 源码区跟随精度（底本 + 块内）
npm run probe:math       # 公式源码面板
npm run probe:search     # 查找替换面板 + 源码区 Tab / 光标
npm run probe:find       # 查找命中落在 mermaid 源码里时露出源码
npm run probe:mermaid-lines  # mermaid 源码面板的行号与对齐
npm run probe:search-edit   # 在查找露出的源码里改字，面板不能自己收起
npm run probe:paste-table    # 光标在表格内粘贴表格，不能变双表头
```

八个探针都需要先 `npm run build`（它们读 `dist/`）。

## 写新探针

```js
import { withBrowser, report, requireEnv, finish } from './lib.mjs';

let failures = 0;
await withBrowser({ content: '# 标题\n\n正文。\n', label: 'my-probe' }, async ({ evaluate, waitFor, close }) => {
  await waitFor(`!!document.querySelector('.mle-content')`, { what: '编辑器挂载' });
  const ok = await evaluate(`document.querySelectorAll('.mle-content p').length > 0`);
  failures += report('正文段落渲染出来了', ok === true);
  close();
});
finish(failures);
```
/**
 * 从 `theme.css` 的源码文本里取出某条规则的声明体。
 *
 * 两个测试文件都要「按选择器查 CSS 规则」，各写一份就会像现在这样漂移：
 * 一份处理了选择器列表里的逗号续行，另一份没处理。这里只留一份，两份测试共用。
 *
 * `ruleBody` 要对**每个**出现位置都试：`.mle-tb-toggle` 会先命中
 * `.mle-tb-toggle[data-tooltip]`（那是另一个选择器，紧跟的不是 `{`），
 * 只看第一处就会返回 null，报「缺少规则」而规则明明在下一段。
 *
 * 调用方负责先把注释剥掉：仓库里的注释习惯引用选择器来解释「为什么这么写」，
 * 不剥注释时 `indexOf` 会先命中注释里那次提及。`themeCss()` 已经做了这一步。
 */
import { readFileSync } from 'node:fs';

export function ruleBody(css, selector) {
  let from = 0;
  for (;;) {
    const at = css.indexOf(selector, from);
    if (at < 0) return null;
    const open = css.indexOf('{', at);
    const close = css.indexOf('}', open);
    if (open < 0 || close < 0) return null;
    // 确认 `{` 与选择器之间只有空白或逗号续行的其它选择器（不是跨到了下一条规则）
    const between = css.slice(at + selector.length, open);
    if (/^[\s,]/.test(between) || between.trim() === '') return css.slice(open, close);
    from = at + selector.length;
  }
}

/**
 * 读 theme.css 及其 @import 的样式模块，并剥掉注释——所有按选择器断言的测试都该用这个。
 * 保持 @import 顺序：后加载的规则覆盖先加载的规则。
 */
export function themeCss() {
  const entry = new URL('../../src/webview/theme.css', import.meta.url);
  const entrySource = readFileSync(entry, 'utf8');
  const imported = [...entrySource.matchAll(/@import\s+['"]([^'"]+)['"]/g)]
    .map(match => readFileSync(new URL(match[1], entry), 'utf8'))
    .join('\n');
  const source = imported || entrySource;
  return source.replace(/\/\*[\s\S]*?\*\//g, '');
}
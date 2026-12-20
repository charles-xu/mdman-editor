/**
 * 标题自动编号的宿主侧状态：按文档覆盖值（工具栏「编号」按钮）优先，
 * 没有覆盖时跟随 `mdman.headingNumbering`。
 *
 * 为什么单独一个模块：这个开关现在同时影响三个宿主侧消费者——大纲树
 * （`index.ts`）、导出管线（`docxPipeline.ts` 在导出瞬间取当前文档的开关）、
 * 以及渲染层的初始默认值（经 provider 的 options 下发）。放在一处，三处
 * 不可能各自算出不同答案。
 *
 * 覆盖值只在当前窗口会话内有效（与 webview state 的生命周期一致）：渲染层
 * 切换时通过 `headingNumbering.set` 报上来，重新加载后由渲染层恢复状态时再报一次。
 */
import * as vscode from 'vscode';

/** document uri string → 用户是否在工具栏里打开/关掉了这个文档的编号。 */
const overrides = new Map<string, boolean>();

export function setHeadingNumberingOverride(uri: vscode.Uri, enabled: boolean): void {
  overrides.set(uri.toString(), enabled);
}

/**
 * 某个文档当前的标题编号模式：`auto` 或 `off`。
 * 不传 `uri` 时只看全局设置（例如没有具体文档的命令）。
 */
export function headingNumberingModeFor(uri?: vscode.Uri): 'off' | 'auto' {
  if (uri) {
    const override = overrides.get(uri.toString());
    if (override !== undefined) return override ? 'auto' : 'off';
  }
  return vscode.workspace.getConfiguration('mdman').get<string>('headingNumbering', 'off') === 'auto'
    ? 'auto'
    : 'off';
}

/** 测试用：清空所有按文档覆盖值。 */
export function resetHeadingNumberingOverrides(): void {
  overrides.clear();
}

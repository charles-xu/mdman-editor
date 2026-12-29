/** 标题自动编号的宿主侧状态：按文档覆盖值优先，其次全局设置。 */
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

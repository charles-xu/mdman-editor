import * as vscode from 'vscode';

function nonce(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  for (let i = 0; i < 32; i += 1) out += chars.charAt(Math.floor(Math.random() * chars.length));
  return out;
}

/**
 * Webview HTML with a nonce CSP. No CDN: every asset ships in the VSIX.
 *
 * 两处与 esbuild 的代码分割配套：
 *  - `type="module"`：拆分后的入口带顶层 `import … from "./chunk-…js"`，普通
 *    script 标签解析到它会在第一行就 SyntaxError，整个编辑器不启动。
 *  - `script-src` 里加 `${cspSource}`：chunk 是动态 import 的，不挂在入口 nonce
 *    上。只写 nonce 时块加载被 CSP 拦掉，表现恰好是最坏的「没有报错、图不出来」
 *    —— mermaid 与拼写词典都是 chunk。
 */
export function renderWebviewHtml(webview: vscode.Webview, extensionUri: vscode.Uri, allowRemoteImages = false): string {
  const cspSource = webview.cspSource;
  // 每次创建 webview 都换一个查询串：同名入口文件（webview.js / webview.css）
  // 在扩展重新安装后路径不变，webview 的 Service Worker 缓存可能继续返回旧脚本。
  const bust = Date.now().toString(36);
  const withBust = (uri: vscode.Uri): string => {
    const base = uri.toString();
    return `${base}${base.includes('?') ? '&' : '?'}v=${bust}`;
  };
  const scriptUri = withBust(webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'dist', 'webview.js')));
  const styleUri = withBust(webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'dist', 'webview.css')));
  const vendorUri = (name: string): string => withBust(webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, 'resources', 'document-pipeline', 'vendor', name)
  ));
  const mermaidLibUri = vendorUri('mermaid.min.js');
  const plantumlLibUri = vendorUri('plantuml.js');
  const plantumlThemesUri = vendorUri('plantuml-themes.js');
  const n = nonce();
  // `object-src 'none'` is redundant under `default-src 'none'`, but stating it
  // keeps a future relaxation of default-src from silently allowing plugins.
  // `frame-src 'none'` likewise: this editor never embeds a frame.
  const csp = [
    "default-src 'none'",
    `img-src ${cspSource} data: blob:${allowRemoteImages ? ' https:' : ''}`,
    `style-src ${cspSource} 'unsafe-inline'`,
    `script-src 'nonce-${n}' ${cspSource}`,
    `font-src ${cspSource}`,
    `worker-src ${cspSource} blob:`,
    "object-src 'none'",
    "frame-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
  return /* html */ `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta http-equiv="Content-Security-Policy" content="${csp}" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <link rel="stylesheet" href="${styleUri}" />
    <title>MDMan Editor</title>
  </head>
  <body>
    <div id="live-editor" data-mermaid-lib="${mermaidLibUri}" data-plantuml-lib="${plantumlLibUri}" data-plantuml-themes="${plantumlThemesUri}"></div>
    <script type="module" nonce="${n}" src="${scriptUri}"></script>
  </body>
</html>`;
}

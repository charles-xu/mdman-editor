/**
 * DOCX 导出用的 vendor mermaid 是构建产物，必须与 webview 打的 mermaid 是同一版。
 *
 * 回归：vendor/mermaid.min.js 曾是手工拉取入库的副本（12.1.0），而 package.json 已经
 * 升到 12.2.0 —— 编辑器里预览的图和导出到 Word 的图来自两个版本，0.9.6 的发布包里
 * 就是这个状态。现在 vendor 不再入库，由 esbuild.mjs 构建时从 node_modules/mermaid
 * 生成（.gitignore 忽略），版本只有 node_modules 一个来源。这里钉住构建产物三件事：
 * 版本号一致、字节一致、产物仍暴露全局 mermaid（render-mermaid 靠 <script src> 注入后取全局）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VENDOR = path.join(ROOT, 'resources', 'document-pipeline', 'vendor');

test('vendor/VERSION 记录的版本与已安装的 mermaid 一致', () => {
  const installed = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'node_modules', 'mermaid', 'package.json'), 'utf8'),
  ).version;
  const versionFile = path.join(VENDOR, 'VERSION');
  assert.ok(fs.existsSync(versionFile), '缺少构建产物 vendor/VERSION，先运行 npm run build');
  const firstLine = fs.readFileSync(versionFile, 'utf8').split('\n')[0];
  assert.equal(
    firstLine,
    `mermaid ${installed}`,
    'vendor/VERSION 与已安装的 mermaid 版本不一致，重新运行 npm run build',
  );
});

test('vendor/mermaid.min.js 与 node_modules/mermaid/dist/mermaid.min.js 字节一致', () => {
  const shippedPath = path.join(VENDOR, 'mermaid.min.js');
  assert.ok(fs.existsSync(shippedPath), '缺少构建产物 vendor/mermaid.min.js，先运行 npm run build');
  const shipped = fs.readFileSync(shippedPath);
  const installed = fs.readFileSync(path.join(ROOT, 'node_modules', 'mermaid', 'dist', 'mermaid.min.js'));
  assert.ok(shipped.equals(installed), 'vendor/mermaid.min.js 不是当前安装版本的产物，重新运行 npm run build');
});

test('vendor 产物仍暴露全局 mermaid（render-mermaid 依赖 <script src> 注入）', () => {
  const shippedPath = path.join(VENDOR, 'mermaid.min.js');
  assert.ok(fs.existsSync(shippedPath), '缺少构建产物 vendor/mermaid.min.js，先运行 npm run build');
  const shipped = fs.readFileSync(shippedPath, 'utf8');
  assert.ok(shipped.includes('globalThis["mermaid"]'));
});

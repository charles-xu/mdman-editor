/**
 * DOCX 导出必须把 PlantUML 围栏渲染成图片，而不是把源码原样放进 Word。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPTS = path.join(ROOT, 'resources', 'document-pipeline', 'scripts');
const CHROME = [
  process.env.PLANTUML_BROWSER,
  process.env.MERMAID_BROWSER,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].filter(Boolean).find(p => existsSync(p));
const hasPandoc = spawnSync('pandoc', ['--version'], { stdio: 'ignore', timeout: 15000 }).status === 0;
const skip = !hasPandoc ? '未安装 pandoc' : !CHROME ? '找不到 Chrome/Edge' : false;

const { readZip } = await import(
  new URL('../resources/document-pipeline/scripts/lib/zip.mjs', import.meta.url).href
);

function docText(docxPath) {
  const parts = readZip(readFileSync(docxPath));
  const xml = parts.get('word/document.xml').toString('utf8');
  const text = [...xml.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map(m => m[1]).join('');
  const media = [...parts.keys()].filter(k => k.startsWith('word/media/'));
  return { xml, text, media };
}

test('DOCX 导出：PlantUML 渲染为 PNG，与 Mermaid 混排时顺序正确', { skip }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'mdman-puml-docx-'));
  try {
    const md = path.join(dir, 'doc.mdtxt');
    writeFileSync(
      md,
      [
        '# 图测试',
        '',
        '```mermaid',
        'graph LR',
        '  A --> B',
        '```',
        '',
        '图: 流程图',
        '',
        '```plantuml',
        '@startuml',
        'Alice -> Bob : 你好',
        '@enduml',
        '```',
        '',
        '图: 时序图',
        '',
        '见 {{图:流程图}} 与 {{图:时序图}}。',
        '',
      ].join('\n'),
      'utf8'
    );
    const out = path.join(dir, 'doc.docx');
    const r = spawnSync(
      process.execPath,
      [path.join(SCRIPTS, 'md2docx.mjs'), md, '-o', out, '--no-style', '--json'],
      { encoding: 'utf8', timeout: 180000 }
    );
    assert.equal(r.status, 0, r.stderr || r.stdout);
    const report = JSON.parse(r.stdout.slice(r.stdout.indexOf('{'), r.stdout.lastIndexOf('}') + 1));
    assert.equal(report.mermaid.rendered, 1, 'Mermaid 应渲染 1 张');
    assert.equal(report.plantuml.blocks, 1, '应识别 1 个 PlantUML 块');
    assert.equal(report.plantuml.rendered, 1, 'PlantUML 应渲染 1 张');
    assert.deepEqual(report.plantuml.failed, []);
    assert.deepEqual(report.warnings, []);

    const { xml, text, media } = docText(out);
    assert.equal(media.length, 2, 'Word 里应有 2 张图片（Mermaid + PlantUML）');
    assert.ok(!text.includes('@startuml') && !xml.includes('@startuml'), 'PlantUML 源码不应进入成品');
    assert.ok(!text.includes('graph LR'), 'Mermaid 源码不应进入成品正文');
    assert.ok(text.includes('图: 流程图'), `原有标题文字应保留：${text.slice(0, 200)}`);
    assert.ok(!text.includes('图 1 流程图'), '不应自动再插入编号标题');
    assert.ok(text.includes('{{图:流程图}}'), '引用文字应原样保留');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('DOCX 导出：--no-plantuml 保留代码块（不渲染）', { skip }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'mdman-puml-docx-off-'));
  try {
    const md = path.join(dir, 'doc.mdtxt');
    writeFileSync(md, '# 标题\n\n```plantuml\n@startuml\nA -> B\n@enduml\n```\n', 'utf8');
    const out = path.join(dir, 'doc.docx');
    const r = spawnSync(
      process.execPath,
      [path.join(SCRIPTS, 'md2docx.mjs'), md, '-o', out, '--no-style', '--no-plantuml', '--no-mermaid', '--json'],
      { encoding: 'utf8', timeout: 90000 }
    );
    assert.equal(r.status, 0, r.stderr || r.stdout);
    const report = JSON.parse(r.stdout.slice(r.stdout.indexOf('{'), r.stdout.lastIndexOf('}') + 1));
    assert.equal(report.plantuml, 'skipped (--no-plantuml)');
    const { text } = docText(out);
    assert.ok(text.includes('@startuml'), '关闭渲染时应保留 PlantUML 代码文本');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

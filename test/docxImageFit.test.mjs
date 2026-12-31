/**
 * DOCX 图片段落：不能被模板的固定行距裁成一条；超大图不能被页面裁掉。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPTS = path.join(ROOT, 'resources', 'document-pipeline', 'scripts');
const hasPandoc = spawnSync('pandoc', ['--version'], { stdio: 'ignore', timeout: 15000 }).status === 0;

const { readZip } = await import(
  new URL('../resources/document-pipeline/scripts/lib/zip.mjs', import.meta.url).href
);

function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function makeTallPng(w, h) {
  const stride = 1 + w * 3;
  const raw = Buffer.alloc(stride * h, 0xff);
  for (let y = 0; y < h; y += 1) raw[y * stride] = 0;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

test('DOCX 图片：段落强制单倍行距/不贴网格，超长图按页面高度等比缩小', { skip: !hasPandoc ? '未安装 pandoc' : false }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'mdman-imgfit-'));
  try {
    const png = path.join(dir, 'tall.png');
    writeFileSync(png, makeTallPng(300, 2400));
    const md = path.join(dir, 'doc.mdtxt');
    writeFileSync(md, '# 标题\n\n![长图](tall.png)\n', 'utf8');
    const out = path.join(dir, 'doc.docx');
    const r = spawnSync(
      process.execPath,
      [path.join(SCRIPTS, 'md2docx.mjs'), md, '-o', out, '--no-style', '--no-mermaid', '--no-plantuml', '--json'],
      { encoding: 'utf8', timeout: 60000 }
    );
    assert.equal(r.status, 0, r.stderr || r.stdout);
    const report = JSON.parse(r.stdout.slice(r.stdout.indexOf('{'), r.stdout.lastIndexOf('}') + 1));
    assert.ok(report.imgScaled >= 1, '超长图应触发按页面高度缩放');

    const parts = readZip(readFileSync(out));
    const xml = parts.get('word/document.xml').toString('utf8');
    assert.match(xml, /<w:spacing w:before="0" w:after="0" w:line="\d+" w:lineRule="atLeast"\/>/, '图片段落行高应至少等于图片高度');
    assert.match(xml, /<w:snapToGrid w:val="0"\/>/, '图片段落必须关闭网格对齐');
    const ext = xml.match(/<wp:extent cx="(\d+)" cy="(\d+)"/);
    assert.ok(ext, '缺少 wp:extent');
    const cx = Number(ext[1]);
    const cy = Number(ext[2]);
    assert.ok(cy <= 8460000, `图片高度应在页面可显示范围内：${cy}`);
    assert.ok(Math.abs(cx / cy - 300 / 2400) < 0.01, `缩放应保持宽高比：${cx}/${cy}`);
    const aext = xml.match(/<a:ext cx="(\d+)" cy="(\d+)"/);
    if (aext) {
      assert.equal(Number(aext[1]), cx, 'a:ext 与 wp:extent 宽度应一致');
      assert.equal(Number(aext[2]), cy, 'a:ext 与 wp:extent 高度应一致');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

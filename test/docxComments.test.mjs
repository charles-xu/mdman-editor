import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const { injectDocxComments, extractDocxComments } = await import('../resources/document-pipeline/scripts/lib/docx-comments.mjs');
const { readZip, writeZip } = await import('../resources/document-pipeline/scripts/lib/zip.mjs');

test('DOCX 批注：导入抽取为 sidecar 线程，导出写回 Word comments', () => {
  const pandoc = spawnSync('pandoc', ['--version'], { stdio: 'ignore' });
  if (pandoc.status !== 0) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdman-docx-comments-'));
  try {
    const baseMd = path.join(dir, 'base.md');
    const baseDocx = path.join(dir, 'base.docx');
    fs.writeFileSync(baseMd, '# 标题\n\n正文需要确认。\n', 'utf8');
    assert.equal(spawnSync('pandoc', [baseMd, '-o', baseDocx], { encoding: 'utf8' }).status, 0);
    const result = injectDocxComments(baseDocx, [{
      id: 't1', status: 'open', createdAt: '2026-12-29T00:00:00Z', author: '张三',
      anchor: { quote: '正文需要确认' },
      comments: [{ id: 'c1', author: '张三', createdAt: '2026-12-29T00:00:00Z', body: '请补充依据' }],
    }]);
    assert.equal(result.injected, 1);
    const threads = extractDocxComments(fs.readFileSync(baseDocx));
    assert.equal(threads.length, 1);
    assert.equal(threads[0].anchor.quote, '正文需要确认。');
    assert.equal(threads[0].comments[0].body, '请补充依据');
    const parts = readZip(fs.readFileSync(baseDocx));
    assert.match(parts.get('word/comments.xml').toString('utf8'), /请补充依据/);
    assert.match(parts.get('word/document.xml').toString('utf8'), /commentRangeStart/);
    assert.match(parts.get('word/commentsExtended.xml').toString('utf8'), /commentEx/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Word commentsExtended：已解决状态与回复线程导入', () => {
  const docXml = '<w:document><w:body><w:p><w:commentRangeStart w:id="0"/><w:r><w:t>正文</w:t></w:r><w:commentRangeEnd w:id="0"/></w:p></w:body></w:document>';
  const commentsXml = '<w:comments><w:comment w:id="0" w:author="张三" w:date="2026-01-01T00:00:00Z"><w:p w14:paraId="11111111"><w:r><w:t>请确认</w:t></w:r></w:p></w:comment><w:comment w:id="1" w:author="李四" w:date="2026-01-02T00:00:00Z"><w:p w14:paraId="22222222"><w:r><w:t>已确认</w:t></w:r></w:p></w:comment></w:comments>';
  const extXml = '<w15:commentsEx><w15:commentEx w15:paraId="11111111" w15:done="1"/><w15:commentEx w15:paraId="22222222" w15:paraIdParent="11111111"/></w15:commentsEx>';
  const buf = writeZip([
    { name: 'word/document.xml', data: Buffer.from(docXml, 'utf8') },
    { name: 'word/comments.xml', data: Buffer.from(commentsXml, 'utf8') },
    { name: 'word/commentsExtended.xml', data: Buffer.from(extXml, 'utf8') },
  ]);
  const threads = extractDocxComments(buf);
  assert.equal(threads.length, 1);
  assert.equal(threads[0].status, 'resolved');
  assert.equal(threads[0].comments.length, 2);
  assert.equal(threads[0].comments[1].body, '已确认');
});

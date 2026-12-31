import { test } from 'node:test';
import assert from 'node:assert/strict';

const { styleCaptionParagraphs } = await import('../resources/document-pipeline/scripts/lib/docx-captions.mjs');

test('图表标题导出：紧邻图/表的标题套用 Word Caption 样式，普通正文不误判', () => {
  const doc = [
    '<w:p><w:r><w:t>图 1 架构</w:t></w:r></w:p>',
    '<w:p><w:r><w:drawing/></w:r></w:p>',
    '<w:p><w:pPr><w:pStyle w:val="BodyText"/></w:pPr><w:r><w:t>图 1 架构</w:t></w:r></w:p>',
    '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>x</w:t></w:r></w:p></w:tc></w:tr></w:tbl>',
    '<w:p><w:r><w:t>表 1 说明</w:t></w:r></w:p>',
    '<w:p><w:r><w:t>图 1 用于说明架构，不是标题。</w:t></w:r></w:p>',
  ].join('');
  const result = styleCaptionParagraphs(doc);
  assert.equal(result.styled, 3);
  assert.equal(result.fields, 3);
  assert.match(result.xml, /<w:pStyle w:val="Caption"\/>/);
  assert.ok(result.xml.includes('SEQ 图 \\* ARABIC'));
  assert.ok(result.xml.includes('SEQ 表 \\* ARABIC'));
  assert.match(result.xml, /<w:t>1<\/w:t>/);
  assert.ok(result.xml.includes('<w:p><w:r><w:t>图 1 用于说明架构，不是标题。</w:t></w:r></w:p>'), '带句号的正文句子不应套 Caption 样式');
});

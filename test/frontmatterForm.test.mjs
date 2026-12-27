import { test } from 'node:test';
import assert from 'node:assert/strict';

const { readMeta, writeMeta } = await import('../dist/test/frontmatterForm.js');

test('读取并更新五个元数据字段，保留未知字段与注释', () => {
  const original = '---\ntitle: 旧标题\nauthor: 张三\n# 注释保留\ncustom: keep\nstatus: 草稿\n---\n';
  const values = readMeta(original);
  assert.equal(values.title, '旧标题');
  assert.equal(values.author, '张三');
  assert.equal(values.status, '草稿');
  assert.equal(values.version, '');

  const result = writeMeta(original, { ...values, title: '新标题', version: 'v1.2', reviewer: '李四', status: '评审中' });
  assert.equal(result.created, false);
  assert.match(result.frontMatter, /title: 新标题/);
  assert.match(result.frontMatter, /version: v1\.2/);
  assert.match(result.frontMatter, /reviewer: 李四/);
  assert.match(result.frontMatter, /status: 评审中/);
  assert.match(result.frontMatter, /# 注释保留/);
  assert.match(result.frontMatter, /custom: keep/);
  assert.equal(readMeta(result.frontMatter).reviewer, '李四');
});

test('没有 front matter 时创建，只写非空字段', () => {
  const created = writeMeta(null, { title: '设计文档', author: '', version: 'v1', status: '', reviewer: '' });
  assert.equal(created.created, true);
  assert.equal(created.frontMatter, '---\ntitle: 设计文档\nversion: v1\n---\n');
  assert.equal(readMeta(created.frontMatter).author, '');
});

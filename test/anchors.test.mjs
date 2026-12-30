import { test } from 'node:test';
import assert from 'node:assert/strict';

const { findHeadingByFragment, headingSlugs } = await import('../dist/test/anchors.js');

test('内部锚点：按 GitHub 风格标题 slug 匹配，支持中文与重复后缀', () => {
  const md = '# 标题\n\n## 子标题\n\n## 子标题\n\n## **粗体** 标题\n';
  assert.equal(findHeadingByFragment(md, '子标题')?.line, 2);
  assert.equal(findHeadingByFragment(md, '%E5%AD%90%E6%A0%87%E9%A2%98-1')?.line, 4);
  assert.equal(findHeadingByFragment(md, '粗体-标题')?.line, 6);
  assert.equal(findHeadingByFragment(md, '不存在'), null);
  assert.deepEqual(headingSlugs([{ text: 'A' }, { text: 'A' }]), ['a', 'a-1']);
});

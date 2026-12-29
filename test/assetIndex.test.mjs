import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { extractAssetRefs, replaceAssetTarget, removeAssetTarget } = await import('../dist/test/assetIndex.js');

test('资源索引：本地/缺失/远程/链接与代码围栏', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdman-assets-'));
  try {
    fs.mkdirSync(path.join(dir, 'assets'));
    fs.writeFileSync(path.join(dir, 'assets', 'a.png'), 'x');
    const md = [
      '![图](assets/a.png)',
      '![缺](assets/missing.png)',
      '![远程](https://example.com/a.png)',
      '[附件](docs/a.pdf)',
      '```md',
      '![代码里](assets/code.png)',
      '```',
    ].join('\n');
    const refs = extractAssetRefs(md, dir);
    assert.deepEqual(refs.map(r => `${r.kind}:${r.status}:${r.target}`), [
      'image:local:assets/a.png',
      'image:missing:assets/missing.png',
      'image:remote:https://example.com/a.png',
      'link:missing:docs/a.pdf',
    ]);
    const replaced = replaceAssetTarget(md, refs[0], 'assets/new.png');
    assert.ok(replaced.includes('![图](assets/new.png)'));
    assert.equal(removeAssetTarget(md, refs[0]).split('\n')[0], '图');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('资源索引增强：引用式图片、HTML img、file URI、行内代码跳过', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdman-assets2-'));
  try {
    fs.mkdirSync(path.join(dir, 'assets'));
    fs.writeFileSync(path.join(dir, 'assets', 'a.png'), 'x');
    const md = [
      '![引用式][pic]',
      '',
      '[pic]: assets/a.png',
      '',
      '<img src="assets/a.png" alt="HTML 图">',
      '',
      '`![行内代码](assets/a.png)`',
      '',
      '![file URI](file://' + path.join(dir, 'assets', 'a.png').replace(/\\/g, '/') + ')',
    ].join('\n');
    const refs = extractAssetRefs(md, dir);
    assert.deepEqual(refs.map(r => `${r.kind}:${r.status}:${r.alt}`), [
      'image:local:引用式',
      'image:local:HTML 图',
      'image:local:file URI',
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

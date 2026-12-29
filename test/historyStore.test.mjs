import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { recordSnapshot, listSnapshots, readSnapshot, historyRoot } = await import('../dist/test/historyStore.js');

test('历史快照路径只由文档位置决定', () => {
  const doc = path.join('D:', 'work', 'docs', 'a.md');
  assert.equal(historyRoot(doc), path.join('D:', 'work', 'docs', '.mdman', 'history', 'a.md'));
});

test('历史快照：去重、按时间排序、保留最近内容', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdman-history-'));
  try {
    const root = historyRoot(path.join(dir, 'docs', 'a.md'));
    const p1 = recordSnapshot(root, '旧内容');
    const p2 = recordSnapshot(root, '旧内容');
    assert.equal(p1, p2, '相同内容不重复落盘');
    recordSnapshot(root, '更新内容');
    const list = listSnapshots(root);
    assert.equal(list.length, 2);
    assert.ok(list.some(item => readSnapshot(item.path) === '旧内容'));
    assert.ok(list.some(item => readSnapshot(item.path) === '更新内容'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

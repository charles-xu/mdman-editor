import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { addThread, loadReview, loadReviewState, replyThread, setThreadResolved, deleteThread, reviewFile } = await import('../dist/test/reviewStore.js');

test('批注 sidecar 路径只由文档位置决定', () => {
  const doc = path.join('D:', 'work', 'docs', 'a.md');
  assert.equal(reviewFile(doc), path.join('D:', 'work', 'docs', '.mdman', 'reviews', 'a.md.json'));
});

test('批注 sidecar：新增、回复、解决、删除', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdman-review-'));
  try {
    const file = reviewFile(path.join(dir, 'doc.md'));
    const thread = addThread(file, { quote: '需要确认', body: '这里要补依据', blockIndex: 2 }, 'tester');
    assert.equal(loadReview(file).length, 1);
    assert.equal(thread.status, 'open');
    replyThread(file, thread.id, '已补充', 'reviewer');
    assert.equal(loadReview(file)[0].comments.length, 2);
    setThreadResolved(file, thread.id, true);
    assert.equal(loadReview(file)[0].status, 'resolved');
    assert.equal(deleteThread(file, thread.id), true);
    assert.equal(loadReview(file).length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('损坏的批注 sidecar 会备份并报告错误，不再静默清空', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdman-corrupt-'));
  try {
    const review = reviewFile(path.join(dir, 'doc.md'));
    fs.mkdirSync(path.dirname(review), { recursive: true });
    fs.writeFileSync(review, '{bad json', 'utf8');
    const r = loadReviewState(review);
    assert.match(r.error ?? '', /批注文件无法解析/);
    assert.equal(fs.existsSync(review), false);
    assert.ok(fs.readdirSync(path.dirname(review)).some(name => name.includes('.corrupt-')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

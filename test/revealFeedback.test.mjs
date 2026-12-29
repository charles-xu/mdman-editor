import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from './fixtures/jsdom.mjs';

installDom();
const { flashTarget, flashChange } = await import('../dist/test/revealFeedback.js');

test('flashTarget：同一时刻只保留一个目标，旧 timer 不会提前清除新目标', async () => {
  const a = document.createElement('p');
  const b = document.createElement('p');
  document.body.append(a, b);
  flashTarget(a, 50);
  assert.equal(document.querySelectorAll('.mle-jump-overlay').length, 1);
  flashTarget(b, 50);
  assert.equal(document.querySelectorAll('.mle-jump-overlay').length, 1, '旧目标应立即清除');
  assert.equal(a.classList.contains('mle-jump-target'), false, '不改写 ProseMirror 节点属性');
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.equal(document.querySelectorAll('.mle-jump-overlay').length, 0, '计时结束后应清除');
});

test('flashChange：支持多块同时高亮，且与跳转目标互不干扰', async () => {
  const jump = document.createElement('h1');
  const a = document.createElement('p');
  const b = document.createElement('p');
  document.body.append(jump, a, b);
  flashTarget(jump, 50);
  flashChange([a, b], 50);
  assert.equal(document.querySelectorAll('.mle-jump-overlay').length, 1);
  assert.equal(document.querySelectorAll('.mle-change-overlay').length, 2);
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.equal(document.querySelectorAll('.mle-change-overlay').length, 0);
  assert.equal(document.querySelectorAll('.mle-jump-overlay').length, 0);
});

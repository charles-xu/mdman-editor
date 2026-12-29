/**
 * Probing whether pandoc is installed.
 *
 * Its own module, with no `vscode` import, for two reasons:
 *   1. `node --test` can pin the caching behaviour without stubbing the host.
 *   2. It is the one place in the export path that talks to the outside world
 *      before anything else runs, so it deserves to be readable on its own.
 */

/**
 * 异步探测 + 缓存：`spawnSync` 会卡扩展宿主主线程，一次导出会问两次。
 * 只缓存成功结果（装完 pandoc 后下一次点击要能看见变化）；失败也 resolve false。
 */
let pandocProbe: Promise<boolean> | null = null;

export function pandocAvailable(): Promise<boolean> {
  if (!pandocProbe) {
    pandocProbe = new Promise<boolean>(resolve => {
      let settled = false;
      const done = (value: boolean): void => {
        if (settled) return;
        settled = true;
        // 失败不缓存：装完 pandoc 再点一次应该立刻好用。
        if (!value) pandocProbe = null;
        resolve(value);
      };
      try {
        // 用子进程读退出码：pandoc 在不在 PATH 里、能不能跑起来，只有跑一遍才算数。
        // `stdio: 'ignore'` 省掉管道，探测不需要输出。
        const child = spawnImpl('pandoc', ['--version'], { windowsHide: true, stdio: 'ignore' });
        child.on('error', () => done(false));
        child.on('close', code => done(code === 0));
      } catch {
        done(false);
      }
    });
  }
  return pandocProbe;
}

/** 测试用：清掉缓存，让下一个用例从干净状态开始。 */
export function resetPandocCache(): void {
  pandocProbe = null;
}

/**
 * The spawn used here, injected through a module-level binding so the test can
 * count invocations without spawning a real pandoc. Kept as a `let` rather than
 * a parameter because every caller of `pandocAvailable` would otherwise have to
 * thread it through - the whole point of this module is that it is not.
 */
import { spawn as nodeSpawn } from 'node:child_process';
let spawnImpl: typeof nodeSpawn = nodeSpawn;

/** 测试用：替换 spawn 实现。传 null 恢复真实实现。 */
export function setSpawnForTest(fn: typeof nodeSpawn | null): void {
  spawnImpl = fn ?? nodeSpawn;
  pandocProbe = null;
}
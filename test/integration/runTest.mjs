import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { runTests } from '@vscode/test-electron';

const root = path.resolve(import.meta.dirname, '..', '..');
const tmpDir = path.join(os.tmpdir(), `mdman-it-docs-${process.pid}`);
// A shared user-data-dir makes a second run collide with the first ("Error mutex
// already exists") and the test then hangs forever waiting for the host.
const userDataDir = path.join(os.tmpdir(), `mdman-it-userdata-${process.pid}`);
const extensionsDir = path.join(os.tmpdir(), `mdman-it-ext-${process.pid}`);
fs.mkdirSync(tmpDir, { recursive: true });
console.log('fixture dir:', tmpDir);

const controller = new AbortController();
const watchdog = setTimeout(() => {
  console.error('integration test exceeded 240s; aborting');
  controller.abort();
  process.exit(2);
}, 240_000);

const code = await runTests({
  // Reuse the installed stable instead of downloading a second copy.
  vscodeExecutablePath: process.env.MDMAN_CODE,
  extensionDevelopmentPath: root,
  extensionTestsPath: path.join(root, 'test', 'integration', 'index.mjs'),
  launchArgs: [
    // 不关内置扩展：否则连 Markdown Language Features 都被关掉，
    // executeDocumentSymbolProvider 拿到的符号数就不是真实环境下的数字。
    ...(process.env.MDMAN_NO_BUILTINS === '1' ? ['--disable-extensions'] : []),
    '--disable-workspace-trust',
    '--skip-welcome',
    '--user-data-dir', userDataDir,
    '--extensions-dir', extensionsDir,
    // Open the folder so workspace trust and fs providers are live.
    tmpDir,
  ],
  extensionTestsEnv: { MDMAN_TMP: tmpDir, MDMAN_IT: '1' },
});

console.log('exit code:', code);
clearTimeout(watchdog);
fs.rmSync(tmpDir, { recursive: true, force: true });
process.exit(code ?? 0);

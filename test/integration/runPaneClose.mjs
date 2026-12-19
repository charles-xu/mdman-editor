/**
 * Run the pane-close probe inside a real VS Code.
 *
 *   node test/integration/runPaneClose.mjs
 *
 * Same harness as runTest.mjs (reuses the installed Code.exe), but with the
 * probe entry point and a shorter watchdog.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { runTests } from '@vscode/test-electron';

const root = path.resolve(import.meta.dirname, '..', '..');
const tmpDir = path.join(os.tmpdir(), `mdman-pc-docs-${process.pid}`);
const userDataDir = path.join(os.tmpdir(), `mdman-pc-userdata-${process.pid}`);
const extensionsDir = path.join(os.tmpdir(), `mdman-pc-ext-${process.pid}`);
fs.mkdirSync(tmpDir, { recursive: true });
console.log('fixture dir:', tmpDir);

const controller = new AbortController();
const watchdog = setTimeout(() => {
  console.error('pane-close probe exceeded 180s; aborting');
  controller.abort();
  process.exit(2);
}, 180_000);

const code = await runTests({
  vscodeExecutablePath: process.env.MDMAN_CODE,
  extensionDevelopmentPath: root,
  extensionTestsPath: path.join(root, 'test', 'integration', 'paneCloseEntry.mjs'),
  launchArgs: [
    '--disable-extensions',
    '--disable-workspace-trust',
    '--skip-welcome',
    '--user-data-dir', userDataDir,
    '--extensions-dir', extensionsDir,
    tmpDir,
  ],
  extensionTestsEnv: { MDMAN_TMP: tmpDir, MDMAN_IT: '1' },
});

console.log('exit code:', code);
clearTimeout(watchdog);
process.exit(code ?? 0);
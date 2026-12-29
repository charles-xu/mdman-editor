// 安装当前 package.json 版本对应的 vsix。
// 文件名由 name/version 推导，不在脚本里写死版本号（改版本只需改 package.json）。
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { name, version } = require('../package.json');
const vsix = `${name}-${version}.vsix`;

// VS Code CLI 内部仍使用 url.parse()，安装时会打印 Node 的 DEP0169 警告；
// 这是 CLI 自身的行为，只在这个子进程里关闭该条警告，避免安装输出里出现噪音。
const nodeOptions = [process.env.NODE_OPTIONS, '--disable-warning=DEP0169'].filter(Boolean).join(' ');
execSync(`code --install-extension ${JSON.stringify(vsix)}`, {
  stdio: 'inherit',
  env: { ...process.env, NODE_OPTIONS: nodeOptions },
});

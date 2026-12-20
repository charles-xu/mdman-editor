// 安装当前 package.json 版本对应的 vsix。
// 文件名由 name/version 推导，不在脚本里写死版本号（改版本只需改 package.json）。
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { name, version } = require('../package.json');
const vsix = `${name}-${version}.vsix`;

execSync(`code --install-extension ${JSON.stringify(vsix)}`, { stdio: 'inherit' });

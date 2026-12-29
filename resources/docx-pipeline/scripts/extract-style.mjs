// scripts/extract-style.mjs —— 从已有 docx 提取风格档案（JSON，可读可改）+ 页面装饰 sidecar
// 用法: node extract-style.mjs <src.docx> [-o 档案.style.json] [--name 显示名] [--no-furniture]
//        （取值的选项两种写法都认：`--out=x` 与 `--out x`；见 lib/args.mjs）
//
// 页面装饰（页眉/页脚/背景水印）是二进制+XML，塞进 JSON 会让档案没法读，所以落到 sidecar 目录：
//   <档案名>.page/header2.xml、…\/_rels/*.rels、media/*.png|jpeg
// 档案 JSON 里只记引用表与相对路径。sidecar 要跟档案一起提交。
import fs from 'node:fs';
import path from 'node:path';
import { extractProfile } from './lib/docx-style.mjs';
import { extractPageFurniture } from './lib/page-furniture.mjs';
import { parseArgs, flagOn, strOpt, assertNoBare } from './lib/args.mjs';
import { readZip, diagnoseUnreadableDocx } from './lib/zip.mjs';

const { pos, opt, bare } = parseArgs(process.argv.slice(2), 'extract-style.mjs');
assertNoBare(bare, 'extract-style.mjs');
const src = pos[0];
if (!src || !fs.existsSync(src)) { console.error('用法: node extract-style.mjs <src.docx> [-o 档案.style.json]'); process.exit(2); }

// 先预检一遍能否读取（加密/IRM/旧 .doc），给中文原因而不是解压异常堆栈。
{
  const buf = fs.readFileSync(src);
  try {
    readZip(buf);
  } catch (error) {
    const hint = diagnoseUnreadableDocx(buf);
    console.error(`无法从 DOCX 抽取风格档案：${hint ? hint.message : (error && error.message) || String(error)}`);
    process.exit(3);
  }
}
const p = extractProfile(path.resolve(src), { name: strOpt(opt, 'name', undefined) });

if (!flagOn(opt, 'no-furniture')) {
  const outAbs = strOpt(opt, 'out', null) ? path.resolve(opt.out) : null;
  const dir = strOpt(opt, 'furniture-dir', null)
    ? path.resolve(opt['furniture-dir'])
    : outAbs
      ? path.join(
          path.dirname(outAbs),
          path.basename(outAbs) === 'style.json'
            ? 'page'
            : path.basename(outAbs, '.style.json') + '.page'
        )
      : null;
  const f = extractPageFurniture(path.resolve(src), dir ? { dir } : {});
  p.pageFurniture = f;
  // dirBase 只在真的落了 sidecar 时才有：没页眉页脚的源文档不造空壳 `.page/`，
  // 否则模板清单会把空目录当成「含页眉页脚」（见 page-furniture.mjs 的注释）。
  p.pageFurniture.dir = undefined;
}

const json = JSON.stringify(p, null, 2);
const outArg = strOpt(opt, 'out', null);
if (outArg) { fs.mkdirSync(path.dirname(path.resolve(outArg)), { recursive: true }); fs.writeFileSync(outArg, json + '\n'); }
console.log(json);
if (outArg) {
  const f = p.pageFurniture;
  console.error(`\n已写入 ${outArg}`);
  console.error(`抽样：正文 ${p.body.samples || 0} 段 / 表格 ${p.table.samples || 0} 段 / 标题 ${Object.entries(p.headings).map(([k, v]) => k + '级' + v.samples).join(' ')} / 列表 ${p.list.samples || 0} 段`);
  if (f && f.parts) {
    console.error(`页面装饰：页眉 ${f.parts.filter((x) => /^header/i.test(x.name)).map((x) => x.name).join(',') || '无'} | 页脚 ${f.parts.filter((x) => /^footer/i.test(x.name)).map((x) => x.name).join(',') || '无'} | 水印 ${f.parts.filter((x) => x.watermark).length} 处 | 背景 ${f.background ? '有' : '无'}`);
    console.error(`  引用表：${JSON.stringify(f.refs)}`);
    if (f.dirBase) console.error(`  sidecar：${f.dirBase}/（要和档案一起提交）`);
  }
  if (!p.body.samples || !Object.keys(p.headings).length) console.error('⚠ 抽样偏少：源文档可能大量使用直接格式，提取结果需人工核对');
}

// scripts/validate-docx.mjs —— docx 的 OPC 结构自检（改过包之后必跑）
// 用法: node validate-docx.mjs <文件.docx> [--json]
//
// 查四类会「Word 打开才报错、pandoc 不报错」的问题：
//   1) .rels 的 Target 指向不存在的部件（相对路径按 _rels 所在目录解析）
//   2) document.xml / 页眉页脚里引用的 r:id、r:embed 在对应 .rels 里找不到
//   3) 部件没有内容类型（既无 Override 也无可匹配的 Default 扩展名）
//   4) sectPr 挂的页眉页脚引用是否真的存在
import fs from 'node:fs';
import { readZip } from './lib/zip.mjs';
import { parseArgs } from './lib/args.mjs';

const { pos } = parseArgs(process.argv.slice(2), 'validate-docx.mjs');
const file = pos[0];
if (!file || !fs.existsSync(file)) { console.error('用法: node validate-docx.mjs <文件.docx> [--json]'); process.exit(2); }
const p = readZip(fs.readFileSync(file));
const names = new Set(p.keys());
const problems = [];
const info = { parts: names.size, headers: 0, footers: 0, media: 0 };

// .rels 的基准目录：X/_rels/<part>.rels -> X/；包级的 _rels/.rels -> ''
const relsBaseDir = (n) => {
  const m = n.match(/^(.*)\/_rels\/([^/]+)\.rels$/);
  if (m) return m[1] ? m[1] + '/' : '';
  if (n === '_rels/.rels') return ''; // 包级关系文件
  return null;
};
const resolve = (base, tgt) => {
  if (tgt.startsWith('/')) return tgt.replace(/^\//, '');
  const stack = [];
  for (const seg of (base + tgt).split('/')) { if (seg === '..') stack.pop(); else if (seg !== '.') stack.push(seg); }
  return stack.join('/');
};

for (const n of [...names].filter((x) => x.endsWith('.rels'))) {
  const base = relsBaseDir(n);
  if (base === null) { problems.push(`.rels 路径不规范: ${n}`); continue; }
  for (const m of p.get(n).toString('utf8').matchAll(/<Relationship\b[^>]*>/g)) {
    const tag = m[0];
    if (/TargetMode="External"/.test(tag)) continue;
    const tgt = (tag.match(/Target="([^"]+)"/) || [])[1];
    if (!tgt) continue;
    const r = resolve(base, tgt);
    if (!names.has(r)) problems.push(`${n}: 目标不存在 -> ${tgt} (=${r})`);
  }
}

const docRels = p.get('word/_rels/document.xml.rels')?.toString('utf8') || '';
const relIds = new Set([...docRels.matchAll(/Id="([^"]+)"/g)].map((m) => m[1]));
const doc = p.get('word/document.xml')?.toString('utf8') || '';
for (const m of doc.matchAll(/r:(?:id|embed)="([^"]+)"/g)) if (!relIds.has(m[1])) problems.push(`document.xml 引用了不存在的关系 id: ${m[1]}`);

const ct = p.get('[Content_Types].xml')?.toString('utf8') || '';
const overrides = new Set([...ct.matchAll(/PartName="\/([^"]+)"/g)].map((m) => m[1]));
const defaults = new Set([...ct.matchAll(/Extension="([^"]+)"/g)].map((m) => m[1].toLowerCase()));
for (const n of names) {
  if (n === '[Content_Types].xml' || n.endsWith('.rels')) continue;
  if (overrides.has(n)) continue;
  if (defaults.has(n.split('.').pop().toLowerCase())) continue;
  problems.push(`没有内容类型: ${n}`);
}

for (const n of names) {
  if (/^word\/header\d+\.xml$/.test(n)) info.headers++;
  if (/^word\/footer\d+\.xml$/.test(n)) info.footers++;
  if (n.startsWith('word/media/')) info.media++;
}
const sect = (doc.match(/<w:sectPr[\s\S]*?<\/w:sectPr>/) || [''])[0];
info.sectRefs = [...sect.matchAll(/<w:(header|footer)Reference w:type="(\w+)"[^>]*r:id="([^"]+)"/g)].map((m) => `${m[1]}=${m[2]}`);
info.titlePg = /<w:titlePg/.test(sect);
const targetOf = new Map([...docRels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => [(m[0].match(/Id="([^"]+)"/) || [])[1], (m[0].match(/Target="([^"]+)"/) || [])[1]]));
for (const [, , id] of [...sect.matchAll(/<w:(?:header|footer)Reference w:type="\w+"[^>]*r:id="([^"]+)"/g)].map((m) => [null, null, m[1]])) {
  const t = targetOf.get(id);
  if (!t) problems.push(`sectPr 引用的关系 id 不存在: ${id}`);
  else if (!names.has(resolve('word/', t))) problems.push(`sectPr 引用的部件缺失: ${t}`);
}
for (const n of [...names].filter((x) => /^word\/(header|footer)\d+\.xml$/.test(x))) {
  const relsName = 'word/_rels/' + n.split('/').pop() + '.rels';
  const rr = p.get(relsName)?.toString('utf8') || '';
  const ids = new Set([...rr.matchAll(/Id="([^"]+)"/g)].map((m) => m[1]));
  const x = p.get(n).toString('utf8');
  for (const m of x.matchAll(/r:(?:embed|id)="([^"]+)"/g)) if (!ids.has(m[1])) problems.push(`${n} 引用了不存在的图片关系 id: ${m[1]}`);
}
info.headerText = [...names]
  .filter((x) => /^word\/header\d+\.xml$/.test(x))
  .map((x) => (p.get(x).toString('utf8').match(/<w:t[^>]*>([^<]*)<\/w:t>/g) || []).map((s) => s.replace(/<[^>]+>/g, '')).join(''))
  .filter(Boolean);
info.footerHasPage = [...names].some((x) => /^word\/footer\d+\.xml$/.test(x) && /PAGE/.test(p.get(x).toString('utf8')));

console.log(JSON.stringify({ file, ...info, problems }, null, 1));
if (problems.length) { console.error('❌ OPC 结构问题 ' + problems.length + ' 处'); process.exit(1); }
console.error('✅ OPC 结构完整');

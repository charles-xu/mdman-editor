// Generate the CJK radical compatibility table from Unicode CJKRadicals.txt.
// Usage: node scripts/generate-cjk-radicals.mjs [path-to-CJKRadicals.txt]
// Without a path, downloads the current Unicode data file.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'resources', 'document-pipeline', 'scripts', 'lib', 'cjk-radicals.generated.mjs');
const sourceArg = process.argv[2];
const source = sourceArg
  ? fs.readFileSync(path.resolve(sourceArg), 'utf8')
  : await (await fetch('https://www.unicode.org/Public/UCD/latest/ucd/CJKRadicals.txt')).text();

const version = (source.match(/^#\s*(CJKRadicals-[^\s]+\.txt)/m) || [])[1] || 'CJKRadicals.txt';
const entries = new Map();
for (const line of source.split(/\r?\n/)) {
  if (!line || line.startsWith('#')) continue;
  const fields = line.split(';').map(part => part.trim());
  if (fields.length < 3 || !fields[1] || !fields[2]) continue;
  const radical = String.fromCodePoint(Number.parseInt(fields[1], 16));
  const ideograph = String.fromCodePoint(Number.parseInt(fields[2], 16));
  if (Number.isNaN(radical.codePointAt(0)) || Number.isNaN(ideograph.codePointAt(0))) continue;
  entries.set(radical, ideograph);
}
const rows = [...entries.entries()]
  .sort(([a], [b]) => a.codePointAt(0) - b.codePointAt(0))
  .map(([radical, ideograph]) => `  ${JSON.stringify(radical)}: ${JSON.stringify(ideograph)},`)
  .join('\n');
const output = `// Generated from Unicode ${version} by scripts/generate-cjk-radicals.mjs.\n// Do not edit by hand; regenerate when updating Unicode data.\nexport const CJK_RADICAL_TO_IDEOGRAPH = {\n${rows}\n};\n`;
fs.writeFileSync(OUT, output, 'utf8');
console.log(`generated ${entries.size} mappings -> ${path.relative(ROOT, OUT)}`);

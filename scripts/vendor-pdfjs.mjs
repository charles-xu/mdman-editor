import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Copy the PDF.js legacy runtime and its data files into the bundled pipeline. */
export function emitPdfjsVendor() {
  const pkgDir = path.join(ROOT, 'node_modules', 'pdfjs-dist');
  const legacy = path.join(pkgDir, 'legacy', 'build');
  const entry = path.join(legacy, 'pdf.min.mjs');
  const worker = path.join(legacy, 'pdf.worker.min.mjs');
  if (!fs.existsSync(entry) || !fs.existsSync(worker)) {
    throw new Error('node_modules/pdfjs-dist 缺少 legacy/build/pdf(.worker).min.mjs');
  }
  const version = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8')).version;
  const vendorDir = path.join(ROOT, 'resources', 'document-pipeline', 'vendor', 'pdfjs');
  fs.rmSync(vendorDir, { recursive: true, force: true });
  fs.mkdirSync(vendorDir, { recursive: true });
  fs.copyFileSync(entry, path.join(vendorDir, 'pdf.min.mjs'));
  fs.copyFileSync(worker, path.join(vendorDir, 'pdf.worker.min.mjs'));
  for (const dir of ['cmaps', 'standard_fonts']) {
    const source = path.join(pkgDir, dir);
    if (!fs.existsSync(source)) continue;
    fs.cpSync(source, path.join(vendorDir, dir), { recursive: true });
  }
  fs.writeFileSync(
    path.join(vendorDir, 'VERSION'),
    [`pdfjs-dist ${version}`, 'files: legacy/build/pdf.min.mjs, pdf.worker.min.mjs, cmaps/, standard_fonts/', ''].join('\n'),
  );
  console.log(`pdfjs vendor → ${version}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) emitPdfjsVendor();

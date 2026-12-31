/** Minimal PDF builders for PDF import tests. */
function escapeText(text) {
  return String(text).replace(/([()\\])/g, '\\$1');
}

export function makePdf(objects, rootId = 1) {
  let out = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((body, index) => {
    offsets.push(out.length);
    out += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i += 1) {
    out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${rootId} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

export function makeTextPdf(lines) {
  const content = lines
    .map(([size, x, y, text]) => `BT /F1 ${size} Tf ${x} ${y} Td (${escapeText(text)}) Tj ET`)
    .join('\n');
  return makePdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
  ]);
}

export function makeTablePdf() {
  const cells = [
    [72, 560, 'Name'], [140, 560, 'Value'],
    [72, 540, 'Alpha'], [140, 540, '1'],
    [72, 520, 'Beta'], [140, 520, '2'],
  ];
  const content = cells
    .map(([x, y, text]) => `BT /F1 12 Tf ${x} ${y} Td (${escapeText(text)}) Tj ET`)
    .join('\n');
  return makePdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
  ]);
}

export function makeImageOnlyPdf() {
  const image = Buffer.from([255, 0, 0]);
  const content = 'q 612 0 0 792 0 0 cm /Im1 Do Q';
  return makePdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im1 4 0 R >> >> /Contents 5 0 R >>',
    `<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length ${image.length} >>\nstream\n${image.toString('latin1')}\nendstream`,
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ]);
}

export function makeEmptyPdf() {
  return makePdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << >> /Contents 4 0 R >>',
    '<< /Length 0 >>\nstream\n\nendstream',
  ]);
}

export const ENCRYPTED_PDF_BASE64 = 'JVBERi0xLjQKJeLjz9MKMSAwIG9iago8PAovUHJvZHVjZXIgPDAzMmE5MzhlNTE+Cj4+CmVuZG9iagoyIDAgb2JqCjw8Ci9UeXBlIC9QYWdlcwovQ291bnQgMQovS2lkcyBbIDQgMCBSIF0KPj4KZW5kb2JqCjMgMCBvYmoKPDwKL1R5cGUgL0NhdGFsb2cKL1BhZ2VzIDIgMCBSCj4+CmVuZG9iago0IDAgb2JqCjw8Ci9UeXBlIC9QYWdlCi9NZWRpYUJveCBbIDAgMCA2MTIgNzkyIF0KL1Jlc291cmNlcyA8PAovRm9udCA8PAovRjEgNSAwIFIKPj4KPj4KL0NvbnRlbnRzIDYgMCBSCi9QYXJlbnQgMiAwIFIKPj4KZW5kb2JqCjUgMCBvYmoKPDwKL1R5cGUgL0ZvbnQKL1N1YnR5cGUgL1R5cGUxCi9CYXNlRm9udCAvSGVsdmV0aWNhCj4+CmVuZG9iago2IDAgb2JqCjw8Ci9MZW5ndGggMjY1Cj4+CnN0cmVhbQrh7LvUFiY2uTUEkFaMK3a3baqMnpdTMXPufkbLpZFWMGD1SqO2zobsuKQ2y+9EjeKkKvAgzMtKOTMuWVGi/FjiCw68TULxuBzgMo7+lt2SO/zcE+h9TrbucyT+QNjXaF0YGGPn2hChHqEED62UWCCtBdnxbIPHic+WAi3OdMB+UBLt5YosfknCIBbwVOtujDDgjjL+lRPPOKjhd7/zL93uwlkO3IxPFvjHjJlt41/k/KqoH0d4tJ6+935ly0XOq+k906vlOZa8sbv63Q6s2BNpT269Z9tr4HPMYx0/CDWBgY6HBQ0diXJkB2OzjQXitckc63EeC9B7UgHZrpgmb8Hsr1PRoNkNbywfCmVuZHN0cmVhbQplbmRvYmoKNyAwIG9iago8PAovViAyCi9SIDMKL0xlbmd0aCAxMjgKL1AgNDI5NDk2NzI5MgovRmlsdGVyIC9TdGFuZGFyZAovTyA8MGU1MjI5MjVhM2U0ZTg3NGMzY2ZhY2JlZjUxMWE3M2FjNGVjMmJkODY1ZGNkM2Q0NjI3NjE0OTE3YWJmZDdlND4KL1UgPGI3NjdiMGQyMzFiY2EyNDhiY2YwNDNjMDQyYjQ1N2EzMjhiZjRlNWU0ZTc1OGE0MTY0MDA0ZTU2ZmZmYTAxMDg+Cj4+CmVuZG9iagp4cmVmCjAgOAowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwMTUgMDAwMDAgbiAKMDAwMDAwMDA1OSAwMDAwMCBuIAowMDAwMDAwMTE4IDAwMDAwIG4gCjAwMDAwMDAxNjcgMDAwMDAgbiAKMDAwMDAwMDI5NSAwMDAwMCBuIAowMDAwMDAwMzY1IDAwMDAwIG4gCjAwMDAwMDA2ODEgMDAwMDAgbiAKdHJhaWxlcgo8PAovU2l6ZSA4Ci9Sb290IDMgMCBSCi9JbmZvIDEgMCBSCi9JRCBbIDwxNjE0YjQ5ZTlhMTc5ZTI0ZTA3OGI1N2UxMTQ1MzY1OD4gPDE2MTRiNDllOWExNzllMjRlMDc4YjU3ZTExNDUzNjU4PiBdCi9FbmNyeXB0IDcgMCBSCj4+CnN0YXJ0eHJlZgo4OTYKJSVFT0YK';
export const OWNER_ENCRYPTED_PDF_BASE64 = 'JVBERi0xLjQKJeLjz9MKMSAwIG9iago8PAovUHJvZHVjZXIgPGVlMjBhOTZmYTE+Cj4+CmVuZG9iagoyIDAgb2JqCjw8Ci9UeXBlIC9QYWdlcwovQ291bnQgMQovS2lkcyBbIDQgMCBSIF0KPj4KZW5kb2JqCjMgMCBvYmoKPDwKL1R5cGUgL0NhdGFsb2cKL1BhZ2VzIDIgMCBSCj4+CmVuZG9iago0IDAgb2JqCjw8Ci9UeXBlIC9QYWdlCi9NZWRpYUJveCBbIDAgMCA2MTIgNzkyIF0KL1Jlc291cmNlcyA8PAovRm9udCA8PAovRjEgNSAwIFIKPj4KPj4KL0NvbnRlbnRzIDYgMCBSCi9QYXJlbnQgMiAwIFIKPj4KZW5kb2JqCjUgMCBvYmoKPDwKL1R5cGUgL0ZvbnQKL1N1YnR5cGUgL1R5cGUxCi9CYXNlRm9udCAvSGVsdmV0aWNhCj4+CmVuZG9iago2IDAgb2JqCjw8Ci9MZW5ndGggMjY1Cj4+CnN0cmVhbQqjcxsRn0uNKGl5jzd8Vm8M7waT3zyK5cqTpeXu/fEP+uX0NKjMynKT83U7ItQo6nMBwnRz6v1Tx4IYen/yIC4eeTVy0/dF8ZaBw7SnE+uvkF3k54DnzxhZ5eiQb3wg6CQBlgOTsuME0j+S1Mclkzok3iBDdoaYtK76Y7m6wiWf+Q80Y5SUGC++IQxYMovRELI4GS2FfkC4rshIqeKQB9UUe4J7mMC1d9EMx8VMSpao3AkbUBiVkhAnSgrwgV9XuvbzLi6pxVUGVVw2duzreu0+foxaoX5x1hvDdntc0exbmQwuA5rdgreiDG9jZQzn7m2DcOmQsetQ0aC9tgzDstzikecHaEQi4IK3CmVuZHN0cmVhbQplbmRvYmoKNyAwIG9iago8PAovViAyCi9SIDMKL0xlbmd0aCAxMjgKL1AgMAovRmlsdGVyIC9TdGFuZGFyZAovTyA8NTU4ODA0MDk4OGU1NGE4YWU5OTFhYzlkODBhYWMyMzJhNDk0ZDQ5NGI0YmNjMzdhNGRjYzZkMDcyMDZjOTE5Mj4KL1UgPDYyMDczZDhlZWNlM2IzZGE5MzY1YjI3Mzk4ZGExNmJiMjhiZjRlNWU0ZTc1OGE0MTY0MDA0ZTU2ZmZmYTAxMDg+Cj4+CmVuZG9iagp4cmVmCjAgOAowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwMTUgMDAwMDAgbiAKMDAwMDAwMDA1OSAwMDAwMCBuIAowMDAwMDAwMTE4IDAwMDAwIG4gCjAwMDAwMDAxNjcgMDAwMDAgbiAKMDAwMDAwMDI5NSAwMDAwMCBuIAowMDAwMDAwMzY1IDAwMDAwIG4gCjAwMDAwMDA2ODEgMDAwMDAgbiAKdHJhaWxlcgo8PAovU2l6ZSA4Ci9Sb290IDMgMCBSCi9JbmZvIDEgMCBSCi9JRCBbIDxhZDY5MDhiMzVjOTM0ZDZmMDYwYTM3MjEwYzg4YmI1ND4gPGFkNjkwOGIzNWM5MzRkNmYwNjBhMzcyMTBjODhiYjU0PiBdCi9FbmNyeXB0IDcgMCBSCj4+CnN0YXJ0eHJlZgo4ODcKJSVFT0YK';

export function makeTextWithImagePdf() {
  const width = 16;
  const height = 16;
  const image = Buffer.alloc(width * height * 3, 200);
  const content = [
    'BT /F1 12 Tf 72 720 Td (Before image paragraph.) Tj ET',
    'q 100 0 0 50 72 600 cm /Im1 Do Q',
    'BT /F1 12 Tf 72 550 Td (After image paragraph.) Tj ET',
  ].join('\n');
  return makePdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> /XObject << /Im1 5 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length ${image.length} >>\nstream\n${image.toString('latin1')}\nendstream`,
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
  ]);
}

export function makeListPdf() {
  return makeTextPdf([
    [11, 70, 700, 'Notes:'],
    [11, 92, 680, '--Alpha service handles incoming requests.'],
    [11, 70, 661, 'continued on the next line.'],
    [11, 92, 642, '--Beta manages records and keys.'],
    [11, 92, 623, '--Gamma stores records.'],
  ]);
}

export function makeTocPdf() {
  return makeTextPdf([
    [16, 72, 720, 'Contents'],
    [11, 72, 690, '1. Introduction ........................ 1'],
    [11, 72, 670, '2. Scope ............................... 1'],
    [11, 72, 650, '3. References .......................... 2'],
  ]);
}

export function makeFootnotePdf() {
  const content = [
    'BT /F1 16 Tf 72 720 Td (Body text with enough characters for import.) Tj ET',
    'BT /F1 10 Tf 142 725 Td ([1]) Tj ET',
    'BT /F1 10 Tf 72 90 Td (Note 1: Footnote body.) Tj ET',
    'BT /F1 14 Tf 280 50 Td (- 1 -) Tj ET',
  ].join('\n');
  return makePdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
  ]);
}

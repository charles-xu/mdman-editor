/** Read Word comments from DOCX and inject sidecar review threads into exported DOCX. */
import fs from 'node:fs';
import { readZip, writeZip } from './zip.mjs';
import { decodeXmlEntities, wordText, xmlEscape } from './docx-xml.mjs';

const NS_W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

function attr(tag, name) {
  const match = new RegExp(`\\bw:${name}="([^"]*)"`).exec(tag);
  return match ? decodeXmlEntities(match[1]) : '';
}

function commentBody(xml) {
  return String(xml)
    .split(/<\/w:p>/i)
    .map(part => wordText(part).trim())
    .filter(Boolean)
    .join('\n');
}

/** Extract comments from a DOCX as review thread objects. */
export function extractDocxComments(buf) {
  const parts = readZip(buf);
  const commentsXml = (parts.get('word/comments.xml') || Buffer.from('')).toString('utf8');
  const docXml = (parts.get('word/document.xml') || Buffer.from('')).toString('utf8');
  if (!commentsXml) return [];
  const raw = [];
  for (const m of commentsXml.matchAll(/<w:comment\b([^>]*)>([\s\S]*?)<\/w:comment>/g)) {
    const id = attr(m[1], 'id');
    if (id === '') continue;
    const start = new RegExp(`<w:commentRangeStart\\b[^>]*w:id="${id}"[^>]*/>`).exec(docXml);
    const end = new RegExp(`<w:commentRangeEnd\\b[^>]*w:id="${id}"[^>]*/>`).exec(docXml);
    let quote = '';
    if (start && end && end.index > start.index) {
      quote = wordText(docXml.slice(start.index + start[0].length, end.index)).trim();
    }
    const paraId = (m[2].match(/\bw14:paraId="([^"]+)"/) || m[2].match(/\bw15:paraId="([^"]+)"/) || [])[1] || '';
    raw.push({
      id,
      author: attr(m[1], 'author') || 'Word 批注',
      date: attr(m[1], 'date') || new Date().toISOString(),
      body: commentBody(m[2]),
      quote,
      paraId,
    });
  }
  const extended = new Map();
  const extXml = (parts.get('word/commentsExtended.xml') || Buffer.from('')).toString('utf8');
  for (const m of extXml.matchAll(/<w15:commentEx\b([^>]*)\/?>/g)) {
    const tag = m[1];
    const paraId = (tag.match(/\bw15:paraId="([^"]+)"/) || [])[1];
    if (!paraId) continue;
    extended.set(paraId, {
      done: /\bw15:done="(?:1|true)"/i.test(tag),
      parent: (tag.match(/\bw15:paraIdParent="([^"]+)"/) || [])[1] || '',
    });
  }
  const byPara = new Map(raw.filter(item => item.paraId).map(item => [item.paraId, item]));
  const children = new Map();
  const top = [];
  for (const item of raw) {
    const parentId = extended.get(item.paraId)?.parent;
    const parent = parentId ? byPara.get(parentId) : undefined;
    if (parent) {
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(item);
    } else {
      top.push(item);
    }
  }
  const threads = [];
  let index = 0;
  for (const item of top) {
    if (!item.body && !item.quote) continue;
    const createdAt = item.date || new Date().toISOString();
    const author = item.author;
    const comments = [{ id: `docx-c-${item.id}`, author, createdAt, body: item.body || '（Word 批注）' }];
    for (const reply of children.get(item) || []) {
      comments.push({
        id: `docx-c-${reply.id}`,
        author: reply.author,
        createdAt: reply.date || createdAt,
        body: reply.body || '（Word 批注）',
      });
    }
    threads.push({
      id: `docx-${item.id}-${index++}`,
      status: extended.get(item.paraId)?.done ? 'resolved' : 'open',
      createdAt,
      author,
      anchor: { quote: item.quote || item.body.slice(0, 80) },
      comments,
    });
  }
  return threads;
}

/** Inject review threads into a DOCX as native Word comments. */
export function injectDocxComments(docxPath, threads) {
  if (!Array.isArray(threads) || threads.length === 0) return { injected: 0, skipped: 0 };
  const parts = readZip(fs.readFileSync(docxPath));
  let doc = (parts.get('word/document.xml') || Buffer.from('')).toString('utf8');
  if (!doc) return { injected: 0, skipped: threads.length };

  // Collect text runs with their document offsets and plain text.
  let plain = '';
  const charMap = [];
  for (const run of doc.matchAll(/<w:r\b[^>]*>[\s\S]*?<\/w:r>/g)) {
    const runStart = run.index;
    const runEnd = run.index + run[0].length;
    for (const t of run[0].matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)) {
      const text = decodeXmlEntities(t[1]);
      for (let i = 0; i < text.length; i += 1) {
        plain += text[i];
        charMap.push({ runStart, runEnd });
      }
    }
  }

  const existingComments = (parts.get('word/comments.xml') || Buffer.from('')).toString('utf8');
  let nextId = 0;
  for (const m of existingComments.matchAll(/<w:comment\b[^>]*w:id="(\d+)"/g)) {
    nextId = Math.max(nextId, Number(m[1]) + 1);
  }
  const commentXml = [];
  const insertions = [];
  const extended = [];
  const usedParaIds = new Set([...existingComments.matchAll(/\bw14:paraId="([0-9A-Fa-f]+)"/g)].map(m => m[1].toUpperCase()));
  let paraSeq = 0x10000000;
  const nextParaId = () => {
    while (true) {
      const id = ((paraSeq++ * 0x9e3779b1) >>> 0).toString(16).toUpperCase().padStart(8, '0');
      if (!usedParaIds.has(id)) { usedParaIds.add(id); return id; }
    }
  };
  let skipped = 0;
  for (const thread of threads) {
    const quote = String(thread?.anchor?.quote || '').trim();
    if (!quote) { skipped += 1; continue; }
    const index = plain.indexOf(quote);
    if (index < 0) { skipped += 1; continue; }
    const first = charMap[index];
    const last = charMap[index + quote.length - 1];
    if (!first || !last) { skipped += 1; continue; }
    const id = nextId++;
    const author = thread.author || thread.comments?.[0]?.author || 'MDMan';
    const date = thread.createdAt || thread.comments?.[0]?.createdAt || new Date().toISOString();
    const initials = author.slice(0, 2).toUpperCase();
    const body = (thread.comments || []).map(c => c.body).filter(Boolean).join('\n') || quote;
    const paraId = nextParaId();
    const paragraphs = body.split(/\r?\n/).map((line, lineIndex) =>
      `<w:p${lineIndex === 0 ? ` w14:paraId="${paraId}"` : ''}><w:r><w:t xml:space="preserve">${xmlEscape(line)}</w:t></w:r></w:p>`
    ).join('');
    commentXml.push(
      `<w:comment w:id="${id}" w:author="${xmlEscape(author)}" w:date="${xmlEscape(date)}" w:initials="${xmlEscape(initials)}">${paragraphs}</w:comment>`
    );
    extended.push({ paraId, done: thread.status === 'resolved' });
    insertions.push({ index: first.runStart, text: `<w:commentRangeStart w:id="${id}"/>` });
    insertions.push({ index: last.runEnd, text: `<w:commentRangeEnd w:id="${id}"/><w:r><w:commentReference w:id="${id}"/></w:r>` });
  }
  if (insertions.length === 0) return { injected: 0, skipped };

  insertions.sort((a, b) => b.index - a.index);
  for (const item of insertions) {
    doc = doc.slice(0, item.index) + item.text + doc.slice(item.index);
  }
  parts.set('word/document.xml', Buffer.from(doc, 'utf8'));

  let commentsXml = existingComments;
  if (!commentsXml) {
    commentsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:comments xmlns:w="${NS_W}" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml"></w:comments>`;
  } else if (!/xmlns:w14=/.test(commentsXml.slice(0, commentsXml.indexOf('>') + 1))) {
    commentsXml = commentsXml.replace(/<w:comments\b/, '<w:comments xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml"');
  }
  if (/<w:comments\b[^>]*\/>/.test(commentsXml)) {
    commentsXml = commentsXml.replace(/<w:comments\b([^>]*)\/>/, `<w:comments$1>${commentXml.join('')}</w:comments>`);
  } else {
    commentsXml = commentsXml.replace(/<\/w:comments>/, commentXml.join('') + '</w:comments>');
  }
  parts.set('word/comments.xml', Buffer.from(commentsXml, 'utf8'));

  const relsName = 'word/_rels/document.xml.rels';
  let rels = (parts.get(relsName) || Buffer.from(
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>'
  )).toString('utf8');
  const addRel = (type, target, kind) => {
    const marker = new RegExp(`${kind}"`);
    if (marker.test(rels)) return;
    let maxId = 0;
    for (const m of rels.matchAll(/Id="rId(\d+)"/g)) maxId = Math.max(maxId, Number(m[1]));
    rels = rels.replace('</Relationships>',
      `<Relationship Id="rId${maxId + 1}" Type="${type}" Target="${target}"/></Relationships>`);
  };
  addRel('http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments', 'comments.xml', 'relationships\/comments');
  addRel('http://schemas.microsoft.com/office/2011/relationships/commentsExtended', 'commentsExtended.xml', 'relationships\/commentsExtended');
  parts.set(relsName, Buffer.from(rels, 'utf8'));

  const extXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w15:commentsEx xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml">${extended.map(item => `<w15:commentEx w15:paraId="${item.paraId}"${item.done ? ' w15:done="1"' : ''}/>`).join('')}</w15:commentsEx>`;
  parts.set('word/commentsExtended.xml', Buffer.from(extXml, 'utf8'));

  const ctName = '[Content_Types].xml';
  let ct = (parts.get(ctName) || Buffer.from(
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>'
  )).toString('utf8');
  if (!/PartName="\/word\/comments\.xml"/.test(ct)) {
    ct = ct.replace('</Types>',
      '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/></Types>');
  }
  if (!/PartName="\/word\/commentsExtended\.xml"/.test(ct)) {
    ct = ct.replace('</Types>',
      '<Override PartName="/word/commentsExtended.xml" ContentType="application/vnd.ms-word.commentsExtended+xml"/></Types>');
  }
  parts.set(ctName, Buffer.from(ct, 'utf8'));

  fs.writeFileSync(docxPath, writeZip([...parts].map(([name, data]) => ({ name, data }))));
  return { injected: insertions.length / 2, skipped };
}

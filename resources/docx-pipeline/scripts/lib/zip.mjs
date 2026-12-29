// scripts/lib/zip.mjs —— 极简 ZIP 读写（无第三方依赖），用于直接改 docx 里的 XML 部件。
// docx 本质是 OPC zip 包；只读写需要的部件即可，避免依赖 unzip / PowerShell。
import zlib from 'node:zlib';
import fs from 'node:fs';

const CRC = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
const crc32 = (buf) => {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
};

/**
 * 解释一份读不出来的 docx：给用户一句能照着处理的错误，而不是「未找到 EOCD」。
 *
 * 实际会遇到的几种「认证/鉴权」形态（都不是 zip，pandoc 同样读不了）：
 *   - OLE/CFB 容器（魔数 D0 CF 11 E0）：
 *       · 内部流名 `EncryptedPackage` → Office 用密码加密的文档（AES 加密包）；
 *       · 内部流名 `DataSpaces` / `DRMEncryptedDataSpace` → RMS / IRM / 敏感度标签加密；
 *   - 文件本身是 zip，但 `word/settings.xml` 里有 `<w:documentProtection w:edit=…>`：
 *     只是编辑/只读保护（密码可设可不设），**内容没有加密**，pandoc 照常能读。
 *     这一种放行，不拦。
 *
 * 返回 null 表示可以按普通 zip 继续；否则返回错误对象 { kind, message }。
 */
export function diagnoseUnreadableDocx(buf) {
  if (buf.length === 0) {
    return { kind: 'empty', message: '文件是空的（0 字节）。' };
  }
  const isCfb = buf.length >= 8 && buf.readUInt32LE(0) === 0xe011cfd0 && buf.readUInt32LE(4) === 0xe11ab1a1;
  if (isCfb) {
    const hasUtf16 = (needle) => buf.includes(Buffer.from(needle, 'utf16le'));
    const hasAscii = (needle) => buf.includes(Buffer.from(needle, 'latin1'));
    const has = (needle) => hasUtf16(needle) || hasAscii(needle);
    // IRM/RMS 容器通常也带 EncryptedPackage 流，先判 DRM 才能给出准确提示。
    if (has('DRMEncryptedDataSpace') || has('DRMContent') || has('EncryptedDataSpace') || has('DRMDataSpace')) {
      return {
        kind: 'encrypted-irm',
        message:
          '这份 DOCX 受 RMS / IRM（信息权限管理 / 敏感度标签）保护，内容被加密在权限系统里。' +
          'pandoc 无法解密；请先在 Word 中登录有权限的账号并移除敏感度标签/权限保护，导出解密副本后再试。',
      };
    }
    if (has('EncryptedPackage')) {
      return {
        kind: 'encrypted-package',
        message:
          '这份 DOCX 用了「打开密码」加密（Office 加密包），pandoc 无法解密。' +
          '请在 Word 里打开它，选择「文件 → 信息 → 保护文档 → 用密码进行加密」，清空密码并另存一份后再导入；' +
          '如果文档来自 RMS / IRM / 敏感度标签，需要先在权限系统里获得授权并导出解密副本。',
      };
    }
    if (has('WordDocument')) {
      return {
        kind: 'legacy-doc',
        message:
          '这是 Word 97-2003 的 .doc 文件（不是 .docx）。请在 Word 里另存为「Word 文档 (.docx)」后再导入。',
      };
    }
    return {
      kind: 'cfb-container',
      message:
        '这不是标准的 DOCX（是 Word 97-2003 .doc 或加密容器）。请先在 Word 里另存为「Word 文档 (.docx)」再试；' +
        '若是受保护的文档，先去权限管理里解除保护。',
    };
  }
  // 非加密但不可读：先看是不是终端透明加密/DLP 驱动给非白名单进程（node / pandoc）
  // 读到的密文。本机 E-SafeNet 会把 .md/.docx 包一层，头部带 "E-SafeNet" 标记；
  // Word 在白名单里能正常打开，所以用户会觉得「Word 能开，插件却读不了」。
  const probe = buf.subarray(0, Math.min(buf.length, 8192));
  const transparentlyEncrypted =
    probe.includes(Buffer.from('E-SafeNet', 'latin1')) ||
    probe.includes(Buffer.from('E-SafeNet', 'utf16le')) ||
    probe.includes(Buffer.from('ESafeNet', 'latin1'));
  if (transparentlyEncrypted) {
    return {
      kind: 'transparent-encryption',
      message:
        '文件被终端透明加密/安全软件（检测到 E-SafeNet 标记）包裹：Word 在白名单里能打开，' +
        '但 Node / pandoc 读到的是密文。请在安全软件里把 node.exe / pandoc.exe 加入白名单，' +
        '或先用 Word 打开后「另存为」一份导出明文副本再导入。',
    };
  }
  const hasZipMagic = buf.length >= 4 && buf.readUInt32LE(0) === 0x04034b50;
  if (!hasZipMagic) {
    return {
      kind: 'not-docx',
      message:
        '文件不是有效的 DOCX（缺少 zip 头）。可能被其他程序占用/截断、后缀是 .docx 但实际不是，' +
        '或被终端透明加密/安全软件（如 E-SafeNet、DLP）加密。可先用 Word 另存一份未加密 .docx 再试。',
    };
  }
  return null;
}

/**
 * 读取 docx 的保护设置（不是加密）：word/settings.xml 里的 documentProtection /
 * writeProtection / readOnlyRecommended。它们只限制在 Word 里编辑/另存，
 * **内容没有加密**，pandoc 照常能读；导入后这些保护不会带到 Markdown/新 docx。
 */
export function docxProtectionInfo(parts) {
  const xml = (parts.get('word/settings.xml') || Buffer.from('')).toString('utf8');
  const info = {
    documentProtection: null,
    writeProtection: false,
    readOnlyRecommended: false,
    markAsFinal: false,
  };
  const dp = xml.match(/<w:documentProtection\b[^>]*\/?>/);
  if (dp && /w:enforcement="(1|true|on)"/i.test(dp[0])) {
    info.documentProtection = {
      edit: (dp[0].match(/w:edit="([^"]+)"/) || [])[1] || 'restricted',
    };
  }
  if (/<w:writeProtection\b[^>]*\bw:(?:password|hash)="[^"]+"/.test(xml)) info.writeProtection = true;
  if (/<w:readOnlyRecommended\s*\/>/.test(xml)) info.readOnlyRecommended = true;
  // Word 的「标记为最终状态」：docProps/custom.xml 里的 _MarkAsFinal=true（内容未加密，
  // 只是提示只读；导入会被当普通文档处理）。
  const custom = (parts.get('docProps/custom.xml') || Buffer.from('')).toString('utf8');
  info.markAsFinal = /name="_MarkAsFinal"[^>]*>[\s\S]*?<vt:bool>true<\/vt:bool>/i.test(custom)
    || /name="_MarkAsFinal"[^>]*>[\s\S]*?<vt:bool>1<\/vt:bool>/i.test(custom);
  return info;
}

/** 读取 zip -> Map<部件路径, Buffer(已解压)> */
export function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0 && i > buf.length - 66000; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) {
    // 没找到 zip 目录：先判断是不是加密/受保护容器，给可行动的提示。
    const hint = diagnoseUnreadableDocx(buf);
    if (hint) {
      const error = new Error(hint.message);
      error.code = hint.kind;
      throw error;
    }
    const error = new Error('不是有效的 zip 文件（未找到 EOCD）');
    error.code = 'not-zip';
    throw error;
  }
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const out = new Map();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) break;
    const method = buf.readUInt16LE(off + 10);
    const csize = buf.readUInt32LE(off + 20);
    const usize = buf.readUInt32LE(off + 24);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const lho = buf.readUInt32LE(off + 42);
    const name = buf.slice(off + 46, off + 46 + nameLen).toString('utf8');
    const lExtra = buf.readUInt16LE(lho + 28); // 本地头 extra 字段长度在偏移 28（不是 6）
    const lNameLen = buf.readUInt16LE(lho + 26);
    const start = lho + 30 + lNameLen + lExtra;
    const raw = buf.slice(start, start + csize);
    let data;
    if (method === 0) data = raw;
    else if (method === 8) data = zlib.inflateRawSync(raw);
    else {
      // 加密 zip（general purpose bit 0 = 1）或未支持的压缩方法：给中文原因。
      const flags = buf.readUInt16LE(off + 8);
      const encrypted = (flags & 1) === 1;
      const error = new Error(
        encrypted
          ? `部件「${name}」用了 ZIP 加密（传统加密或 AES）；pandoc 无法解密，请先在 Word 里解除文档保护/另存未加密副本。`
          : `不支持的压缩方法 ${method}（部件 ${name}）`
      );
      error.code = encrypted ? 'zip-encrypted' : 'zip-method';
      throw error;
    }
    out.set(name, Buffer.from(data.length > usize ? data.slice(0, usize) : data));
    off += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** 写入 zip：entries = [{name, data}]；[Content_Types].xml 排在首位 */
export function writeZip(entries) {
  const rank = name => (name === 'mimetype' ? 0 : name === '[Content_Types].xml' ? 1 : 2);
  const list = [...entries].sort((a, b) => rank(a.name) - rank(b.name));
  const locals = [];
  const centrals = [];
  let offset = 0;
  const dosTime = 6 << 11;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;
  for (const e of list) {
    const name = Buffer.from(e.name, 'utf8');
    const data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data);
    const comp = zlib.deflateRawSync(data, { level: 6 });
    const store = e.name === 'mimetype' || comp.length >= data.length;
    const body = store ? data : comp;
    const method = store ? 0 : 8;
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt16LE(dosTime, 10);
    lh.writeUInt16LE(dosDate, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(body.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(name.length, 26);
    locals.push(lh, name, body);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt16LE(dosTime, 12);
    ch.writeUInt16LE(dosDate, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(body.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, name);
    offset += 30 + name.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(list.length, 8);
  eocd.writeUInt16LE(list.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

/** 读 docx -> 改部件 -> 写新 docx。patcher(parts) 返回 { 部件路径: string|Buffer|null }，null 表示删除 */
export function transformZip(srcPath, dstPath, patcher) {
  const parts = readZip(fs.readFileSync(srcPath));
  const edits = patcher(parts) || {};
  for (const [name, val] of Object.entries(edits)) {
    if (val === null) parts.delete(name);
    else parts.set(name, Buffer.isBuffer(val) ? val : Buffer.from(val, 'utf8'));
  }
  const buf = writeZip([...parts].map(([name, data]) => ({ name, data })));
  if (dstPath) fs.writeFileSync(dstPath, buf);
  return buf;
}

export const text = (parts, name) => (parts.has(name) ? parts.get(name).toString('utf8') : null);

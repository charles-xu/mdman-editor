import { CJK_RADICAL_TO_IDEOGRAPH } from './cjk-radicals.generated.mjs';

const CJK_COMPAT = /[\u2e80-\u2fdf\uf900-\ufaff\u2f800-\u2fa1f]/g;

export function normalizeCjkCompatibility(text) {
  return String(text ?? '').replace(CJK_COMPAT, ch => CJK_RADICAL_TO_IDEOGRAPH[ch] ?? ch.normalize('NFKC'));
}


/** Heuristic for lines that look like source code rather than prose/tables. */
export function isCodeLikeText(text) {
  const t = String(text ?? '').trim();
  if (!t) return false;
  if (/^(?:#|\/\/|\/\*|\*)/.test(t)) return true;
  if (/^(?:def|class|import|from|return|if|elif|else|for|while|try|except|with|raise|const|let|var|function|async|await|public|private|export|package|using|include|select|insert|update|delete)\b/i.test(t)) return true;
  if (/^[\w.\[\]'"]+\s*(?:=|\+=|-=|\*=|\/=|==|!=|<=|>=)\s*.+/.test(t)) return true;
  if (/^[\w.]+\s*\([^)]*\)\s*[;:]?\s*(?:#.*)?$/.test(t)) return true;
  if (/[{};]\s*$/.test(t) && /[()=]/.test(t)) return true;
  return false;
}

export function cleanText(text) {
  return normalizeCjkCompatibility(text)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/(?<=[\u3400-\u9fff\u3000-\u303f])\s+(?=[\u3400-\u9fff\u3000-\u303f])/g, '')
    .trim();
}


/** Rebuild a showText run from PDF glyphs, restoring word gaps from TJ adjustments. */
export function reconstructShowText(glyphs) {
  let out = '';
  for (const part of glyphs ?? []) {
    if (typeof part === 'number') {
      if (part <= -40 && out && !/\s$/.test(out)) out += ' ';
    } else if (part && typeof part.unicode === 'string') {
      out += part.unicode;
    }
  }
  return out.replace(/\s+/g, ' ').trim();
}

/** True for lines whose text layer contains single-letter-spaced words. */
export function isLetterSpaced(text) {
  const tokens = String(text ?? '').trim().split(/\s+/).filter(Boolean);
  if (tokens.length < 6) return false;
  const singles = tokens.filter(token => /^[A-Za-z]$/.test(token)).length;
  return singles >= 4 && singles / tokens.length >= 0.3;
}

/** Replace letter-spaced text items with text reconstructed from the operator list. */
export function repairLetterSpacedItems(items, opList, OPS) {
  if (!opList || !OPS) return;
  let matrix = null;
  const byPosition = new Map();
  for (let i = 0; i < opList.fnArray.length; i += 1) {
    const fn = opList.fnArray[i];
    if (fn === OPS.setTextMatrix) {
      matrix = opList.argsArray[i];
      continue;
    }
    if (fn !== OPS.showText || !matrix) continue;
    const args = opList.argsArray[i];
    const glyphs = Array.isArray(args?.[0]) ? args[0] : args;
    const text = reconstructShowText(glyphs);
    if (!text) continue;
    const key = `${Math.round(matrix[4] * 10)}|${Math.round(matrix[5] * 10)}`;
    byPosition.set(key, text);
  }
  for (const item of items) {
    if (!isLetterSpaced(item.str)) continue;
    const transform = item.transform;
    const key = `${Math.round(transform[4] * 10)}|${Math.round(transform[5] * 10)}`;
    const fixed = byPosition.get(key);
    if (fixed && !isLetterSpaced(fixed)) item.str = fixed;
  }
}

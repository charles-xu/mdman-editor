import type { DiagramCompletion, DiagramLanguage } from './diagramTypes';
import { MERMAID_KEYWORDS, PLANTUML_KEYWORDS } from './diagramCompletions';

const RESERVED_IDENTIFIERS = new Set([
  ...MERMAID_KEYWORDS, ...PLANTUML_KEYWORDS,
  'td', 'tb', 'lr', 'rl', 'bt', 'as', 'end', 'subgraph', 'direction', 'click', 'style',
  'classDef', 'linkStyle', 'participant', 'actor', 'boundary', 'control', 'entity',
  'database', 'collections', 'queue', 'class', 'state', 'namespace', 'package',
  'component', 'interface', 'node', 'cloud', 'folder', 'frame', 'artifact', 'card',
  'rectangle', 'circle', 'person', 'usecase', 'object', 'map', 'start', 'stop',
  'if', 'then', 'else', 'elseif', 'endif', 'while', 'endwhile', 'repeat', 'fork',
  'split', 'partition', 'title', 'legend', 'skinparam', 'hide', 'show', 'scale',
  'left', 'right', 'top', 'bottom', 'over', 'of', 'note', 'ref', 'group', 'box',
].map(word => word.toLowerCase()));

interface ContextEntry { label: string; detail: string }

function cleanIdentifier(raw: string): string {
  return raw.trim().replace(/^["']|["']$/g, '');
}

function collectIdentifiers(source: string, language: DiagramLanguage): ContextEntry[] {
  const found = new Map<string, ContextEntry>();
  const add = (raw: string, kind: string, alias?: string): void => {
    const label = cleanIdentifier(raw);
    if (!label || /^\d+$/.test(label)) return;
    if (RESERVED_IDENTIFIERS.has(label.toLowerCase())) return;
    const key = label.toLowerCase();
    if (found.has(key)) return;
    const aliasText = alias ? cleanIdentifier(alias) : '';
    found.set(key, { label, detail: aliasText && aliasText !== label ? `${kind} · ${aliasText}` : kind });
  };
  const addPair = (left: string, right: string): void => {
    add(left, '引用');
    add(right, '引用');
  };
  const lines = source.split(/\r?\n/);
  if (language === 'mermaid') {
    for (const line of lines) {
      const participant = /^\s*(participant|actor|boundary|control|entity|database|collections|queue)\s+(?:"([^"]+)"|([^\s{]+))(?:\s+as\s+(?:"([^"]+)"|(.+?)))?\s*$/.exec(line);
      if (participant) {
        const [, kind, quoted, bare, aliasQuoted, aliasBare] = participant;
        // Mermaid: `participant A as Alice` — A is used in messages, Alice is display text.
        const id = quoted ?? bare;
        add(id, kind, aliasQuoted ?? aliasBare);
        continue;
      }
      const declaration = /^\s*(class|state|namespace|subgraph)\s+([A-Za-z_][\w-]*)/.exec(line);
      if (declaration) add(declaration[2], declaration[1]);
    }
    for (const match of source.matchAll(/\b([A-Za-z_][\w-]*)\s*(?:\[\[|\[|\(\(|\(|\{\{|\{)/g)) {
      add(match[1], '节点');
    }
    for (const match of source.matchAll(/([A-Za-z_][\w-]*)\s*(?:-->>|-->|---|-\.->|==>|--x|--o|--\|>|<\|--|\*--|--\*|o--|--o|\.\.\|>|<\|\.\.|\.\.>|<\.\.|--|->>|->)\s*(?:\|[^|\n]*\|\s*)?([A-Za-z_][\w-]*)/g)) {
      addPair(match[1], match[2]);
    }
    for (const match of source.matchAll(/([A-Za-z_][\w-]*)\s*(?:\|\||\}o|\|o|\}\|)(?:--|\.\.)(?:o\{|\|\{|\}o|\|\|)\s*([A-Za-z_][\w-]*)/g)) {
      addPair(match[1], match[2]);
    }
  } else {
    for (const line of lines) {
      const declaration = /^\s*(participant|actor|boundary|control|entity|database|collections|queue|component|interface|class|abstract\s+class|enum|annotation|struct|node|cloud|folder|frame|artifact|card|rectangle|circle|person|usecase|object|map|state|package|storage|stack|agent|json|protocol|exception|metaclass)\s+(?:"([^"]+)"|([A-Za-z_][\w-]*))(?:\s+as\s+(?:"([^"]+)"|(.+?)))?\s*(?:\{|$)/.exec(line);
      if (declaration) {
        const [, kind, quoted, bare, aliasQuoted, aliasBare] = declaration;
        // PlantUML: `participant "Web App" as Web` — Web is the identifier used
        // in arrows; the text before `as` is display text.
        const display = quoted ?? bare;
        const alias = aliasQuoted ?? aliasBare;
        add(alias ?? display, kind, alias ? display : undefined);
      }
    }
    for (const match of source.matchAll(/([A-Za-z_][\w-]*)\s*(?:-->>|->>|-->|->|\.\.>|--\|>|\.\.\|>|\*--|o--|--\*|--o|--|\.\.)\s*(?:"([^"]+)"|([A-Za-z_][\w-]*))/g)) {
      addPair(match[1], match[2] ?? match[3]);
    }
  }
  return [...found.values()];
}

/** Identifiers already used/declared in the current diagram, matched by prefix. */
export function contextCompletions(source: string, language: DiagramLanguage, prefix: string): DiagramCompletion[] {
  const needle = prefix.toLowerCase();
  const entries = collectIdentifiers(source, language);
  return entries
    .filter(entry => !needle || entry.label.toLowerCase().startsWith(needle))
    .slice(0, 12)
    .map(entry => ({ label: entry.label, insert: entry.label, detail: entry.detail }));
}


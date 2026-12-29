/** Where the Word template libraries live and how the two are joined (project shadows global). */
import * as path from 'node:path';
import * as os from 'node:os';

export type TemplateScope = 'global' | 'project';

/** Relative to globalStorage (and to the workspace root, for the project one). */
export const DEFAULT_TEMPLATE_FOLDER = '.mdman/templates';

/**
 * Where the global library lives: globalStorage (persistent per-extension dir),
 * never the OS temp directory. `configured` is the optional
 * `mdman.docx.globalTemplateFolder`; relative paths nest under globalStorage.
 */
export function globalTemplateFolder(
  globalStorage: string | undefined,
  configured = ''
): string {
  const folder = configured.trim() || DEFAULT_TEMPLATE_FOLDER;
  if (path.isAbsolute(folder)) return folder;
  if (globalStorage) return path.join(globalStorage, folder);
  // No globalStorage (tests, or an ancient VS Code): home is persistent, unlike
  // TEMP. Note `.mdman` may already be the first segment of `folder`.
  return path.join(os.homedir(), folder);
}

/**
 * Where the workspace library lives. Absolute paths are used as given; a
 * relative one is anchored at the workspace root. `undefined` root AND a
 * relative folder = no project library.
 */
export function projectTemplateFolder(
  folder: string,
  workspaceRoot: string | undefined
): string | null {
  if (path.isAbsolute(folder)) return folder;
  if (!workspaceRoot) return null;
  return path.join(workspaceRoot, folder);
}

export interface ScopedTemplate {
  name: string;
  scope: TemplateScope;
}

/**
 * Identify a template across both libraries. The dialog's `<select>` carries
 * this; `parseTemplateKey` turns it back into a library + name lookup.
 */
export function templateKey(template: ScopedTemplate): string {
  return `${template.scope}:${template.name}`;
}

export function parseTemplateKey(key: string): ScopedTemplate | null {
  const colon = key.indexOf(':');
  if (colon <= 0) return null;
  const scope = key.slice(0, colon);
  const name = key.slice(colon + 1);
  if (scope !== 'global' && scope !== 'project') return null;
  // The key comes back from the webview, so the name must be re-checked here:
  // it becomes a file name, and `../evil` would otherwise resolve outside the
  // library. Same rules as `validateTemplateName` in docxCore (which cannot be
  // imported here without a cycle).
  if (name.length === 0 || name.length > 60) return null;
  if (name === '.' || name === '..') return null;
  if (/[\\/:*?"<>|]/.test(name)) return null;
  return { scope, name };
}

/** Join the two listings, PROJECT first, dropping global copies shadowed by a project template. */
export function mergeTemplateLibraries<T extends ScopedTemplate>(global: T[], project: T[]): T[] {
  const seen = new Set<string>();
  const merged: T[] = [];
  for (const template of [...project, ...global]) {
    if (seen.has(template.name)) continue;
    seen.add(template.name);
    merged.push(template);
  }
  // Precedence is decided above (project first); the visible order is
  // alphabetical so the select reads like one library, not two blocks.
  return merged.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
}

/** Global templates whose name is also used by a project one. */
export function shadowedTemplateNames<T extends ScopedTemplate>(global: T[], project: T[]): string[] {
  const names = new Set(project.map(template => template.name));
  return global.filter(template => names.has(template.name)).map(template => template.name);
}

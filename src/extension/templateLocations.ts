/**
 * Where the Word template libraries live, and how the two of them are joined
 * into one list.
 *
 * There are two libraries on purpose:
 *
 *   - **global** (`<globalStorage>/.mdman/templates`) - shared by every project
 *     on this machine. This is the DEFAULT for new templates: a company header/
 *     footer is the same document furniture in every repo, and re-extracting it
 *     per workspace is the duplication users report.
 *   - **project** (`<workspace>/.mdman/templates` by default) - travels with
 *     the repo, so a team can keep its house style under version control.
 *
 * The dialog shows both libraries. A name present in both resolves to the
 * PROJECT copy: a template kept in the repo is the one written for THIS project,
 * so it must win over a machine-wide template with the same name - otherwise a
 * teammate's committed style would be silently overridden by whatever an older
 * global library happens to contain. Exports then name the template by
 * `scope:name`, never by a bare name - that is what makes 删除 remove the copy
 * the user was looking at.
 *
 * Kept free of the `vscode` import so `node --test` can pin the path rules.
 */
import * as path from 'node:path';
import * as os from 'node:os';

export type TemplateScope = 'global' | 'project';

/** Relative to globalStorage (and to the workspace root, for the project one). */
export const DEFAULT_TEMPLATE_FOLDER = '.mdman/templates';

/**
 * Where the global library lives. Never the OS temp directory: Windows clears
 * TEMP, and that used to take templates (and their header/footer sidecars) with
 * it. globalStorage is VS Code's persistent per-extension directory.
 *
 * `configured` is the optional `mdman.docx.globalTemplateFolder`: an absolute
 * path is used verbatim, a relative one is nested under globalStorage. Empty
 * means the default location.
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

/**
 * Join the two listings, PROJECT first, dropping global copies shadowed by a
 * project template of the same name.
 *
 * The project copy wins because it lives with the document being exported: a
 * name collision means "this repo ships its own 公司规范", and silently using
 * the machine-wide one would export with the wrong style. Order in the merged
 * list is project-first for the same reason - the select's first matching
 * entry is what the user sees as "the" template of that name.
 *
 * The collision is REPORTED separately (`shadowedTemplateNames`) so the dialog
 * can say the global copy exists and is not the one in use, instead of hiding
 * the fact that a file exists and is not listed.
 */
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

import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { FileTreeItem } from './types';
import { I18n } from './i18n';
import { relativeTarget } from './fileOperations';

const posixPath = (value: string) => value.split(path.sep).join('/');
const inside = (base: string, target: string) => {
  const rel = path.relative(base, target);
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
};
const extensionless = (value: string) => value.replace(/\.(?:d\.ts|tsx?|jsx?|mts|cts|mjs|cjs)$/i, '');

/** Explicit workspace aliases, not a partial implementation of tsconfig resolution. */
export function importPath(target: string, root: string, aliases: Record<string, unknown>, source?: string): string | undefined {
  if (!inside(root, target) || path.relative(root, target) === '') return;
  const candidates = Object.entries(aliases ?? {}).flatMap(([key, value]) => {
    if (typeof value !== 'string') return [];
    // Allow @ → src and @/* → src/*; only a terminal wildcard is supported.
    const prefix = key.replace(/\/\*$/, '').replace(/\/$/, '');
    const directory = value.replace(/\/\*$/, '').replace(/\/$/, '');
    if (!prefix || prefix.startsWith('.') || prefix.startsWith('/') || /[\\\\:*\s]/.test(prefix) ||
        path.isAbsolute(directory) || /[\\\\:*]/.test(directory)) return [];
    const base = path.resolve(root, directory);
    if (!inside(root, base) || !inside(base, target)) return [];
    return [{ prefix, base }];
  }).sort((a, b) => b.base.length - a.base.length || a.prefix.localeCompare(b.prefix));
  const alias = candidates[0];
  if (alias) {
    return alias.prefix + '/' + extensionless(posixPath(path.relative(alias.base, target)));
  }
  if (!source || !inside(root, source) || path.resolve(source) === path.resolve(target)) return;
  const relative = extensionless(posixPath(path.relative(path.dirname(source), target)));
  return relative.startsWith('../') ? relative : './' + relative;
}

function stem(filename: string): string {
  return filename.replace(/\.[^.]+$/, '').replace(/\.(?:test|spec|stories|story|module|style|styles)$/i, '');
}

/** Nearby same-stem implementation, test, story, and stylesheet siblings. */
export function relatedFiles(target: string): string[] {
  const directory = path.dirname(target);
  const name = path.basename(target);
  const key = stem(name);
  if (!key) return [];
  return fs.readdirSync(directory, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name !== name && stem(entry.name) === key)
    .map(entry => path.join(directory, entry.name)).sort((a, b) => a.localeCompare(b));
}

interface FileTemplate {
  name: string;
  filename: string;
  content: string;
}

const favoriteKey = 'explorerSort.productivity.favorites';
const recentKey = 'explorerSort.productivity.recent';
const maxFavorites = 100;
const maxRecent = 30;

export function registerProductivity(
  context: vscode.ExtensionContext,
  selected: () => FileTreeItem | undefined,
  fallbackRoot: string,
  refresh: () => void,
): void {
  const target = (item?: FileTreeItem) => item ?? selected();
  const activeUri = () => vscode.window.activeTextEditor?.document.uri;
  const rootFor = (uri: vscode.Uri): string | undefined => {
    if (uri.scheme && uri.scheme !== 'file') return;
    const roots = vscode.workspace.workspaceFolders ?? [];
    const fromWorkspace = vscode.workspace.getWorkspaceFolder?.(uri)?.uri.fsPath;
    if (fromWorkspace) return fromWorkspace;
    return roots.map(folder => folder.uri.fsPath).filter(root => inside(root, uri.fsPath))
      .sort((a, b) => b.length - a.length)[0]
      ?? (inside(fallbackRoot, uri.fsPath) ? fallbackRoot : undefined);
  };
  const read = (key: string): string[] => {
    const values = context.workspaceState?.get<unknown>(key);
    return Array.isArray(values) ? values.filter((value): value is string => typeof value === 'string') : [];
  };
  const write = (key: string, values: string[]) => context.workspaceState?.update(key, values);
  const open = (uri: vscode.Uri) => vscode.commands.executeCommand('vscode.open', uri);
  const stat = (uri: vscode.Uri) => {
    if (!rootFor(uri)) return;
    try { return fs.statSync(uri.fsPath); } catch { return; }
  };
  const noteRecent = async (uri?: vscode.Uri) => {
    if (!uri || !stat(uri)?.isFile()) return;
    const values = read(recentKey);
    const next = [uri.fsPath, ...values.filter(value => value !== uri.fsPath)].slice(0, maxRecent);
    if (values[0] !== uri.fsPath) await write(recentKey, next);
  };
  const launchList = async (key: string, favorites: boolean) => {
    const entries = read(key).flatMap(file => {
      const uri = vscode.Uri.file(file);
      const info = stat(uri);
      if (!info?.isFile() && !(favorites && info?.isDirectory())) return [];
      return [{ label: path.basename(file), description: posixPath(path.relative(rootFor(uri)!, file)), uri, directory: info.isDirectory() }];
    });
    // Remove stale entries once they are encountered; never act on paths outside the workspace.
    if (entries.length !== read(key).length) await write(key, entries.map(entry => entry.uri.fsPath));
    if (!entries.length) {
      vscode.window.showInformationMessage(I18n.t(favorites ? 'productivity.noFavorites' : 'productivity.noRecent'));
      return;
    }
    const picked = await vscode.window.showQuickPick(entries, {
      placeHolder: I18n.t(favorites ? 'productivity.pickFavorite' : 'productivity.pickRecent'),
      matchOnDescription: true,
    });
    if (!picked) return;
    if (picked.directory) await vscode.commands.executeCommand('revealInExplorer', picked.uri);
    else await open(picked.uri);
  };

  const register = (name: string, fn: (...args: any[]) => unknown) => {
    context.subscriptions.push(vscode.commands.registerCommand('explorerSort.' + name, async (...args: any[]) => {
      try { return await fn(...args); }
      catch (error) { vscode.window.showErrorMessage(I18n.t('productivity.failed', String(error))); }
    }));
  };

  register('copyImportPath', async (item?: FileTreeItem) => {
    const uri = target(item)?.resourceUri;
    if (!uri || !stat(uri)?.isFile()) {
      vscode.window.showWarningMessage(I18n.t('productivity.selectFile'));
      return;
    }
    const root = rootFor(uri)!;
    const aliases = vscode.workspace.getConfiguration('explorerSort', uri).get<Record<string, unknown>>('importAliases', {});
    const source = activeUri();
    const result = importPath(uri.fsPath, root, aliases, source && rootFor(source) === root ? source.fsPath : undefined);
    if (!result) {
      vscode.window.showWarningMessage(I18n.t('productivity.noImportContext'));
      return;
    }
    await vscode.env.clipboard.writeText(result);
    vscode.window.showInformationMessage(I18n.t('productivity.importCopied', result));
  });

  register('openRelatedFile', async (item?: FileTreeItem) => {
    const uri = target(item)?.resourceUri ?? activeUri();
    if (!uri || !stat(uri)?.isFile()) {
      vscode.window.showWarningMessage(I18n.t('productivity.selectFile'));
      return;
    }
    const files = relatedFiles(uri.fsPath);
    if (!files.length) {
      vscode.window.showInformationMessage(I18n.t('productivity.noRelated'));
      return;
    }
    const picked = await vscode.window.showQuickPick(files.map(file => ({ label: path.basename(file), file })), {
      placeHolder: I18n.t('productivity.pickRelated'),
    });
    if (picked) await open(vscode.Uri.file(picked.file));
  });

  register('toggleFavorite', async (item?: FileTreeItem) => {
    const uri = target(item)?.resourceUri ?? activeUri();
    const info = uri && stat(uri);
    if (!uri || (!info?.isFile() && !info?.isDirectory())) {
      vscode.window.showWarningMessage(I18n.t('productivity.selectFileOrFolder'));
      return;
    }
    const values = read(favoriteKey);
    const exists = values.includes(uri.fsPath);
    if (!exists && values.length >= maxFavorites) {
      vscode.window.showWarningMessage(I18n.t('productivity.favoriteLimit'));
      return;
    }
    await write(favoriteKey, exists ? values.filter(value => value !== uri.fsPath) : [...values, uri.fsPath]);
    vscode.window.showInformationMessage(I18n.t(exists ? 'productivity.favoriteRemoved' : 'productivity.favoriteAdded'));
  });
  register('openFavorites', () => launchList(favoriteKey, true));
  register('openRecentFiles', () => launchList(recentKey, false));
  if (vscode.window.onDidChangeActiveTextEditor) {
    context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(editor => {
      void noteRecent(editor?.document.uri).catch(error => console.warn('Explorer Sort recent files:', error));
    }));
    void noteRecent(activeUri()).catch(error => console.warn('Explorer Sort recent files:', error));
  }

  register('newFileFromTemplate', async (item?: FileTreeItem) => {
    const current = target(item);
    const base = current ? (current.type === 'directory' ? current.resourceUri.fsPath : path.dirname(current.resourceUri.fsPath)) : fallbackRoot;
    const baseUri = vscode.Uri.file(base);
    const root = rootFor(baseUri);
    if (!root || !stat(baseUri)?.isDirectory()) return;
    if (!inside(fs.realpathSync(root), fs.realpathSync(base))) {
      throw new Error('The target directory resolves outside the workspace.');
    }
    const configured = vscode.workspace.getConfiguration('explorerSort', baseUri).get<unknown>('fileTemplates', []);
    const templates = Array.isArray(configured) ? configured.filter((value): value is FileTemplate =>
      value && typeof value.name === 'string' && value.name.trim() &&
      typeof value.filename === 'string' && value.filename.trim() &&
      typeof value.content === 'string') : [];
    if (!templates.length) {
      vscode.window.showInformationMessage(I18n.t('productivity.noTemplates'));
      return;
    }
    const picked = await vscode.window.showQuickPick(templates.map(template => ({ label: template.name, description: template.filename, template })), {
      placeHolder: I18n.t('productivity.pickTemplate'),
    });
    if (!picked) return;
    const name = await vscode.window.showInputBox({ prompt: I18n.t('prompts.fileName'), value: picked.template.filename });
    if (!name) return;
    const destination = relativeTarget(base, name, true);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    // Literal contents plus explicit filename substitutions; never execute templates.
    const values: Record<string, string> = { fileName: path.basename(destination), name: path.basename(destination, path.extname(destination)) };
    const contents = picked.template.content.replace(/\$\{(fileName|name)\}/g, (_, key: string) => values[key]);
    fs.writeFileSync(destination, contents, { flag: 'wx' });
    refresh();
    await open(vscode.Uri.file(destination));
    vscode.window.showInformationMessage(I18n.t('messages.fileCreated', name));
  });
}

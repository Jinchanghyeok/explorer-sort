import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { I18n } from './i18n';
import { FileTreeItem } from './types';

// Structural subset of the bundled VS Code Git API v1 (since 1.85).
interface GitChange { uri: vscode.Uri; status: number }
interface GitCommit { hash: string; message: string; authorName?: string; authorDate?: Date }
interface GitRepository {
  rootUri: vscode.Uri;
  state: {
    mergeChanges: GitChange[];
    indexChanges: GitChange[];
    workingTreeChanges: GitChange[];
    untrackedChanges?: GitChange[]; // Available in newer bundled Git versions.
    onDidChange: vscode.Event<void>;
  };
  add(paths: string[]): Promise<void>;
  revert(paths: string[]): Promise<void>; // Git API "revert" resets the index (unstages).
  log(options: { path: string; maxEntries: number }): Promise<GitCommit[]>;
}
interface GitApi {
  repositories: GitRepository[];
  getRepository(uri: vscode.Uri): GitRepository | null;
  toGitUri(uri: vscode.Uri, ref: string): vscode.Uri;
  onDidOpenRepository: vscode.Event<GitRepository>;
  onDidCloseRepository: vscode.Event<GitRepository>;
  onDidChangeState: vscode.Event<string>;
}
interface GitExtension {
  enabled: boolean;
  onDidChangeEnablement: vscode.Event<boolean>;
  getAPI(version: 1): GitApi;
}

export type GitFilter = 'all' | 'changed' | 'staged' | 'modified' | 'untracked' | 'conflicts';
export const gitFilters: GitFilter[] = ['all','changed','staged','modified','untracked','conflicts'];
export interface GitStatus {
  working: boolean;
  staged: boolean;
  conflict: boolean;
  untracked?: boolean;
  modified?: boolean;
}
const clean: GitStatus = { working: false, staged: false, conflict: false };
const ignoredStatus = 8;
const untrackedStatus = 7;
const stagedMask = 1;
const modifiedMask = 2;
const untrackedMask = 4;
const conflictMask = 8;

function mask(status: GitStatus): number {
  return (status.staged ? stagedMask : 0) |
    (status.modified ? modifiedMask : 0) |
    (status.untracked ? untrackedMask : 0) |
    (status.conflict ? conflictMask : 0);
}
function matchesMask(value: number, filter: GitFilter): boolean {
  switch (filter) {
    case 'staged': return !!(value & stagedMask);
    case 'modified': return !!(value & modifiedMask);
    case 'untracked': return !!(value & untrackedMask);
    case 'conflicts': return !!(value & conflictMask);
    case 'changed': return value !== 0;
    default: return true;
  }
}
function contains(root: string, file: string): boolean {
  const relative = path.relative(root, file);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
}
export function gitStatusRank(status: GitStatus): number {
  return status.conflict ? 3 : status.working ? 2 : status.staged ? 1 : 0;
}

export class GitService implements vscode.Disposable {
  private api?: GitApi;
  private extensionSubscription?: vscode.Disposable;
  private apiSubscriptions: vscode.Disposable[] = [];
  private repositories = new Map<string, vscode.Disposable>();
  private paths = new Map<string, GitStatus>();
  private directories = new Map<string, { rank: number; mask: number }>();
  private disposed = false;

  constructor(private readonly refresh: () => void) {}

  async start(): Promise<void> {
    try {
      const extension = vscode.extensions?.getExtension<GitExtension>('vscode.git');
      if (!extension || this.disposed) return;
      const git = extension.isActive ? extension.exports : await extension.activate();
      if (this.disposed || !git) return;
      const connect = () => {
        this.disconnect();
        if (git.enabled) {
          this.api = git.getAPI(1);
          this.apiSubscriptions.push(
            this.api.onDidOpenRepository(() => this.rebuild()),
            this.api.onDidCloseRepository(() => this.rebuild()),
            this.api.onDidChangeState(() => this.rebuild()),
          );
        }
        this.rebuild();
      };
      this.extensionSubscription = git.onDidChangeEnablement(connect);
      connect();
    } catch (error) {
      console.warn('Explorer Sort Git integration unavailable:', error);
      this.disconnect();
    }
  }

  private disconnect(): void {
    this.apiSubscriptions.forEach(sub => sub.dispose());
    this.apiSubscriptions = [];
    this.repositories.forEach(sub => sub.dispose());
    this.repositories.clear();
    this.api = undefined;
    this.paths.clear();
    this.directories.clear();
  }

  dispose(): void {
    this.disposed = true;
    this.extensionSubscription?.dispose();
    this.disconnect();
  }

  availableFor(workspaceRoot: string): boolean {
    return !!this.api?.repositories.some(repo =>
      contains(workspaceRoot, repo.rootUri.fsPath) || contains(repo.rootUri.fsPath, workspaceRoot));
  }

  private rebuild(): void {
    if (this.disposed) return;
    const repos = this.api?.repositories ?? [];
    const active = new Set(repos.map(repo => repo.rootUri.fsPath));
    for (const [key, subscription] of this.repositories) {
      if (!active.has(key)) {
        subscription.dispose();
        this.repositories.delete(key);
      }
    }
    this.paths.clear();
    this.directories.clear();
    for (const repo of repos) {
      const root = repo.rootUri.fsPath;
      if (!this.repositories.has(root)) {
        this.repositories.set(root, repo.state.onDidChange(() => this.rebuild()));
      }
      const collect = (changes: GitChange[], type: 'staged' | 'working' | 'conflict') => {
        for (const change of changes) {
          if (change.status === ignoredStatus) continue;
          const file = change.uri.fsPath;
          const status = this.paths.get(file) || { ...clean };
          status[type] = true;
          if (type === 'working') {
            if (change.status === untrackedStatus) status.untracked = true;
            else status.modified = true;
          }
          this.paths.set(file, status);
        }
      };
      collect(repo.state.indexChanges, 'staged');
      collect(repo.state.workingTreeChanges, 'working');
      collect(repo.state.untrackedChanges ?? [], 'working');
      collect(repo.state.mergeChanges, 'conflict');
    }
    for (const [file, status] of this.paths) {
      // Deleted changes still affect status sorting, but never fabricate tree entries.
      // The filter only propagates masks for paths that currently exist.
      let fileMask = 0;
      try { if (fs.lstatSync(file, {throwIfNoEntry: false})) fileMask = mask(status); } catch { /* inaccessible file */ }
      let dir = path.dirname(file);
      for (;;) {
        const current = this.directories.get(dir) ?? {rank:0,mask:0};
        current.rank = Math.max(current.rank, gitStatusRank(status));
        current.mask |= fileMask;
        this.directories.set(dir, current);
        const parent = path.dirname(dir);
        if (parent === dir) break;
        dir = parent;
      }
    }
    this.refresh();
  }

  rank(uri: vscode.Uri, directory = false): number {
    return directory ? this.directories.get(uri.fsPath)?.rank ?? 0 : gitStatusRank(this.paths.get(uri.fsPath) ?? clean);
  }

  matches(uri: vscode.Uri, directory: boolean, filter: GitFilter): boolean {
    return matchesMask(directory ? this.directories.get(uri.fsPath)?.mask ?? 0 : mask(this.paths.get(uri.fsPath) ?? clean), filter);
  }

  contextValue(uri: vscode.Uri): string {
    const status = this.paths.get(uri.fsPath) ?? clean;
    if (status.conflict) return 'file.gitConflict';
    if (status.working && status.staged) return 'file.gitBoth';
    if (status.working) return 'file.gitWorking';
    if (status.staged) return 'file.gitStaged';
    return 'file';
  }

  description(uri: vscode.Uri): string | undefined {
    const status = this.paths.get(uri.fsPath) ?? clean;
    if (status.conflict) return I18n.t('git.filter.conflicts');
    if (status.working && status.staged) return I18n.t('git.status.both');
    if (status.untracked) return I18n.t('git.filter.untracked');
    if (status.working) return I18n.t('git.filter.modified');
    if (status.staged) return I18n.t('git.filter.staged');
    return undefined;
  }

  async run(action: 'open' | 'stage' | 'unstage', item?: FileTreeItem): Promise<void> {
    if (!item || item.type !== 'file') return;
    if (action !== 'open') return this.runMany(action, [item]);
    const uri = item.resourceUri;
    const repository = this.api?.getRepository(uri);
    if (!repository) {
      vscode.window.showWarningMessage(I18n.t('git.unavailable'));
      return;
    }
    const has = (changes: GitChange[]) => changes.some(change =>
      change.status !== ignoredStatus && change.uri.fsPath === uri.fsPath);
    try {
      const untracked = [...repository.state.workingTreeChanges, ...(repository.state.untrackedChanges ?? [])]
        .some(change => change.uri.fsPath === uri.fsPath && change.status === untrackedStatus);
      if (untracked) {
        await vscode.commands.executeCommand('vscode.open', uri);
      } else if (has(repository.state.mergeChanges) || has(repository.state.workingTreeChanges) || has(repository.state.indexChanges)) {
        await vscode.commands.executeCommand('git.openChange', uri);
      } else {
        vscode.window.showWarningMessage(I18n.t('git.noAction'));
      }
    } catch (error) {
      vscode.window.showErrorMessage(I18n.t('git.failed', String(error)));
    }
  }

  async runMany(action: 'stage' | 'unstage', items: readonly FileTreeItem[]): Promise<void> {
    const groups = new Map<string, {repository: GitRepository; paths: string[]}>();
    const seen = new Set<string>();
    let skipped = 0;
    for (const item of items) {
      if (!item || item.type !== 'file') { skipped++; continue; }
      const uri = item.resourceUri;
      if (seen.has(uri.fsPath)) continue;
      seen.add(uri.fsPath);
      const repository = this.api?.getRepository(uri);
      if (!repository || !contains(repository.rootUri.fsPath, uri.fsPath)) { skipped++; continue; }
      // The bundled API passes file paths to Git pathspec parsing. Reject
      // names with glob metacharacters rather than risk operating on another
      // file. Windows separators are normalized before checking.
      const relativePath = path.relative(repository.rootUri.fsPath, uri.fsPath).split(path.sep).join('/');
      if (!relativePath || /[*?\[\]\\]/.test(relativePath)) { skipped++; continue; }
      try {
        if (fs.lstatSync(uri.fsPath,{throwIfNoEntry:false})?.isDirectory()) { skipped++; continue; }
      } catch { skipped++; continue; }
      const has = (changes: GitChange[]) => changes.some(change =>
        change.status !== ignoredStatus && change.uri.fsPath === uri.fsPath);
      if (has(repository.state.mergeChanges) ||
          !has(action === 'stage' ? [...repository.state.workingTreeChanges, ...(repository.state.untrackedChanges ?? [])] : repository.state.indexChanges)) {
        skipped++;
        continue;
      }
      const key = repository.rootUri.fsPath;
      const group = groups.get(key) ?? {repository,paths:[]};
      group.paths.push(uri.fsPath);
      groups.set(key,group);
    }
    let succeeded = 0;
    for (const {repository,paths} of groups.values()) {
      try {
        if (action === 'stage') await repository.add(paths);
        else await repository.revert(paths);
        succeeded += paths.length;
      } catch (error) {
        vscode.window.showErrorMessage(I18n.t('git.failed', String(error)));
      }
    }
    if (skipped && !groups.size) vscode.window.showWarningMessage(I18n.t('git.noAction'));
    else if (skipped) vscode.window.showWarningMessage(I18n.t('git.skipped', String(skipped)));
    if (items.length > 1 && succeeded) vscode.window.showInformationMessage(I18n.t('git.processed', String(succeeded)));
  }

  async history(item?: FileTreeItem): Promise<void> {
    if (!item || item.type !== 'file') return;
    const uri = item.resourceUri;
    const api = this.api;
    const repository = api?.getRepository(uri);
    if (!api || !repository) {
      vscode.window.showWarningMessage(I18n.t('git.unavailable'));
      return;
    }
    try {
      const relativePath = path.relative(repository.rootUri.fsPath, uri.fsPath).split(path.sep).join('/');
      const commits = await repository.log({path:`:(literal)${relativePath}`,maxEntries:50});
      if (!commits.length) {
        vscode.window.showInformationMessage(I18n.t('git.noHistory'));
        return;
      }
      const picked = await vscode.window.showQuickPick(commits.map(commit => ({
        label: commit.message.split(/\r?\n/)[0],
        description: [commit.hash.slice(0,7),commit.authorName,commit.authorDate?.toLocaleDateString()].filter(Boolean).join(' · '),
        commit,
      })), {title: I18n.t('git.historyTitle')});
      if (picked) await vscode.commands.executeCommand('vscode.open',api.toGitUri(uri,picked.commit.hash));
    } catch (error) {
      vscode.window.showErrorMessage(I18n.t('git.failed',String(error)));
    }
  }
}

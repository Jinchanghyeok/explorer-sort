import * as vscode from 'vscode';
import * as path from 'path';
import { I18n } from './i18n';
import { FileTreeItem } from './types';

// Minimal structural subset of VS Code's bundled Git API v1 (available in 1.85).
interface GitChange { uri: vscode.Uri; status: number }
interface GitRepository {
  rootUri: vscode.Uri;
  state: {
    mergeChanges: GitChange[];
    indexChanges: GitChange[];
    workingTreeChanges: GitChange[];
    onDidChange: vscode.Event<void>;
  };
  add(paths: string[]): Promise<void>;
  revert(paths: string[]): Promise<void>; // Git API "revert" resets the index (unstages).
}
interface GitApi {
  repositories: GitRepository[];
  getRepository(uri: vscode.Uri): GitRepository | null;
  onDidOpenRepository: vscode.Event<GitRepository>;
  onDidCloseRepository: vscode.Event<GitRepository>;
  onDidChangeState: vscode.Event<string>;
}
interface GitExtension {
  enabled: boolean;
  onDidChangeEnablement: vscode.Event<boolean>;
  getAPI(version: 1): GitApi;
}

export interface GitStatus {
  working: boolean;
  staged: boolean;
  conflict: boolean;
}
const clean: GitStatus = { working: false, staged: false, conflict: false };
const ignoredStatus = 8; // Git API Status.IGNORED

export function gitStatusRank(status: GitStatus): number {
  return status.conflict ? 3 : status.working ? 2 : status.staged ? 1 : 0;
}

export class GitService implements vscode.Disposable {
  private api?: GitApi;
  private extensionSubscription?: vscode.Disposable;
  private apiSubscriptions: vscode.Disposable[] = [];
  private repositories = new Map<string, vscode.Disposable>();
  private paths = new Map<string, GitStatus>();
  private directories = new Map<string, number>();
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
      // Git is optional; ordinary Explorer Sort stays available.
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
      const collect = (changes: GitChange[], type: keyof GitStatus) => {
        for (const change of changes) {
          if (change.status === ignoredStatus) continue;
          const file = change.uri.fsPath;
          const status = this.paths.get(file) || { ...clean };
          status[type] = true;
          this.paths.set(file, status);
          let dir = path.dirname(file);
          while (true) {
            const relative = path.relative(root, dir);
            if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) break;
            this.directories.set(dir, Math.max(this.directories.get(dir) ?? 0, gitStatusRank(status)));
            if (!relative) break;
            const parent = path.dirname(dir);
            if (parent === dir) break;
            dir = parent;
          }
        }
      };
      collect(repo.state.indexChanges, 'staged');
      collect(repo.state.workingTreeChanges, 'working');
      collect(repo.state.mergeChanges, 'conflict');
    }
    this.refresh();
  }

  rank(uri: vscode.Uri, directory = false): number {
    return directory ? this.directories.get(uri.fsPath) ?? 0 : gitStatusRank(this.paths.get(uri.fsPath) ?? clean);
  }

  contextValue(uri: vscode.Uri): string {
    const status = this.paths.get(uri.fsPath) ?? clean;
    if (status.conflict) return 'file.gitConflict';
    if (status.working && status.staged) return 'file.gitBoth';
    if (status.working) return 'file.gitWorking';
    if (status.staged) return 'file.gitStaged';
    return 'file';
  }

  async run(action: 'open' | 'stage' | 'unstage', item?: FileTreeItem): Promise<void> {
    if (!item || item.type !== 'file') return;
    const uri = item.resourceUri;
    const repository = this.api?.getRepository(uri);
    if (!repository) {
      vscode.window.showWarningMessage(I18n.t('git.unavailable'));
      return;
    }
    // Recheck the currently selected file against the live Git state, not stale tree metadata.
    const has = (changes: GitChange[]) => changes.some(change =>
      change.status !== ignoredStatus && change.uri.fsPath === uri.fsPath);
    const conflict = has(repository.state.mergeChanges);
    const working = has(repository.state.workingTreeChanges);
    const staged = has(repository.state.indexChanges);
    try {
      if (action === 'open' && (conflict || working || staged)) {
        await vscode.commands.executeCommand('git.openChange', uri);
      } else if (action === 'stage' && working && !conflict) {
        await repository.add([uri.fsPath]);
      } else if (action === 'unstage' && staged && !conflict) {
        await repository.revert([uri.fsPath]);
      } else {
        vscode.window.showWarningMessage(I18n.t('git.noAction'));
      }
    } catch (error) {
      vscode.window.showErrorMessage(I18n.t('git.failed', String(error)));
    }
  }
}

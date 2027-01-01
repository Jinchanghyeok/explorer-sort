import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { ConfigManager } from "./configManager";
import { FilterEngine } from "./filterEngine";
import { I18n } from "./i18n";
import { NestingEngine } from "./nestingEngine";
import { SortEngine } from "./sortEngine";
import { GitService } from "./gitService";
import { ExplorerSortConfig, FileTreeItem } from "./types";

/**
 * 파일 트리 데이터 프로바이더
 */
export class FileTreeProvider implements vscode.TreeDataProvider<FileTreeItem> {
  private _onDidChangeTreeData = new vscode.EventEmitter<
    FileTreeItem | undefined | null | void
  >();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private workspaceRoot: string;
  private config: ExplorerSortConfig;
  private filterEngine: FilterEngine;
  private git?: GitService;

  setGitService(git: GitService): void {
    this.git = git;
  }

  constructor(workspaceRoot: string) {
    this.workspaceRoot = workspaceRoot;
    this.config = ConfigManager.getConfig();

    // FilterEngine 초기화
    this.filterEngine = new FilterEngine(this.workspaceRoot, {
      excludePatterns: this.config.excludePatterns,
      respectGitignore: this.config.respectGitignore,
      respectVsCodeExclude: this.config.respectVsCodeExclude,
    });

    // 설정 변경 감지
    ConfigManager.onConfigChange(() => {
      this.config = ConfigManager.getConfig();
      this.filterEngine.updateConfig({
        excludePatterns: this.config.excludePatterns,
        respectGitignore: this.config.respectGitignore,
        respectVsCodeExclude: this.config.respectVsCodeExclude,
      });
      this.refresh();
    });

    // 파일 시스템 변경 감지
    const fileWatcher = vscode.workspace.createFileSystemWatcher("**/*");
    const onFileChange = (uri: vscode.Uri, createdOrDeleted = false) => {
      if (uri?.fsPath && (createdOrDeleted || path.basename(uri.fsPath) === ".gitignore")) {
        this.filterEngine.invalidateGitignorePath(path.relative(this.workspaceRoot, uri.fsPath));
      }
      this.refresh();
    };
    fileWatcher.onDidCreate(uri => onFileChange(uri, true));
    fileWatcher.onDidDelete(uri => onFileChange(uri, true));
    fileWatcher.onDidChange(uri => onFileChange(uri));
  }

  /**
   * 트리 새로고침
   */
  refresh(reloadGitignore = false): void {
    if (reloadGitignore) this.filterEngine.loadGitignore();
    this._onDidChangeTreeData.fire();
  }

  /**
   * TreeItem 가져오기
   */
  getTreeItem(element: FileTreeItem): vscode.TreeItem {
    return element;
  }

  /**
   * 자식 요소 가져오기
   */
  async getChildren(element?: FileTreeItem): Promise<FileTreeItem[]> {
    if (!this.workspaceRoot) {
      return [];
    }

    // 네스팅된 파일의 자식 반환
    if (element?.type === "file") {
      return SortEngine.sortItems(
        element.children ?? [],
        this.config.rules,
        path.dirname(element.resourceUri.fsPath),
        this.config.defaultSort,
      );
    }

    const dirPath = element ? element.resourceUri.fsPath : this.workspaceRoot;

    if (!fs.existsSync(dirPath)) {
      return [];
    }

    try {
      const items = await this.readDirectory(dirPath);
      const sortedItems = SortEngine.sortItems(
        items,
        this.config.rules,
        dirPath,
        this.config.defaultSort,
      );

      return sortedItems;
    } catch (error) {
      console.error(I18n.t("log.directoryReadError", String(error)));
      return [];
    }
  }

  /**
   * 디렉토리 읽기
   */
  private async readDirectory(dirPath: string): Promise<FileTreeItem[]> {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    const items: FileTreeItem[] = [];

    for (const dirent of entries) {
      const entry = dirent.name;
      // 숨김 파일 필터링
      if (!this.config.showHiddenFiles && entry.startsWith(".")) {
        continue;
      }

      const fullPath = path.join(dirPath, entry);
      const relativePath = path.relative(this.workspaceRoot, fullPath);

      // Reject ignored entries using readdir's file type before a separate stat.
      // For .gitignore purposes a symlink is not a directory, even if its
      // target is (Git does not follow symlinks in working-tree ignore rules).
      if (this.filterEngine.shouldExclude(relativePath, entry, dirent.isDirectory())) {
        continue;
      }

      let stat: fs.Stats;
      try {
        stat = fs.statSync(fullPath);
      } catch {
        // A dangling symlink or a concurrently removed entry must not hide its siblings.
        try {
          stat = fs.lstatSync(fullPath);
        } catch {
          continue;
        }
      }
      const isDirectory = stat.isDirectory();
      // If a non-symlink entry changed type between readdir and stat, recheck.
      if (!dirent.isSymbolicLink() && isDirectory !== dirent.isDirectory() &&
          this.filterEngine.shouldExclude(relativePath, entry, isDirectory)) {
        continue;
      }
      const resourceUri = vscode.Uri.file(fullPath);

      const item: FileTreeItem = {
        id: resourceUri.toString(),
        label: entry,
        resourceUri,
        type: isDirectory ? "directory" : "file",
        priority: 0,
        originalName: entry,
        mtimeMs: stat.mtimeMs,
        description: isDirectory ? undefined : this.git?.description(resourceUri),
        sizeBytes: stat.size,
        birthtimeMs: stat.birthtimeMs,
        gitStatusRank: this.git?.rank(resourceUri, isDirectory) ?? 0,
        collapsibleState: isDirectory
          ? vscode.TreeItemCollapsibleState.Collapsed
          : vscode.TreeItemCollapsibleState.None,
        command: isDirectory
          ? undefined
          : {
              command: "explorerSort.openFile",
              title: "Open File",
              arguments: [resourceUri],
            },
        iconPath: isDirectory ? vscode.ThemeIcon.Folder : vscode.ThemeIcon.File,
        contextValue: isDirectory ? "directory" : this.git?.contextValue(resourceUri) ?? "file",
      };

      items.push(item);
    }

    if (
      this.config.fileNesting.enabled &&
      this.config.fileNesting.patterns.length > 0
    ) {
      return this.filterGit(this.applyNesting(items, dirPath));
    }

    return this.filterGit(items);
  }

  private filterGit(items: FileTreeItem[]): FileTreeItem[] {
    const filter = this.config.gitFilter;
    if (!filter || filter === "all" || !this.git?.availableFor(this.workspaceRoot)) return items;
    const visit = (item: FileTreeItem): boolean => {
      const matches = this.git!.matches(item.resourceUri, item.type === "directory", filter);
      if (item.children) {
        item.children = item.children.filter(visit);
        item.collapsibleState = item.children.length ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None;
        return matches || item.children.length > 0;
      }
      return matches;
    };
    return items.filter(visit);
  }

  private applyNesting(items: FileTreeItem[], dirPath: string): FileTreeItem[] {
    const fileItems = items.filter((i) => i.type === "file");
    const dirItems = items.filter((i) => i.type === "directory");

    const nestingEngine = new NestingEngine(this.config.fileNesting.patterns);
    const nestingMap = nestingEngine.buildNestingMap(
      fileItems.map((i) => i.originalName),
      path.basename(dirPath),
    );

    const byName = new Map(fileItems.map(item => [item.originalName, item]));
    for (const [parentName, childNames] of nestingMap) {
      const parent = byName.get(parentName)!;
      parent.children = childNames.map(name => byName.get(name)!);
      parent.collapsibleState = vscode.TreeItemCollapsibleState.Collapsed;
      for (const child of parent.children) child.nestingParent = parent;
    }
    const rankTree = (item: FileTreeItem): number => {
      item.gitStatusRank = Math.max(item.gitStatusRank ?? 0, ...(item.children ?? []).map(rankTree));
      return item.gitStatusRank;
    };
    const roots = fileItems.filter(item => !item.nestingParent);
    roots.forEach(rankTree);
    return [...dirItems, ...roots];
  }

  /**
   * 부모 요소 가져오기 (드래그 앤 드롭에 필요)
   */
  getParent(element: FileTreeItem): vscode.ProviderResult<FileTreeItem> {
    if (element.nestingParent) return element.nestingParent;
    const parentPath = path.dirname(element.resourceUri.fsPath);

    if (parentPath === this.workspaceRoot) {
      return undefined;
    }

    if (!fs.existsSync(parentPath) || !fs.statSync(parentPath).isDirectory()) {
      return undefined;
    }

    return {
      id: vscode.Uri.file(parentPath).toString(),
      label: path.basename(parentPath),
      resourceUri: vscode.Uri.file(parentPath),
      type: "directory",
      priority: 0,
      originalName: path.basename(parentPath),
      collapsibleState: vscode.TreeItemCollapsibleState.Collapsed,
      contextValue: "directory",
    };
  }

  /**
   * 경로로 TreeItem 찾기 (재귀 탐색)
   */
  public async findItemByPath(
    targetPath: string,
    parent?: FileTreeItem,
  ): Promise<FileTreeItem | null> {
    const children = await this.getChildren(parent);

    for (const child of children) {
      if (child.resourceUri.fsPath === targetPath) {
        return child;
      }

      if (
        child.type === "directory" &&
        targetPath.startsWith(child.resourceUri.fsPath + path.sep)
      ) {
        const found = await this.findItemByPath(targetPath, child);
        if (found) return found;
      }

      // 네스팅된 자식 탐색
      if (child.type === "file" && child.children) {
        const found = await this.findItemByPath(targetPath, child);
        if (found) return found;
      }
    }

    return null;
  }
}

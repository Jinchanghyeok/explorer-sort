import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { ConfigManager } from "./configManager";
import { FilterEngine } from "./filterEngine";
import { I18n } from "./i18n";
import { NestingEngine } from "./nestingEngine";
import { SortEngine } from "./sortEngine";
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
    fileWatcher.onDidCreate(() => this.refresh());
    fileWatcher.onDidDelete(() => this.refresh());
    fileWatcher.onDidChange(() => this.refresh());
  }

  /**
   * 트리 새로고침
   */
  refresh(): void {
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
    const entries = fs.readdirSync(dirPath);
    const items: FileTreeItem[] = [];

    for (const entry of entries) {
      // 숨김 파일 필터링
      if (!this.config.showHiddenFiles && entry.startsWith(".")) {
        continue;
      }

      const fullPath = path.join(dirPath, entry);
      const relativePath = path.relative(this.workspaceRoot, fullPath);

      // 패턴 기반 필터링 (excludePatterns, .gitignore, VSCode 설정)
      if (this.filterEngine.shouldExclude(relativePath, entry)) {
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

      const item: FileTreeItem = {
        id: vscode.Uri.file(fullPath).toString(),
        label: entry,
        resourceUri: vscode.Uri.file(fullPath),
        type: isDirectory ? "directory" : "file",
        priority: 0,
        originalName: entry,
        mtimeMs: stat.mtimeMs,
        collapsibleState: isDirectory
          ? vscode.TreeItemCollapsibleState.Collapsed
          : vscode.TreeItemCollapsibleState.None,
        command: isDirectory
          ? undefined
          : {
              command: "explorerSort.openFile",
              title: "Open File",
              arguments: [vscode.Uri.file(fullPath)],
            },
        iconPath: isDirectory ? vscode.ThemeIcon.Folder : vscode.ThemeIcon.File,
        contextValue: isDirectory ? "directory" : "file",
      };

      items.push(item);
    }

    if (
      this.config.fileNesting.enabled &&
      this.config.fileNesting.patterns.length > 0
    ) {
      return this.applyNesting(items, dirPath);
    }

    return items;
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
    return [...dirItems, ...fileItems.filter(item => !item.nestingParent)];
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

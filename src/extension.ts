import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { FileTreeProvider } from './fileTreeProvider';
import { DragDropController } from './dragDropController';
import { CutFileDecorationProvider } from './cutDecorationProvider';
import { ConfigManager } from './configManager';
import { I18n } from './i18n';
import { FileTreeItem } from './types';
import { GitService, gitFilters } from './gitService';
import { registerProductivity } from './productivity';
import { registerSortingCommands } from './sortingProfiles';
import { copyItem, createFolder, relativeTarget, validateRename, validateTransfer, topLevelPaths, isWorkspaceEntry, isWorkspaceDirectory } from './fileOperations';

let clipboard: FileTreeItem[] = [];
let pasteInProgress = false;
let clipboardMode: 'copy' | 'cut' | undefined;
let compareFile: vscode.Uri | undefined;
let cutDecorationProvider: CutFileDecorationProvider;

export function activate(context: vscode.ExtensionContext) {
  I18n.init();
  console.log(I18n.t('log.language', vscode.env.language));
  console.log(I18n.t('log.activating'));

  const workspaceFolders = vscode.workspace.workspaceFolders;
  if (!workspaceFolders) {
    console.warn(I18n.t('log.noWorkspace'));
    vscode.window.showWarningMessage(I18n.t('messages.noWorkspace'));
    // TreeView를 빈 상태로라도 등록하지 않으면 "등록된 데이터 공급자가 없다" 오류 발생
    // 워크스페이스가 없을 때는 명령만 등록하고 TreeView는 등록하지 않음
    return;
  }

  const workspaceRoot = workspaceFolders[0].uri.fsPath;
  const workspaceName = path.basename(workspaceRoot);

  console.log(I18n.t('log.workspaceRoot', workspaceRoot));
  console.log(I18n.t('log.workspaceName', workspaceName));

  const treeProvider = new FileTreeProvider(workspaceRoot);
  const git = new GitService(() => treeProvider.refresh());
  treeProvider.setGitService?.(git);
  context.subscriptions.push(git);
  void git.start();
  const dragDropController = new DragDropController(treeProvider);

  cutDecorationProvider = new CutFileDecorationProvider();
  context.subscriptions.push(
    vscode.window.registerFileDecorationProvider(cutDecorationProvider)
  );

  const treeView = vscode.window.createTreeView('explorerSort', {
    treeDataProvider: treeProvider,
    dragAndDropController: dragDropController,
    canSelectMany: true
  });

  console.log(I18n.t('log.treeViewCreated'));

  const applyViewTitle = () => {
    const cfg = ConfigManager.getConfig();
    treeView.title = cfg.viewTitle.split('{folderName}').join(workspaceName);
  };
  applyViewTitle();

  const targetDirectory = (item?: FileTreeItem) =>
    !item ? workspaceRoot
      : item.type === 'directory' ? item.resourceUri.fsPath
        : path.dirname(item.resourceUri.fsPath);
  const selectedItems = (target?: FileTreeItem, explicit?: readonly FileTreeItem[]): FileTreeItem[] => {
    const selection = Array.isArray(explicit) ? explicit : treeView.selection ?? [];
    const candidates = target && !selection.some(item => item.resourceUri.fsPath === target.resourceUri.fsPath)
      ? [target] : target ? selection : treeView.selection ?? [];
    const byPath = new Map<string, FileTreeItem>();
    for (const item of candidates) {
      if (isWorkspaceEntry(workspaceRoot, item.resourceUri.fsPath)) {
        byPath.set(path.resolve(item.resourceUri.fsPath), item);
      }
    }
    return [...byPath.values()];
  };
  const selectedItem = (target?: FileTreeItem, explicit?: readonly FileTreeItem[]) => {
    const items = selectedItems(target, explicit);
    if (items.length > 1) vscode.window.showWarningMessage(I18n.t('messages.singleSelection'));
    return items.length === 1 ? items[0] : undefined;
  };
  const topLevelItems = (items: FileTreeItem[]) => {
    const paths = new Set(topLevelPaths(items.map(item => item.resourceUri.fsPath)));
    return items.filter(item => paths.has(path.resolve(item.resourceUri.fsPath)));
  };
  const describeItems = (items: FileTreeItem[]) => items.length === 1
    ? path.basename(items[0].resourceUri.fsPath) : I18n.t('messages.itemCount', String(items.length));
  const reportFailures = (errors: string[]) => {
    if (errors.length) vscode.window.showErrorMessage(I18n.t('messages.fileOperationFailed', errors.join('\n')));
  };
  const clipboardSelection = (target: FileTreeItem | undefined, explicit: readonly FileTreeItem[] | undefined, mode: 'copy' | 'cut') => {
    const sources = topLevelItems(selectedItems(target, explicit));
    if (!sources.length) return;
    if (clipboardMode === 'cut') for (const item of clipboard) cutDecorationProvider.removeCutFile(item.resourceUri);
    clipboard = sources;
    clipboardMode = mode;
    if (mode === 'cut') for (const item of sources) cutDecorationProvider.addCutFile(item.resourceUri);
    vscode.window.showInformationMessage(I18n.t(mode === 'cut' ? 'messages.cut' : 'messages.copied', describeItems(sources)));
  };
  const safeTarget = (item?: FileTreeItem): string | undefined => {
    const dir = targetDirectory(item);
    if (!isWorkspaceDirectory(workspaceRoot, dir)) {
      vscode.window.showErrorMessage(I18n.t('messages.invalidFilePath'));
      return;
    }
    return dir;
  };
  registerProductivity(context, () => selectedItem(), workspaceRoot, () => treeProvider.refresh());


  context.subscriptions.push(...registerSortingCommands(context, treeProvider));

  // 모든 명령 등록
  context.subscriptions.push(
    treeView,
    ConfigManager.onConfigChange(applyViewTitle),
    
    vscode.commands.registerCommand('explorerSort.gitOpenChange', (item?: FileTreeItem, selection?: readonly FileTreeItem[]) => git.run('open', selectedItem(item,selection))),
    vscode.commands.registerCommand('explorerSort.gitStage', (item?: FileTreeItem, selection?: readonly FileTreeItem[]) => git.runMany('stage', selectedItems(item,selection))),
    vscode.commands.registerCommand('explorerSort.gitUnstage', (item?: FileTreeItem, selection?: readonly FileTreeItem[]) => git.runMany('unstage', selectedItems(item,selection))),
    vscode.commands.registerCommand('explorerSort.gitHistory', (item?: FileTreeItem, selection?: readonly FileTreeItem[]) => git.history(selectedItem(item,selection))),
    vscode.commands.registerCommand('explorerSort.gitFilter', async () => {
      const picked = await vscode.window.showQuickPick(gitFilters.map(filter => ({ label: I18n.t(`git.filter.${filter}`), filter })), {title:I18n.t('git.filterTitle')});
      if (!picked) return;
      if (picked.filter !== 'all' && !git.availableFor(workspaceRoot)) vscode.window.showWarningMessage(I18n.t('git.unavailable'));
      await vscode.workspace.getConfiguration('explorerSort').update('git.filter',picked.filter,vscode.ConfigurationTarget.Workspace);
    }),

    vscode.commands.registerCommand('explorerSort.refresh', () => {
      treeProvider.refresh(true);
      vscode.window.showInformationMessage(I18n.t('messages.refreshed'));
    }),
    
    vscode.commands.registerCommand('explorerSort.collapseAll', () => 
      vscode.commands.executeCommand('workbench.actions.treeView.explorerSort.collapseAll')),
    
    vscode.commands.registerCommand('explorerSort.openFile', async (uri: vscode.Uri) => {
      await vscode.commands.executeCommand('vscode.open', uri);
    }),
    
    vscode.commands.registerCommand('explorerSort.openToSide', async (item: FileTreeItem) => {
      await vscode.commands.executeCommand('vscode.open', item.resourceUri, vscode.ViewColumn.Beside);
    }),
    
    vscode.commands.registerCommand('explorerSort.openWith', (item: FileTreeItem) => 
      vscode.commands.executeCommand('vscode.openWith', item.resourceUri)),
    
    vscode.commands.registerCommand('explorerSort.revealInExplorer', (item: FileTreeItem) =>
      vscode.commands.executeCommand('revealInExplorer', item.resourceUri)),

    vscode.commands.registerCommand('explorerSort.findInFolder', (item: FileTreeItem) => {
      const folderPath = path.relative(workspaceRoot, item.resourceUri.fsPath);
      vscode.commands.executeCommand('workbench.action.findInFiles', {
        query: '',
        triggerSearch: true,
        filesToInclude: folderPath || '.'
      });
    }),

    vscode.commands.registerCommand('explorerSort.newFile', async (item?: FileTreeItem) => {
      const dir = safeTarget(item);
      if (!dir) return;
      const name = await vscode.window.showInputBox({ prompt: I18n.t('prompts.fileName') });
      if (!name) return;

      let p: string;
      try {
        p = relativeTarget(dir, name, true);
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, '', { flag: 'wx' });
      } catch (error) {
        vscode.window.showErrorMessage(I18n.t('messages.fileCreateFailed', name, String(error)));
        return;
      }

      treeProvider.refresh();
      await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(p));
      vscode.window.showInformationMessage(I18n.t('messages.fileCreated', name));
    }),
    
    vscode.commands.registerCommand('explorerSort.newFolder', async (item?: FileTreeItem) => {
      const dir = safeTarget(item);
      if (!dir) return;
      const name = await vscode.window.showInputBox({ prompt: I18n.t('prompts.folderName') });
      if (name) {
        try {
          createFolder(dir, name);
        } catch (error) {
          vscode.window.showErrorMessage(I18n.t('messages.fileOperationFailed', String(error)));
          return;
        }
        treeProvider.refresh();
        vscode.window.showInformationMessage(I18n.t('messages.folderCreated', name));
      }
    }),
    
    vscode.commands.registerCommand('explorerSort.rename', async (target?: FileTreeItem, explicit?: readonly FileTreeItem[]) => {
      const item = selectedItem(target, explicit);
      if (!item) return;
      const oldPath = item.resourceUri.fsPath;
      const oldName = path.basename(oldPath);
      const ext = path.extname(oldName);
      const nameWithoutExt = path.basename(oldName, ext);
      
      // Task 3: 확장자 제외하고 파일명만 선택
      const newName = await vscode.window.showInputBox({ 
        prompt: `${I18n.t('prompts.newName')}: ${oldName}`, 
        value: oldName,
        valueSelection: [0, nameWithoutExt.length] // 확장자 제외 선택
      });
      
      if (newName && newName !== oldName) {
        try {
          const dest = relativeTarget(path.dirname(oldPath), newName, false);
          if (validateRename(oldPath, dest)) {
            // Both names alias the same existing entry, so native rename
            // changes only the spelling without overwriting another item.
            fs.renameSync(oldPath, dest);
          } else {
            await vscode.workspace.fs.rename(item.resourceUri, vscode.Uri.file(dest), { overwrite: false });
          }
        } catch (error) {
          vscode.window.showErrorMessage(I18n.t('messages.fileOperationFailed', String(error)));
          return;
        }
        treeProvider.refresh();
        vscode.window.showInformationMessage(I18n.t('messages.renamed', oldName, newName));
      }
    }),
    
    vscode.commands.registerCommand('explorerSort.delete', async (target?: FileTreeItem, explicit?: readonly FileTreeItem[]) => {
      const items = topLevelItems(selectedItems(target, explicit));
      if (!items.length) return;
      const description = describeItems(items);
      const confirm = await vscode.window.showWarningMessage(
        I18n.t('prompts.confirmDelete', description),
        { modal: true, detail: items.map(item => path.relative(workspaceRoot, item.resourceUri.fsPath)).join('\n') },
        I18n.t('prompts.delete')
      );
      if (confirm !== I18n.t('prompts.delete')) return;
      const failures: string[] = [];
      const deleted: FileTreeItem[] = [];
      for (const item of items) {
        try {
          if (!isWorkspaceEntry(workspaceRoot, item.resourceUri.fsPath)) throw new Error(I18n.t('messages.invalidFilePath'));
          await vscode.workspace.fs.delete(item.resourceUri, { recursive: true, useTrash: true });
          deleted.push(item);
        } catch (error) {
          failures.push(path.relative(workspaceRoot, item.resourceUri.fsPath) + ': ' + String(error));
        }
      }
      if (deleted.length) {
        treeProvider.refresh();
        vscode.window.showInformationMessage(I18n.t('messages.deleted', describeItems(deleted)));
      }
      reportFailures(failures);
    }),

    vscode.commands.registerCommand('explorerSort.cut', (target?: FileTreeItem, explicit?: readonly FileTreeItem[]) =>
      clipboardSelection(target, explicit, 'cut')),

    vscode.commands.registerCommand('explorerSort.copy', (target?: FileTreeItem, explicit?: readonly FileTreeItem[]) =>
      clipboardSelection(target, explicit, 'copy')),

    vscode.commands.registerCommand('explorerSort.paste', async (item?: FileTreeItem) => {
      if (!clipboard.length || pasteInProgress) return;
      const targets = item ? [item] : treeView.selection ?? [];
      const dirs = new Set(targets.map(targetDirectory));
      if (dirs.size > 1) {
        vscode.window.showWarningMessage(I18n.t('messages.singleDestination'));
        return;
      }
      const targetDir = safeTarget(item ?? targets[0]);
      if (!targetDir) return;
      const sources = clipboard;
      const mode = clipboardMode;
      pasteInProgress = true;
      const pasted: FileTreeItem[] = [];
      const failures: string[] = [];
      try {
        for (const source of sources) {
          const src = source.resourceUri.fsPath;
          const dest = path.join(targetDir, path.basename(src));
          try {
            if (!isWorkspaceEntry(workspaceRoot, src)) throw new Error(I18n.t('messages.invalidFilePath'));
            if (mode === 'cut') {
              validateTransfer(src, dest);
              await vscode.workspace.fs.rename(source.resourceUri, vscode.Uri.file(dest), { overwrite: false });
            } else {
              copyItem(src, dest);
            }
            pasted.push(source);
          } catch (error) {
            failures.push(path.relative(workspaceRoot, src) + ': ' + String(error));
          }
        }
        if (clipboard === sources && clipboardMode === 'cut' && mode === 'cut') {
          for (const source of pasted) cutDecorationProvider.removeCutFile(source.resourceUri);
          clipboard = sources.filter(source => !pasted.includes(source));
          if (!clipboard.length) clipboardMode = undefined;
        }
        if (pasted.length) {
          treeProvider.refresh();
          vscode.window.showInformationMessage(I18n.t('messages.pasted', describeItems(pasted)));
        }
        reportFailures(failures);
      } finally {
        pasteInProgress = false;
      }
    }),

    vscode.commands.registerCommand('explorerSort.copyPath', async (target?: FileTreeItem, explicit?: readonly FileTreeItem[]) => {
      const items = selectedItems(target, explicit);
      if (!items.length) return;
      await vscode.env.clipboard.writeText(items.map(item => item.resourceUri.fsPath).join('\n'));
      vscode.window.showInformationMessage(I18n.t('messages.pathCopied'));
    }),
    
    vscode.commands.registerCommand('explorerSort.copyRelativePath', async (target?: FileTreeItem, explicit?: readonly FileTreeItem[]) => {
      const items = selectedItems(target, explicit);
      if (!items.length) return;
      await vscode.env.clipboard.writeText(items.map(item => path.relative(workspaceRoot, item.resourceUri.fsPath)).join('\n'));
      vscode.window.showInformationMessage(I18n.t('messages.relativePathCopied'));
    }),
    
    vscode.commands.registerCommand('explorerSort.selectForCompare', (item: FileTreeItem) => {
      compareFile = item.resourceUri;
      vscode.window.showInformationMessage(I18n.t('messages.selectedForCompare'));
    }),
    
    vscode.commands.registerCommand('explorerSort.compareWithSelected', (item: FileTreeItem) => {
      if (!compareFile) {
        vscode.window.showWarningMessage(I18n.t('messages.selectFileFirst'));
        return;
      }
      vscode.commands.executeCommand('vscode.diff', compareFile, item.resourceUri);
    }),
    
    vscode.commands.registerCommand('explorerSort.openTimeline', (item: FileTreeItem) => 
      vscode.commands.executeCommand('timeline.openTimeline', item.resourceUri)),
    
    vscode.commands.registerCommand('explorerSort.openInTerminal', (item: FileTreeItem) => {
      if (item.type === 'directory') {
        vscode.window.createTerminal({ cwd: item.resourceUri.fsPath }).show();
      }
    }),
    
    vscode.commands.registerCommand('explorerSort.revealInFinder', (target?: FileTreeItem, explicit?: readonly FileTreeItem[]) => {
      const item = selectedItem(target, explicit);
      if (item) return vscode.commands.executeCommand('revealFileInOS', item.resourceUri);
    }),
    
    vscode.commands.registerCommand('explorerSort.duplicate', async (target?: FileTreeItem, explicit?: readonly FileTreeItem[]) => {
      const item = selectedItem(target, explicit);
      if (!item) return;
      const src = item.resourceUri.fsPath;
      const ext = path.extname(src);
      const base = path.basename(src, ext);
      const name = await vscode.window.showInputBox({ 
        prompt: I18n.t('prompts.duplicateName'),
        value: `${base}-copy${ext}` 
      });
      if (name) {
        try {
          const dest = relativeTarget(path.dirname(src), name, false);
          copyItem(src, dest);
        } catch (error) {
          vscode.window.showErrorMessage(I18n.t('messages.fileOperationFailed', String(error)));
          return;
        }
        treeProvider.refresh();
        vscode.window.showInformationMessage(I18n.t('messages.duplicated', name));
      }
    }),
    
    // Task 2: Add Sort Rule
    vscode.commands.registerCommand('explorerSort.addSortRule', async () => {
      const ruleName = await vscode.window.showInputBox({
        prompt: I18n.t('prompts.ruleName'),
        placeHolder: 'e.g., FSD Structure'
      });
      if (!ruleName) return;
      
      const pathPattern = await vscode.window.showInputBox({
        prompt: I18n.t('prompts.pathPattern'),
        placeHolder: '**',
        value: '**'
      });
      if (!pathPattern) return;
      
      const priorities: { condition: string; priority: number }[] = [];
      let priorityValue = 1000;
      
      while (true) {
        const condition = await vscode.window.showInputBox({
          prompt: I18n.t('prompts.conditionName'),
          placeHolder: "name === 'app'"
        });
        if (!condition) break;
        
        const priority = await vscode.window.showInputBox({
          prompt: I18n.t('prompts.priorityValue'),
          value: priorityValue.toString(),
          validateInput: (value) => {
            const num = parseInt(value);
            if (isNaN(num)) return 'Please enter a number';
            return null;
          }
        });
        if (!priority) break;
        
        priorities.push({
          condition,
          priority: parseInt(priority)
        });
        
        priorityValue -= 1;
        
        const addMore = await vscode.window.showQuickPick(
          ['Yes', 'No'],
          { placeHolder: I18n.t('prompts.addMoreConditions') }
        );
        if (addMore !== 'Yes') break;
      }
      
      if (priorities.length === 0) {
        vscode.window.showWarningMessage(I18n.t('messages.noPrioritiesAdded'));
        return;
      }
      
      const newRule = {
        name: ruleName,
        pathPattern,
        priorities
      };
      
      const config = vscode.workspace.getConfiguration('explorerSort');
      const rules = config.get<any[]>('rules', []);
      rules.push(newRule);
      await config.update('rules', rules, vscode.ConfigurationTarget.Workspace);
      
      treeProvider.refresh();
      vscode.window.showInformationMessage(I18n.t('messages.sortRuleAdded', ruleName));
    }),
    
    // Task 5: Move Priority Up
    vscode.commands.registerCommand('explorerSort.moveUp', async (target?: FileTreeItem, explicit?: readonly FileTreeItem[]) => {
      const item = selectedItem(target, explicit);
      if (!item) return;
      const fileName = path.basename(item.resourceUri.fsPath);
      const parentPath = path.dirname(item.resourceUri.fsPath);
      const relativePath = path.relative(workspaceRoot, parentPath).split(path.sep).join('/');
      const pattern = relativePath ? `**/${relativePath}/**` : '**';
      
      // Get current priority or default 0
      const config = vscode.workspace.getConfiguration('explorerSort');
      const rules = config.get<any[]>('rules', []);
      let currentPriority = 0;
      
      for (const rule of rules) {
        for (const p of rule.priorities) {
          if (p.condition === `name === '${fileName}'`) {
            currentPriority = p.priority;
            break;
          }
        }
      }
      
      const newPriority = currentPriority + 100;
      
      // Update or create rule
      let ruleIndex = rules.findIndex(r => r.pathPattern === pattern);
      if (ruleIndex === -1) {
        rules.push({
          name: `Auto-generated for ${pattern}`,
          pathPattern: pattern,
          priorities: [{ condition: `name === '${fileName}'`, priority: newPriority }]
        });
      } else {
        const priorityIndex = rules[ruleIndex].priorities.findIndex(
          (p: any) => p.condition === `name === '${fileName}'`
        );
        if (priorityIndex === -1) {
          rules[ruleIndex].priorities.push({ condition: `name === '${fileName}'`, priority: newPriority });
        } else {
          rules[ruleIndex].priorities[priorityIndex].priority = newPriority;
        }
      }
      
      await config.update('rules', rules, vscode.ConfigurationTarget.Workspace);
      treeProvider.refresh();
      vscode.window.showInformationMessage(I18n.t('messages.priorityUpdated', `${fileName}: ${newPriority}`));
    }),
    
    // Task 5: Move Priority Down
    vscode.commands.registerCommand('explorerSort.moveDown', async (target?: FileTreeItem, explicit?: readonly FileTreeItem[]) => {
      const item = selectedItem(target, explicit);
      if (!item) return;
      const fileName = path.basename(item.resourceUri.fsPath);
      const parentPath = path.dirname(item.resourceUri.fsPath);
      const relativePath = path.relative(workspaceRoot, parentPath).split(path.sep).join('/');
      const pattern = relativePath ? `**/${relativePath}/**` : '**';
      
      const config = vscode.workspace.getConfiguration('explorerSort');
      const rules = config.get<any[]>('rules', []);
      let currentPriority = 0;
      
      for (const rule of rules) {
        for (const p of rule.priorities) {
          if (p.condition === `name === '${fileName}'`) {
            currentPriority = p.priority;
            break;
          }
        }
      }
      
      const newPriority = currentPriority - 100;
      
      let ruleIndex = rules.findIndex(r => r.pathPattern === pattern);
      if (ruleIndex === -1) {
        rules.push({
          name: `Auto-generated for ${pattern}`,
          pathPattern: pattern,
          priorities: [{ condition: `name === '${fileName}'`, priority: newPriority }]
        });
      } else {
        const priorityIndex = rules[ruleIndex].priorities.findIndex(
          (p: any) => p.condition === `name === '${fileName}'`
        );
        if (priorityIndex === -1) {
          rules[ruleIndex].priorities.push({ condition: `name === '${fileName}'`, priority: newPriority });
        } else {
          rules[ruleIndex].priorities[priorityIndex].priority = newPriority;
        }
      }
      
      await config.update('rules', rules, vscode.ConfigurationTarget.Workspace);
      treeProvider.refresh();
      vscode.window.showInformationMessage(I18n.t('messages.priorityUpdated', `${fileName}: ${newPriority}`));
    }),
    
    // Task 5: Set Priority Manually
    vscode.commands.registerCommand('explorerSort.setPriority', async (target?: FileTreeItem, explicit?: readonly FileTreeItem[]) => {
      const item = selectedItem(target, explicit);
      if (!item) return;
      const fileName = path.basename(item.resourceUri.fsPath);
      const parentPath = path.dirname(item.resourceUri.fsPath);
      const relativePath = path.relative(workspaceRoot, parentPath).split(path.sep).join('/');
      const pattern = relativePath ? `**/${relativePath}/**` : '**';
      
      const config = vscode.workspace.getConfiguration('explorerSort');
      const rules = config.get<any[]>('rules', []);
      let currentPriority = 0;
      
      for (const rule of rules) {
        for (const p of rule.priorities) {
          if (p.condition === `name === '${fileName}'`) {
            currentPriority = p.priority;
            break;
          }
        }
      }
      
      const priorityStr = await vscode.window.showInputBox({
        prompt: I18n.t('prompts.priorityValue'),
        value: currentPriority.toString(),
        validateInput: (value) => {
          const num = parseInt(value);
          if (isNaN(num)) return 'Please enter a number';
          return null;
        }
      });
      
      if (!priorityStr) return;
      const newPriority = parseInt(priorityStr);
      
      let ruleIndex = rules.findIndex(r => r.pathPattern === pattern);
      if (ruleIndex === -1) {
        rules.push({
          name: `Auto-generated for ${pattern}`,
          pathPattern: pattern,
          priorities: [{ condition: `name === '${fileName}'`, priority: newPriority }]
        });
      } else {
        const priorityIndex = rules[ruleIndex].priorities.findIndex(
          (p: any) => p.condition === `name === '${fileName}'`
        );
        if (priorityIndex === -1) {
          rules[ruleIndex].priorities.push({ condition: `name === '${fileName}'`, priority: newPriority });
        } else {
          rules[ruleIndex].priorities[priorityIndex].priority = newPriority;
        }
      }
      
      await config.update('rules', rules, vscode.ConfigurationTarget.Workspace);
      treeProvider.refresh();
      vscode.window.showInformationMessage(I18n.t('messages.priorityUpdated', `${fileName}: ${newPriority}`));
    }),

    vscode.commands.registerCommand('explorerSort.revealActiveFile', async () => {
      const activeEditor = vscode.window.activeTextEditor;

      if (!activeEditor) {
        vscode.window.showInformationMessage(I18n.t('messages.noActiveFile'));
        return;
      }

      const filePath = activeEditor.document.uri.fsPath;

      // 현재 워크스페이스에 속한 파일인지 확인
      const relative = path.relative(workspaceRoot, filePath);
      if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
        vscode.window.showWarningMessage(I18n.t('messages.fileNotInWorkspace'));
        return;
      }

      try {
        const item = await treeProvider.findItemByPath(filePath);

        if (item) {
          await treeView.reveal(item, {
            select: true,
            focus: true,
            expand: true
          });
        } else {
          vscode.window.showWarningMessage(I18n.t('messages.fileNotFoundInTree'));
        }
      } catch (error) {
        console.error(I18n.t('log.fileRevealError', String(error)));
        vscode.window.showErrorMessage(I18n.t('messages.revealFailed'));
      }
    })
  );
}

export function deactivate() {}
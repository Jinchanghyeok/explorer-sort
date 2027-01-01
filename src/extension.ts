import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { FileTreeProvider } from './fileTreeProvider';
import { DragDropController } from './dragDropController';
import { CutFileDecorationProvider } from './cutDecorationProvider';
import { ConfigManager } from './configManager';
import { I18n } from './i18n';
import { FileTreeItem } from './types';
import { GitService } from './gitService';
import { copyItem, createFolder, relativeTarget, validateRename, validateTransfer } from './fileOperations';

let clipboard: FileTreeItem | undefined;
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
    canSelectMany: false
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
  const selectedItem = (item?: FileTreeItem) => item ?? treeView.selection?.[0];

  // 모든 명령 등록
  context.subscriptions.push(
    treeView,
    ConfigManager.onConfigChange(applyViewTitle),
    
    vscode.commands.registerCommand('explorerSort.gitOpenChange', (item: FileTreeItem) => git.run('open', item)),
    vscode.commands.registerCommand('explorerSort.gitStage', (item: FileTreeItem) => git.run('stage', item)),
    vscode.commands.registerCommand('explorerSort.gitUnstage', (item: FileTreeItem) => git.run('unstage', item)),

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
      const dir = targetDirectory(item);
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
      const dir = targetDirectory(item);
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
    
    vscode.commands.registerCommand('explorerSort.rename', async (target?: FileTreeItem) => {
      const item = selectedItem(target);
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
    
    vscode.commands.registerCommand('explorerSort.delete', async (target?: FileTreeItem) => {
      const item = selectedItem(target);
      if (!item) return;
      const itemName = path.basename(item.resourceUri.fsPath);
      const confirm = await vscode.window.showWarningMessage(
        I18n.t('prompts.confirmDelete', itemName),
        { modal: true }, 
        I18n.t('prompts.delete')
      );
      if (confirm === I18n.t('prompts.delete')) {
        try {
          await vscode.workspace.fs.delete(item.resourceUri, { recursive: true, useTrash: true });
        } catch (error) {
          // Do not silently fall back to permanent deletion if the trash is unavailable.
          vscode.window.showErrorMessage(I18n.t('messages.fileOperationFailed', String(error)));
          return;
        }
        treeProvider.refresh();
        vscode.window.showInformationMessage(I18n.t('messages.deleted', itemName));
      }
    }),
    
    vscode.commands.registerCommand('explorerSort.cut', (target?: FileTreeItem) => {
      const item = selectedItem(target);
      if (!item) return;
      if (clipboard && clipboardMode === 'cut') {
        cutDecorationProvider.removeCutFile(clipboard.resourceUri);
      }
      clipboard = item;
      clipboardMode = 'cut';
      cutDecorationProvider.addCutFile(item.resourceUri);
      vscode.window.showInformationMessage(I18n.t('messages.cut', path.basename(item.resourceUri.fsPath)));
    }),
    
    vscode.commands.registerCommand('explorerSort.copy', (target?: FileTreeItem) => {
      const item = selectedItem(target);
      if (!item) return;
      if (clipboard && clipboardMode === 'cut') {
        cutDecorationProvider.removeCutFile(clipboard.resourceUri);
      }
      clipboard = item;
      clipboardMode = 'copy';
      vscode.window.showInformationMessage(I18n.t('messages.copied', path.basename(item.resourceUri.fsPath)));
    }),
    
    vscode.commands.registerCommand('explorerSort.paste', async (item?: FileTreeItem) => {
      if (!clipboard) return;
      const targetDir = targetDirectory(selectedItem(item));
      const source = clipboard;
      const src = source.resourceUri.fsPath;
      const dest = path.join(targetDir, path.basename(src));

      try {
        if (clipboardMode === 'cut') {
          validateTransfer(src, dest);
          await vscode.workspace.fs.rename(source.resourceUri, vscode.Uri.file(dest), { overwrite: false });
          if (clipboard === source && clipboardMode === 'cut') {
            cutDecorationProvider.removeCutFile(source.resourceUri);
            clipboard = undefined;
            clipboardMode = undefined;
          }
        } else {
          copyItem(src, dest);
        }
      } catch (error) {
        vscode.window.showErrorMessage(I18n.t('messages.fileOperationFailed', String(error)));
        return;
      }
      treeProvider.refresh();
      vscode.window.showInformationMessage(I18n.t('messages.pasted', path.basename(src)));
    }),
    
    vscode.commands.registerCommand('explorerSort.copyPath', (target?: FileTreeItem) => {
      const item = selectedItem(target);
      if (!item) return;
      vscode.env.clipboard.writeText(item.resourceUri.fsPath);
      vscode.window.showInformationMessage(I18n.t('messages.pathCopied'));
    }),
    
    vscode.commands.registerCommand('explorerSort.copyRelativePath', (target?: FileTreeItem) => {
      const item = selectedItem(target);
      if (!item) return;
      vscode.env.clipboard.writeText(path.relative(workspaceRoot, item.resourceUri.fsPath));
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
    
    vscode.commands.registerCommand('explorerSort.revealInFinder', (target?: FileTreeItem) => {
      const item = selectedItem(target);
      if (item) return vscode.commands.executeCommand('revealFileInOS', item.resourceUri);
    }),
    
    vscode.commands.registerCommand('explorerSort.duplicate', async (item: FileTreeItem) => {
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
    vscode.commands.registerCommand('explorerSort.moveUp', async (item: FileTreeItem) => {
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
    vscode.commands.registerCommand('explorerSort.moveDown', async (item: FileTreeItem) => {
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
    vscode.commands.registerCommand('explorerSort.setPriority', async (item: FileTreeItem) => {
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
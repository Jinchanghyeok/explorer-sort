import * as vscode from 'vscode';
import * as path from 'path';
import { ConfigManager } from './configManager';
import { FileTreeProvider } from './fileTreeProvider';
import { I18n } from './i18n';
import { DefaultSort, FileTreeItem, PriorityRule, SortRule } from './types';

export interface SortingProfile { version: 1; defaultSort: DefaultSort; rules: SortRule[] }
interface NamedProfile { name: string; profile: SortingProfile }
const profileKey = 'explorerSort.profiles';
const previousKey = 'explorerSort.previousSorting';
const maxFileBytes = 256 * 1024;
export const sortModes: DefaultSort[] = ['name', 'type', 'modified', 'gitStatus', 'size', 'created'];

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function text(value: unknown, max = 1024): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max;
}
export function supportedCondition(condition: string): boolean {
  // Only the literal expression subset implemented by SortEngine. No eval.
  return /^\s*(?:name\s*===\s*(['"])[^'"]+\1|type\s*===\s*(['"])(?:file|directory)\2|name\.(?:startsWith|endsWith|includes|equalToFolderNameAndEndsWith)\(\s*(['"])[^'"]+\3\s*\))\s*$/.test(condition);
}
function validatePriority(value: unknown): PriorityRule {
  if (!object(value) || !text(value.condition) || !supportedCondition(value.condition) ||
      typeof value.priority !== 'number' || !Number.isFinite(value.priority)) throw new Error('Invalid priority condition or value');
  if (Object.keys(value).some(key => !['condition','priority','referenceFile','offset'].includes(key))) throw new Error('Unknown priority field');
  const result: PriorityRule = { condition: value.condition, priority: value.priority };
  if (value.referenceFile !== undefined || value.offset !== undefined) {
    if (!text(value.referenceFile) || value.referenceFile.includes('/') || value.referenceFile.includes('\\') ||
        typeof value.offset !== 'number' || !Number.isSafeInteger(value.offset)) throw new Error('Invalid reference file or offset');
    result.referenceFile = value.referenceFile;
    result.offset = value.offset;
  }
  return result;
}
export function validateProfile(value: unknown): SortingProfile {
  if (!object(value) || value.version !== 1 || !sortModes.includes(value.defaultSort as DefaultSort) ||
      !Array.isArray(value.rules) || value.rules.length > 200 ||
      Object.keys(value).some(key => !['version','defaultSort','rules'].includes(key))) throw new Error('Invalid version 1 sorting profile');
  const rules: SortRule[] = value.rules.map(rule => {
    if (!object(rule) || !text(rule.name) || !text(rule.pathPattern) ||
        !Array.isArray(rule.priorities) || rule.priorities.length > 200 ||
        Object.keys(rule).some(key => !['name','pathPattern','priorities'].includes(key))) throw new Error('Invalid sort rule');
    return { name: rule.name, pathPattern: rule.pathPattern, priorities: rule.priorities.map(validatePriority) };
  });
  return { version: 1, defaultSort: value.defaultSort as DefaultSort, rules };
}

function exact(names: string[]): PriorityRule[] {
  return names.map((name, index) => ({ condition: `name === '${name}'`, priority: (names.length - index) * 100 }));
}
export const sortingPresets: NamedProfile[] = [
  { name: 'Feature-Sliced Design (FSD)', profile: { version: 1, defaultSort: 'name', rules: [
    { name: 'FSD layers', pathPattern: '{*,src/*}', priorities: exact(['app','processes','pages','widgets','features','entities','shared']) },
    { name: 'FSD segments', pathPattern: '**', priorities: exact(['ui','model','api','lib','config','index.ts','index.tsx']) },
  ] } },
  { name: 'Next.js App Router', profile: { version: 1, defaultSort: 'name', rules: [
    { name: 'Next.js root', pathPattern: '{*,src/*}', priorities: exact(['app','pages','components','lib','public','package.json','next.config.ts','next.config.js','next.config.mjs','tsconfig.json']) },
    { name: 'Next.js route files', pathPattern: '**/{app,app/**}/*', priorities: exact(['layout.tsx','layout.ts','layout.jsx','layout.js','template.tsx','page.tsx','page.ts','page.jsx','page.js','route.ts','route.js','loading.tsx','loading.jsx','error.tsx','error.jsx','not-found.tsx','not-found.jsx','default.tsx','default.jsx']) },
  ] } },
  { name: 'NestJS', profile: { version: 1, defaultSort: 'name', rules: [
    { name: 'NestJS entry points', pathPattern: '{*,src/*}', priorities: exact(['src','main.ts','app.module.ts','app.controller.ts','app.service.ts','test','package.json','nest-cli.json','tsconfig.json']) },
    { name: 'NestJS modules', pathPattern: '**', priorities: ['.module.ts','.controller.ts','.service.ts','.repository.ts','.entity.ts'].map((suffix,index) => ({ condition: `name.endsWith('${suffix}')`, priority: (5-index)*100 })) },
  ] } },
];

function current(): SortingProfile {
  const config = ConfigManager.getConfig();
  return validateProfile({version: 1, defaultSort: config.defaultSort, rules: config.rules});
}
function summary(profile: SortingProfile): string {
  return I18n.t('sorting.summary', profile.defaultSort, String(profile.rules.length)) + '\n' +
    profile.rules.slice(0, 12).map(rule => `${rule.name} [${rule.pathPattern}] (${rule.priorities.length})`).join('\n') +
    (profile.rules.length > 12 ? '\n…' : '');
}
async function apply(context: vscode.ExtensionContext, profile: SortingProfile, backup = true): Promise<void> {
  const config = vscode.workspace.getConfiguration('explorerSort');
  const prior = current();
  // Capture exact workspace values for rollback; don't override global settings on failure.
  const originalRules = config.inspect<SortRule[]>('rules')?.workspaceValue;
  const originalSort = config.inspect<DefaultSort>('defaultSort')?.workspaceValue;
  if (backup) await context.workspaceState.update(previousKey, prior);
  try {
    await config.update('defaultSort', profile.defaultSort, vscode.ConfigurationTarget.Workspace);
    await config.update('rules', profile.rules, vscode.ConfigurationTarget.Workspace);
  } catch (error) {
    const rollback = await Promise.allSettled([
      config.update('defaultSort', originalSort, vscode.ConfigurationTarget.Workspace),
      config.update('rules', originalRules, vscode.ConfigurationTarget.Workspace),
    ]);
    if (rollback.some(result => result.status === 'rejected')) throw new Error('Settings update and rollback failed: ' + String(error));
    throw error;
  }
}

type Choice<T> = vscode.QuickPickItem & { value: T };
const choice = <T>(label: string, value: T, description?: string): Choice<T> => ({ label, description, value });
async function pick<T>(items: Choice<T>[], placeHolder: string): Promise<T | undefined> {
  return (await vscode.window.showQuickPick(items, {placeHolder, ignoreFocusOut: true}))?.value;
}
async function confirm(profile: SortingProfile): Promise<boolean> {
  const label = I18n.t('sorting.apply');
  return (await vscode.window.showWarningMessage(I18n.t('sorting.confirm'), {modal:true, detail:summary(profile)}, label)) === label;
}
function listProfiles(context: vscode.ExtensionContext): NamedProfile[] {
  return (context.workspaceState.get<NamedProfile[]>(profileKey, [])).map(item => ({name:item.name,profile:validateProfile(item.profile)}));
}

async function manageProfiles(context: vscode.ExtensionContext): Promise<void> {
  const action = await pick([
    choice(I18n.t('sorting.preset'),'preset'), choice(I18n.t('sorting.save'),'save'),
    choice(I18n.t('sorting.switch'),'switch'), choice(I18n.t('sorting.restore'),'restore'),
    choice(I18n.t('sorting.import'),'import'), choice(I18n.t('sorting.export'),'export'),
    choice(I18n.t('sorting.remove'),'remove'), choice(I18n.t('sorting.default'),'default'),
  ], I18n.t('sorting.manage'));
  if (!action) return;
  let profile: SortingProfile | undefined;
  if (action === 'preset') {
    const name = await pick(sortingPresets.map(p => choice(p.name,p.name)), I18n.t('sorting.preset'));
    if (!name) return;
    const preset = validateProfile(sortingPresets.find(p => p.name === name)!.profile);
    const mode = await pick([choice(I18n.t('sorting.merge'),'merge'), choice(I18n.t('sorting.replace'),'replace')],I18n.t('sorting.preset'));
    if (!mode) return;
    profile = mode === 'merge' ? {...current(),rules:[...current().rules,...preset.rules]} : preset;
    profile = validateProfile(profile);
  } else if (action === 'save') {
    const profiles = listProfiles(context);
    const name = (await vscode.window.showInputBox({prompt:I18n.t('sorting.profileName'),validateInput:v=>text(v.trim(),80) ? undefined : I18n.t('sorting.invalid')}))?.trim();
    if (!name) return;
    const existing = profiles.findIndex(p => p.name === name);
    if (existing >= 0) {
      const replace = I18n.t('sorting.replace');
      if (await vscode.window.showWarningMessage(I18n.t('sorting.overwrite',name), {modal:true},replace) !== replace) return;
      profiles[existing] = {name,profile:current()};
    } else {
      if (profiles.length >= 100) throw new Error('Profile limit reached (100)');
      profiles.push({name,profile:current()});
    }
    await context.workspaceState.update(profileKey,profiles);
    vscode.window.showInformationMessage(I18n.t('sorting.saved',name));
    return;
  } else if (action === 'switch' || action === 'remove') {
    const profiles = listProfiles(context);
    if (profiles.length === 0) { vscode.window.showInformationMessage(I18n.t('sorting.empty')); return; }
    const name = await pick(profiles.map(p => choice(p.name,p.name,summary(p.profile).split('\n')[0])), I18n.t('sorting.switch'));
    if (!name) return;
    if (action === 'remove') {
      const remove = I18n.t('sorting.remove');
      if (await vscode.window.showWarningMessage(I18n.t('sorting.confirmRemove',name), {modal:true},remove) !== remove) return;
      await context.workspaceState.update(profileKey,profiles.filter(p => p.name !== name));
      return;
    }
    profile = profiles.find(p => p.name === name)!.profile;
  } else if (action === 'restore') {
    const previous = context.workspaceState.get<unknown>(previousKey);
    if (previous === undefined) { vscode.window.showInformationMessage(I18n.t('sorting.empty')); return; }
    profile = validateProfile(previous);
  } else if (action === 'export') {
    // A new unsaved document cannot overwrite any existing file.
    const document = await vscode.workspace.openTextDocument({language:'json',content:JSON.stringify(current(),null,2)+'\n'});
    await vscode.window.showTextDocument(document);
    return;
  } else if (action === 'import') {
    const files = await vscode.window.showOpenDialog({canSelectMany:false,canSelectFolders:false,filters:{JSON:['json']},openLabel:I18n.t('sorting.import')});
    if (!files?.length) return;
    const stat = await vscode.workspace.fs.stat(files[0]);
    if (stat.size > maxFileBytes) throw new Error('Profile exceeds 256 KiB');
    const data = await vscode.workspace.fs.readFile(files[0]);
    if (data.byteLength > maxFileBytes) throw new Error('Profile exceeds 256 KiB');
    profile = validateProfile(JSON.parse(Buffer.from(data).toString('utf8')));
  } else if (action === 'default') {
    const mode = await pick(sortModes.map(mode => choice(mode,mode)),I18n.t('sorting.default'));
    if (!mode) return;
    profile = {...current(),defaultSort:mode};
  }
  if (profile && await confirm(profile)) {
    await apply(context,profile);
    vscode.window.showInformationMessage(I18n.t('sorting.applied'));
  }
}

async function editRules(context: vscode.ExtensionContext): Promise<void> {
  const profile = current();
  const selected = await pick([choice(I18n.t('sorting.add'),-1),...profile.rules.map((rule,index)=>choice(rule.name,index,rule.pathPattern))],I18n.t('sorting.edit'));
  if (selected === undefined) return;
  let rule: SortRule = selected < 0 ? {name:'',pathPattern:'**',priorities:[]} : profile.rules[selected];
  if (selected >= 0) {
    const action = await pick([choice(I18n.t('sorting.edit'),'edit'),choice(I18n.t('sorting.remove'),'remove')],I18n.t('sorting.edit'));
    if (!action) return;
    if (action === 'remove') {
      profile.rules.splice(selected,1);
      if (await confirm(profile)) await apply(context,profile);
      return;
    }
  }
  const name = await vscode.window.showInputBox({prompt:I18n.t('prompts.ruleName'),value:rule.name,validateInput:v=>text(v)?undefined:I18n.t('sorting.invalid')});
  if (name === undefined) return;
  const glob = await vscode.window.showInputBox({prompt:I18n.t('prompts.pathPattern'),value:rule.pathPattern,validateInput:v=>text(v)?undefined:I18n.t('sorting.invalid')});
  if (glob === undefined) return;
  rule = {...rule,name,pathPattern:glob};
  while (true) {
    const index = await pick([choice(I18n.t('sorting.done'),-2),choice(I18n.t('sorting.add'),-1),...rule.priorities.map((p,i)=>choice(p.condition,i,String(p.priority)))], I18n.t('sorting.editPriority'));
    if (index === undefined) return;
    if (index === -2) break;
    const previous = rule.priorities[index];
    if (previous) {
      const action = await pick([choice(I18n.t('sorting.edit'),'edit'),choice(I18n.t('sorting.remove'),'remove'),choice(I18n.t('sorting.up'),'up'),choice(I18n.t('sorting.down'),'down')], I18n.t('sorting.editPriority'));
      if (!action) return;
      if (action === 'remove') { rule.priorities.splice(index,1); continue; }
      if (action === 'up' || action === 'down') {
        const neighbor = index + (action === 'up' ? -1 : 1);
        if (neighbor >= 0 && neighbor < rule.priorities.length) [rule.priorities[index],rule.priorities[neighbor]] = [rule.priorities[neighbor],rule.priorities[index]];
        continue;
      }
    }
    const condition = await vscode.window.showInputBox({prompt:I18n.t('prompts.conditionName'),value:previous?.condition,placeHolder:"name === 'index.ts'",validateInput:v=>text(v)&&supportedCondition(v)?undefined:I18n.t('sorting.invalidCondition')});
    if (condition === undefined) return;
    const priority = await vscode.window.showInputBox({prompt:I18n.t('prompts.priorityValue'),value:String(previous?.priority ?? 100),validateInput:v=>v.trim()!==''&&Number.isFinite(Number(v))?undefined:I18n.t('sorting.invalid')});
    if (priority === undefined) return;
    const item = {...previous,condition,priority:Number(priority)};
    if (previous) rule.priorities[index]=item; else rule.priorities.push(item);
  }
  if (selected < 0) profile.rules.push(rule); else profile.rules[selected]=rule;
  if (await confirm(validateProfile(profile))) await apply(context,profile);
}

async function previewRules(tree: FileTreeProvider, item?: FileTreeItem): Promise<void> {
  // getChildren applies current filtering, nesting and actual sorting rules.
  const items = await tree.getChildren(item);
  await vscode.window.showQuickPick(items.slice(0,1000).map((entry,index)=>({
    label:`${index+1}. ${entry.originalName}`,description:`${entry.type} · ${entry.priority}`
  })), {placeHolder:I18n.t('sorting.preview',item?.originalName ?? path.basename(vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? ''),String(items.length)),matchOnDescription:true});
}
export function registerSortingCommands(context: vscode.ExtensionContext, tree: FileTreeProvider): vscode.Disposable[] {
  const safe = (run: (...args: any[]) => Promise<void>) => async (...args: any[]) => {
    try { await run(...args); } catch (error) { vscode.window.showErrorMessage(I18n.t('sorting.failed',String(error))); }
  };
  return [
    vscode.commands.registerCommand('explorerSort.manageSortProfiles', safe(() => manageProfiles(context))),
    vscode.commands.registerCommand('explorerSort.editSortRules', safe(() => editRules(context))),
    vscode.commands.registerCommand('explorerSort.previewSortRules',safe((item?:FileTreeItem)=>previewRules(tree,item))),
  ];
}

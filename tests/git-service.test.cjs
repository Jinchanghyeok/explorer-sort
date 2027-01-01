const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { test } = require('node:test');

function event() {
  const listeners = new Set();
  const subscribe = callback => {
    listeners.add(callback);
    return { dispose: () => listeners.delete(callback) };
  };
  subscribe.fire = value => [...listeners].forEach(callback => callback(value));
  return subscribe;
}

test('Git actions and status sorting through actual extension activation and tree provider', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'explorer-sort-git-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const paths = ['a-clean.txt','b-staged.txt','c-working.txt','d-both.txt','e-conflict.txt','f-untracked.txt','g-ignored.txt','src/changed.txt','nested/a.ts','nested/a.js','z-clean-dir/clean.txt','odd[1].txt'];
  for (const file of paths) {
    const full = path.join(root,file);
    fs.mkdirSync(path.dirname(full),{recursive:true});
    fs.writeFileSync(full,'test');
  }
  const uri = fsPath => ({fsPath,toString:()=>fsPath, scheme:'file'});
  const u = name => uri(path.join(root,name));
  const change = (name,status=5)=>({uri:u(name),status});
  const adds=[],unstages=[],calls=[],warnings=[],logs=[],information=[];
  const onConfiguration=event();let choose='';
  const state={indexChanges:[change('b-staged.txt',0),change('d-both.txt',0)],
    workingTreeChanges:[change('c-working.txt'),change('d-both.txt'),change('src/changed.txt'),change('nested/a.js'),change('g-ignored.txt',8),change('odd[1].txt'),change('missing/deleted.txt',6)],
    untrackedChanges:[change('f-untracked.txt',7)],
    mergeChanges:[change('e-conflict.txt',18)],onDidChange:event()};
  const repo={rootUri:uri(root), state, add:async paths=>adds.push(paths), revert:async paths=>unstages.push(paths),log:async options=>{logs.push(options);return [{hash:'abcdef123456',message:'commit summary',authorName:'Author',authorDate:new Date('2024-01-01')}];}};
  const api={repositories:[repo], getRepository:item=>item.fsPath.startsWith(root+path.sep)?repo:null,
    toGitUri:(input,ref)=>({...input,ref}),onDidOpenRepository:event(),onDidCloseRepository:event(),onDidChangeState:event()};
  const git={enabled:true,getAPI:v=>{assert.equal(v,1);return api;},onDidChangeEnablement:event()};
  const commands=new Map();let provider;
  let settings={'defaultSort':'gitStatus','fileNesting.enabled':true,'fileNesting.useNativePatterns':false,
    'fileNesting.patterns':[{parent:'*.ts',children:['${capture}.js']}]};
  const subscriptions=[];
  const vscode={
    env:{language:'en'}, ConfigurationTarget:{Workspace:2}, Uri:{file:uri},extensions:{getExtension:id=>{assert.equal(id,'vscode.git');return {isActive:true,exports:git}}},
    TreeItemCollapsibleState:{None:0,Collapsed:1},ThemeIcon:{Folder:'folder',File:'file'},
    EventEmitter:class{event=event();fire(){this.event.fire()}},
    workspace:{workspaceFolders:[{uri:uri(root)}],getConfiguration:section=>({get:(key,fallback)=>section==='explorerSort'?(settings[key]??fallback):fallback,update:async(key,value)=>{settings[key]=value;onConfiguration.fire({affectsConfiguration:k=>k==='explorerSort'});}}),
      onDidChangeConfiguration:onConfiguration,createFileSystemWatcher:()=>({onDidCreate:event(),onDidDelete:event(),onDidChange:event()})},
    window:{registerFileDecorationProvider:()=>({}),createTreeView:(_,options)=>{provider=options.treeDataProvider;return {}},
      showWarningMessage:msg=>warnings.push(msg),showErrorMessage:msg=>assert.fail(msg),showInformationMessage:msg=>information.push(msg),showQuickPick:async items=>items.find(item=>item.filter===choose)||items[0]},
    commands:{registerCommand:(id,fn)=>{commands.set(id,fn);return {}},executeCommand:async(...args)=>calls.push(args)},
  };
  const original=Module._load;
  Module._load=function(request,...args){
    if(request==='vscode')return vscode;
    if(request==='./cutDecorationProvider')return {CutFileDecorationProvider:class{}};
    return original.call(this,request,...args);
  };
  try{require('../out/extension').activate({subscriptions});}
  finally{Module._load=original;}
  t.after(()=>subscriptions.forEach(x=>x.dispose?.()));
  const selected=name=>({type:'file',resourceUri:u(name)});
  const run=(action,...args)=>commands.get('explorerSort.'+action)(...args);
  assert.deepEqual((await provider.getChildren()).map(x=>x.originalName),[
    'nested','src','z-clean-dir','e-conflict.txt','c-working.txt','d-both.txt','f-untracked.txt','odd[1].txt','b-staged.txt','a-clean.txt','g-ignored.txt'
  ]);
  const nested=await provider.findItemByPath(u('nested/a.ts').fsPath);
  assert.equal(nested.gitStatusRank,2);
  assert.equal(nested.contextValue,'file');
  assert.equal((await provider.findItemByPath(u('d-both.txt').fsPath)).contextValue,'file.gitBoth');
  await run('gitStage',selected('c-working.txt'));
  await run('gitUnstage',selected('d-both.txt'));
  await run('gitOpenChange',selected('e-conflict.txt'));
  assert.deepEqual(adds,[[u('c-working.txt').fsPath]]);
  assert.deepEqual(unstages,[[u('d-both.txt').fsPath]]);
  assert.deepEqual(calls.map(([cmd,v])=>[cmd,v.fsPath]),[['git.openChange',u('e-conflict.txt').fsPath]]);
  await run('gitStage',selected('e-conflict.txt'));
  await run('gitStage',selected('g-ignored.txt'));
  await run('gitUnstage',selected('a-clean.txt'));
  await run('gitStage',{type:'directory',resourceUri:u('src')});
  assert.equal(adds.length,1);assert.equal(unstages.length,1);
  assert.equal(warnings.length,4);
  await run('gitStage',selected('odd[1].txt'));
  assert.equal(adds.length,1);
  await run('gitStage',selected('c-working.txt'),[selected('c-working.txt'),selected('f-untracked.txt'),selected('e-conflict.txt')]);
  assert.deepEqual(adds.at(-1),[u('c-working.txt').fsPath,u('f-untracked.txt').fsPath]);
  await run('gitUnstage',selected('b-staged.txt'),[selected('b-staged.txt'),selected('d-both.txt')]);
  assert.deepEqual(unstages.at(-1),[u('b-staged.txt').fsPath,u('d-both.txt').fsPath]);
  await run('gitHistory',selected('c-working.txt'));
  assert.deepEqual(logs,[{path:':(literal)c-working.txt',maxEntries:50}]);
  assert.equal(calls.at(-1)[0],'vscode.open');
  assert.equal(calls.at(-1)[1].ref,'abcdef123456');
  choose='staged';await run('gitFilter');
  assert.deepEqual((await provider.getChildren()).map(x=>x.originalName),['d-both.txt','b-staged.txt']);
  choose='untracked';await run('gitFilter');
  assert.deepEqual((await provider.getChildren()).map(x=>x.originalName),['f-untracked.txt']);
  choose='modified';await run('gitFilter');
  assert.deepEqual((await provider.getChildren()).map(x=>x.originalName),['nested','src','c-working.txt','d-both.txt','odd[1].txt']);
  const visibleParent=await provider.findItemByPath(u('nested/a.ts').fsPath);
  assert.deepEqual((await provider.getChildren(visibleParent)).map(x=>x.originalName),['a.js']);
  choose='conflicts';await run('gitFilter');
  assert.deepEqual((await provider.getChildren()).map(x=>x.originalName),['e-conflict.txt']);
  choose='changed';await run('gitFilter');
  assert.equal((await provider.getChildren()).some(x=>x.originalName==='z-clean-dir'),false);
  choose='all';await run('gitFilter');
  let refresh=0;provider.onDidChangeTreeData(()=>refresh++);
  state.workingTreeChanges=[];state.onDidChange.fire();
  assert.ok(refresh>0);
  assert.equal((await provider.findItemByPath(u('c-working.txt').fsPath)).contextValue,'file');
  git.enabled=false;git.onDidChangeEnablement.fire(false);
  assert.equal((await provider.findItemByPath(u('b-staged.txt').fsPath)).contextValue,'file');
  await run('gitUnstage',selected('b-staged.txt'));
  assert.equal(unstages.length,2);
});

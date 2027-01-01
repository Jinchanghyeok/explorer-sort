const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');
const {test}=require('node:test');
const root=path.resolve('profile-workspace');
const settings={rules:[],defaultSort:'modified'};
const state=new Map();
const cmds=new Map();
let picks=[],inputs=[], warnings=[],errors=[],fileText='',document;
let previewOptions;
const config = {
  get(k,d){return settings[k]??d;},
  inspect(k){return {workspaceValue:settings[k]};},
  async update(k,v,target){assert.equal(target,2);settings[k]=v;}
};
const vscode={
  workspace:{workspaceFolders:[{uri:{fsPath:root}}],getConfiguration:()=>config,
    fs:{stat:async()=>({size:Buffer.byteLength(fileText)}),readFile:async()=>Buffer.from(fileText)},
    openTextDocument:async options=>document=options},
  ConfigurationTarget:{Workspace:2},
  window:{
    showQuickPick: async(items,options)=>{previewOptions={items,options};const next=picks.shift();return typeof next==='number'?items[next]:items.find(x=>x.label===next)},
    showInputBox: async()=>inputs.shift(),
    showWarningMessage:async(...args)=>{warnings.push(args);return warnings.confirm?args.at(-1):undefined},
    showInformationMessage:()=>{},showErrorMessage:x=>errors.push(x),
    showOpenDialog:async()=>[{}],showTextDocument:async()=>{},
  },
  commands:{registerCommand:(id,fn)=>{cmds.set(id,fn);return {dispose(){}}}},
};
const originalLoad=Module._load;Module._load=function(request,...rest){return request==='vscode'?vscode:originalLoad.call(this,request,...rest)};
let registerSortingCommands,validateProfile,sortingPresets,SortEngine,supportedCondition;
try{
 ({registerSortingCommands,validateProfile,sortingPresets,supportedCondition}=require('../out/sortingProfiles'));
 ({SortEngine}=require('../out/sortEngine'));
} finally {Module._load=originalLoad}
const original={name:'Existing',pathPattern:'**',priorities:[{condition:"name === 'shared'",priority:999}]};
const item=(name,type='file',parent=root,metadata={})=>({resourceUri:{fsPath:path.join(parent,name)},originalName:name,type,priority:0,...metadata});
const context={workspaceState:{get:(k,d)=>state.has(k)?state.get(k):d,update:async(k,v)=>state.set(k,v)}};
registerSortingCommands(context,{getChildren:async ()=>[{...item('a'),priority:10}]});
const manage=()=>cmds.get('explorerSort.manageSortProfiles')();
test('validates all built-in presets and orders real example paths',()=>{
 for(const {profile} of sortingPresets) assert.deepEqual(validateProfile(profile),profile);
 const sorted=SortEngine.sortItems([item('shared','directory'),item('entities','directory'),item('app','directory')],sortingPresets[0].profile.rules,root,'name');
 assert.deepEqual(sorted.map(i=>i.originalName),['app','entities','shared']);
 const parent=path.join(root,'src','app','dashboard');
 const routes=SortEngine.sortItems(['page.tsx','layout.tsx','loading.tsx'].map(n=>item(n,'file',parent)),sortingPresets[1].profile.rules,parent,'name');
 assert.deepEqual(routes.map(i=>i.originalName),['layout.tsx','page.tsx','loading.tsx']);
 assert.equal(supportedCondition("name.endsWith( '.ts' )"),true);
 const spaced=SortEngine.sortItems([item('a.js'),item('b.ts')],[{name:'x',pathPattern:'**',priorities:[{condition:"name.endsWith( '.ts' )",priority:100}]}],root,'name');
 assert.equal(spaced[0].originalName,'b.ts');
});
test('size and creation sorting preserve explicit priorities and folder grouping',()=>{
 const items=[item('a','file',root,{sizeBytes:1,birthtimeMs:30}),item('b','file',root,{sizeBytes:20,birthtimeMs:10}),item('dir','directory'),item('pin','file')];
 const rules=[{name:'pin',pathPattern:'**',priorities:[{condition:"name === 'pin'",priority:100}]}];
 assert.deepEqual(SortEngine.sortItems(items,rules,root,'size').map(x=>x.originalName),['pin','dir','b','a']);
 assert.deepEqual(SortEngine.sortItems(items,rules,root,'created').map(x=>x.originalName),['pin','dir','a','b']);
});
test('profile commands validate, confirm, merge, restore, save and switch within workspace',async()=>{
 settings.rules=[original];settings.defaultSort='modified'; warnings.confirm=false;
 picks=[0,0,1];await manage();assert.deepEqual(settings.rules,[original]);assert.equal(state.size,0);
 warnings.confirm=true;picks=[0,0,0];await manage();assert.equal(settings.rules[0].name,'Existing');assert.equal(settings.rules.length,3);assert.equal(settings.defaultSort,'modified');
 picks=[3];await manage();assert.deepEqual(settings.rules,[original]);
 picks=[1];inputs=['Existing Profile'];await manage();assert.equal(state.get('explorerSort.profiles')[0].name,'Existing Profile');
 picks=[0,1,1];await manage();assert.equal(settings.rules[0].name,'Next.js root');assert.equal(settings.defaultSort,'name');
 warnings.confirm=false;picks=[2,0];await manage();assert.equal(settings.rules[0].name,'Next.js root');
 warnings.confirm=true;picks=[2,0];await manage();assert.deepEqual(settings.rules,[original]);assert.equal(settings.defaultSort,'modified');
 picks=[5];await manage();assert.equal(JSON.parse(document.content).rules[0].name,'Existing');
 const before=JSON.stringify(settings);fileText=JSON.stringify({version:1,defaultSort:'name',rules:[{name:'bad',pathPattern:'**',priorities:[{condition:"name === 'x'; throw 'bad'",priority:1}]}]});
 picks=[4];await manage();assert.equal(JSON.stringify(settings),before);assert.equal(errors.length,1);
 fileText=JSON.stringify({version:1,defaultSort:'size',rules:[]});
 warnings.confirm=false;picks=[4];await manage();assert.equal(JSON.stringify(settings),before);
 warnings.confirm=true;picks=[4];await manage();assert.equal(settings.defaultSort,'size');assert.deepEqual(settings.rules,[]);
 picks=[];await cmds.get('explorerSort.previewSortRules')();assert.match(previewOptions.items[0].label,/a/);
 // Add a rule through the editor; cancellation before confirmation is harmless.
 picks=[0,1,0];inputs=['Rule','**',"name === 'a'",'25'];warnings.confirm=false;
 await cmds.get('explorerSort.editSortRules')();assert.deepEqual(settings.rules,[]);
 picks=[0,1,0];inputs=['Rule','**',"name === 'a'",'25'];warnings.confirm=true;
 await cmds.get('explorerSort.editSortRules')();assert.equal(settings.rules[0].priorities[0].priority,25);
});
test('profile validation rejects malformed shapes, conditions and unsupported sorts',()=>{
 for(const bad of [null,{}, {version:1,defaultSort:'bogus',rules:[]},
  {version:1,defaultSort:'name',rules:[{name:'x',pathPattern:'**',priorities:[{condition:"name === 'x'",priority:'1'}]}]},
  {version:1,defaultSort:'name',rules:[{name:'x',pathPattern:'**',priorities:[{condition:"name === 'x'",priority:1,offset:0}]}]}]) assert.throws(()=>validateProfile(bad));
});

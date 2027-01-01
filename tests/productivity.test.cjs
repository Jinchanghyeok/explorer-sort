const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const Module=require('node:module');
const {test}=require('node:test');

test('productivity commands are safe and persist per workspace', async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'explorer-productivity-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(path.join(root,'src','components'),{recursive:true});
  fs.mkdirSync(path.join(root,'src','routes'),{recursive:true});
  const file=name=>path.join(root,name);
  for (const name of ['src/components/Button.tsx','src/components/Button.test.tsx','src/components/Button.module.css','src/components/Other.tsx','src/routes/index.ts']) fs.writeFileSync(file(name),'source');
  const uri=fsPath=>({fsPath,scheme:'file'});
  const calls=[], errors=[], messages=[], clipboard=[], handlers=new Map(), state=new Map(), settings={
    importAliases: {'@':'src','@components/*':'src/components/*'},
    fileTemplates: [{name:'Component',filename:'new/Foo.ts',content:'export const ${name} = "${fileName}";\n'}]
  };
  let active, selection, input='new/Foo.ts', pick, listener, refreshes=0;
  const vscode={
    Uri:{file:uri},
    env:{language:'en',clipboard:{writeText:async v=>clipboard.push(v)}},
    workspace:{workspaceFolders:[{uri:uri(root)}],getConfiguration:()=>({get:(k,d)=>settings[k]??d})},
    window:{
      get activeTextEditor(){return active;},onDidChangeActiveTextEditor:fn=>{listener=fn;return {};},
      showQuickPick:async values=>pick?values.find(v=>v.label===pick):values[0],
      showInputBox:async ()=>input,showWarningMessage:m=>messages.push(m),showInformationMessage:m=>messages.push(m),
      showErrorMessage:m=>errors.push(m),
    },
    commands:{registerCommand:(id,fn)=>{handlers.set(id,fn);return {};},executeCommand:async (...args)=>calls.push(args)}
  };
  const original=Module._load;
  Module._load=function(request,...args){if(request==='vscode')return vscode;return original.call(this,request,...args);};
  let imported;
  try { imported=require('../out/productivity.js'); } finally { Module._load=original; }
  const {registerProductivity,importPath,relatedFiles}=imported;
  const item=(name,type='file')=>({type,resourceUri:uri(file(name))});
  const context={subscriptions:[],workspaceState:{get:key=>state.get(key),update:async (key,v)=>state.set(key,v)}};
  registerProductivity(context,()=>selection,root,()=>refreshes++);
  const run=(name,...args)=>handlers.get('explorerSort.'+name)(...args);
  const setEditor=name=>{active={document:{uri:uri(file(name))}};listener(active);};
  await t.test('longest explicit alias and relative paths; rejects outside workspace', async ()=>{
    await run('copyImportPath',item('src/components/Button.tsx'));
    assert.equal(clipboard.at(-1),'@components/Button');
    assert.equal(importPath(file('src/components/Button.tsx'),root,{'@':'src'},file('src/routes/index.ts')),'@/components/Button');
    setEditor('src/routes/index.ts');
    settings.importAliases={};
    await run('copyImportPath',item('src/components/Button.tsx'));
    assert.equal(clipboard.at(-1),'../components/Button');
    assert.equal(importPath(file('src/components/Button.module.css'),root,{},file('src/components/Button.tsx')),'./Button.module.css');
    assert.equal(importPath(path.resolve(root,'..','outside.ts'),root,{'@':'.'},file('src/routes/index.ts')),undefined);
    assert.equal(importPath(file('src/components/Button.tsx'),root,{'@':'../'},undefined),undefined);
    assert.equal(importPath(file('src/components/Button.tsx'),root,{},undefined),undefined);
    assert.equal(importPath(file('src/routes/index.ts'),root,{},file('src/routes/index.ts')),undefined);
  });
  await t.test('same-stem related siblings use the native opener', async ()=>{
    assert.deepEqual(relatedFiles(file('src/components/Button.test.tsx')).map(v=>path.basename(v)),['Button.module.css','Button.tsx']);
    pick='Button.module.css';
    await run('openRelatedFile',item('src/components/Button.test.tsx'));
    assert.equal(calls.at(-1)[0],'vscode.open');
    assert.equal(calls.at(-1)[1].fsPath,file('src/components/Button.module.css'));
  });
  await t.test('favorites and recently active files persist and open; missing favorites removed', async ()=>{
    await run('toggleFavorite',item('src/components/Button.tsx'));
    await run('toggleFavorite',item('src/components','directory'));
    pick='components'; await run('openFavorites');
    assert.equal(calls.at(-1)[0],'revealInExplorer');
    pick='Button.tsx'; await run('openFavorites');
    assert.equal(calls.at(-1)[0],'vscode.open');
    await run('toggleFavorite',item('src/components/Button.tsx'));
    setEditor('src/components/Button.tsx');
    setEditor('src/routes/index.ts');
    setEditor('src/components/Button.tsx');
    assert.deepEqual(state.get('explorerSort.productivity.recent'),[file('src/components/Button.tsx'),file('src/routes/index.ts')]);
    pick='index.ts'; await run('openRecentFiles');
    assert.equal(calls.at(-1)[1].fsPath,file('src/routes/index.ts'));
    state.set('explorerSort.productivity.favorites',[file('absent.ts'),file('src/components')]);
    pick='components'; await run('openFavorites');
    assert.deepEqual(state.get('explorerSort.productivity.favorites'),[file('src/components')]);
  });
  await t.test('template file creation targets actual containing folder and never overwrites or escapes', async ()=>{
    pick='Component'; selection=item('src/components/Button.tsx');
    await run('newFileFromTemplate');
    const destination=file('src/components/new/Foo.ts');
    assert.equal(fs.readFileSync(destination,'utf8'),'export const Foo = "Foo.ts";\n');
    assert.equal(refreshes,1);
    assert.equal(calls.at(-1)[1].fsPath,destination);
    await run('newFileFromTemplate');
    assert.equal(errors.length,1);
    assert.equal(fs.readFileSync(destination,'utf8'),'export const Foo = "Foo.ts";\n');
    input='../Escape.ts';
    await run('newFileFromTemplate');
    assert.equal(errors.length,2);
    assert.equal(fs.existsSync(file('src/Escape.ts')),false);
    input=undefined;
    await run('newFileFromTemplate');
    assert.equal(errors.length,2);
  });
});

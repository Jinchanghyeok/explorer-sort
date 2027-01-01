const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { test } = require('node:test');

const { NestingEngine } = require('../out/nestingEngine');
test('nesting resolves captures and native filename placeholders literally', () => {
  const engine = new NestingEngine([{ parent: '*.ts', children: [
    '${capture}.js', '${basename}.${extname}.map', '${dirname}.meta'
  ] }]);
  assert.deepEqual([...engine.buildNestingMap(['a[1].ts','a[1].js','a[1].ts.map','src.meta','a1.js'], 'src')], [
    ['a[1].ts', ['a[1].js','a[1].ts.map','src.meta']]
  ]);
});
test('broad rules and cycles leave a visible root and one parent per child', () => {
  assert.deepEqual([...new NestingEngine([{parent:'*.ts',children:['*.ts']}]).buildNestingMap(['a.ts','b.ts'])],[
    ['a.ts',['b.ts']]
  ]);
  assert.deepEqual([...new NestingEngine([
    {parent:'a',children:['b']}, {parent:'b',children:['c']}, {parent:'c',children:['a']}
  ]).buildNestingMap(['a','b','c'])], [['a',['b']], ['b',['c']]]);
});

test('tree and drag/drop work through VS Code API boundary', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'explorer-nesting-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(path.join(root,'src'));
  fs.mkdirSync(path.join(root,'src','sub'));
  for(const f of ['a.ts','a.js','a.js.map','src/move.txt','src/collision.txt','collision.txt','src/sub/keep.txt']) {
    fs.writeFileSync(path.join(root,f),f);
  }
  const uri = fsPath => ({fsPath, scheme:'file', authority:'', toString:()=>fsPath});
  const parseUri = value => {
    if (value.startsWith('file:')) return uri(require('node:url').fileURLToPath(value));
    if (value.startsWith('https:')) return {scheme:'https'};
    return uri(value);
  };
  const warnings = [], information = [], renames = [], configChanges=[];
  const settings = {'fileNesting.enabled':true,'fileNesting.useNativePatterns':true};
  let nativePatterns = {'*.ts':'${capture}.js','*.js':'${capture}.js.map'};
  const vscode = {
    Uri:{file:uri,parse:parseUri},env:{language:'pt-br'},
    TreeItemCollapsibleState:{None:0,Collapsed:1},ThemeIcon:{Folder:'folder',File:'file'},
    EventEmitter: class {event=()=>{};fire(){}},
    FileType:{File:1,Directory:2},
    workspace:{
      workspaceFolders:[{uri:uri(root)}],
      getConfiguration(section){return {get(key,fallback){return section==='explorerSort'?(settings[key]??fallback):section==='explorer'&&key==='fileNesting.patterns'?nativePatterns:fallback;}}},
      onDidChangeConfiguration: cb=>{configChanges.push(cb);return {};},
      createFileSystemWatcher:()=>({onDidCreate(){},onDidDelete(){},onDidChange(){}}),
      fs:{
        async stat(item){return {type:fs.statSync(item.fsPath).isDirectory()?2:1};},
        async rename(source,dest,options){
          assert.equal(options.overwrite,false);
          renames.push([source.fsPath,dest.fsPath]);
          if (fs.existsSync(dest.fsPath)) throw Error('destination exists');
          fs.renameSync(source.fsPath,dest.fsPath);
        },
      },
    },
    window:{
      showQuickPick:async picks=>picks[0],
      showErrorMessage:m=>warnings.push(m),
      showWarningMessage:m=>warnings.push(m),
      showInformationMessage:m=>information.push(m),
    },
  };
  const oldLoad=Module._load;
  Module._load=function(request,...args){return request==='vscode'?vscode:oldLoad.call(this,request,...args);};
  let FileTreeProvider, DragDropController, I18n;
  try {
    ({FileTreeProvider}=require('../out/fileTreeProvider'));
    ({DragDropController}=require('../out/dragDropController'));
    ({I18n}=require('../out/i18n'));
  } finally {Module._load=oldLoad;}
  I18n.init();
  assert.equal(I18n.t('messages.fileCreated','a'),'Arquivo criado: a');
  const provider=new FileTreeProvider(root);
  let refreshes=0;provider.refresh=()=>refreshes++;
  const dnd=new DragDropController(provider);
  const transfer=paths=>({get:()=>({value:paths.map(fsPath=>({uri:fsPath}))})});

  await t.test('native pattern configuration and nested reveal parent chain',async()=>{
    assert.deepEqual((await provider.getChildren()).map(i=>i.originalName),['src','a.ts','collision.txt']);
    const child=await provider.findItemByPath(path.join(root,'a.js.map'));
    assert.equal(child.originalName,'a.js.map');
    assert.equal(provider.getParent(child).originalName,'a.js');
    assert.equal(provider.getParent(provider.getParent(child)).originalName,'a.ts');
    assert.equal(provider.getParent(provider.getParent(provider.getParent(child))),undefined);
    nativePatterns={};
    for(const cb of configChanges)cb({affectsConfiguration:key=>key==='explorer.fileNesting.patterns'});
    assert.equal((await provider.getChildren()).length,5);
    assert.ok(refreshes>0);
  });
  await t.test('root move skips existing root entries, retains colliding destinations',async()=>{
    await dnd.handleDrop(undefined,transfer([path.join(root,'src/move.txt'),path.join(root,'a.ts'),path.join(root,'src/collision.txt')]),{});
    assert.equal(fs.readFileSync(path.join(root,'move.txt'),'utf8'),'src/move.txt');
    assert.equal(fs.readFileSync(path.join(root,'collision.txt'),'utf8'),'collision.txt');
    assert.ok(fs.existsSync(path.join(root,'src/collision.txt')));
    assert.equal(renames.length,1);
    assert.match(information.at(-1),/1 item/);
    assert.match(warnings.at(-1),/Destination already exists/);
  });
  await t.test('multiple items drop onto a file and move to its containing folder',async()=>{
    fs.writeFileSync(path.join(root,'src/one.txt'),'one');
    fs.writeFileSync(path.join(root,'src/two.txt'),'two');
    const target=await provider.findItemByPath(path.join(root,'collision.txt'));
    await dnd.handleDrop(target,transfer([path.join(root,'src/one.txt'),path.join(root,'src/two.txt')]),{});
    assert.equal(fs.readFileSync(path.join(root,'one.txt'),'utf8'),'one');
    assert.equal(fs.readFileSync(path.join(root,'two.txt'),'utf8'),'two');
  });
  await t.test('external file URI drop copies without replacing destinations or moving the original',async()=>{
    const external=fs.mkdtempSync(path.join(os.tmpdir(),'explorer-external-'));
    t.after(()=>fs.rmSync(external,{recursive:true,force:true}));
    const source=path.join(external,'import.txt');
    fs.writeFileSync(source,'import content');
    const uriList=require('node:url').pathToFileURL(source).toString()+'\r\nhttps://example.invalid/file.txt';
    const data={get:key=>key==='text/uri-list'?{asString:async()=>uriList}:undefined};
    const target=await provider.findItemByPath(path.join(root,'src'));
    await dnd.handleDrop(target,data,{});
    assert.equal(fs.readFileSync(path.join(root,'src/import.txt'),'utf8'),'import content');
    assert.equal(fs.readFileSync(source,'utf8'),'import content');
    fs.writeFileSync(source,'changed');
    await dnd.handleDrop(target,data,{});
    assert.equal(fs.readFileSync(path.join(root,'src/import.txt'),'utf8'),'import content');
    assert.equal(fs.readFileSync(source,'utf8'),'changed');
  });
  await t.test('cannot move a directory into its own descendant',async()=>{
    const sub=await provider.findItemByPath(path.join(root,'src/sub'));
    await dnd.handleDrop(sub,transfer([path.join(root,'src')]),{});
    assert.equal(renames.length,3);
    assert.ok(fs.existsSync(path.join(root,'src/sub/keep.txt')));
    const nestedFile=await provider.findItemByPath(path.join(root,'src/sub/keep.txt'));
    await dnd.handleDrop(nestedFile,transfer([path.join(root,'src')]),{});
    assert.equal(renames.length,3);
  });
});
test('configuration and command localization keys are present in every package locale',()=>{
  const pkg=require('../package.json');
  const refs=JSON.stringify(pkg.contributes).match(/%[^%]+%/g).map(key=>key.slice(1,-1));
  for(const name of ['package.nls.json','package.nls.ko.json','package.nls.pt-br.json']) {
    const translations=require('../'+name);
    for(const key of refs)assert.ok(translations[key],name+': '+key);
  }
});

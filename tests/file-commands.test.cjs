const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { test } = require('node:test');

// Execute the actual extension handlers with VS Code's boundary stubbed.
function activateForTest(root) {
  const commands = new Map();
  const calls = [];
  const errors = [];
  let input, confirmation, deleteError;
  let selection = [];
  const trashCalls = [], warnings = [], cuts = new Set();
  let clipboardText;
  let refreshCount = 0;
  const uri = (fsPath) => ({ fsPath });
  const vscode = {
    env: { language: 'en', clipboard: { writeText: async text => { clipboardText = text; } } },
    Uri: { file: uri },
    ViewColumn: { Beside: -2 },
    workspace: {
      workspaceFolders: [{ uri: uri(root) }],
      fs: {
        delete: async (target, options) => {
          trashCalls.push([target, options]);
          if (deleteError) throw deleteError;
        },
        rename: async (source, destination, options) => {
          assert.equal(options.overwrite, false);
          assert.equal(fs.lstatSync(destination.fsPath, { throwIfNoEntry: false }), undefined);
          fs.renameSync(source.fsPath, destination.fsPath);
        },
      },
      openTextDocument: () => { throw new Error('Unexpected text-only open'); },
    },
    window: {
      registerFileDecorationProvider: () => ({}),
      createTreeView: (_, options) => { assert.equal(options.canSelectMany, true); return { get selection() { return selection; } }; },
      showWarningMessage: async message => { warnings.push(message); return confirmation; },
      showInputBox: async () => input,
      showInformationMessage: () => {},
      showErrorMessage: (message) => errors.push(message),
      showTextDocument: () => { throw new Error('Unexpected text-only open'); },
    },
    commands: {
      registerCommand: (id, callback) => {
        commands.set(id, callback);
        return {};
      },
      executeCommand: async (...args) => { calls.push(args); },
    },
  };
  const originalLoad = Module._load;
  Module._load = function (request, ...rest) {
    if (request === 'vscode') return vscode;
    if (request === './configManager') {
      return { ConfigManager: { getConfig: () => ({ viewTitle: '{folderName}_SORT' }), onConfigChange: () => ({}) } };
    }
    if (request === './fileTreeProvider') {
      return { FileTreeProvider: class { refresh() { refreshCount++; } } };
    }
    if (request === './dragDropController') return { DragDropController: class {} };
    if (request === './cutDecorationProvider') return { CutFileDecorationProvider: class {
      addCutFile(uri) { cuts.add(uri.fsPath); }
      removeCutFile(uri) { cuts.delete(uri.fsPath); }
    } };
    return originalLoad.call(this, request, ...rest);
  };
  try {
    const extensionPath = require.resolve('../out/extension.js');
    const i18nPath = require.resolve('../out/i18n.js');
    delete require.cache[extensionPath];
    delete require.cache[i18nPath];
    require(extensionPath).activate({ subscriptions: [] });
  } finally {
    Module._load = originalLoad;
  }
  return {
    root, calls, errors, uri, trashCalls, warnings, cuts,
    clipboardText: () => clipboardText,
    setConfirmation: value => { confirmation = value; },
    setDeleteError: value => { deleteError = value; },
    setSelection: value => { selection = value; },
    run: (id, ...args) => commands.get('explorerSort.' + id)(...args),
    setInput: (value) => { input = value; },
    refreshes: () => refreshCount,
  };
}

test('file commands', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'explorer-sort-tests-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const workspace = path.join(root, 'workspace');
  fs.mkdirSync(workspace);
  const app = activateForTest(workspace);

  await t.test('PNG and TS use the native opener in the current and side group', async () => {
    for (const name of ['icon.png', 'index.ts']) {
      const uri = app.uri(path.join(workspace, name));
      await app.run('openFile', uri);
      await app.run('openToSide', { resourceUri: uri });
      assert.deepEqual(app.calls.splice(0), [
        ['vscode.open', uri],
        ['vscode.open', uri, -2],
      ]);
    }
  });

  await t.test('Open With picker is unchanged', async () => {
    const uri = app.uri(path.join(workspace, 'icon.png'));
    await app.run('openWith', { resourceUri: uri });
    assert.deepEqual(app.calls.splice(0), [['vscode.openWith', uri]]);
  });

  await t.test('nested paths create directories and files, including extensionless and dotfiles', async () => {
    const directory = path.join(workspace, 'target');
    fs.mkdirSync(directory);
    for (const name of ['test/index.tsx', 'deep/nested/README', 'other/.gitkeep']) {
      app.setInput(name);
      const item = { type: 'directory', resourceUri: app.uri(directory) };
      await app.run('newFile', item);
      const expected = path.join(directory, name);
      assert.equal(fs.readFileSync(expected, 'utf8'), '');
      assert.deepEqual(app.calls.splice(0), [['vscode.open', app.uri(expected)]]);
    }
    assert.equal(app.refreshes(), 3);
  });

  await t.test('existing files cannot be truncated', async () => {
    const existing = path.join(workspace, 'existing.txt');
    fs.writeFileSync(existing, 'preserve me');
    app.setInput('existing.txt');
    await app.run('newFile');
    assert.equal(fs.readFileSync(existing, 'utf8'), 'preserve me');
    assert.equal(app.errors.length, 1);
    assert.deepEqual(app.calls.splice(0), []);
    assert.equal(app.refreshes(), 3);
  });

  await t.test('reject absolute paths, parent escapes and trailing separators', async () => {
    for (const name of [path.join(root, 'absolute.txt'), '../escape.txt', 'folder/', '   ']) {
      app.setInput(name);
      await app.run('newFile');
    }
    assert.equal(app.errors.length, 5);
    assert.equal(fs.existsSync(path.join(root, 'absolute.txt')), false);
    assert.equal(fs.existsSync(path.join(root, 'escape.txt')), false);
    assert.equal(fs.existsSync(path.join(workspace, 'folder')), false);
    assert.deepEqual(app.calls.splice(0), []);
  });

  await t.test('cancellation makes no changes', async () => {
    app.setInput(undefined);
    await app.run('newFile');
    assert.equal(app.refreshes(), 3);
    assert.equal(app.errors.length, 5);
    assert.deepEqual(app.calls.splice(0), []);
  });
});

test('file management refuses collisions and invalid destinations without changing originals', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'explorer-sort-operations-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = activateForTest(root);
  const item = (name, type = 'file') => ({ type, resourceUri: app.uri(path.join(root, name)) });
  fs.mkdirSync(path.join(root, 'a'));
  fs.mkdirSync(path.join(root, 'b'));
  fs.mkdirSync(path.join(root, 'c'));
  fs.writeFileSync(path.join(root, 'a/file.txt'), 'source');
  fs.writeFileSync(path.join(root, 'a/other.txt'), 'other');
  fs.writeFileSync(path.join(root, 'b/file.txt'), 'target');

  app.setInput('other.txt');
  await app.run('rename', item('a/file.txt'));
  await app.run('duplicate', item('a/file.txt'));
  app.setInput('../outside.txt');
  await app.run('rename', item('a/file.txt'));
  await app.run('duplicate', item('a/file.txt'));
  app.run('copy', item('a/file.txt'));
  await app.run('paste', item('b', 'directory'));
  app.run('cut', item('a/file.txt'));
  await app.run('paste', item('b', 'directory'));
  assert.equal(app.errors.length, 6);
  assert.equal(app.refreshes(), 0);
  assert.equal(fs.readFileSync(path.join(root, 'a/file.txt'), 'utf8'), 'source');
  assert.equal(fs.readFileSync(path.join(root, 'a/other.txt'), 'utf8'), 'other');
  assert.equal(fs.readFileSync(path.join(root, 'b/file.txt'), 'utf8'), 'target');
  assert.equal(fs.existsSync(path.join(root, 'outside.txt')), false);

  // Failed cut stays on the clipboard; the next valid paste moves it.
  await app.run('paste', item('c', 'directory'));
  assert.equal(fs.existsSync(path.join(root, 'a/file.txt')), false);
  assert.equal(fs.readFileSync(path.join(root, 'c/file.txt'), 'utf8'), 'source');

  app.setInput('renamed.txt');
  await app.run('rename', item('c/file.txt'));
  assert.equal(fs.readFileSync(path.join(root, 'c/renamed.txt'), 'utf8'), 'source');

  app.setInput('duplicate.txt');
  await app.run('duplicate', item('c/renamed.txt'));
  assert.equal(fs.readFileSync(path.join(root, 'c/duplicate.txt'), 'utf8'), 'source');

  app.run('copy', item('c', 'directory'));
  await app.run('paste', item('c', 'directory'));
  app.run('cut', item('c', 'directory'));
  await app.run('paste', item('c', 'directory'));
  assert.equal(fs.existsSync(path.join(root, 'c/c')), false);

  app.setInput('b');
  await app.run('duplicate', item('c', 'directory'));
  assert.equal(fs.existsSync(path.join(root, 'b/renamed.txt')), false);

  app.setInput('../outside');
  await app.run('newFolder', item('a', 'directory'));
  assert.equal(fs.existsSync(path.join(root, 'outside')), false);
  app.setInput('nested/folder');
  await app.run('newFolder', item('a', 'directory'));
  assert.equal(fs.statSync(path.join(root, 'a/nested/folder')).isDirectory(), true);
  app.run('copy', item('c', 'directory'));
  await app.run('paste', item('b', 'directory'));
  assert.equal(fs.readFileSync(path.join(root, 'b/c/renamed.txt'), 'utf8'), 'source');
  assert.equal(app.errors.length, 10);
});

test('rename handler treats same-case name as no-op and permits case-only rename', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'explorer-sort-rename-case-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = activateForTest(root);
  const src = path.join(root, 'alpha.txt');
  const dest = path.join(root, 'Alpha.txt');
  fs.writeFileSync(src, 'original');
  const item = {type:'file', resourceUri:app.uri(src)};
  app.setInput('alpha.txt');
  await app.run('rename', item);
  assert.equal(app.refreshes(), 0);

  // Simulate case-insensitive stat identity on a case-sensitive host.
  const originalLstat = fs.lstatSync;
  try {
    if (!fs.existsSync(dest)) {
      fs.lstatSync = (p, ...opts) => originalLstat(p === dest ? src : p, ...opts);
    }
    app.setInput('Alpha.txt');
    await app.run('rename', item);
  } finally {
    fs.lstatSync = originalLstat;
  }
  assert.deepEqual(fs.readdirSync(root), ['Alpha.txt']);
  assert.equal(fs.readFileSync(dest, 'utf8'), 'original');
  assert.equal(app.refreshes(), 1);
  assert.equal(app.errors.length, 0);
});

test('file-target context actions create and paste into its actual containing directory', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'explorer-sort-context-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = activateForTest(root);
  fs.mkdirSync(path.join(root, 'src'));
  const anchor = { type: 'file', resourceUri: app.uri(path.join(root, 'src/anchor.ts')) };
  fs.writeFileSync(anchor.resourceUri.fsPath, '');
  fs.writeFileSync(path.join(root, 'source.txt'), 'source');

  app.setInput('new.ts');
  await app.run('newFile', anchor);
  app.setInput('components');
  await app.run('newFolder', anchor);
  assert.equal(fs.existsSync(path.join(root, 'src/new.ts')), true);
  assert.equal(fs.existsSync(path.join(root, 'src/components')), true);
  assert.equal(fs.existsSync(path.join(root, 'new.ts')), false);
  assert.equal(fs.existsSync(path.join(root, 'components')), false);

  app.setSelection([{ type: 'file', resourceUri: app.uri(path.join(root, 'source.txt')) }]);
  app.run('copy'); // Keyboard invocation without an explicit item.
  app.setSelection([anchor]);
  await app.run('paste');
  assert.equal(fs.readFileSync(path.join(root, 'src/source.txt'), 'utf8'), 'source');
  assert.equal(fs.readFileSync(path.join(root, 'source.txt'), 'utf8'), 'source');
  app.calls.length = 0;
  await app.run('revealInFinder', anchor);
  assert.deepEqual(app.calls, [['revealFileInOS', anchor.resourceUri]]);
});

test('delete requests native trash and never falls back to permanent deletion', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'explorer-sort-trash-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = activateForTest(root);
  const target = { type: 'file', resourceUri: app.uri(path.join(root, 'preserve.txt')) };
  fs.writeFileSync(target.resourceUri.fsPath, '');
  await app.run('delete', target); // Cancel.
  assert.equal(app.trashCalls.length, 0);
  app.setConfirmation('Move to Trash');
  await app.run('delete', target);
  assert.deepEqual(app.trashCalls, [[target.resourceUri, { recursive: true, useTrash: true }]]);
  assert.equal(app.refreshes(), 1);

  app.setDeleteError(new Error('Trash unavailable'));
  app.setSelection([target]);
  await app.run('delete');
  assert.equal(app.trashCalls.length, 2);
  assert.equal(app.errors.length, 1);
  assert.match(app.errors[0], /Trash unavailable/);
  assert.ok(fs.existsSync(target.resourceUri.fsPath));
  assert.equal(app.refreshes(), 1);
});

test('bulk operations preserve unselected files, deduplicate nested selections and retain failed cut items', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'explorer-sort-bulk-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = activateForTest(root);
  const item = (name, type = 'file') => ({ type, resourceUri: app.uri(path.join(root, name)) });
  for (const dir of ['src', 'src/nested', 'dest', 'retry']) fs.mkdirSync(path.join(root, dir));
  for (const file of ['src/a.ts', 'src/b.ts', 'src/nested/child.ts', 'src/untouched.ts', 'dest/b.ts']) {
    fs.writeFileSync(path.join(root, file), file);
  }
  const a = item('src/a.ts'), b = item('src/b.ts'), child = item('src/nested/child.ts');
  const folder = item('src/nested', 'directory'), untouched = item('src/untouched.ts');
  const dest = item('dest','directory'), retry = item('retry', 'directory');

  // A click outside the active selection must operate on the clicked item alone.
  app.setSelection([a,b]);
  app.run('cut', untouched);
  assert.deepEqual([...app.cuts], [untouched.resourceUri.fsPath]);
  app.run('copy', a, [a,b]);
  assert.equal(app.cuts.size, 0);
  await app.run('copyPath', a, [a,b]);
  assert.equal(app.clipboardText(), [a.resourceUri.fsPath,b.resourceUri.fsPath].join('\n'));
  await app.run('paste', dest);
  assert.equal(fs.readFileSync(path.join(root,'dest/a.ts'),'utf8'), 'src/a.ts');
  assert.equal(fs.readFileSync(path.join(root,'dest/b.ts'),'utf8'), 'dest/b.ts');
  assert.equal(fs.existsSync(path.join(root,'dest/untouched.ts')), false);

  // A selected folder subsumes its selected descendant; partial cut keeps failures for retry.
  fs.unlinkSync(path.join(root,'dest/a.ts'));
  app.run('cut', a, [a,b,folder,child,a]);
  assert.equal(app.cuts.size, 3);
  await app.run('paste', dest);
  assert.equal(fs.existsSync(a.resourceUri.fsPath), false);
  assert.equal(fs.readFileSync(path.join(root,'dest/nested/child.ts'),'utf8'), 'src/nested/child.ts');
  assert.deepEqual([...app.cuts], [b.resourceUri.fsPath]);
  await app.run('paste', retry);
  assert.equal(fs.readFileSync(path.join(root,'retry/b.ts'),'utf8'), 'src/b.ts');
  assert.equal(app.cuts.size, 0);
  assert.ok(fs.existsSync(untouched.resourceUri.fsPath));

  // Single-item operations never silently mutate the first member of a selection.
  app.setSelection([item('dest/a.ts'), item('dest/b.ts')]);
  app.setInput('should-not-rename.ts');
  await app.run('rename');
  assert.ok(fs.existsSync(path.join(root,'dest/a.ts')));
  assert.ok(app.warnings.some(message => /exactly one/.test(message)));

  // A bulk trash confirmation uses each actual top-level item, never the root.
  app.setConfirmation('Move to Trash');
  const destinationChild = item('dest/nested/child.ts');
  const destinationFolder = item('dest/nested','directory');
  await app.run('delete', destinationFolder, [item('', 'directory'), destinationFolder, destinationChild, untouched]);
  assert.deepEqual(app.trashCalls.map(([uri]) => uri.fsPath), [destinationFolder.resourceUri.fsPath, untouched.resourceUri.fsPath]);
  assert.ok(app.trashCalls.every(([, opts]) => opts.recursive && opts.useTrash));
  assert.equal(app.trashCalls.some(([uri]) => uri.fsPath === root), false);
});

test('bulk paste rejects ambiguous destinations and filesystem entries reached through outside symlinks', {skip:process.platform === 'win32'}, async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(),'explorer-sort-scope-'));
  t.after(() => fs.rmSync(temp,{recursive:true,force:true}));
  const root = path.join(temp,'workspace'), outside = path.join(temp,'outside');
  fs.mkdirSync(root); fs.mkdirSync(outside);
  fs.mkdirSync(path.join(root,'a')); fs.mkdirSync(path.join(root,'b'));
  fs.symlinkSync(outside,path.join(root,'out'));
  fs.writeFileSync(path.join(outside,'secret.txt'),'outside');
  fs.writeFileSync(path.join(root,'source.txt'),'inside');
  const app = activateForTest(root);
  const item = (name, type='file') => ({type,resourceUri:app.uri(path.join(root,name))});
  app.run('copy',item('source.txt'));
  app.setSelection([item('a','directory'),item('b','directory')]);
  await app.run('paste');
  assert.ok(app.warnings.some(m=>/destination/.test(m)));
  await app.run('paste',item('out','directory'));
  assert.equal(fs.existsSync(path.join(outside,'source.txt')),false);
  app.setConfirmation('Move to Trash');
  await app.run('delete',item('out/secret.txt'));
  assert.equal(app.trashCalls.length,0);
});

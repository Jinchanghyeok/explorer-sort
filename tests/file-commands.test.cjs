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
  let input;
  let refreshCount = 0;
  const uri = (fsPath) => ({ fsPath });
  const vscode = {
    env: { language: 'en' },
    Uri: { file: uri },
    ViewColumn: { Beside: -2 },
    workspace: {
      workspaceFolders: [{ uri: uri(root) }],
      openTextDocument: () => { throw new Error('Unexpected text-only open'); },
    },
    window: {
      registerFileDecorationProvider: () => ({}),
      createTreeView: () => ({}),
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
    if (request === './fileTreeProvider') {
      return { FileTreeProvider: class { refresh() { refreshCount++; } } };
    }
    if (request === './dragDropController') return { DragDropController: class {} };
    if (request === './cutDecorationProvider') return { CutFileDecorationProvider: class {} };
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
    root, calls, errors, uri,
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

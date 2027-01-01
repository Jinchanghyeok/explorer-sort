const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { test } = require('node:test');

test('gitignore directory-only rules distinguish files and directories and reload on watcher events', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'explorer-sort-ignore-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const uri = fsPath => ({ fsPath, toString: () => fsPath });
  const handlers = {};
  const vscode = {
    Uri: { file: uri },
    env: { language: 'en' },
    TreeItemCollapsibleState: { None: 0, Collapsed: 1 },
    ThemeIcon: { Folder: 'folder', File: 'file' },
    EventEmitter: class { event = () => {}; fire() {} },
    workspace: {
      workspaceFolders: [{ uri: uri(root) }],
      getConfiguration(section) {
        return { get(key, fallback) {
          if (section === 'explorerSort' && key === 'respectGitignore') return true;
          return fallback;
        }};
      },
      onDidChangeConfiguration() { return {}; },
      createFileSystemWatcher() {
        return {
          onDidCreate(handler) { handlers.create = handler; },
          onDidChange(handler) { handlers.change = handler; },
          onDidDelete(handler) { handlers.delete = handler; },
        };
      }
    }
  };
  const oldLoad = Module._load;
  Module._load = function(request, ...args) {
    return request === 'vscode' ? vscode : oldLoad.call(this, request, ...args);
  };
  let FileTreeProvider;
  try { ({ FileTreeProvider } = require('../out/fileTreeProvider')); }
  finally { Module._load = oldLoad; }

  fs.mkdirSync(path.join(root, 'build'));
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'src/build'), 'not a directory');
  fs.writeFileSync(path.join(root, 'example.log'), '');
  const ignoreFile = path.join(root, '.gitignore');
  fs.writeFileSync(ignoreFile, 'build/\n*.log\n');
  const provider = new FileTreeProvider(root);
  const names = async item => (await provider.getChildren(item)).map(child => child.originalName);
  assert.deepEqual(await names(), ['src', '.gitignore']);
  const src = (await provider.getChildren())[0];
  assert.deepEqual(await names(src), ['build']);

  fs.writeFileSync(ignoreFile, '');
  handlers.change(uri(ignoreFile));
  assert.deepEqual(await names(), ['build', 'src', '.gitignore', 'example.log']);
  fs.unlinkSync(ignoreFile);
  handlers.delete(uri(ignoreFile));
  assert.deepEqual(await names(), ['build', 'src', 'example.log']);
  fs.writeFileSync(ignoreFile, 'build/\n');
  handlers.create(uri(ignoreFile));
  assert.deepEqual(await names(), ['src', '.gitignore', 'example.log']);
  fs.unlinkSync(ignoreFile);
  provider.refresh(true);
  assert.deepEqual(await names(), ['build', 'src', 'example.log']);
});

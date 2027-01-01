const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { test } = require('node:test');

test('nested ignore scoping, precedence, invalidation and conditional excludes through the tree provider', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'explorer-sort-nested-ignore-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const uri = fsPath => ({ fsPath, toString: () => fsPath });
  const handlers = {};
  const fileSettings = {
    '**/*.js': { when: '$(basename).ts' },
    '**/hidden-config': true,
    '**/not-excluded': false,
  };
  let respectGitignore = true;
  let filesConfigReads = 0;
  const vscode = {
    Uri: { file: uri },
    env: { language: 'en' },
    TreeItemCollapsibleState: { None: 0, Collapsed: 1 },
    ThemeIcon: { Folder: 'folder', File: 'file' },
    EventEmitter: class { event = () => {}; fire() {} },
    workspace: {
      workspaceFolders: [{ uri: uri(root) }],
      getConfiguration(section) {
        if (section === 'files') filesConfigReads++;
        return { get(key, fallback) {
          if (section === 'explorerSort' && key === 'respectGitignore') return respectGitignore;
          if (section === 'files' && key === 'exclude') return fileSettings;
          return fallback;
        }};
      },
      onDidChangeConfiguration(handler) { handlers.config = handler; return {}; },
      createFileSystemWatcher() {
        return {
          onDidCreate(handler) { handlers.create = handler; },
          onDidChange(handler) { handlers.change = handler; },
          onDidDelete(handler) { handlers.delete = handler; },
        };
      },
    },
  };
  const oldLoad = Module._load;
  Module._load = function(request, ...args) {
    return request === 'vscode' ? vscode : oldLoad.call(this, request, ...args);
  };
  let FileTreeProvider, FilterEngine;
  try {
    ({ FileTreeProvider } = require('../out/fileTreeProvider'));
    ({ FilterEngine } = require('../out/filterEngine'));
  } finally { Module._load = oldLoad; }

  const write = (rel, contents = '') => {
    const absolute = path.join(root, rel);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, contents);
  };
  const event = (type, rel) => handlers[type](uri(path.join(root, rel)));
  write('.gitignore', '*.tmp\nblocked/\npaths/*\n');
  write('nested/.gitignore', [
    '!visible.tmp',
    '*.secret',
    '!visible.secret',
    '/root-only.txt',
    'build/',
    'deep/direct.txt',
    '# comment',
    '\\#literal',
    '\\!literal',
    'space\\ ',
    'folder/   ',
    '',
  ].join('\n'));
  for (const rel of [
    'nested/visible.tmp', 'nested/hidden.tmp', 'nested/hidden.secret', 'nested/visible.secret',
    'nested/root-only.txt', 'nested/deep/root-only.txt', 'nested/deep/direct.txt',
    'nested/deep/nested/direct.txt', 'nested/deep/visible.secret', 'nested/deep/hidden.secret',
    'nested/build/artifact', 'nested/deep/build/file', 'nested/deep/nested/build',
    'nested/#literal', 'nested/!literal',
    'nested/folder/file', 'nested/ordinary.js', 'nested/pair.js', 'nested/pair.ts',
    'nested/hidden-config', 'nested/not-excluded', 'sibling/hidden.secret',
    'sibling/root-only.txt', 'blocked/show.txt', 'paths/keep/readme.md', 'paths/drop/readme.md',
    'foo[bar]/hide.txt', 'foobar/hide.txt',
  ]) write(rel);
  if (process.platform !== 'win32') write('nested/space ');
  write('nested/deep/.gitignore', '!hidden.secret\n');
  write('blocked/.gitignore', '!show.txt\n');
  write('paths/.gitignore', '!keep/\n');
  write('foo[bar]/.gitignore', 'hide.txt\n');

  if (process.platform !== 'win32') {
    write('literal?/hide.txt');
    write('literal?/.gitignore', 'hide.txt\n');
    fs.symlinkSync(path.join(root, 'blocked'), path.join(root, 'linked'));
    fs.symlinkSync(path.join(root, 'nested', '.gitignore'), path.join(root, 'sibling', '.gitignore'));
  }

  const provider = new FileTreeProvider(root);
  const item = async rel => {
    let node;
    for (const component of rel.split('/')) {
      node = (await provider.getChildren(node)).find(x => x.originalName === component);
      assert.ok(node, 'Expected directory/item: ' + rel + ' (' + component + ')');
    }
    return node;
  };
  const names = async rel => (await provider.getChildren(rel ? await item(rel) : undefined))
    .map(x => x.originalName);
  const visible = async (directory, expected) => {
    const actual = await names(directory);
    for (const [name, shown] of Object.entries(expected)) {
      assert.equal(actual.includes(name), shown, directory + '/' + name + ' visibility');
    }
  };

  await visible('', { blocked: false, nested: true, paths: true, sibling: true, 'foo[bar]': true });
  await visible('nested', {
    'visible.tmp': true, 'hidden.tmp': false, 'visible.secret': true, 'hidden.secret': false,
    'root-only.txt': false, build: false, '#literal': false, '!literal': false,
    folder: false, 'ordinary.js': true, 'pair.js': false, 'pair.ts': true,
    'hidden-config': false, 'not-excluded': true,
  });
  if (process.platform !== 'win32') {
    await visible('nested', { 'space ': false });
    await visible('literal?', { 'hide.txt': false });
    // Ignore rules in symlinked .gitignore files must not leak into sibling trees.
    await visible('', { linked: true });
  }
  await visible('nested/deep', {
    'root-only.txt': true, 'direct.txt': false, build: false,
    'hidden.secret': true, 'visible.secret': true,
  });
  await visible('nested/deep/nested', { 'direct.txt': true, build: true }); // build is a file here
  await visible('sibling', { 'hidden.secret': true, 'root-only.txt': true });
  await visible('foo[bar]', { 'hide.txt': false });
  await visible('foobar', { 'hide.txt': true });
  await visible('paths', { keep: true, drop: false });
  await visible('paths/keep', { 'readme.md': true }); // root ignored its parent, nested rule re-included it
  assert.equal(filesConfigReads, 1, 'compile files.exclude only once per config change');

  // An excluded parent cannot be reopened by a .gitignore that Git would never read.
  const filter = new FilterEngine(root, {
    excludePatterns: [], respectGitignore: true, respectVsCodeExclude: false,
  });
  assert.equal(filter.shouldExclude(path.join('blocked', 'show.txt'), 'show.txt'), true);
  assert.equal(filter.shouldExclude(path.join('nested', 'deep', 'hidden.secret'), 'hidden.secret'), false);

  // Change/delete/recreate a nested ignore file and invalidate both its directory and descendants.
  write('nested/.gitignore', 'visible.tmp\n');
  event('change', 'nested/.gitignore');
  await visible('nested', { 'visible.tmp': false, 'hidden.secret': true, 'root-only.txt': true });
  await visible('nested/deep', { 'direct.txt': true });
  fs.unlinkSync(path.join(root, 'nested/.gitignore'));
  event('delete', 'nested/.gitignore');
  await visible('nested', { 'visible.tmp': false, 'root-only.txt': true });
  write('nested/.gitignore', '!visible.tmp\n');
  event('create', 'nested/.gitignore');
  await visible('nested', { 'visible.tmp': true });
  fs.unlinkSync(path.join(root, 'nested/.gitignore'));
  provider.refresh(true);
  await visible('nested', { 'visible.tmp': false });

  // A directory replacement may emit only an event for the directory itself.
  fs.rmSync(path.join(root, 'foo[bar]'), { recursive: true, force: true });
  event('delete', 'foo[bar]');
  write('foo[bar]/hide.txt');
  event('create', 'foo[bar]');
  await visible('foo[bar]', { 'hide.txt': true });

  // Conditional files.exclude checks live sibling existence.
  fs.unlinkSync(path.join(root, 'nested/pair.ts'));
  event('delete', 'nested/pair.ts');
  await visible('nested', { 'pair.js': true });
  fileSettings['**/hidden-config'] = false;
  respectGitignore = false;
  handlers.config({ affectsConfiguration(section) { return section === 'files.exclude' || section === 'explorerSort'; } });
  await visible('', { blocked: true });
  await visible('nested', { 'hidden.tmp': true, 'hidden-config': true });
  assert.equal(filesConfigReads, 2);
});

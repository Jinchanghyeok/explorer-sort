const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');
const { test } = require('node:test');

const workspace = path.resolve('mock-workspace');
const vscode = { workspace: { workspaceFolders: [{ uri: { fsPath: workspace } }] } };
const originalLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'vscode') return vscode;
  return originalLoad.call(this, request, ...rest);
};
let SortEngine;
try {
  ({ SortEngine } = require('../out/sortEngine.js'));
} finally {
  Module._load = originalLoad;
}
const condition = "name.equalToFolderNameAndEndsWith('.tsx')";
const folder = path.join(workspace, 'src', 'users');
const item = (name, type = 'file', dir = folder) => ({
  resourceUri: { fsPath: path.join(dir, name) },
  type, originalName: name, priority: 0,
});
const sort = (items, priorities, dir = folder) => SortEngine.sortItems(
  items, [{ name: 'Module entry', pathPattern: '**/src/**', priorities }],
  dir, 'name',
);

test('folder-name condition matches exact filename and only files', () => {
  const input = [item('a.tsx'), item('users.test.tsx'), item('users.tsx'), item('users.tsx', 'directory'), item('users.ts')];
  const sorted = sort(input, [{ condition, priority: 100 }]);
  assert.equal(sorted[0].originalName, 'users.tsx');
  assert.equal(sorted[0].type, 'file');
  assert.equal(sorted[0].priority, 100);
  assert.equal(sorted.filter(i => i.priority === 100).length, 1);
});

test('condition is evaluated against each actual folder', () => {
  const dir = path.join(workspace, 'src', 'orders');
  const sorted = sort([item('users.tsx', 'file', dir), item('orders.tsx', 'file', dir)], [{ condition, priority: 100 }], dir);
  assert.equal(sorted[0].originalName, 'orders.tsx');
  assert.equal(sorted[0].priority, 100);
  assert.equal(sorted[1].priority, 0);
});

test('folder-name condition also participates in relative offset ordering', () => {
  const sorted = sort(
    [item('a.tsx'), item('users.tsx'), item('z.tsx'), item('users.test.tsx')],
    [
      { condition, priority: 10, referenceFile: 'a.tsx', offset: 0 },
      { condition: "name.endsWith('.tsx')", priority: 10 },
    ],
  );
  assert.equal(sorted[0].originalName, 'users.tsx');
  assert.equal(sorted[1].originalName, 'a.tsx');
});

test('existing exact priorities, directory priority and ordinary name ordering still work', () => {
  const sorted = sort([item('z.ts'), item('a.ts'), item('models', 'directory'), item('index.ts')], [
    { condition: "name === 'index.ts'", priority: 100 },
    { condition: "type === 'directory'", priority: 50 },
  ]);
  assert.deepEqual(sorted.map(i => i.originalName), ['index.ts', 'models', 'a.ts', 'z.ts']);
});

test('modified sorting is newest first within priority and folder groups, with name tie-break', () => {
  const items = [
    { ...item('z.ts'), mtimeMs: 2 },
    { ...item('a.ts'), mtimeMs: 2 },
    { ...item('new.ts'), mtimeMs: 3 },
    { ...item('old.ts'), mtimeMs: 1 },
    { ...item('directory', 'directory'), mtimeMs: 0 },
    { ...item('pinned.ts'), mtimeMs: 0 },
  ];
  const sorted = SortEngine.sortItems(items, [{
    name: 'pin', pathPattern: '**', priorities: [{ condition: "name === 'pinned.ts'", priority: 1 }],
  }], folder, 'modified');
  assert.deepEqual(sorted.map(i => i.originalName), ['pinned.ts', 'directory', 'new.ts', 'a.ts', 'z.ts', 'old.ts']);
});

test('offset sorting preserves the original relative order of multiple matches', () => {
  const sorted = sort([item('b.ts'), item('reference.js'), item('a.ts')], [
    { condition: "name.endsWith('.ts')", priority: 10, referenceFile: 'reference.js', offset: -1 },
    { condition: "name === 'reference.js'", priority: 10 },
  ]);
  assert.deepEqual(sorted.map(i => i.originalName), ['reference.js', 'a.ts', 'b.ts']);
});

test('Git status sorting keeps explicit priorities and folder grouping', () => {
  const items = [
    { ...item('conflict.ts'), gitStatusRank: 3 },
    { ...item('modified.ts'), gitStatusRank: 2 },
    { ...item('staged.ts'), gitStatusRank: 1 },
    { ...item('clean.ts'), gitStatusRank: 0 },
    { ...item('z-folder', 'directory'), gitStatusRank: 2 },
    { ...item('a-folder', 'directory'), gitStatusRank: 0 },
    { ...item('pinned.ts'), gitStatusRank: 0 },
  ];
  const sorted = SortEngine.sortItems(items, [{
    name:'pin',pathPattern:'**',priorities:[{condition:"name === 'pinned.ts'",priority:1}]
  }],folder,'gitStatus');
  assert.deepEqual(sorted.map(i=>i.originalName),['pinned.ts','z-folder','a-folder','conflict.ts','modified.ts','staged.ts','clean.ts']);
});

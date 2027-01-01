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

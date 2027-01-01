const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { copyItem, relativeTarget, createFolder, validateRename, validateTransfer } = require('../out/fileOperations.js');

test('directory copies preserve links and cannot escape through a symlink or copy into descendants', { skip: process.platform === 'win32' }, (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'explorer-sort-link-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'source');
  const outside = path.join(root, 'outside');
  fs.mkdirSync(source);
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'private.txt'), 'do not copy');
  fs.symlinkSync('../outside', path.join(source, 'link'));
  fs.symlinkSync('.', path.join(source, 'cycle'));
  fs.symlinkSync('missing', path.join(source, 'dangling'));
  fs.symlinkSync('source', path.join(root, 'alias'));

  const dest = path.join(root, 'copy');
  copyItem(source, dest);
  assert.equal(fs.readlinkSync(path.join(dest, 'link')), '../outside');
  assert.equal(fs.readlinkSync(path.join(dest, 'cycle')), '.');
  assert.equal(fs.readlinkSync(path.join(dest, 'dangling')), 'missing');

  assert.throws(() => copyItem(source, path.join(source, 'sub')));
  assert.throws(() => copyItem(source, path.join(root, 'alias', 'sub')));
  assert.throws(() => relativeTarget(source, 'link/secret.txt', true));
  assert.throws(() => createFolder(source, 'link/secret-folder'));
  assert.throws(() => validateTransfer(path.join(outside, 'private.txt'), path.join(source, 'dangling')));
  assert.equal(fs.existsSync(path.join(source, 'sub')), false);
  assert.equal(fs.existsSync(path.join(outside, 'secret-folder')), false);
});

test('case-only rename allows only a verified alias, not an existing entry or hard link', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'explorer-sort-case-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const src = path.join(root, 'alpha.txt');
  const dest = path.join(root, 'Alpha.txt');
  fs.writeFileSync(src, 'original');
  assert.throws(() => validateRename(src, src));

  // On Linux the alternative spelling is a new destination. On an
  // insensitive filesystem it already resolves to the original entry.
  const aliases = fs.existsSync(dest);
  assert.equal(validateRename(src, dest), aliases);
  if (!aliases) {
    fs.writeFileSync(dest, 'separate');
    assert.throws(() => validateRename(src, dest));
    assert.equal(fs.readFileSync(dest, 'utf8'), 'separate');
    fs.unlinkSync(dest);
    fs.linkSync(src, dest);
    assert.throws(() => validateRename(src, dest));
    fs.unlinkSync(dest);
    // Model case-insensitive lstat behavior while retaining the actual
    // single-entry directory and inode identity on Linux.
    const originalLstat = fs.lstatSync;
    try {
      fs.lstatSync = (p, ...options) => originalLstat(p === dest ? src : p, ...options);
      assert.equal(validateRename(src, dest), true);
    } finally {
      fs.lstatSync = originalLstat;
    }
  }
  assert.equal(fs.readFileSync(src, 'utf8'), 'original');
});

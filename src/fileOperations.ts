import * as fs from 'fs';
import * as path from 'path';

function isInside(base: string, target: string): boolean {
  const relative = path.relative(base, target);
  return relative === '' || (!path.isAbsolute(relative) &&
    relative !== '..' && !relative.startsWith('..' + path.sep));
}

export function relativeTarget(base: string, name: string, nested: boolean): string {
  const target = path.resolve(base, name);
  if (!name.trim() || path.isAbsolute(name) || target === path.resolve(base) ||
    !isInside(base, target) || (!nested && name !== path.basename(name)) ||
    name.endsWith('/') || name.endsWith(path.sep)) {
    throw new Error('Enter a relative path within the selected folder.');
  }

  // Check the existing parent, including aliases, before creating new subfolders.
  let parent = path.dirname(target);
  while (!fs.lstatSync(parent, { throwIfNoEntry: false })) {
    parent = path.dirname(parent);
  }
  if (!isInside(fs.realpathSync(base), fs.realpathSync(parent))) {
    throw new Error('The path resolves outside the selected folder.');
  }
  return target;
}

export function createFolder(base: string, name: string): void {
  const target = relativeTarget(base, name, true);
  if (fs.lstatSync(target, { throwIfNoEntry: false })) {
    throw new Error('Destination already exists.');
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.mkdirSync(target);
}

export function validateTransfer(src: string, dest: string): fs.Stats {
  const stat = fs.lstatSync(src);
  if (fs.lstatSync(dest, { throwIfNoEntry: false })) {
    throw new Error('Destination already exists.');
  }

  if (stat.isDirectory() && isInside(fs.realpathSync(src), fs.realpathSync(path.dirname(dest)))) {
    throw new Error('Cannot transfer a folder into itself or its descendants.');
  }
  return stat;
}

/**
 * True only when a differently cased sibling path resolves to the same
 * directory entry on a case-insensitive filesystem. A second hard-link
 * entry is still a collision, even if it has the same inode.
 */
export function validateRename(src: string, dest: string): boolean {
  const sourceName = path.basename(src);
  const destinationName = path.basename(dest);
  if (path.dirname(src) === path.dirname(dest) &&
      sourceName !== destinationName &&
      sourceName.toLowerCase() === destinationName.toLowerCase()) {
    const sourceStat = fs.lstatSync(src, { bigint: true });
    const destStat = fs.lstatSync(dest, { bigint: true, throwIfNoEntry: false });
    if (destStat && sourceStat.ino !== 0n &&
        sourceStat.dev === destStat.dev && sourceStat.ino === destStat.ino) {
      const entries = fs.readdirSync(path.dirname(src));
      if (entries.includes(sourceName) &&
          !entries.includes(destinationName) &&
          entries.filter(name => name.toLowerCase() === sourceName.toLowerCase()).length === 1) {
        return true;
      }
    }
  }
  validateTransfer(src, dest);
  return false;
}

function copyEntry(src: string, dest: string, stat: fs.Stats): void {
  if (stat.isSymbolicLink()) {
    // Preserve links, including dangling ones, instead of following them.
    const type = process.platform === 'win32'
      ? (fs.statSync(src, { throwIfNoEntry: false })?.isDirectory() ? 'dir' : 'file')
      : undefined;
    fs.symlinkSync(fs.readlinkSync(src), dest, type);
  } else if (stat.isDirectory()) {
    fs.mkdirSync(dest);
    for (const entry of fs.readdirSync(src)) {
      const child = path.join(src, entry);
      copyEntry(child, path.join(dest, entry), fs.lstatSync(child));
    }
  } else if (stat.isFile()) {
    fs.copyFileSync(src, dest, fs.constants.COPYFILE_EXCL);
  } else {
    throw new Error('Unsupported file type.');
  }
}

export function copyItem(src: string, dest: string): void {
  copyEntry(src, dest, validateTransfer(src, dest));
}

// A selected directory already includes its descendants for file operations.
export function topLevelPaths(paths: readonly string[]): string[] {
  const unique = [...new Set(paths.map(p => path.resolve(p)))];
  const directories = unique.filter(p => {
    try { return fs.lstatSync(p).isDirectory(); }
    catch { return false; }
  });
  return unique.filter(p => !directories.some(dir => dir !== p && isInside(dir, p)));
}

// Check the selected entry itself lexically, and its parent physically. The
// entry may be a symlink (operating on the link is OK, on its outside target is not).
export function isWorkspaceEntry(root: string, entry: string): boolean {
  try {
    const absolute = path.resolve(entry);
    const relative = path.relative(root, absolute);
    return !!relative && isInside(root, absolute) &&
      isInside(fs.realpathSync(root), fs.realpathSync(path.dirname(absolute)));
  } catch {
    return false;
  }
}

export function isWorkspaceDirectory(root: string, directory: string): boolean {
  try {
    return isInside(root, directory) && fs.statSync(directory).isDirectory() &&
      isInside(fs.realpathSync(root), fs.realpathSync(directory));
  } catch {
    return false;
  }
}

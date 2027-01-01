import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import * as micromatch from 'micromatch';
import ignore, { Ignore } from 'ignore';

type FilterConfig = {
  excludePatterns: string[];
  respectGitignore: boolean;
  respectVsCodeExclude: boolean;
};
type Matcher = (value: string) => boolean;
type ExcludeSetting = boolean | { when?: string };
type IgnoreScope = { rules: Ignore; loadChildren: boolean };

function posixPath(value: string): string {
  return value.split(path.sep).join('/');
}

function compilePatterns(patterns: string[]): Matcher[] {
  return patterns.filter(pattern => typeof pattern === 'string' && pattern.length > 0)
    .map(pattern => micromatch.matcher(pattern, { dot: true, nocase: false }));
}

// The ignore package evaluates ancestors before a path, so all applicable ignore
// files must be combined in a single root-relative matcher. Separate matchers
// incorrectly keep an ancestor ignored after a nearer .gitignore re-includes it.
function scopedPatterns(content: string, directory: string): string[] {
  // Escape the generated directory prefix literally. Unicode regex escapes also
  // avoid the ignore package's glob interpretation of '?' in POSIX directory names.
  const scope = directory.split('').map(char => char === '/' ? '/' :
    /[a-zA-Z0-9._-]/.test(char) ? char :
      '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0')).join('');
  const patterns: string[] = [];
  for (const raw of content.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (!raw.trim() || raw.startsWith('#')) continue;
    // An unpaired terminal backslash is not a valid ignore rule.
    const trailingBackslashes = raw.length - raw.replace(/\\+$/, '').length;
    if (trailingBackslashes % 2 !== 0) continue;
    const negative = raw.startsWith('!');
    const body = negative ? raw.slice(1) : raw;
    if (!body) continue;
    // A trailing slash marks directories, but does not anchor the pattern.
    const anchor = body.trimEnd().replace(/\/$/, '').includes('/') || body.startsWith('/');
    const pattern = body.startsWith('/') ? body.slice(1) : body;
    if (!pattern) continue;
    patterns.push((negative ? '!' : '') + '/' + scope + '/' +
      (anchor ? '' : '**/') + pattern);
  }
  return patterns;
}

/** File filters: custom globs, scoped .gitignore files and VS Code files.exclude. */
export class FilterEngine {
  private customMatchers: Matcher[] = [];
  private vscodeMatchers: { match: Matcher; when?: string }[] = [];
  private config: FilterConfig;
  // Directory scopes are populated lazily as the tree expands. Directories
  // without a local ignore file share their parent's matcher.
  private scopes = new Map<string, IgnoreScope>();

  constructor(private workspaceRoot: string, config: FilterConfig) {
    this.config = config;
    this.updateConfig(config);
  }

  public shouldExclude(relativePath: string, fileName: string, isDirectory = false): boolean {
    relativePath = posixPath(relativePath);
    if (this.customMatchers.some(match => match(fileName) || match(relativePath))) {
      return true;
    }

    if (this.config.respectGitignore && this.isGitignored(relativePath, isDirectory)) {
      return true;
    }

    if (this.config.respectVsCodeExclude) {
      for (const { match, when } of this.vscodeMatchers) {
        if (!match(relativePath)) continue;
        if (!when) return true;

        // VS Code's files.exclude can be conditional on a sibling, e.g.
        // "**/*.js": { "when": "$(basename).ts" }.
        const base = path.posix.basename(relativePath, path.posix.extname(relativePath));
        const sibling = when.replace(/\$\(basename\)/g, () => base);
        if (!sibling || sibling === '.' || sibling === '..' || /[\\/]/.test(sibling) || sibling === fileName) continue;
        if (fs.existsSync(path.join(this.workspaceRoot, path.posix.dirname(relativePath), sibling))) return true;
      }
    }
    return false;
  }

  private isGitignored(relativePath: string, isDirectory: boolean): boolean {
    // The matcher accepts root-relative paths only. Never read outside the workspace.
    if (!relativePath || !ignore.isPathValid(relativePath) || relativePath.split('/').includes('..')) return false;
    const parent = path.posix.dirname(relativePath);
    const scope = this.scopeFor(parent === '.' ? '' : parent);
    return scope.rules.ignores(isDirectory ? relativePath + '/' : relativePath);
  }

  private scopeFor(directory: string): IgnoreScope {
    const cached = this.scopes.get(directory);
    if (cached) return cached;

    let inherited: IgnoreScope;
    if (!directory) {
      inherited = { rules: ignore(), loadChildren: true };
    } else {
      const parent = path.posix.dirname(directory);
      inherited = this.scopeFor(parent === '.' ? '' : parent);
      // Git doesn't read ignore files in excluded directories or through a symlink.
      if (!inherited.loadChildren || inherited.rules.ignores(directory + '/')) {
        const scope = { rules: inherited.rules, loadChildren: false };
        this.scopes.set(directory, scope);
        return scope;
      }
      try {
        if (!fs.lstatSync(path.join(this.workspaceRoot, directory)).isDirectory()) {
          const scope = { rules: inherited.rules, loadChildren: false };
          this.scopes.set(directory, scope);
          return scope;
        }
      } catch {
        const scope = { rules: inherited.rules, loadChildren: false };
        this.scopes.set(directory, scope);
        return scope;
      }
    }

    let scope = inherited;
    try {
      const file = path.join(this.workspaceRoot, directory, '.gitignore');
      // Ignore a symlink or non-regular file used as .gitignore.
      if (fs.lstatSync(file).isFile()) {
        const content = fs.readFileSync(file, 'utf-8');
        const rules = ignore().add(inherited.rules);
        rules.add(directory ? scopedPatterns(content, directory) : content.replace(/^\uFEFF/, ''));
        scope = { rules, loadChildren: true };
      }
    } catch {
      // Missing, unreadable or concurrently removed ignore files are harmless.
    }
    this.scopes.set(directory, scope);
    return scope;
  }

  /** Invalidate all ignore scopes for manual refresh or configuration changes. */
  public loadGitignore(): void {
    this.scopes.clear();
  }

  /**
   * Invalidate a changed .gitignore's directory tree or a created/deleted
   * path's previously cached directory subtree (directory moves may not emit
   * events for every nested .gitignore).
   */
  public invalidateGitignorePath(relativePath: string): void {
    relativePath = posixPath(relativePath);
    if (!relativePath) {
      this.loadGitignore();
      return;
    }
    if (!ignore.isPathValid(relativePath)) return;
    if (path.posix.basename(relativePath) === '.gitignore') {
      const parent = path.posix.dirname(relativePath);
      if (parent === '.') {
        this.loadGitignore();
        return;
      }
      relativePath = parent;
    }
    if (!this.scopes.has(relativePath)) return;
    for (const key of this.scopes.keys()) {
      if (key === relativePath || key.startsWith(relativePath + '/')) this.scopes.delete(key);
    }
  }

  public updateConfig(config: FilterConfig): void {
    this.config = config;
    this.customMatchers = compilePatterns(config.excludePatterns);
    this.vscodeMatchers = [];
    if (config.respectVsCodeExclude) {
      const files = vscode.workspace.getConfiguration('files', vscode.Uri.file(this.workspaceRoot));
      const exclude = files.get<Record<string, ExcludeSetting>>('exclude', {});
      for (const [pattern, setting] of Object.entries(exclude)) {
        if (!pattern) continue;
        if (setting === true || (setting && typeof setting === 'object' && typeof setting.when === 'string' && setting.when)) {
          this.vscodeMatchers.push({
            match: micromatch.matcher(pattern, { dot: true, nocase: false }),
            when: setting === true ? undefined : (setting as { when: string }).when,
          });
        }
      }
    }
    this.loadGitignore();
  }
}

# Explorer Sort

A powerful VS Code extension that allows you to sort files and folders with custom rules and reorder them using drag & drop.

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](http://makeapullrequest.com)
[![Sponsor](https://img.shields.io/badge/Sponsor-💖-ff69b4)](https://github.com/sponsors/Jinchanghyeok)

![1760295266129](image/README/1760295266129.gif)

## ✨ Features

### 🎯 Core Capabilities

- **Condition-Based Sorting**: Sort files/folders based on path patterns and custom conditions
- **Drag & Drop Reordering**: Intuitively reorder items by dragging and dropping (including workspace root)
- **File Nesting**: Group related files using custom glob patterns with `${capture}` support
- **Automatic Configuration**: Priority settings are automatically saved on drop
- **Real-Time Sync**: Automatically detects and reflects file system changes
- **Advanced File Filtering**: Hide unwanted files with glob patterns, gitignore rules, or VS Code settings
- **Quick Navigation**: Find in folder and reveal active file commands for efficient browsing
- **Internationalization**: Full support for Korean, English, and Portuguese (Brazil)
- **Visual Feedback**: Cut files are displayed in gray for better visibility
- **Full File Operations**: Copy, cut, paste, rename, delete, duplicate, and more

### 🏗️ Perfect for Modern Architecture

Ideal for maintaining structured architectures like FSD (Feature-Sliced Design):

```json
{
  "explorerSort.rules": [
    {
      "name": "FSD Structure",
      "pathPattern": "**/src/**",
      "priorities": [
        { "condition": "name === 'app'", "priority": 1000 },
        { "condition": "name === 'pages'", "priority": 999 },
        { "condition": "name === 'widgets'", "priority": 998 },
        {
          "condition": "name === 'features'",
          "priority": 998,
          "referenceFile": "widgets",
          "offset": -1
        },
        { "condition": "name === 'entities'", "priority": 996 },
        { "condition": "name === 'shared'", "priority": 995 }
      ]
    }
  ]
}
```

**Note**: In this example, `features` has the same priority as `widgets` (998) so the offset can position it after `widgets`. If `features` had priority 997, it would sort above `entities` (priority 996) regardless of offset.

## 📦 Installation

### For Development

1. Clone the repository:

```bash
git clone https://github.com/Jinchanghyeok/explorer-sort.git
cd explorer-sort
```

1. Install dependencies:

```bash
npm install
```

1. Compile the extension:

```bash
npm run compile
```

1. Run in debug mode:

- Press `F5` (or go to `Run > Start Debugging`)
- A new VS Code window will open with the extension loaded

### For Users

*Install [Explorer Sort from the VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=jinchanghyeok.explorer-sort).*

## 🚀 Usage

### Basic Usage

1. Open a workspace in VS Code
2. Find the **{WorkspaceName}_SORT** view in the left sidebar
3. Drag and drop files/folders to reorder them
4. Settings are automatically saved to `.vscode/settings.json`

### File nesting (optional)

File nesting is off by default, preserving the existing flat tree. Enable it in workspace settings:

```json
{
  "explorerSort.fileNesting.enabled": true,
  "explorerSort.fileNesting.useNativePatterns": false,
  "explorerSort.fileNesting.patterns": [
    { "parent": "*.ts", "children": ["${capture}.js", "${capture}.js.map"] }
  ]
}
```

Set `useNativePatterns` to `true` to read the comma-separated
`explorer.fileNesting.patterns` settings instead. Explorer Sort applies these patterns using its own glob engine and supports `${capture}`, `${basename}`, `${extname}` and `${dirname}`; it does not mirror every behavior of the built-in Explorer.
Files are grouped visually, never moved by nesting. The first matching parent claims each child, and cyclic rules are ignored.

Drag an item to the empty root area to move it to the workspace root after selecting the action. Existing destination files are not overwritten.

### Git integration

Right-click changed files to **Open Git Changes**, **Stage File**, or **Unstage File**. These actions use VS Code's built-in Git extension. Stage and unstage can act on multiple explicitly selected files; folders and unresolved conflicts are skipped. Single-file actions remain single-file. Conflicts can be viewed, but must be resolved and staged using the native Source Control view. Git integration is optional; if Git is unavailable, normal sorting and file operations continue.

Set `"explorerSort.defaultSort": "gitStatus"` to sort conflicts first, then working-tree changes (including new files), staged changes, and clean items. Custom priority and offset rules and folder-first grouping still take precedence. Directory and nested parent rank reflects changes within them. Deleted files are not recreated as tree entries; use the Source Control view for changes to absent files.

Use the **Filter by Git Status** toolbar button or set `"explorerSort.git.filter": "changed"`. Available values: `all`, `changed`, `staged`, `modified`, `untracked`, `conflicts`. Existing ancestor folders and nesting parents remain visible; hidden/excluded paths stay excluded. Git status labels identify changed files. If the bundled Git extension is unavailable, the ordinary tree remains usable. Older Git API versions may not expose separately grouped untracked files; use the native Source Control view for those. Git stage/unstage skips paths with glob metacharacters to prevent unintended pathspec matches.

Right-click a file and choose **Git File History** to browse the latest 50 commits for its current path and open a selected revision read-only. History across renames is not guaranteed.

### Multi-selection and drag & drop

Select files and folders using the platform's normal selection modifiers. Copy, cut, paste, trash, copy paths and internal drag/drop support multiple selections. A failed cut remains available for another paste attempt. External local file drops are copies only, with confirmation. Existing destinations are never replaced. Single-item commands are kept out of multi-selection context menus.

### Sorting profiles and presets

Use **Manage Sort Profiles** to save or switch workspace profiles, apply presets, export JSON to an unsaved editor, import validated JSON, or restore the previous settings snapshot. Use **Edit Sort Rules** and **Preview Sort Rules** to configure and inspect ordering. In addition to name, type, modified and Git status, `explorerSort.defaultSort` supports `size` (larger first) and `created` (newest first). Custom rule priorities and folder grouping still take precedence.

### Productivity

- **Copy Import Path** uses explicit import aliases or a path relative to the active source editor.
- **Open Related File** finds matching same-stem siblings in the current folder.
- **Toggle Favorite**, **Open Favorites**, and **Open Recent Files** keep per-workspace shortcuts; recent files are tracked from active text editors.
- **New File from Template** creates a file in the selected folder or the selected file's containing folder, without overwriting.

Example settings:

```json
{
  "explorerSort.importAliases": { "@": "src", "@components/*": "src/components/*" },
  "explorerSort.fileTemplates": [
    { "name": "TypeScript module", "filename": "module.ts", "content": "export const ${name} = {};" }
  ]
}
```

Aliases are explicitly configured, not automatically inferred from tsconfig. Templates support `${fileName}` and `${name}` placeholders.

### Manual Configuration

Edit `.vscode/settings.json` in your workspace:

```json
{
  "explorerSort.rules": [
    {
      "name": "My Custom Rule",
      "pathPattern": "**/components/**",
      "priorities": [
        {
          "condition": "name.endsWith('.tsx')",
          "priority": 100,
          "referenceFile": "index.tsx",
          "offset": 0
        },
        {
          "condition": "name.endsWith('.css')",
          "priority": 50
        }
      ]
    }
  ],
  "explorerSort.defaultSort": "name",
  "explorerSort.showHiddenFiles": true,
  "explorerSort.excludePatterns": ["node_modules", "dist", ".env"],
  "explorerSort.respectGitignore": false,
  "explorerSort.respectVsCodeExclude": true
}
```

## ⚙️ Configuration

| Setting                              | Type    | Default  | Description                                            |
| ------------------------------------ | ------- | -------- | ------------------------------------------------------ |
| `explorerSort.rules`                 | Array   | `[]`     | Array of sorting rules                                 |
| `explorerSort.defaultSort`           | String  | `"name"` | Default sorting method (name/type/modified/gitStatus/size/created)            |
| `explorerSort.showHiddenFiles`       | Boolean | `true`   | Show hidden files (dot-prefixed)                       |
| `explorerSort.excludePatterns`       | Array   | `[]`     | Glob patterns to exclude files/folders from tree view  |
| `explorerSort.respectGitignore`      | Boolean | `false`  | Automatically respect .gitignore rules                 |
| `explorerSort.respectVsCodeExclude`  | Boolean | `true`   | Respect VS Code's files.exclude settings               |

### Rule Structure

```typescript
{
  "name": "Rule Name",
  "pathPattern": "**/path/**",  // Glob pattern
  "priorities": [
    {
      "condition": "JavaScript expression",  // e.g., "name === 'app'"
      "priority": 1000,  // Higher number = higher priority
      "referenceFile": "index.ts",  // Optional: Reference file name for offset positioning
      "offset": 0  // Optional: Position relative to reference file (0: before, -1: after, etc.)
    }
  ]
}
```

### Condition Expressions

Available expressions for priority conditions:

```javascript
// Exact name matching
"name === 'app'"

// Type matching
"type === 'directory'"

// String operations
"name.startsWith('test')"
"name.endsWith('.ts')"
"name.includes('component')"
"name.equalToFolderNameAndEndsWith('.tsx')"

// Regex matching
"/^[A-Z]/.test(name)"
```

The folder-name condition matches a file whose name is its immediate parent folder's name plus the specified suffix (for example, `users/users.tsx`). It does not match directories or `users/users.test.tsx` unless you explicitly specify that suffix.

### Offset Positioning

The new offset feature allows for fine-grained positioning relative to a reference file within the same priority group:

```json
{
  "explorerSort.rules": [
    {
      "name": "Component Organization",
      "pathPattern": "**/components/**",
      "priorities": [
        {
          "condition": "name.endsWith('.tsx')",
          "priority": 100,
          "referenceFile": "index.tsx",
          "offset": 0
        },
        {
          "condition": "name.endsWith('.test.tsx')",
          "priority": 100,
          "referenceFile": "index.tsx",
          "offset": -1
        },
        {
          "condition": "name.endsWith('.stories.tsx')",
          "priority": 100,
          "referenceFile": "index.tsx",
          "offset": -2
        }
      ]
    }
  ]
}
```

**Offset Values:**

- `0`: Position **before** the reference file
- `-1`: Position **immediately after** the reference file
- `> 0`: Position **N positions before** the reference file
- `< -1`: Position **N positions after** the reference file

**Key Points:**

1. **Priority First**: Offset only applies within the same priority group - **cannot cross priority boundaries**
2. **Reference File Required**: Must specify an exact filename (with extension for files)
3. **Sequential Application**: Multiple offset rules are applied in the order they appear
4. **Automatic Fallback**: If reference file is not found, standard priority sorting applies
5. **Boundary Protection**: Offset positioning is constrained within the same priority level to maintain hierarchy

### Advanced File Filtering

Control which files and folders appear in your Explorer Sort view:

```json
{
  "explorerSort.excludePatterns": [
    "node_modules",
    "dist",
    "build",
    ".git",
    "**/*.log",
    "**/.DS_Store"
  ],
  "explorerSort.respectGitignore": true,
  "explorerSort.respectVsCodeExclude": true
}
```

**Filter Options:**

- **`excludePatterns`**: Array of glob patterns to hide specific files/folders
  - Supports exact names: `"node_modules"`, `".env"`
  - Supports glob patterns: `"**/*.test.ts"`, `"**/build/**"`
  - Case-sensitive matching
- **`respectGitignore`**: When enabled, automatically hides files ignored by root or nested `.gitignore`
  - Reads `.gitignore` from workspace root
  - Updates automatically when `.gitignore` changes
- **`respectVsCodeExclude`**: Integrates with VS Code's native `files.exclude` setting
  - Honors your existing VS Code file exclusions
  - Enabled by default for consistency

**Example Use Cases:**

```json
// Hide build artifacts and dependencies
{
  "explorerSort.excludePatterns": ["dist", "node_modules", "coverage", "*.log"]
}

// Hide all test files
{
  "explorerSort.excludePatterns": ["**/*.test.ts", "**/*.spec.js"]
}

// Use gitignore for automatic exclusion
{
  "explorerSort.respectGitignore": true
}
```

### Quick Navigation Commands

#### Find in Folder

- Right-click any folder to search for files within it
- Opens VS Code's search panel with the folder pre-filtered
- Useful for quickly finding files in large directories

#### Reveal Active File

Keyboard shortcut: `Ctrl+Cmd+E` (Mac) / `Ctrl+Alt+E` (Windows/Linux)

- Instantly locate the currently open file in Explorer Sort view
- Automatically expands parent folders and selects the file
- Customizable keyboard shortcut via VS Code settings

## 🏗️ Project Structure

```
explorer-sort/
├── src/
│   ├── extension.ts              # Main entry point
│   ├── fileTreeProvider.ts       # File tree data provider
│   ├── sortEngine.ts             # Sorting logic engine
│   ├── filterEngine.ts           # File filtering logic (NEW)
│   ├── configManager.ts          # Configuration management
│   ├── dragDropController.ts     # Drag & drop handling
│   ├── cutDecorationProvider.ts  # Visual feedback for cut files
│   ├── i18n.ts                   # Internationalization
│   └── types.ts                  # TypeScript type definitions
├── package.json                   # Extension manifest
├── tsconfig.json                  # TypeScript configuration
└── README.md
```

## 🛠️ Development

### Scripts

```bash
# Compile TypeScript to JavaScript
npm run compile

# Watch mode (auto-compile on save)
npm run watch

# Prepare for publishing
npm run vscode:prepublish
```

### Debug

1. Open the project in VS Code
2. Press `F5` to launch Extension Development Host
3. Test your changes in the new window
4. Use `console.log()` for debugging (check Debug Console)

### Adding New Features

1. **New Command**: Add to `package.json` contributes.commands and implement in `extension.ts`
2. **New Configuration**: Add to `package.json` contributes.configuration
3. **Localization**: Add translations to `package.nls.json` and `package.nls.ko.json`

## 🤝 Contributing

We welcome contributions! Here's how you can help:

### Ways to Contribute

1. **🐛 Report Bugs**

   - Check if the issue already exists
   - Provide clear reproduction steps
   - Include your VS Code version and OS
2. **💡 Suggest Features**

   - Open an issue with the `enhancement` label
   - Describe the use case and expected behavior
   - Explain how it would benefit users
3. **📝 Improve Documentation**

   - Fix typos or unclear explanations
   - Add examples and use cases
   - Translate to other languages
4. **💻 Submit Code**

   - Fork the repository
   - Create a feature branch (`git checkout -b feature/amazing-feature`)
   - Commit your changes (`git commit -m 'Add amazing feature'`)
   - Push to the branch (`git push origin feature/amazing-feature`)
   - Open a Pull Request

### Pull Request Guidelines

- ✅ Follow the existing code style
- ✅ Update documentation if needed
- ✅ Add/update translations for new strings
- ✅ Test your changes thoroughly
- ✅ Write clear commit messages

### Development Setup

```bash
# Fork and clone your fork
git clone https://github.com/YOUR-USERNAME/explorer-sort.git

# Add upstream remote
git remote add upstream https://github.com/Jinchanghyeok/explorer-sort.git

# Create a feature branch
git checkout -b feature/my-feature

# Make your changes and test
npm install
npm run compile
# Press F5 to test

# Commit and push
git commit -am "Add my feature"
git push origin feature/my-feature
```

## 📋 Roadmap

- [x] Publish to VS Code Marketplace
- [x] Add Git status sorting
- [x] Add file size and creation-date sorting
- [ ] Custom icon support for file types
- [x] Workspace-specific sorting profiles
- [x] Import/export sorting configurations
- [x] Cache nested ignore rules and pre-filter excluded entries
- [ ] Further performance optimization for large projects
- [x] Add automated unit and mocked extension-handler tests
- [ ] Add real extension-host integration tests

## 🐛 Known Issues

- The custom tree currently uses the first workspace folder. Multi-root workspaces are not fully supported.
- Git history follows the current file path, and absent deleted files are managed in native Source Control.
- Please report any bugs you find.

## 📄 License

This project is licensed under the MIT License - see below for details:

```
MIT License

Copyright (c) 2024 Jin Chang

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## 👥 Authors

- Jin Chang - *Initial work* - [Jinchanghyeok](https://github.com/Jinchanghyeok)
- Yuri Machado - File Nesting, Drag & Drop Features & pt-BR Language Support - [YuriMachado](https://github.com/Yuri-Machado-Luz)

## 🙏 Acknowledgments

- Inspired by VS Code's native Explorer
- Built with [VS Code Extension API](https://code.visualstudio.com/api)
- Uses [micromatch](https://github.com/micromatch/micromatch) for glob pattern matching
- Uses [ignore](https://github.com/kaelzhang/node-ignore) for `.gitignore` parsing

## 📞 Support

- 📧 Email: <jinchang9807@gmail.com>
- 🐛 Issues: [GitHub Issues](https://github.com/Jinchanghyeok/explorer-sort/issues)
- 💬 Discussions: [GitHub Discussions](https://github.com/Jinchanghyeok/explorer-sort/discussions)
- 💖 Sponsor: [GitHub Sponsors](https://github.com/sponsors/Jinchanghyeok)

---

**Made with ❤️ for the VS Code community**

If you find this extension helpful, please ⭐ star the repository!

## 💖 Support This Project

If this extension makes your development workflow better, consider supporting its development:

[![Sponsor on GitHub](https://img.shields.io/badge/Sponsor-💖-ff69b4?style=for-the-badge&logo=github)](https://github.com/sponsors/Jinchanghyeok)

Your sponsorship helps me:

- 🚀 Continue developing and maintaining this extension
- 🐛 Fix bugs and add new features faster
- 📚 Create better documentation and tutorials
- ☕ Stay caffeinated during late-night coding sessions

Every contribution, no matter how small, is greatly appreciated! 🙏

import * as micromatch from "micromatch";
import * as path from "path";
import { FileNestingPattern } from "./types";

export class NestingEngine {
  constructor(
    private patterns: FileNestingPattern[],
  ) {}

  public buildNestingMap(fileNames: string[], directoryName = ""): Map<string, string[]> {
    const nestingMap = new Map<string, string[]>();
    const parentOf = new Map<string, string>();

    for (const pattern of this.patterns) {
      if (typeof pattern?.parent !== "string" || !pattern.parent || !Array.isArray(pattern.children)) continue;
      for (const parent of fileNames) {
        if (!this.matches(parent, pattern.parent)) continue;
        const capture = this.capture(parent, pattern.parent);
        const ext = path.extname(parent);
        const substitutions: Record<string, string> = {
          capture,
          basename: path.basename(parent, ext),
          extname: ext.slice(1),
          dirname: directoryName,
        };
        const resolved = pattern.children.filter(child => typeof child === "string" && child.length > 0).map(child =>
          child.replace(/\$\{(capture|basename|extname|dirname)\}/g, (_, key) =>
            this.escapeLiteral(substitutions[key])),
        );
        for (const name of fileNames) {
          if (name === parent || parentOf.has(name) || !resolved.some(p => this.matches(name, p))) continue;
          // A file may be both a child and a parent, but no edge may form a cycle.
          let ancestor: string | undefined = parent;
          while (ancestor !== undefined && ancestor !== name) ancestor = parentOf.get(ancestor);
          if (ancestor === name) continue;
          parentOf.set(name, parent);
          const children = nestingMap.get(parent) ?? [];
          children.push(name);
          nestingMap.set(parent, children);
        }
      }
    }
    return nestingMap;
  }

  private matches(name: string, pattern: string): boolean {
    return micromatch.isMatch(name, pattern, { dot: true, nonegate: true });
  }

  private capture(name: string, pattern: string): string {
    return micromatch.capture(pattern, name, { dot: true })?.[0] ?? "";
  }

  // Placeholder values are actual filenames, not glob syntax.
  private escapeLiteral(value: string): string {
    return value.replace(/[\\*?\[\]{}()!+@]/g, "\\$&");
  }
}

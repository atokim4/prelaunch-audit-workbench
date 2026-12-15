import type { VirtualRepo } from "../../vfs/virtual-repo.ts";

/** One file a patch changes. `before` is undefined for a newly created file. */
export interface FileEdit {
  path: string;
  before?: string;
  after: string;
}

type DiffOp =
  { kind: "equal"; line: string } | { kind: "delete"; line: string } | { kind: "insert"; line: string };

function splitLines(text: string): string[] {
  if (text === "") return [];
  const normalized = text.replace(/\r\n/g, "\n");
  const withoutTrailing = normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized;
  return withoutTrailing.split("\n");
}

/**
 * Compute line-level diff operations using prefix/suffix trimming + LCS dynamic programming
 * (with fallback for very large files so browser memory stays tiny and predictable).
 */
function diffLines(beforeLines: readonly string[], afterLines: readonly string[]): DiffOp[] {
  let start = 0;
  while (start < beforeLines.length && start < afterLines.length && beforeLines[start] === afterLines[start]) {
    start += 1;
  }

  let endA = beforeLines.length - 1;
  let endB = afterLines.length - 1;
  while (endA >= start && endB >= start && beforeLines[endA] === afterLines[endB]) {
    endA -= 1;
    endB -= 1;
  }

  const ops: DiffOp[] = [];
  for (let i = 0; i < start; i += 1) {
    ops.push({ kind: "equal", line: beforeLines[i]! });
  }

  const midA = beforeLines.slice(start, endA + 1);
  const midB = afterLines.slice(start, endB + 1);
  const n = midA.length;
  const m = midB.length;

  if (n === 0) {
    for (const line of midB) ops.push({ kind: "insert", line });
  } else if (m === 0) {
    for (const line of midA) ops.push({ kind: "delete", line });
  } else if (n * m > 2_000_000) {
    for (const line of midA) ops.push({ kind: "delete", line });
    for (const line of midB) ops.push({ kind: "insert", line });
  } else {
    const width = m + 1;
    const dp = new Int32Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i -= 1) {
      for (let j = m - 1; j >= 0; j -= 1) {
        dp[i * width + j] =
          midA[i] === midB[j]
            ? dp[(i + 1) * width + (j + 1)]! + 1
            : Math.max(dp[(i + 1) * width + j]!, dp[i * width + (j + 1)]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (midA[i] === midB[j]) {
        ops.push({ kind: "equal", line: midA[i]! });
        i += 1;
        j += 1;
      } else if (dp[(i + 1) * width + j]! >= dp[i * width + (j + 1)]!) {
        ops.push({ kind: "delete", line: midA[i]! });
        i += 1;
      } else {
        ops.push({ kind: "insert", line: midB[j]! });
        j += 1;
      }
    }
    while (i < n) {
      ops.push({ kind: "delete", line: midA[i]! });
      i += 1;
    }
    while (j < m) {
      ops.push({ kind: "insert", line: midB[j]! });
      j += 1;
    }
  }

  for (let i = endA + 1; i < beforeLines.length; i += 1) {
    ops.push({ kind: "equal", line: beforeLines[i]! });
  }
  return ops;
}

const CONTEXT = 3;

function formatSingleEditDiff(edit: FileEdit): string {
  const path = edit.path.replace(/^\/+/, "");
  if (edit.before === undefined) {
    const lines = splitLines(edit.after);
    const header = [
      `diff --git a/${path} b/${path}`,
      "new file mode 100644",
      "--- /dev/null",
      `+++ b/${path}`,
      `@@ -0,0 +${lines.length === 0 ? "0,0" : `1,${lines.length}`} @@`,
      ...lines.map((l) => `+${l}`),
    ];
    return `${header.join("\n")}\n`;
  }

  const beforeLines = splitLines(edit.before);
  const afterLines = splitLines(edit.after);
  const ops = diffLines(beforeLines, afterLines);

  const changeIndices: number[] = [];
  ops.forEach((op, idx) => {
    if (op.kind !== "equal") changeIndices.push(idx);
  });
  if (changeIndices.length === 0) return "";

  const ranges: [number, number][] = [];
  for (const idx of changeIndices) {
    const lo = Math.max(0, idx - CONTEXT);
    const hi = Math.min(ops.length - 1, idx + CONTEXT);
    const prev = ranges[ranges.length - 1];
    if (prev && lo <= prev[1] + 1) {
      prev[1] = Math.max(prev[1], hi);
    } else {
      ranges.push([lo, hi]);
    }
  }

  const out: string[] = [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`];

  for (const [lo, hi] of ranges) {
    let lineA = 1;
    let lineB = 1;
    for (let k = 0; k < lo; k += 1) {
      if (ops[k]!.kind !== "insert") lineA += 1;
      if (ops[k]!.kind !== "delete") lineB += 1;
    }

    let countA = 0;
    let countB = 0;
    const hunkLines: string[] = [];
    for (let k = lo; k <= hi; k += 1) {
      const op = ops[k]!;
      if (op.kind === "equal") {
        countA += 1;
        countB += 1;
        hunkLines.push(` ${op.line}`);
      } else if (op.kind === "delete") {
        countA += 1;
        hunkLines.push(`-${op.line}`);
      } else {
        countB += 1;
        hunkLines.push(`+${op.line}`);
      }
    }

    const startA = countA === 0 ? lineA - 1 : lineA;
    const startB = countB === 0 ? lineB - 1 : lineB;
    out.push(`@@ -${startA},${countA} +${startB},${countB} @@`, ...hunkLines);
  }

  return `${out.join("\n")}\n`;
}

/** Generate a standard git-style unified diff (`git apply` compatible) purely in TypeScript. */
export function unifiedDiff(edits: readonly FileEdit[]): Promise<string> {
  return Promise.resolve(edits.map(formatSingleEditDiff).join(""));
}

export interface ParsedHunk {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  lines: string[];
}

export interface ParsedFileDiff {
  oldPath: string | null;
  newPath: string;
  hunks: ParsedHunk[];
}

/** Parse one or more unified file diffs into structured hunks. */
export function parseUnifiedDiff(diffText: string): ParsedFileDiff[] {
  const rawLines = diffText.replace(/\r\n/g, "\n").split("\n");
  if (rawLines[rawLines.length - 1] === "") rawLines.pop();

  const files: ParsedFileDiff[] = [];
  let i = 0;

  while (i < rawLines.length) {
    const line = rawLines[i]!;
    if (line.startsWith("diff --git ") || line.startsWith("new file mode ") || line.startsWith("index ")) {
      i += 1;
      continue;
    }
    if (!line.startsWith("--- ")) {
      i += 1;
      continue;
    }
    const rawOld = line.slice(4).trim();
    const oldPath = rawOld === "/dev/null" ? null : rawOld.replace(/^a\//, "");
    i += 1;
    const plusLine = rawLines[i];
    if (!plusLine?.startsWith("+++ ")) {
      throw new Error(`Malformed unified diff: expected +++ header after "${line}".`);
    }
    const newPath = plusLine.slice(4).trim().replace(/^b\//, "");
    i += 1;

    const hunks: ParsedHunk[] = [];
    while (i < rawLines.length && rawLines[i]!.startsWith("@@ ")) {
      const header = rawLines[i]!;
      const match = header.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
      if (!match) {
        throw new Error(`Malformed hunk header: "${header}".`);
      }
      const oldStart = Number(match[1]);
      const oldCount = match[2] === undefined ? 1 : Number(match[2]);
      const newStart = Number(match[3]);
      const newCount = match[4] === undefined ? 1 : Number(match[4]);
      i += 1;

      const hunkLines: string[] = [];
      let seenOld = 0;
      let seenNew = 0;
      while (i < rawLines.length && (seenOld < oldCount || seenNew < newCount)) {
        const hLine = rawLines[i]!;
        if (hLine.startsWith("\\ No newline at end of file")) {
          i += 1;
          continue;
        }
        const prefix = hLine[0];
        if (prefix === " ") {
          seenOld += 1;
          seenNew += 1;
          hunkLines.push(hLine);
        } else if (prefix === "-") {
          seenOld += 1;
          hunkLines.push(hLine);
        } else if (prefix === "+") {
          seenNew += 1;
          hunkLines.push(hLine);
        } else {
          break;
        }
        i += 1;
      }
      hunks.push({ oldStart, oldCount, newStart, newCount, lines: hunkLines });
    }

    files.push({ oldPath, newPath, hunks });
  }

  return files;
}

/**
 * Apply a unified diff string against an in-memory file map (`path -> content`).
 * Throws if any target file is missing, collides on create, or fails context line matching.
 */
export function applyUnifiedDiffToMap(
  currentFiles: ReadonlyMap<string, string>,
  diffText: string,
): Map<string, string> {
  const parsed = parseUnifiedDiff(diffText);
  const next = new Map(currentFiles);

  for (const fileDiff of parsed) {
    if (fileDiff.oldPath === null) {
      if (next.has(fileDiff.newPath)) {
        throw new Error(`New file ${fileDiff.newPath} already exists in repository.`);
      }
      const createdLines: string[] = [];
      for (const hunk of fileDiff.hunks) {
        for (const hLine of hunk.lines) {
          if (hLine.startsWith("+")) createdLines.push(hLine.slice(1));
          else if (!hLine.startsWith("\\")) {
            throw new Error(`Unexpected non-insert line in new-file diff for ${fileDiff.newPath}.`);
          }
        }
      }
      next.set(fileDiff.newPath, createdLines.length > 0 ? `${createdLines.join("\n")}\n` : "");
      continue;
    }

    const existing = next.get(fileDiff.oldPath);
    if (existing === undefined) {
      throw new Error(`Target file ${fileDiff.oldPath} does not exist in repository.`);
    }
    const hadTrailingNewline = existing.endsWith("\n") || existing === "";
    const srcLines = splitLines(existing);
    const outLines: string[] = [];
    let cursor = 0;

    for (const hunk of fileDiff.hunks) {
      const targetIdx = hunk.oldCount === 0 ? hunk.oldStart : hunk.oldStart - 1;
      if (targetIdx < cursor || targetIdx > srcLines.length) {
        throw new Error(`Hunk out of bounds at ${fileDiff.oldPath}:${hunk.oldStart}.`);
      }
      while (cursor < targetIdx) {
        outLines.push(srcLines[cursor]!);
        cursor += 1;
      }
      for (const hLine of hunk.lines) {
        const kind = hLine[0];
        const body = hLine.slice(1);
        if (kind === " " || kind === "-") {
          if (cursor >= srcLines.length || srcLines[cursor] !== body) {
            throw new Error(
              `Context mismatch in ${fileDiff.oldPath} near line ${cursor + 1}: expected "${body}", found "${srcLines[cursor] ?? "<EOF>"}".`,
            );
          }
          if (kind === " ") outLines.push(body);
          cursor += 1;
        } else if (kind === "+") {
          outLines.push(body);
        }
      }
    }

    while (cursor < srcLines.length) {
      outLines.push(srcLines[cursor]!);
      cursor += 1;
    }

    const rebuilt = outLines.join("\n");
    next.set(fileDiff.newPath, hadTrailingNewline && outLines.length > 0 ? `${rebuilt}\n` : rebuilt);
  }

  return next;
}

/** Browser-native replacement for `git apply --check`: verifies `diff` cleanly reproduces `edits` on `repo`. */
export function applies(repo: VirtualRepo, edits: readonly FileEdit[], diff: string): Promise<boolean> {
  if (!diff.trim()) return Promise.resolve(false);
  try {
    const initial = new Map<string, string>();
    for (const edit of edits) {
      const current = repo.readSync(edit.path);
      if (edit.before === undefined) {
        if (current !== undefined) return Promise.resolve(false);
      } else {
        if (current === undefined) return Promise.resolve(false);
        initial.set(edit.path, current);
      }
    }
    const patched = applyUnifiedDiffToMap(initial, diff);
    for (const edit of edits) {
      const actual = patched.get(edit.path);
      if (actual === undefined) return Promise.resolve(false);
      if (splitLines(actual).join("\n") !== splitLines(edit.after).join("\n")) {
        return Promise.resolve(false);
      }
    }
    return Promise.resolve(true);
  } catch {
    return Promise.resolve(false);
  }
}

/**
 * cli/table.ts — the bordered tables `ss3` prints. No colour, so piped output is plain text.
 */

import { stripVTControlCharacters } from 'node:util';

type Cell = string | number | boolean | null | undefined;

/** Characters that take two columns in a terminal: East Asian scripts and emoji. */
const WIDE_CHARACTER =
  /[\u1100-\u115f\u2e80-\u303e\u3041-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]|\p{Emoji_Presentation}|[\u{20000}-\u{3fffd}]/u;

/** Characters that take no column: combining marks and invisible formatting. */
const ZERO_WIDTH_CHARACTER = /[\p{Mn}\p{Me}\p{Cf}]/u;

/** The number of terminal columns a line of text takes. */
function displayWidth(text: string): number {
  let width = 0;
  for (const character of text) {
    if (WIDE_CHARACTER.test(character)) {
      width += 2;
    } else if (!ZERO_WIDTH_CHARACTER.test(character)) {
      width += 1;
    }
  }
  return width;
}

/** A cell as lines of plain text, with tabs and escape codes removed so it can't break the table. */
function cellLines(cell: Cell): string[] {
  return stripVTControlCharacters(String(cell ?? ''))
    .replace(/\t/g, ' ')
    .split(/\r?\n/);
}

/** Rows of cells, drawn with borders. Build one, `push` rows onto it, then print `toString()`. */
export class Table {
  private readonly head: readonly string[];
  private readonly rows: Cell[][] = [];

  constructor(options: { head?: readonly string[] } = {}) {
    this.head = options.head ?? [];
  }

  /** Add rows. */
  push(...rows: Cell[][]): void {
    this.rows.push(...rows);
  }

  toString(): string {
    const allRows = this.head.length > 0 ? [[...this.head], ...this.rows] : this.rows;
    const drawnRows = allRows.map((row) => row.map(cellLines));
    const columnCount = Math.max(0, ...drawnRows.map((row) => row.length));
    const widths = Array.from({ length: columnCount }, (unusedValue, column) =>
      Math.max(0, ...drawnRows.flatMap((row) => (row[column] ?? []).map(displayWidth))),
    );

    const rule = (left: string, middle: string, right: string): string =>
      left + widths.map((width) => '─'.repeat(width + 2)).join(middle) + right;

    const body = drawnRows.map((row) => {
      const height = Math.max(1, ...row.map((lines) => lines.length));
      return Array.from({ length: height }, (unusedValue, line) => {
        const cells = widths.map((width, column) => {
          const text = row[column]?.[line] ?? '';
          return ` ${text}${' '.repeat(width - displayWidth(text))} `;
        });
        return `│${cells.join('│')}│`;
      }).join('\n');
    });

    return [rule('┌', '┬', '┐'), body.join(`\n${rule('├', '┼', '┤')}\n`), rule('└', '┴', '┘')].join(
      '\n',
    );
  }
}

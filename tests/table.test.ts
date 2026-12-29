/** The tables `ss3` prints. */

import { Table } from '../src/cli/table.js';

describe('Table', () => {
  it('draws a heading and rows, sized to the widest cell', () => {
    const table = new Table({ head: ['ID', 'Name'] });
    table.push([1, 'Example Ltd'], [20, null]);
    expect(table.toString()).toBe(
      [
        '┌────┬─────────────┐',
        '│ ID │ Name        │',
        '├────┼─────────────┤',
        '│ 1  │ Example Ltd │',
        '├────┼─────────────┤',
        '│ 20 │             │',
        '└────┴─────────────┘',
      ].join('\n'),
    );
  });

  it('works without a heading, and with rows added in bulk', () => {
    const table = new Table();
    table.push(['ID', 7], ['Email', 'owner@example.com']);
    expect(table.toString().split('\n')).toHaveLength(5);
  });

  it('gives each line of a cell its own line', () => {
    const table = new Table();
    table.push(['one\ntwo', 'x']);
    expect(table.toString()).toContain('│ one │ x │\n│ two │   │');
  });

  it('lines up wide, combining and invisible characters', () => {
    const table = new Table();
    table.push(['漢字'], ['cafe\u0301'], ['a\u200bbcd'], ['🙂ab']);
    const rows = table
      .toString()
      .split('\n')
      .filter((line) => line.startsWith('│'));
    expect(rows).toEqual(['│ 漢字 │', '│ cafe\u0301 │', '│ a\u200bbcd │', '│ 🙂ab │']);
  });

  it('removes terminal escape codes from cells', () => {
    const table = new Table();
    table.push(['\u001b[31mred\u001b[0m']);
    expect(table.toString()).toContain('│ red │');
  });
});

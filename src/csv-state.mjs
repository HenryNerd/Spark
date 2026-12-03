export function parseCsv(source) {
  const rows = [];
  let cells = [];
  let cell = '';
  let quoted = false;
  let closedQuote = false;
  let line = 1;
  let row = 1;

  const endCell = () => {
    cells.push(cell.trim());
    cell = '';
    closedQuote = false;
  };
  const endRow = () => {
    endCell();
    if (cells.length > 1 || cells[0]) rows.push({ row, cells });
    cells = [];
    row = line + 1;
  };

  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    const newline = char === '\n' || char === '\r';
    if (quoted) {
      if (char === '"' && source[index + 1] === '"') {
        cell += '"';
        index++;
      } else if (char === '"') {
        quoted = false;
        closedQuote = true;
      } else cell += newline ? '\n' : char;
    } else if (char === ',') endCell();
    else if (newline) endRow();
    else if (!closedQuote && char === '"' && !cell.trim()) {
      cell = '';
      quoted = true;
    } else if (closedQuote ? char.trim() : char === '"') {
      throw new Error(`Row ${row}: Invalid quotation marks in column ${cells.length + 1}.`);
    } else if (!closedQuote) cell += char;

    if (newline) {
      if (char === '\r' && source[index + 1] === '\n') index++;
      line++;
    }
  }
  if (quoted) throw new Error(`Row ${row}: Close the quoted value in column ${cells.length + 1}.`);
  endRow();
  return rows;
}

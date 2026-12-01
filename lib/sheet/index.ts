import { parseWorkbook } from "./parse-workbook";

function columnCode(column: number): string {
  let name = "";
  for (
    let value = column + 1;
    value > 0;
    value = Math.floor((value - 1) / 26)
  ) {
    name = String.fromCharCode(65 + ((value - 1) % 26)) + name;
  }
  return name;
}

export async function parseSheet({ fileUrl }: { fileUrl: string }) {
  const response = await fetch(fileUrl);
  if (!response.ok) throw new Error("The spreadsheet could not be downloaded.");
  const workbook = await parseWorkbook(
    await response.arrayBuffer(),
    fileUrl.split("?")[0],
  );
  return workbook.map(({ name, rows }) => {
    const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
    const columnData = Array.from({ length: width }, (_, column) =>
      columnCode(column),
    );
    return {
      sheetName: name,
      columnData,
      rowData: rows.map((row) =>
        Object.fromEntries(
          columnData.map((column, index) => [column, row[index] ?? ""]),
        ),
      ),
    };
  });
}

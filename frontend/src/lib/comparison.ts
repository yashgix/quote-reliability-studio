import type { Document, Field, Value } from "../api";
import { FIELDS } from "./labels";

export interface Column {
  key: string;
  document: Document;
  optionName: string;
  values: Partial<Record<Field, Value>>;
}

/** One column per document option: documents in account order, options in extraction order. */
export function buildColumns(documents: Document[], values: Value[]): Column[] {
  const columns = new Map<string, Column>();
  for (const document of documents) {
    for (const value of values.filter((v) => v.document_id === document.id)) {
      const key = `${document.id}:${value.option_name}`;
      const column = columns.get(key) ?? {
        key,
        document,
        optionName: value.option_name,
        values: {},
      };
      column.values[value.field] = value;
      columns.set(key, column);
    }
  }
  return [...columns.values()];
}

/** Values in the order a reader scans the table: field by field, across the columns. */
export function readingOrder(columns: Column[]): Value[] {
  return FIELDS.flatMap((field) => columns.flatMap((column) => column.values[field] ?? []));
}

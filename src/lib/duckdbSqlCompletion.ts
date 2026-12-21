import type {
  Completion,
  CompletionContext,
  CompletionResult,
} from "@codemirror/autocomplete";
import type { DatasetSummary } from "./ipc";

const DUCKDB_KEYWORDS = [
  "SELECT",
  "DISTINCT",
  "FROM",
  "WHERE",
  "JOIN",
  "LEFT JOIN",
  "INNER JOIN",
  "RIGHT JOIN",
  "FULL OUTER JOIN",
  "CROSS JOIN",
  "ON",
  "AND",
  "OR",
  "NOT",
  "IN",
  "IS NULL",
  "IS NOT NULL",
  "GROUP BY",
  "HAVING",
  "ORDER BY",
  "ASC",
  "DESC",
  "LIMIT",
  "OFFSET",
  "WITH",
  "AS",
  "CASE",
  "WHEN",
  "THEN",
  "ELSE",
  "END",
  "UNION ALL",
  "UNION",
  "QUALIFY",
  "OVER",
  "PARTITION BY",
  "COALESCE",
  "NULLIF",
  "CAST",
  "DATE_TRUNC",
  "SUM",
  "COUNT",
  "AVG",
  "MIN",
  "MAX",
  "ROW_NUMBER",
  "RANK",
];

const SIMPLE_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function quoteSqlIdentIfNeeded(name: string): string {
  if (SIMPLE_IDENT_RE.test(name)) {
    return name;
  }
  return `"${name.replaceAll('"', '""')}"`;
}

/**
 * Extracts table references and optional aliases from `FROM` and `JOIN` clauses so
 * `<alias>.` or `"Table Name".` triggers accurate column completion.
 */
export function extractSqlTableAliases(
  sql: string,
  datasets: DatasetSummary[],
): Map<string, DatasetSummary> {
  const byLowerName = new Map<string, DatasetSummary>();
  for (const ds of datasets) {
    byLowerName.set(ds.name.toLowerCase(), ds);
  }

  const aliasMap = new Map<string, DatasetSummary>();
  const re =
    /\b(?:FROM|JOIN)\s+(?:"([^"]+)"|([A-Za-z_][A-Za-z0-9_]*))(?:\s+(?:AS\s+)?(?:"([^"]+)"|([A-Za-z_][A-Za-z0-9_]*)))?/gi;
  const reservedAfterTable = new Set([
    "on",
    "where",
    "group",
    "order",
    "limit",
    "having",
    "join",
    "left",
    "right",
    "inner",
    "outer",
    "full",
    "cross",
    "union",
    "qualify",
    "set",
  ]);

  let match: RegExpExecArray | null;
  while ((match = re.exec(sql)) !== null) {
    const rawTable = match[1] ?? match[2];
    if (!rawTable) continue;
    const ds = byLowerName.get(rawTable.toLowerCase());
    if (!ds) continue;
    aliasMap.set(rawTable.toLowerCase(), ds);

    const rawAlias = match[3] ?? match[4];
    if (rawAlias && !reservedAfterTable.has(rawAlias.toLowerCase())) {
      aliasMap.set(rawAlias.toLowerCase(), ds);
    }
  }

  return aliasMap;
}

export function createDuckDbSqlCompletionSource(
  getDatasets: () => DatasetSummary[],
) {
  return (context: CompletionContext): CompletionResult | null => {
    const datasets = getDatasets();
    const docText = context.state.doc.toString();
    const beforeCursor = docText.slice(0, context.pos);

    // 1. Qualified column access: `"Table Name".col` or `alias.col`
    const dotMatch = beforeCursor.match(
      /(?:"([^"]+)"|([A-Za-z_][A-Za-z0-9_]*))\.([A-Za-z0-9_]*)$/,
    );
    if (dotMatch) {
      const qualifier = (dotMatch[1] ?? dotMatch[2] ?? "").toLowerCase();
      const partial = dotMatch[3] ?? "";
      const aliasMap = extractSqlTableAliases(docText, datasets);
      const targetDs =
        aliasMap.get(qualifier) ??
        datasets.find((d) => d.name.toLowerCase() === qualifier);
      if (!targetDs) return null;

      const options: Completion[] = targetDs.columns.map((col) => ({
        label: col.name,
        apply: quoteSqlIdentIfNeeded(col.name),
        type: "property",
        detail: col.duckdbType,
        boost: 50,
      }));
      return {
        from: context.pos - partial.length,
        options,
        validFor: /^[A-Za-z0-9_]*$/,
      };
    }

    // 2. Table position right after FROM or JOIN
    const tablePosMatch = beforeCursor.match(
      /\b(?:FROM|JOIN)\s+("?)([A-Za-z0-9_ ]*)$/i,
    );
    if (tablePosMatch) {
      const quotePrefix = tablePosMatch[1] ?? "";
      const typed = tablePosMatch[2] ?? "";
      const from = context.pos - typed.length - quotePrefix.length;
      const options: Completion[] = datasets.map((ds) => ({
        label: ds.name,
        apply: quoteSqlIdentIfNeeded(ds.name),
        type: ds.isDerived ? "interface" : "class",
        detail: `${ds.isDerived ? "Derived Table" : "Dataset"} · ${ds.rowCount.toLocaleString()} rows`,
        boost: 60,
      }));
      if (options.length === 0) return null;
      return {
        from,
        options,
      };
    }

    // 3. General expression / SELECT / WHERE context
    const word = context.matchBefore(/[A-Za-z_][A-Za-z0-9_]*/);
    if (!word && !context.explicit) {
      return null;
    }

    const from = word ? word.from : context.pos;
    const aliasMap = extractSqlTableAliases(docText, datasets);
    const referencedDatasets =
      aliasMap.size > 0
        ? Array.from(new Set(aliasMap.values()))
        : datasets;

    const options: Completion[] = [];
    const seenCols = new Set<string>();

    for (const ds of referencedDatasets) {
      for (const col of ds.columns) {
        const key = `${ds.id}:${col.name.toLowerCase()}`;
        if (seenCols.has(key)) continue;
        seenCols.add(key);
        options.push({
          label: col.name,
          apply: quoteSqlIdentIfNeeded(col.name),
          type: "property",
          detail: `${ds.name} · ${col.duckdbType}`,
          boost: 30,
        });
      }
    }

    for (const ds of datasets) {
      options.push({
        label: ds.name,
        apply: quoteSqlIdentIfNeeded(ds.name),
        type: ds.isDerived ? "interface" : "class",
        detail: ds.isDerived ? "Derived Table" : "Dataset",
        boost: 20,
      });
    }

    for (const kw of DUCKDB_KEYWORDS) {
      options.push({
        label: kw,
        type: "keyword",
        boost: 10,
      });
    }

    return {
      from,
      options,
      validFor: /^[A-Za-z0-9_]*$/,
    };
  };
}

import type {
  Completion,
  CompletionContext,
  CompletionResult,
} from "@codemirror/autocomplete";
import { quoteSqlIdentIfNeeded } from "./duckdbSqlCompletion";
import type { DatasetColumn } from "./ipc";

const SCALAR_SQL_KEYWORDS = [
  "CASE",
  "WHEN",
  "THEN",
  "ELSE",
  "END",
  "COALESCE",
  "NULLIF",
  "IF",
  "CAST",
  "TRY_CAST",
  "AS DOUBLE",
  "AS BIGINT",
  "AS VARCHAR",
  "AS DATE",
  "ROUND",
  "ABS",
  "FLOOR",
  "CEIL",
  "GREATEST",
  "LEAST",
  "LOWER",
  "UPPER",
  "TRIM",
  "SUBSTRING",
  "LENGTH",
  "REPLACE",
  "CONCAT",
  "SPLIT_PART",
  "REGEXP_REPLACE",
  "CONTAINS",
  "STARTS_WITH",
  "ENDS_WITH",
  "YEAR",
  "QUARTER",
  "MONTH",
  "DAY",
  "EXTRACT",
  "STRFTIME",
  "DATE_DIFF",
  "DATE_TRUNC",
  "AND",
  "OR",
  "NOT",
  "IN",
  "IS NULL",
  "IS NOT NULL",
  "LIKE",
  "ILIKE",
  "BETWEEN",
];

export function createCalculatedColumnCompletionSource(
  getColumns: () => DatasetColumn[],
) {
  return (context: CompletionContext): CompletionResult | null => {
    const word = context.matchBefore(/"?[A-Za-z_][A-Za-z0-9_.]*/);
    if (!word && !context.explicit) {
      return null;
    }

    const from = word ? word.from : context.pos;
    const isQuotedPrefix = Boolean(word && word.text.startsWith('"'));
    const options: Completion[] = [];

    for (const col of getColumns()) {
      options.push({
        label: col.name,
        apply: isQuotedPrefix
          ? `"${col.name.replace(/"/g, '""')}"`
          : quoteSqlIdentIfNeeded(col.name),
        type: "property",
        detail: col.isCalculated ? `fx · ${col.duckdbType}` : col.duckdbType,
        boost: 50,
      });
    }

    if (!isQuotedPrefix) {
      for (const kw of SCALAR_SQL_KEYWORDS) {
        options.push({
          label: kw,
          type: "keyword",
          boost: 10,
        });
      }
    }

    return {
      from,
      options,
      validFor: /^"?[A-Za-z0-9_.]*$/,
    };
  };
}

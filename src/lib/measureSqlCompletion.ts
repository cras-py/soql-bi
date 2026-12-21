import type {
  Completion,
  CompletionContext,
  CompletionResult,
} from "@codemirror/autocomplete";
import { quoteSqlIdentIfNeeded } from "./duckdbSqlCompletion";
import type { DatasetColumn, Measure } from "./ipc";

const MEASURE_SQL_KEYWORDS = [
  "SUM",
  "COUNT",
  "AVG",
  "MIN",
  "MAX",
  "MEDIAN",
  "STDDEV",
  "NULLIF",
  "COALESCE",
  "CASE",
  "WHEN",
  "THEN",
  "ELSE",
  "END",
  "FILTER (WHERE ",
  "DISTINCT",
  "AND",
  "OR",
  "NOT",
  "IN",
  "IS NULL",
  "IS NOT NULL",
  "CAST",
  "AS DOUBLE",
  "ROUND",
  "ABS",
  "EXTRACT",
];

export function createMeasureSqlCompletionSource(
  getContext: () => {
    columns: DatasetColumn[];
    sameTableMeasures: Measure[];
  },
) {
  return (context: CompletionContext): CompletionResult | null => {
    const { columns, sameTableMeasures } = getContext();
    const beforeCursor = context.state.doc.toString().slice(0, context.pos);

    // 1. Inside `{{...` Measure composition reference
    const braceMatch = beforeCursor.match(/\{\{([^}]*)$/);
    if (braceMatch) {
      if (sameTableMeasures.length === 0) return null;
      const typed = braceMatch[1] ?? "";
      const from = context.pos - typed.length;
      const afterCursor = context.state.doc
        .toString()
        .slice(context.pos, context.pos + 2);
      const suffix = afterCursor === "}}" ? "" : "}}";
      const options: Completion[] = sameTableMeasures.map((m) => ({
        label: m.name,
        apply: `${m.name}${suffix}`,
        type: "function",
        detail: `Measure · ${m.expression}`,
        boost: 80,
      }));
      return {
        from,
        options,
        validFor: /^[^}]*$/,
      };
    }

    // 2. General expression context: home table columns, same-table `{{Measures}}`, and aggregate SQL functions
    const word = context.matchBefore(/[A-Za-z_][A-Za-z0-9_]*/);
    if (!word && !context.explicit) {
      return null;
    }

    const from = word ? word.from : context.pos;
    const options: Completion[] = [];

    for (const col of columns) {
      options.push({
        label: col.name,
        apply: quoteSqlIdentIfNeeded(col.name),
        type: "property",
        detail: col.duckdbType,
        boost: 50,
      });
    }

    for (const m of sameTableMeasures) {
      options.push({
        label: `{{${m.name}}}`,
        apply: `{{${m.name}}}`,
        type: "function",
        detail: "Measure",
        boost: 40,
      });
    }

    for (const kw of MEASURE_SQL_KEYWORDS) {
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

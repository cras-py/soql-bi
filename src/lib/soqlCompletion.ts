import type {
  Completion,
  CompletionContext,
  CompletionResult,
  CompletionSource,
} from "@codemirror/autocomplete";
import { SQLDialect } from "@codemirror/lang-sql";
import {
  describeOrgSObject,
  listOrgSObjects,
  type SObjectFieldSummary,
  type SObjectSchema,
  type SObjectSummary,
} from "./ipc";

/**
 * Strictly SOQL syntax-highlighting dialect — intentionally omits generic ANSI SQL
 * DDL/DML/transaction keywords (`savepoint`, `schema`, `scroll`, `section`, `session`, etc.).
 */
export const SOQL_DIALECT = SQLDialect.define({
  keywords: [
    "select",
    "from",
    "where",
    "and",
    "or",
    "not",
    "in",
    "like",
    "includes",
    "excludes",
    "group",
    "by",
    "having",
    "order",
    "asc",
    "desc",
    "nulls",
    "first",
    "last",
    "limit",
    "offset",
    "with",
    "security_enforced",
    "user_mode",
    "system_mode",
    "using",
    "scope",
    "typeof",
    "when",
    "then",
    "else",
    "end",
    "for",
    "view",
    "reference",
    "tracking",
    "viewstat",
    "all",
    "rows",
    "true",
    "false",
    "null",
  ].join(" "),
  builtin: [
    "count",
    "count_distinct",
    "sum",
    "avg",
    "min",
    "max",
    "grouping",
    "calendar_month",
    "calendar_quarter",
    "calendar_year",
    "day_in_month",
    "day_in_week",
    "day_in_year",
    "day_only",
    "fiscal_month",
    "fiscal_quarter",
    "fiscal_year",
    "hour_in_day",
    "week_in_month",
    "week_in_year",
    "format",
    "tolabel",
    "convertcurrency",
    "converttimezone",
    "distance",
    "geolocation",
  ].join(" "),
  types: "",
});

export interface SoqlSchemaProvider {
  getSObjects: () => Promise<SObjectSummary[]>;
  getSObjectSchema: (sobject: string) => Promise<SObjectSchema | null>;
}

const SOQL_FUNCTIONS: Completion[] = [
  "COUNT",
  "COUNT_DISTINCT",
  "SUM",
  "AVG",
  "MIN",
  "MAX",
  "CALENDAR_YEAR",
  "CALENDAR_QUARTER",
  "CALENDAR_MONTH",
  "DAY_IN_MONTH",
  "DAY_ONLY",
  "FISCAL_YEAR",
  "FISCAL_QUARTER",
  "FORMAT",
  "TOLABEL",
  "CONVERTCURRENCY",
].map((fn) => ({
  label: fn,
  type: "function",
  detail: "SOQL function",
  apply: `${fn}()`,
  boost: -1,
}));

const WHERE_OPERATORS_AND_LITERALS: Completion[] = [
  { label: "AND", type: "keyword", detail: "SOQL operator", boost: -1 },
  { label: "OR", type: "keyword", detail: "SOQL operator", boost: -1 },
  { label: "NOT", type: "keyword", detail: "SOQL operator", boost: -1 },
  { label: "IN", type: "keyword", detail: "SOQL operator", boost: -1 },
  { label: "NOT IN", type: "keyword", detail: "SOQL operator", boost: -1 },
  { label: "LIKE", type: "keyword", detail: "SOQL operator", boost: -1 },
  { label: "INCLUDES", type: "keyword", detail: "Multi-picklist", boost: -2 },
  { label: "EXCLUDES", type: "keyword", detail: "Multi-picklist", boost: -2 },
  { label: "NULL", type: "keyword", detail: "Literal", boost: -2 },
  { label: "TRUE", type: "keyword", detail: "Boolean", boost: -2 },
  { label: "FALSE", type: "keyword", detail: "Boolean", boost: -2 },
  ...[
    "TODAY",
    "YESTERDAY",
    "TOMORROW",
    "THIS_WEEK",
    "LAST_WEEK",
    "NEXT_WEEK",
    "THIS_MONTH",
    "LAST_MONTH",
    "NEXT_MONTH",
    "THIS_QUARTER",
    "LAST_QUARTER",
    "NEXT_QUARTER",
    "THIS_YEAR",
    "LAST_YEAR",
    "NEXT_YEAR",
    "LAST_N_DAYS:",
    "NEXT_N_DAYS:",
    "LAST_N_MONTHS:",
    "NEXT_N_MONTHS:",
    "LAST_N_YEARS:",
  ].map(
    (lit): Completion => ({
      label: lit,
      type: "constant",
      detail: "SOQL date literal",
      boost: -2,
    }),
  ),
  { label: "GROUP BY", type: "keyword", detail: "SOQL clause", boost: -3 },
  { label: "ORDER BY", type: "keyword", detail: "SOQL clause", boost: -3 },
  { label: "LIMIT", type: "keyword", detail: "SOQL clause", boost: -3 },
  { label: "OFFSET", type: "keyword", detail: "SOQL clause", boost: -3 },
];

const AFTER_FROM_CLAUSES: Completion[] = [
  { label: "WHERE", type: "keyword", detail: "SOQL clause" },
  { label: "WITH SECURITY_ENFORCED", type: "keyword", detail: "SOQL clause" },
  { label: "WITH USER_MODE", type: "keyword", detail: "SOQL clause" },
  { label: "GROUP BY", type: "keyword", detail: "SOQL clause" },
  { label: "ORDER BY", type: "keyword", detail: "SOQL clause" },
  { label: "LIMIT", type: "keyword", detail: "SOQL clause" },
  { label: "OFFSET", type: "keyword", detail: "SOQL clause" },
];

const ORDER_BY_KEYWORDS: Completion[] = [
  { label: "ASC", type: "keyword", detail: "Sort direction", boost: -1 },
  { label: "DESC", type: "keyword", detail: "Sort direction", boost: -1 },
  { label: "NULLS FIRST", type: "keyword", detail: "Null ordering", boost: -2 },
  { label: "NULLS LAST", type: "keyword", detail: "Null ordering", boost: -2 },
  { label: "LIMIT", type: "keyword", detail: "SOQL clause", boost: -3 },
  { label: "OFFSET", type: "keyword", detail: "SOQL clause", boost: -3 },
];

const GROUP_BY_KEYWORDS: Completion[] = [
  { label: "HAVING", type: "keyword", detail: "SOQL clause", boost: -1 },
  { label: "ORDER BY", type: "keyword", detail: "SOQL clause", boost: -2 },
  { label: "LIMIT", type: "keyword", detail: "SOQL clause", boost: -3 },
  { label: "OFFSET", type: "keyword", detail: "SOQL clause", boost: -3 },
];

type SoqlClause =
  | "statement_start"
  | "select"
  | "from"
  | "after_from"
  | "where"
  | "group_by"
  | "having"
  | "order_by"
  | "limit_offset";

interface SimpleToken {
  text: string;
  start: number;
  end: number;
  depth: number;
}

function tokenizeTopLevel(input: string): SimpleToken[] {
  const tokens: SimpleToken[] = [];
  let i = 0;
  let depth = 0;

  while (i < input.length) {
    const ch = input[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === "'") {
      i++;
      while (i < input.length) {
        if (input[i] === "\\" && i + 1 < input.length) {
          i += 2;
          continue;
        }
        if (input[i] === "'") {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === "(") {
      depth++;
      i++;
      continue;
    }
    if (ch === ")") {
      depth = Math.max(0, depth - 1);
      i++;
      continue;
    }
    if (ch === ",") {
      tokens.push({ text: ",", start: i, end: i + 1, depth });
      i++;
      continue;
    }

    const start = i;
    while (i < input.length && !/[\s(),']/.test(input[i])) {
      i++;
    }
    tokens.push({ text: input.slice(start, i), start, end: i, depth });
  }

  return tokens;
}

function isInsideSingleQuotedString(doc: string, pos: number): boolean {
  let inString = false;
  for (let i = 0; i < pos && i < doc.length; i++) {
    if (inString && doc[i] === "\\" && i + 1 < pos) {
      i++;
      continue;
    }
    if (doc[i] === "'") {
      inString = !inString;
    }
  }
  return inString;
}

export function extractPrimarySObject(doc: string): string | null {
  const tokens = tokenizeTopLevel(doc);
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].depth === 0 && tokens[i].text.toUpperCase() === "FROM") {
      const next = tokens[i + 1];
      if (next && next.depth === 0 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(next.text)) {
        return next.text;
      }
    }
  }
  return null;
}

function detectClause(doc: string, pos: number): SoqlClause {
  const prefix = doc.slice(0, pos);
  const tokens = tokenizeTopLevel(prefix).filter((t) => t.depth === 0);
  if (tokens.length === 0) return "statement_start";

  const endsWithWhitespace = /\s$/.test(prefix);
  // Ignore the partial token currently being typed when deciding which clause we are in
  const completed = endsWithWhitespace ? tokens : tokens.slice(0, -1);
  if (completed.length === 0) return "statement_start";

  let clause: SoqlClause = "statement_start";
  let fromIndex = -1;

  for (let i = 0; i < completed.length; i++) {
    const upper = completed[i].text.toUpperCase();
    const prevUpper = i > 0 ? completed[i - 1].text.toUpperCase() : "";

    if (upper === "SELECT") {
      clause = "select";
    } else if (upper === "FROM") {
      clause = "from";
      fromIndex = i;
    } else if (clause === "from" && i === fromIndex + 1) {
      clause = "after_from";
    } else if (upper === "WHERE") {
      clause = "where";
    } else if (upper === "BY" && prevUpper === "GROUP") {
      clause = "group_by";
    } else if (upper === "HAVING") {
      clause = "having";
    } else if (upper === "BY" && prevUpper === "ORDER") {
      clause = "order_by";
    } else if (upper === "LIMIT" || upper === "OFFSET") {
      clause = "limit_offset";
    }
  }

  return clause;
}

function fieldCompletions(fields: SObjectFieldSummary[]): Completion[] {
  const options: Completion[] = [];
  const seenRelationships = new Set<string>();

  for (const field of fields) {
    options.push({
      label: field.name,
      type: "property",
      detail: `${field.fieldType} · ${field.label}`,
      boost: 3,
    });

    if (field.relationshipName && field.referenceTo.length > 0) {
      const relKey = field.relationshipName.toLowerCase();
      if (!seenRelationships.has(relKey)) {
        seenRelationships.add(relKey);
        options.push({
          label: field.relationshipName,
          type: "interface",
          detail: `→ ${field.referenceTo.join(", ")}`,
          boost: 2,
        });
      }
    }
  }

  return options;
}

async function resolveTraversalFields(
  primarySObject: string,
  segments: string[],
  schema: SoqlSchemaProvider,
): Promise<SObjectFieldSummary[] | null> {
  let currentObject = primarySObject;

  for (const segment of segments) {
    const currentSchema = await schema.getSObjectSchema(currentObject);
    if (!currentSchema) return null;

    const relField = currentSchema.fields.find(
      (f) =>
        f.relationshipName !== null &&
        f.relationshipName.toLowerCase() === segment.toLowerCase(),
    );
    if (!relField || relField.referenceTo.length === 0) {
      return null;
    }
    currentObject = relField.referenceTo[0];
  }

  const targetSchema = await schema.getSObjectSchema(currentObject);
  return targetSchema ? targetSchema.fields : null;
}

export async function getSoqlCompletions(
  doc: string,
  pos: number,
  schema: SoqlSchemaProvider | null,
  explicit: boolean,
): Promise<CompletionResult | null> {
  if (isInsideSingleQuotedString(doc, pos)) {
    return null;
  }

  const prefix = doc.slice(0, pos);
  const tokenMatch = prefix.match(/[A-Za-z0-9_.]*$/);
  const token = tokenMatch ? tokenMatch[0] : "";

  if (!explicit && token.length === 0) {
    return null;
  }

  const clause = detectClause(doc, pos);
  const primarySObject = extractPrimarySObject(doc);

  // 1. FROM <SObject>
  if (clause === "from") {
    if (!schema) return null;
    const sobjects = await schema.getSObjects();
    if (sobjects.length === 0) return null;
    return {
      from: pos - token.length,
      options: sobjects.map((s) => ({
        label: s.name,
        type: "class",
        detail: s.custom ? `${s.label} (Custom)` : s.label,
        boost: s.custom ? 1 : 2,
      })),
      validFor: /^[A-Za-z0-9_]*$/,
    };
  }

  // 2. Parent relationship dot traversal (e.g. Account.Owner.Na|)
  if (
    token.includes(".") &&
    (clause === "select" ||
      clause === "where" ||
      clause === "group_by" ||
      clause === "having" ||
      clause === "order_by")
  ) {
    if (!schema || !primarySObject) return null;
    const parts = token.split(".");
    const segments = parts.slice(0, -1).filter((s) => s.length > 0);
    const leafPrefix = parts[parts.length - 1];
    if (segments.length === 0) return null;

    const targetFields = await resolveTraversalFields(
      primarySObject,
      segments,
      schema,
    );
    if (!targetFields || targetFields.length === 0) return null;

    return {
      from: pos - leafPrefix.length,
      options: fieldCompletions(targetFields),
      validFor: /^[A-Za-z0-9_]*$/,
    };
  }

  const wordStart = pos - token.length;

  // 3. Statement start / post-FROM clause transitions
  if (clause === "statement_start") {
    return {
      from: wordStart,
      options: [{ label: "SELECT", type: "keyword", detail: "SOQL clause" }],
      validFor: /^[A-Za-z_]*$/,
    };
  }

  if (clause === "after_from") {
    return {
      from: wordStart,
      options: AFTER_FROM_CLAUSES,
      validFor: /^[A-Za-z_\s]*$/,
    };
  }

  if (clause === "limit_offset") {
    return null;
  }

  // 4. Field-bearing clauses: SELECT, WHERE, GROUP BY, HAVING, ORDER BY
  let fields: Completion[] = [];
  if (schema && primarySObject) {
    const sobjectSchema = await schema.getSObjectSchema(primarySObject);
    if (sobjectSchema) {
      fields = fieldCompletions(sobjectSchema.fields);
    }
  }

  let options: Completion[] = [];
  if (clause === "select") {
    options = [...fields, ...SOQL_FUNCTIONS];
    // Suggest FROM only after a field/expression followed by whitespace (e.g. `SELECT Id fr|`)
    const beforeToken = doc.slice(0, wordStart).trimEnd();
    if (
      beforeToken.length > 0 &&
      !beforeToken.endsWith(",") &&
      !/\bSELECT$/i.test(beforeToken) &&
      !primarySObject
    ) {
      options.push({
        label: "FROM",
        type: "keyword",
        detail: "SOQL clause",
        boost: 0,
      });
    }
  } else if (clause === "where" || clause === "having") {
    options = [...fields, ...WHERE_OPERATORS_AND_LITERALS];
  } else if (clause === "order_by") {
    options = [...fields, ...ORDER_BY_KEYWORDS];
  } else if (clause === "group_by") {
    options = [...fields, ...GROUP_BY_KEYWORDS];
  }

  if (options.length === 0) return null;

  return {
    from: wordStart,
    options,
    validFor: /^[A-Za-z0-9_]*$/,
  };
}

export function createSoqlCompletionSource(
  getProvider: () => SoqlSchemaProvider | null,
): CompletionSource {
  return (context: CompletionContext) => {
    return getSoqlCompletions(
      context.state.doc.toString(),
      context.pos,
      getProvider(),
      context.explicit,
    );
  };
}

/**
 * In-memory per-Org Connection schema cache with in-flight promise deduplication.
 */
export class OrgSchemaCache {
  private sobjectsCache = new Map<string, Promise<SObjectSummary[]>>();
  private describeCache = new Map<string, Promise<SObjectSchema | null>>();

  providerFor(orgConnectionId: string): SoqlSchemaProvider | null {
    if (!orgConnectionId) return null;
    return {
      getSObjects: () => this.getSObjects(orgConnectionId),
      getSObjectSchema: (sobject) =>
        this.getSObjectSchema(orgConnectionId, sobject),
    };
  }

  prefetchOrg(orgConnectionId: string): void {
    if (!orgConnectionId) return;
    void this.getSObjects(orgConnectionId);
  }

  private getSObjects(orgConnectionId: string): Promise<SObjectSummary[]> {
    let pending = this.sobjectsCache.get(orgConnectionId);
    if (!pending) {
      pending = listOrgSObjects(orgConnectionId).catch(() => {
        this.sobjectsCache.delete(orgConnectionId);
        return [];
      });
      this.sobjectsCache.set(orgConnectionId, pending);
    }
    return pending;
  }

  private getSObjectSchema(
    orgConnectionId: string,
    sobject: string,
  ): Promise<SObjectSchema | null> {
    const key = `${orgConnectionId}:${sobject.toLowerCase()}`;
    let pending = this.describeCache.get(key);
    if (!pending) {
      pending = describeOrgSObject(orgConnectionId, sobject).catch(() => {
        this.describeCache.delete(key);
        return null;
      });
      this.describeCache.set(key, pending);
    }
    return pending;
  }
}

import type {
  Completion,
  CompletionContext,
  CompletionResult,
  CompletionSource,
} from "@codemirror/autocomplete";
import { SQLDialect } from "@codemirror/lang-sql";
import type {
  SObjectFieldSummary,
  SObjectSchema,
  SObjectSummary,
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

const makeFnCompletion = (fn: string): Completion => ({
  label: fn,
  type: "function",
  detail: "SOQL function",
  apply: `${fn}()`,
  boost: -1,
});

const SOQL_AGGREGATE_FUNCTIONS: Completion[] = [
  "COUNT",
  "COUNT_DISTINCT",
  "SUM",
  "AVG",
  "MIN",
  "MAX",
].map(makeFnCompletion);

const SOQL_DATE_FUNCTIONS: Completion[] = [
  "CALENDAR_YEAR",
  "CALENDAR_QUARTER",
  "CALENDAR_MONTH",
  "DAY_IN_MONTH",
  "DAY_ONLY",
  "FISCAL_YEAR",
  "FISCAL_QUARTER",
].map(makeFnCompletion);

const SOQL_SELECT_ONLY_FUNCTIONS: Completion[] = [
  "FORMAT",
  "TOLABEL",
  "CONVERTCURRENCY",
].map(makeFnCompletion);

const SOQL_DATE_LITERALS: Completion[] = [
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
].map((lit) => ({
  label: lit,
  type: "constant",
  detail: "SOQL date literal",
  boost: -2,
}));

const SHARED_PREDICATE_OPERATORS: Completion[] = [
  { label: "AND", type: "keyword", detail: "SOQL operator", boost: -1 },
  { label: "OR", type: "keyword", detail: "SOQL operator", boost: -1 },
  { label: "NOT", type: "keyword", detail: "SOQL operator", boost: -1 },
  { label: "IN", type: "keyword", detail: "SOQL operator", boost: -1 },
  { label: "LIKE", type: "keyword", detail: "SOQL operator", boost: -1 },
  { label: "INCLUDES", type: "keyword", detail: "Multi-picklist", boost: -2 },
  { label: "EXCLUDES", type: "keyword", detail: "Multi-picklist", boost: -2 },
  { label: "NULL", type: "keyword", detail: "Literal", boost: -2 },
  { label: "TRUE", type: "keyword", detail: "Boolean", boost: -2 },
  { label: "FALSE", type: "keyword", detail: "Boolean", boost: -2 },
];

const WHERE_KEYWORDS: Completion[] = [
  ...SHARED_PREDICATE_OPERATORS,
  ...SOQL_DATE_LITERALS,
  ...SOQL_DATE_FUNCTIONS,
  { label: "GROUP BY", type: "keyword", detail: "SOQL clause", boost: -3 },
  { label: "ORDER BY", type: "keyword", detail: "SOQL clause", boost: -3 },
  { label: "LIMIT", type: "keyword", detail: "SOQL clause", boost: -3 },
  { label: "OFFSET", type: "keyword", detail: "SOQL clause", boost: -3 },
];

const HAVING_KEYWORDS: Completion[] = [
  ...SHARED_PREDICATE_OPERATORS,
  ...SOQL_AGGREGATE_FUNCTIONS,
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
  ...SOQL_DATE_FUNCTIONS,
  { label: "HAVING", type: "keyword", detail: "SOQL clause", boost: -1 },
  { label: "ORDER BY", type: "keyword", detail: "SOQL clause", boost: -2 },
  { label: "LIMIT", type: "keyword", detail: "SOQL clause", boost: -3 },
  { label: "OFFSET", type: "keyword", detail: "SOQL clause", boost: -3 },
];

/**
 * Guaranteed shared fields exposed on Salesforce's polymorphic `Name` relationship
 * (e.g. `Case.Owner`, `Task.Who`, `Task.What`) without requiring `TYPEOF`.
 */
const POLYMORPHIC_NAME_FIELDS: SObjectFieldSummary[] = [
  {
    name: "Id",
    label: "Record ID",
    fieldType: "id",
    relationshipName: null,
    referenceTo: [],
  },
  {
    name: "Name",
    label: "Name",
    fieldType: "string",
    relationshipName: null,
    referenceTo: [],
  },
  {
    name: "Type",
    label: "SObject Type",
    fieldType: "string",
    relationshipName: null,
    referenceTo: [],
  },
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

const FIELD_BEARING_CLAUSES = new Set<SoqlClause>([
  "select",
  "where",
  "group_by",
  "having",
  "order_by",
]);

const CONTINUATION_KEYWORDS: Record<string, Completion[]> = {
  ORDER: [{ label: "BY", type: "keyword", detail: "SOQL clause" }],
  GROUP: [{ label: "BY", type: "keyword", detail: "SOQL clause" }],
  NULLS: [
    { label: "FIRST", type: "keyword", detail: "Null ordering" },
    { label: "LAST", type: "keyword", detail: "Null ordering" },
  ],
  WITH: [
    { label: "SECURITY_ENFORCED", type: "keyword", detail: "SOQL security" },
    { label: "USER_MODE", type: "keyword", detail: "SOQL security" },
    { label: "SYSTEM_MODE", type: "keyword", detail: "SOQL security" },
  ],
  NOT: [
    { label: "IN", type: "keyword", detail: "SOQL operator" },
    { label: "LIKE", type: "keyword", detail: "SOQL operator" },
  ],
};

interface TopLevelToken {
  text: string;
  end: number;
}

function scanTopLevel(input: string): {
  tokens: TopLevelToken[];
  inStringAtEnd: boolean;
} {
  const tokens: TopLevelToken[] = [];
  let i = 0;
  let depth = 0;
  let inString = false;

  while (i < input.length) {
    const ch = input[i];
    if (inString) {
      if (ch === "\\" && i + 1 < input.length) {
        i += 2;
        continue;
      }
      if (ch === "'") {
        inString = false;
      }
      i++;
      continue;
    }

    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === "'") {
      inString = true;
      i++;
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
      if (depth === 0) {
        tokens.push({ text: ",", end: i + 1 });
      }
      i++;
      continue;
    }

    const start = i;
    while (i < input.length && !/[\s(),']/.test(input[i])) {
      i++;
    }
    if (depth === 0) {
      tokens.push({ text: input.slice(start, i), end: i });
    }
  }

  return { tokens, inStringAtEnd: inString };
}

export function extractPrimarySObject(doc: string): string | null {
  const { tokens } = scanTopLevel(doc);
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].text.toUpperCase() === "FROM") {
      const next = tokens[i + 1];
      if (next && /^[A-Za-z_][A-Za-z0-9_]*$/.test(next.text)) {
        return next.text;
      }
    }
  }
  return null;
}

function detectClause(tokens: TopLevelToken[], pos: number): SoqlClause {
  if (tokens.length === 0) return "statement_start";

  // Only drop the last depth-0 token if the cursor is actively typing that exact token
  // (e.g. `FROM Acc|`), NOT when the cursor is inside parens after a keyword (`WHERE (Acc|`).
  const last = tokens[tokens.length - 1];
  const completed = last.end === pos ? tokens.slice(0, -1) : tokens;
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

function previousCompletedWord(doc: string, wordStart: number): string | null {
  const before = doc.slice(0, wordStart).trimEnd();
  const match = before.match(/([A-Za-z_][A-Za-z0-9_]*)$/);
  return match ? match[1].toUpperCase() : null;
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
        const targetDetail =
          field.referenceTo.length > 1
            ? `→ polymorphic (${field.referenceTo.slice(0, 3).join(", ")}${field.referenceTo.length > 3 ? ", …" : ""})`
            : `→ ${field.referenceTo[0]}`;
        options.push({
          label: field.relationshipName,
          type: "interface",
          detail: targetDetail,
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

  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];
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

    // Polymorphic relationships (e.g. Case.Owner -> [Group, User], Task.Who -> [Contact, Lead])
    // only expose Salesforce's shared Name fields on direct dot traversal without TYPEOF.
    if (relField.referenceTo.length > 1) {
      return i === segments.length - 1 ? POLYMORPHIC_NAME_FIELDS : null;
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
  const prefix = doc.slice(0, pos);
  const { tokens: prefixTokens, inStringAtEnd } = scanTopLevel(prefix);
  if (inStringAtEnd) {
    return null;
  }

  const tokenMatch = prefix.match(/[A-Za-z0-9_.]*$/);
  const token = tokenMatch ? tokenMatch[0] : "";

  if (!explicit && token.length === 0) {
    return null;
  }

  const wordStart = pos - token.length;
  const clause = detectClause(prefixTokens, pos);
  const primarySObject = extractPrimarySObject(doc);

  // 0. Multi-word keyword second-token completion (e.g. `ORDER B|` -> `BY`, `NULLS F|` -> `FIRST`)
  if (!token.includes(".")) {
    const prevWord = previousCompletedWord(doc, wordStart);
    if (prevWord && CONTINUATION_KEYWORDS[prevWord]) {
      return {
        from: wordStart,
        options: CONTINUATION_KEYWORDS[prevWord],
        validFor: /^[A-Za-z_]*$/,
      };
    }
  }

  // 1. FROM <SObject>
  if (clause === "from") {
    if (!schema) return null;
    const sobjects = await schema.getSObjects();
    if (sobjects.length === 0) return null;
    return {
      from: wordStart,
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
  if (token.includes(".") && FIELD_BEARING_CLAUSES.has(clause)) {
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
  switch (clause) {
    case "select": {
      options = [
        ...fields,
        ...SOQL_AGGREGATE_FUNCTIONS,
        ...SOQL_DATE_FUNCTIONS,
        ...SOQL_SELECT_ONLY_FUNCTIONS,
      ];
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
      break;
    }
    case "where":
      options = [...fields, ...WHERE_KEYWORDS];
      break;
    case "having":
      options = [...fields, ...HAVING_KEYWORDS];
      break;
    case "order_by":
      options = [...fields, ...ORDER_BY_KEYWORDS];
      break;
    case "group_by":
      options = [...fields, ...GROUP_BY_KEYWORDS];
      break;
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
  return (context: CompletionContext) =>
    getSoqlCompletions(
      context.state.doc.toString(),
      context.pos,
      getProvider(),
      context.explicit,
    );
}

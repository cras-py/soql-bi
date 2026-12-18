import { describe, expect, it } from "vitest";
import { autocompletion, startCompletion } from "@codemirror/autocomplete";
import { basicSetup } from "codemirror";
import { sql } from "@codemirror/lang-sql";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { SObjectSchema, SObjectSummary } from "./ipc";
import {
  createSoqlCompletionSource,
  getSoqlCompletions,
  SOQL_DIALECT,
  type SoqlSchemaProvider,
} from "./soqlCompletion";

const MOCK_SOBJECTS: SObjectSummary[] = [
  { name: "Account", label: "Account", custom: false },
  { name: "Contact", label: "Contact", custom: false },
  { name: "Opportunity", label: "Opportunity", custom: false },
];

const MOCK_SCHEMAS: Record<string, SObjectSchema> = {
  account: {
    name: "Account",
    fields: [
      {
        name: "Id",
        label: "Account ID",
        fieldType: "id",
        relationshipName: null,
        referenceTo: [],
      },
      {
        name: "Name",
        label: "Account Name",
        fieldType: "string",
        relationshipName: null,
        referenceTo: [],
      },
      {
        name: "Site",
        label: "Account Site",
        fieldType: "string",
        relationshipName: null,
        referenceTo: [],
      },
      {
        name: "ShippingCity",
        label: "Shipping City",
        fieldType: "string",
        relationshipName: null,
        referenceTo: [],
      },
      {
        name: "OwnerId",
        label: "Owner ID",
        fieldType: "reference",
        relationshipName: "Owner",
        referenceTo: ["User"],
      },
    ],
  },
  opportunity: {
    name: "Opportunity",
    fields: [
      {
        name: "Id",
        label: "Opportunity ID",
        fieldType: "id",
        relationshipName: null,
        referenceTo: [],
      },
      {
        name: "Amount",
        label: "Amount",
        fieldType: "currency",
        relationshipName: null,
        referenceTo: [],
      },
      {
        name: "StageName",
        label: "Stage",
        fieldType: "picklist",
        relationshipName: null,
        referenceTo: [],
      },
      {
        name: "AccountId",
        label: "Account ID",
        fieldType: "reference",
        relationshipName: "Account",
        referenceTo: ["Account"],
      },
    ],
  },
  user: {
    name: "User",
    fields: [
      {
        name: "Name",
        label: "Full Name",
        fieldType: "string",
        relationshipName: null,
        referenceTo: [],
      },
      {
        name: "Email",
        label: "Email",
        fieldType: "email",
        relationshipName: null,
        referenceTo: [],
      },
    ],
  },
  case: {
    name: "Case",
    fields: [
      {
        name: "Id",
        label: "Case ID",
        fieldType: "id",
        relationshipName: null,
        referenceTo: [],
      },
      {
        name: "OwnerId",
        label: "Owner ID",
        fieldType: "reference",
        relationshipName: "Owner",
        referenceTo: ["Group", "User"],
      },
    ],
  },
  group: {
    name: "Group",
    fields: [
      {
        name: "DeveloperName",
        label: "Developer Name",
        fieldType: "string",
        relationshipName: null,
        referenceTo: [],
      },
    ],
  },
};

const schemaProvider: SoqlSchemaProvider = {
  getSObjects: async () => MOCK_SOBJECTS,
  getSObjectSchema: async (name) => MOCK_SCHEMAS[name.toLowerCase()] ?? null,
};

const FORBIDDEN_ANSI_KEYWORDS = [
  "savepoint",
  "schema",
  "scroll",
  "search",
  "second",
  "section",
  "session",
  "create",
  "drop",
  "alter",
  "truncate",
  "grant",
  "revoke",
];

describe("SOQL-only & org schema-aware completions", () => {
  it("suggests real Account fields and never ANSI SQL keywords inside SELECT before FROM Account", async () => {
    const doc = "SELECT Id, Name, s FROM Account";
    const pos = doc.indexOf(", s") + 3; // right after 's'

    const result = await getSoqlCompletions(doc, pos, schemaProvider, false);
    expect(result).not.toBeNull();

    const labels = result!.options.map((o) => o.label);
    const lowerLabels = labels.map((l) => l.toLowerCase());

    expect(labels).toContain("Site");
    expect(labels).toContain("ShippingCity");
    expect(labels).toContain("Owner");
    for (const forbidden of FORBIDDEN_ANSI_KEYWORDS) {
      expect(lowerLabels).not.toContain(forbidden);
    }
  });

  it("suggests only queryable SObjects after FROM", async () => {
    const doc = "SELECT Id FROM Acc";
    const result = await getSoqlCompletions(
      doc,
      doc.length,
      schemaProvider,
      false,
    );
    expect(result).not.toBeNull();

    const labels = result!.options.map((o) => o.label);
    expect(labels).toEqual(["Account", "Contact", "Opportunity"]);
  });

  it("resolves multi-hop parent relationship traversals (Account.Owner.)", async () => {
    const doc = "SELECT Id, Account.Owner. FROM Opportunity";
    const pos = doc.indexOf("Account.Owner.") + "Account.Owner.".length;

    const result = await getSoqlCompletions(doc, pos, schemaProvider, false);
    expect(result).not.toBeNull();
    expect(result!.from).toBe(pos);

    const labels = result!.options.map((o) => o.label);
    expect(labels).toContain("Name");
    expect(labels).toContain("Email");
    expect(labels).not.toContain("Amount");
    expect(labels).not.toContain("ShippingCity");
  });

  it("suggests fields and SOQL date literals/operators in WHERE and ORDER BY", async () => {
    const whereDoc = "SELECT Id FROM Opportunity WHERE ";
    const whereRes = await getSoqlCompletions(
      whereDoc,
      whereDoc.length,
      schemaProvider,
      true,
    );
    const whereLabels = whereRes!.options.map((o) => o.label);
    expect(whereLabels).toContain("StageName");
    expect(whereLabels).toContain("Amount");
    expect(whereLabels).toContain("TODAY");
    expect(whereLabels).toContain("LAST_N_DAYS:");

    const orderDoc = "SELECT Id FROM Opportunity ORDER BY ";
    const orderRes = await getSoqlCompletions(
      orderDoc,
      orderDoc.length,
      schemaProvider,
      true,
    );
    const orderLabels = orderRes!.options.map((o) => o.label);
    expect(orderLabels).toContain("Amount");
    expect(orderLabels).toContain("ASC");
    expect(orderLabels).toContain("DESC");
    expect(orderLabels).toContain("NULLS LAST");
  });

  it("falls back to SOQL-only keywords when no Org Connection is selected and suppresses completions inside string literals", async () => {
    const doc = "SELECT Id, s FROM Account";
    const pos = doc.indexOf(", s") + 3;
    const noOrgRes = await getSoqlCompletions(doc, pos, null, false);
    const lowerLabels = (noOrgRes?.options ?? []).map((o) =>
      o.label.toLowerCase(),
    );
    for (const forbidden of FORBIDDEN_ANSI_KEYWORDS) {
      expect(lowerLabels).not.toContain(forbidden);
    }

    const inString = "SELECT Id FROM Account WHERE Name = 'Acme";
    const stringRes = await getSoqlCompletions(
      inString,
      inString.length,
      schemaProvider,
      true,
    );
    expect(stringRes).toBeNull();
  });

  it("CodeMirror EditorView with basicSetup + SOQL_DIALECT + override never suggests ANSI SQL keywords", async () => {
    const parent = document.createElement("div");
    document.body.appendChild(parent);
    const doc = "SELECT Id, Name, s FROM Account";
    const pos = doc.indexOf(", s") + 3;

    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc,
        selection: { anchor: pos },
        extensions: [
          basicSetup,
          sql({ dialect: SOQL_DIALECT }),
          autocompletion({
            override: [createSoqlCompletionSource(() => schemaProvider)],
            activateOnTyping: true,
          }),
        ],
      }),
    });

    startCompletion(view);
    await new Promise((r) => setTimeout(r, 50));

    const tooltip = document.querySelector(".cm-tooltip-autocomplete");
    expect(tooltip).not.toBeNull();
    const text = tooltip!.textContent ?? "";
    expect(text).toContain("Site");
    expect(text).toContain("ShippingCity");
    expect(text.toLowerCase()).not.toContain("savepoint");
    expect(text.toLowerCase()).not.toContain("schema");
    expect(text.toLowerCase()).not.toContain("scroll");

    view.destroy();
    parent.remove();
  });

  it("handles parenthesized WHERE expressions, HAVING aggregates, multi-word continuations, and polymorphic lookups", async () => {
    // 1. Parenthesized WHERE expression + dot traversal
    const parenDoc = "SELECT Id FROM Opportunity WHERE (Account.";
    const parenRes = await getSoqlCompletions(
      parenDoc,
      parenDoc.length,
      schemaProvider,
      false,
    );
    expect(parenRes?.options.map((o) => o.label)).toContain("ShippingCity");

    // 2. HAVING suggests aggregate functions and never GROUP BY
    const havingDoc =
      "SELECT StageName, COUNT(Id) FROM Opportunity GROUP BY StageName HAVING ";
    const havingRes = await getSoqlCompletions(
      havingDoc,
      havingDoc.length,
      schemaProvider,
      true,
    );
    const havingLabels = havingRes!.options.map((o) => o.label);
    expect(havingLabels).toContain("COUNT");
    expect(havingLabels).toContain("SUM");
    expect(havingLabels).not.toContain("GROUP BY");

    // 3. Multi-word keyword continuation (`ORDER B|` -> `BY`, not `ORDER BY`)
    const orderByDoc = "SELECT Id FROM Account ORDER B";
    const orderByRes = await getSoqlCompletions(
      orderByDoc,
      orderByDoc.length,
      schemaProvider,
      false,
    );
    expect(orderByRes?.options.map((o) => o.label)).toEqual(["BY"]);

    // 4. Polymorphic relationship (`Case.Owner.` -> only shared Name fields, not Group-only DeveloperName)
    const polyDoc = "SELECT Id, Owner. FROM Case";
    const polyPos = polyDoc.indexOf("Owner.") + "Owner.".length;
    const polyRes = await getSoqlCompletions(
      polyDoc,
      polyPos,
      schemaProvider,
      false,
    );
    const polyLabels = polyRes!.options.map((o) => o.label);
    expect(polyLabels).toEqual(["Id", "Name", "Type"]);
    expect(polyLabels).not.toContain("DeveloperName");
  });
});

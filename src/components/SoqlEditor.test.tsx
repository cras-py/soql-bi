import { fireEvent, render, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  completionStatus,
  selectedCompletion,
  startCompletion,
} from "@codemirror/autocomplete";
import { EditorView } from "@codemirror/view";
import { SoqlEditor } from "./SoqlEditor";
import type { SoqlSchemaProvider } from "../lib/soqlCompletion";

const schemaProvider: SoqlSchemaProvider = {
  getSObjects: async () => [
    { name: "Account", label: "Account", custom: false },
  ],
  getSObjectSchema: async () => ({
    name: "Account",
    fields: [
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
    ],
  }),
};

describe("SoqlEditor keyboard shortcuts", () => {
  it("uses Tab (not Enter) to accept an arrow-selected completion and F5 to run", async () => {
    let currentDoc = "SELECT Id, s FROM Account";
    const onRun = vi.fn();

    const { container } = render(
      <SoqlEditor
        value={currentDoc}
        onChange={(next) => {
          currentDoc = next;
        }}
        onRunShortcut={onRun}
        schemaProvider={schemaProvider}
      />,
    );

    const cmEditor = container.querySelector(".cm-editor") as HTMLElement;
    const cmContent = container.querySelector(".cm-content") as HTMLElement;
    const view = EditorView.findFromDOM(cmEditor)!;
    expect(view).not.toBeNull();

    // Focus editor, place cursor after `s`, and open completions
    view.focus();
    const pos = currentDoc.indexOf(", s") + 3;
    view.dispatch({ selection: { anchor: pos } });
    startCompletion(view);
    await waitFor(() => expect(completionStatus(view.state)).toBe("active"));

    // ArrowDown moves selection to the second option, then Tab accepts it
    const firstSelected = selectedCompletion(view.state)?.label;
    fireEvent.keyDown(cmContent, { key: "ArrowDown", keyCode: 40 });
    const secondSelected = selectedCompletion(view.state)?.label;
    expect(secondSelected).toBeDefined();
    expect(secondSelected).not.toBe(firstSelected);

    fireEvent.keyDown(cmContent, { key: "Tab", keyCode: 9 });
    expect(view.state.doc.toString()).toBe(
      `SELECT Id, ${secondSelected} FROM Account`,
    );

    // Open completions again and press Enter — should insert newline, NOT accept completion
    const beforeEnter = "SELECT Id, s FROM Account";
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: beforeEnter },
      selection: { anchor: beforeEnter.indexOf(", s") + 3 },
    });
    currentDoc = beforeEnter;
    startCompletion(view);
    await waitFor(() => expect(completionStatus(view.state)).toBe("active"));

    fireEvent.keyDown(cmContent, { key: "Enter", keyCode: 13 });
    expect(view.state.doc.toString()).toContain("\n");
    expect(view.state.doc.toString()).not.toContain("ShippingCity");
    expect(view.state.doc.toString()).not.toContain("Site");

    // F5 triggers query execution
    fireEvent.keyDown(cmContent, { key: "F5", keyCode: 116 });
    expect(onRun).toHaveBeenCalledTimes(1);
  });
});

import { useEffect, useRef } from "react";
import { autocompletion } from "@codemirror/autocomplete";
import { basicSetup } from "codemirror";
import { sql } from "@codemirror/lang-sql";
import { oneDark } from "@codemirror/theme-one-dark";
import { EditorState, Prec } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import {
  createSoqlCompletionSource,
  SOQL_DIALECT,
  type SoqlSchemaProvider,
} from "../lib/soqlCompletion";

interface SoqlEditorProps {
  value: string;
  onChange: (value: string) => void;
  onRunShortcut?: () => void;
  schemaProvider?: SoqlSchemaProvider | null;
}

export function SoqlEditor({
  value,
  onChange,
  onRunShortcut,
  schemaProvider = null,
}: SoqlEditorProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const onRunRef = useRef(onRunShortcut);
  const schemaProviderRef = useRef<SoqlSchemaProvider | null>(schemaProvider);

  onChangeRef.current = onChange;
  onRunRef.current = onRunShortcut;
  schemaProviderRef.current = schemaProvider;

  useEffect(() => {
    const parent = containerRef.current;
    if (!parent) return;

    const runKeymap = Prec.highest(
      keymap.of([
        {
          key: "Mod-Enter",
          run: () => {
            onRunRef.current?.();
            return true;
          },
        },
      ]),
    );

    const soqlCompletion = createSoqlCompletionSource(
      () => schemaProviderRef.current,
    );

    const state = EditorState.create({
      doc: value,
      extensions: [
        runKeymap,
        basicSetup,
        sql({ dialect: SOQL_DIALECT }),
        autocompletion({
          override: [soqlCompletion],
          activateOnTyping: true,
        }),
        oneDark,
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            onChangeRef.current(update.state.doc.toString());
          }
        }),
        EditorView.theme({
          "&": {
            fontSize: "13px",
            height: "100%",
          },
          ".cm-scroller": {
            overflow: "auto",
            fontFamily:
              'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace',
          },
        }),
      ],
    });

    const view = new EditorView({ state, parent });
    viewRef.current = view;

    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // Mount CodeMirror once; external value changes sync via the effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current !== value) {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value },
      });
    }
  }, [value]);

  return (
    <div
      ref={containerRef}
      aria-label="SOQL Query Editor"
      className="h-44 overflow-hidden rounded-lg border border-slate-800 bg-[#282c34]"
    />
  );
}

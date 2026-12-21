import { useEffect, useRef } from "react";
import {
  acceptCompletion,
  autocompletion,
  closeCompletion,
  completionKeymap,
  completionStatus,
  type CompletionSource,
} from "@codemirror/autocomplete";
import { insertNewlineAndIndent } from "@codemirror/commands";
import { basicSetup } from "codemirror";
import { sql, type SQLDialect } from "@codemirror/lang-sql";
import { oneDark } from "@codemirror/theme-one-dark";
import { EditorState, Prec } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";

interface CodeMirrorSqlEditorProps {
  value: string;
  onChange: (value: string) => void;
  onRunShortcut?: () => void;
  ariaLabel: string;
  dialect?: SQLDialect;
  completionSource: CompletionSource;
  heightClassName?: string;
}

const COMPLETION_KEYMAP = [
  ...completionKeymap.filter((binding) => binding.key !== "Enter"),
  { key: "Tab", run: acceptCompletion },
];

export function CodeMirrorSqlEditor({
  value,
  onChange,
  onRunShortcut,
  ariaLabel,
  dialect,
  completionSource,
  heightClassName = "h-44",
}: CodeMirrorSqlEditorProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const onRunRef = useRef(onRunShortcut);
  const completionSourceRef = useRef(completionSource);

  onChangeRef.current = onChange;
  onRunRef.current = onRunShortcut;
  completionSourceRef.current = completionSource;

  useEffect(() => {
    const parent = containerRef.current;
    if (!parent) return;

    const editorKeymap = Prec.highest(
      keymap.of([
        ...COMPLETION_KEYMAP,
        {
          key: "Enter",
          run: (view) => {
            if (completionStatus(view.state) !== null) {
              closeCompletion(view);
              return insertNewlineAndIndent(view);
            }
            return false;
          },
        },
        {
          key: "F5",
          preventDefault: true,
          run: () => {
            onRunRef.current?.();
            return true;
          },
        },
        {
          key: "Mod-Enter",
          run: () => {
            onRunRef.current?.();
            return true;
          },
        },
      ]),
    );

    const state = EditorState.create({
      doc: value,
      extensions: [
        editorKeymap,
        basicSetup,
        dialect ? sql({ dialect }) : sql(),
        autocompletion({
          defaultKeymap: false,
          override: [(ctx) => completionSourceRef.current(ctx)],
          activateOnTyping: true,
          interactionDelay: 0,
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
      aria-label={ariaLabel}
      className={`${heightClassName} overflow-hidden rounded-lg border border-slate-800 bg-[#282c34]`}
    />
  );
}

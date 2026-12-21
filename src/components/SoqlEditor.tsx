import { useMemo, useRef } from "react";
import { CodeMirrorSqlEditor } from "./CodeMirrorSqlEditor";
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
  const schemaProviderRef = useRef<SoqlSchemaProvider | null>(schemaProvider);
  schemaProviderRef.current = schemaProvider;

  const completionSource = useMemo(
    () => createSoqlCompletionSource(() => schemaProviderRef.current),
    [],
  );

  return (
    <CodeMirrorSqlEditor
      value={value}
      onChange={onChange}
      onRunShortcut={onRunShortcut}
      ariaLabel="SOQL Query Editor"
      dialect={SOQL_DIALECT}
      completionSource={completionSource}
    />
  );
}

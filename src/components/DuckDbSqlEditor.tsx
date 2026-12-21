import { useMemo, useRef } from "react";
import { CodeMirrorSqlEditor } from "./CodeMirrorSqlEditor";
import { createDuckDbSqlCompletionSource } from "../lib/duckdbSqlCompletion";
import type { DatasetSummary } from "../lib/ipc";

interface DuckDbSqlEditorProps {
  value: string;
  datasets: DatasetSummary[];
  onChange: (value: string) => void;
  onRunShortcut?: () => void;
}

export function DuckDbSqlEditor({
  value,
  datasets,
  onChange,
  onRunShortcut,
}: DuckDbSqlEditorProps) {
  const datasetsRef = useRef<DatasetSummary[]>(datasets);
  datasetsRef.current = datasets;

  const completionSource = useMemo(
    () => createDuckDbSqlCompletionSource(() => datasetsRef.current),
    [],
  );

  return (
    <CodeMirrorSqlEditor
      value={value}
      onChange={onChange}
      onRunShortcut={onRunShortcut}
      ariaLabel="Derived Table SQL Editor"
      completionSource={completionSource}
    />
  );
}

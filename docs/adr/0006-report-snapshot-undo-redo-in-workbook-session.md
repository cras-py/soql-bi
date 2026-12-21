# Bounded Report-snapshot Undo/Redo in WorkbookSession

**Report** authoring mutations (**Reports**, **Pages**, **Visuals**, layouts, **Visual Filters**, and **Slicers**) are persisted in Rust's `WorkbookSession` and mirrored in React state. Rather than maintaining a parallel frontend-only undo stack that can drift from Rust state, we keep a bounded 50-step snapshot stack of `Vec<Report>` inside `WorkbookSession` exposed via `undo_report_change` and `redo_report_change`, while keeping **Query** and **Data Model** refreshes outside the undo history.

## Considered Options

- **Frontend-only command/replay stack in React**: avoids adding IPC commands, rejected because undoing deletions, reorders, or compound edits by replaying inverse Tauri calls risks state desynchronization, duplicate IDs, and partial failures.
- **Full-Workbook undo including Queries and Derived Tables**: covers every action in the app, rejected because undoing a **Query** refresh or **Derived Table** materialization would require snapshotting or re-executing multi-megabyte DuckDB **Datasets** and **Derived Tables**.

## Consequences

- Every **Report** mutation is atomically undoable and redoable with guaranteed Rust/React consistency; opening or creating a **Workbook** clears the stack cleanly.
- Interactive drags or text edits must commit on pointer release / blur rather than every keystroke or pixel movement so the 50-step history remains meaningful.

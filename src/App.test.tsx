import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { App } from "./App";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

const invokeMock = vi.mocked(invoke);

describe("App shell", () => {
  beforeEach(() => {
    invokeMock.mockReset();
  });

  it("displays the embedded DuckDB engine version returned over Tauri IPC", async () => {
    invokeMock.mockResolvedValueOnce({
      appVersion: "0.1.0",
      duckdbVersion: "v1.2.1",
      ready: true,
    });

    render(<App />);

    expect(await screen.findByText(/v1\.2\.1/)).toBeInTheDocument();
    expect(screen.getByText(/ready/i)).toBeInTheDocument();
    expect(invokeMock).toHaveBeenCalledWith("get_engine_health");
  });

  it("displays an error message when the analytical engine health check fails", async () => {
    invokeMock.mockRejectedValueOnce(new Error("engine offline"));

    render(<App />);

    expect(await screen.findByRole("alert")).toHaveTextContent(/engine offline/i);
  });
});

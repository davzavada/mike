import { describe, expect, it, vi } from "vitest";

import { TOOLS } from "../tools/toolSchemas";
import { runToolCalls } from "../tools/toolDispatcher";

async function callDeadlineTool(args: Record<string, unknown>) {
  const result = await runToolCalls(
    [
      {
        id: "deadline-1",
        function: {
          name: "calculate_czech_deadline",
          arguments: JSON.stringify(args),
        },
      },
    ],
    new Map(),
    "user-1",
    {} as never,
    vi.fn(),
  );
  const message = (
    result.toolResults as Array<{ tool_call_id?: string; content?: unknown }>
  ).find((entry) => entry.tool_call_id === "deadline-1");
  return JSON.parse(String(message?.content));
}

describe("calculate_czech_deadline", () => {
  it("is offered to the assistant", () => {
    expect(
      TOOLS.some((tool) => tool.function.name === "calculate_czech_deadline"),
    ).toBe(true);
  });

  it("returns the end date with its steps", async () => {
    const result = await callDeadlineTool({
      event_date: "2026-11-13",
      count: 15,
      unit: "days",
    });
    expect(result.end_date).toBe("2026-11-30");
    expect(result.end_date_czech).toBe("pondělí 30. 11. 2026");
    expect(result.steps.length).toBeGreaterThan(1);
  });

  it("applies deemed delivery to a data box first", async () => {
    const result = await callDeadlineTool({
      deemed_delivery: { channel: "data_box", available_on: "2026-04-23" },
      count: 15,
      unit: "days",
    });
    expect(result.trigger_date).toBe("2026-05-04");
    expect(result.end_date).toBe("2026-05-19");
  });

  it("returns the input problem instead of a date", async () => {
    const result = await callDeadlineTool({
      event_date: "2026-02-30",
      count: 15,
      unit: "days",
    });
    expect(result).toEqual({
      error: "event_date must be a real date as YYYY-MM-DD.",
    });
  });
});

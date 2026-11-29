import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  resetInterfaceLanguage,
  saveInterfaceLanguage,
} from "@/app/lib/i18n/interfaceLanguage";
import { HistoryDatePicker } from "./HistoryDatePicker";

vi.mock("@/app/lib/i18n/cs.json", () => ({ default: {} }));

afterEach(() => {
  window.localStorage.clear();
  resetInterfaceLanguage();
});

async function openCalendar() {
  render(
    <HistoryDatePicker
      id="from"
      label="From"
      value="2026-02-13"
      max="2026-11-28"
      disabled={false}
      onChange={() => {}}
    />,
  );
  await userEvent.click(screen.getByRole("button", { name: "From calendar" }));
  return screen.getByRole("dialog", { name: "From calendar" });
}

describe("HistoryDatePicker", () => {
  it("names days in English as the interface is written", async () => {
    const calendar = await openCalendar();
    expect(calendar).toHaveTextContent("Fr");
    expect(
      screen.getByRole("button", { name: /Friday, February 13th, 2026/ }),
    ).toBeInTheDocument();
  });

  it("names days in Czech when the interface is Czech", async () => {
    saveInterfaceLanguage("cs");
    await openCalendar();
    expect(
      screen.getByRole("button", { name: /pátek, 13. února 2026/ }),
    ).toBeInTheDocument();
  });
});

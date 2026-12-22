import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it } from "vitest";
import {
    getWordSavePreference,
    resetWordSavePreference,
} from "@/app/lib/wordSavePreference";
import { WordDocumentsSection } from "./WordDocumentsSection";

beforeEach(() => {
    window.localStorage.clear();
    resetWordSavePreference();
});

it("saves into the same version until told otherwise", async () => {
    const user = userEvent.setup();
    render(<WordDocumentsSection />);
    expect(getWordSavePreference()).toBe("same-version");
    await user.click(screen.getByRole("button", { name: /Double click on a document/ }));
    await user.click(
        await screen.findByRole("menuitemradio", { name: /Create a new version/ }),
    );
    expect(getWordSavePreference()).toBe("new-version");
    expect(window.localStorage.getItem("mike.wordSave")).toBe("new-version");
});

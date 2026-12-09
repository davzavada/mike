"use client";

import { useMemo, useState } from "react";
import { Check } from "lucide-react";
import { FormTextInput } from "@/app/components/ui/form-field";
import type { InfosoudCourt } from "@/app/components/shared/types";
import { cn } from "@/app/lib/utils";

/** Lower case, without diacritics: "Břeclavi" is found by "breclav". */
function fold(text: string): string {
    return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

const SHOWN = 6;

/**
 * Choosing one court out of about a hundred: type a part of its name and
 * pick from the few that match.
 */
export function CourtPicker({
    id,
    courts,
    value,
    onChange,
    disabled = false,
}: {
    id: string;
    courts: readonly InfosoudCourt[];
    /** The chosen court's code, or "". */
    value: string;
    onChange: (code: string) => void;
    disabled?: boolean;
}) {
    const chosen = courts.find((court) => court.code === value) ?? null;
    const [query, setQuery] = useState("");
    const matches = useMemo(() => {
        const words = fold(query).split(/\s+/).filter(Boolean);
        if (words.length === 0) return courts.slice(0, SHOWN);
        return courts
            .filter((court) => {
                const name = fold(court.name);
                return words.every((word) => name.includes(word));
            })
            .slice(0, SHOWN);
    }, [courts, query]);

    return (
        <div>
            <FormTextInput
                id={id}
                role="combobox"
                aria-expanded={!chosen}
                aria-controls={`${id}-list`}
                aria-autocomplete="list"
                autoComplete="off"
                value={chosen ? chosen.name : query}
                onChange={(event) => {
                    setQuery(event.target.value);
                    if (chosen) onChange("");
                }}
                onKeyDown={(event) => {
                    if (event.key === "Enter" && !chosen && matches.length === 1) {
                        event.preventDefault();
                        onChange(matches[0].code);
                    }
                }}
                placeholder="Search courts..."
                disabled={disabled}
            />
            {!chosen && (
                <ul id={`${id}-list`} role="listbox" aria-label="Courts" className="mt-1 flex flex-col">
                    {matches.length === 0 ? (
                        <li className="px-3 py-1.5 text-xs text-gray-400">No court matches</li>
                    ) : (
                        matches.map((court) => (
                            <li key={court.code} role="option" aria-selected={false}>
                                <button
                                    type="button"
                                    disabled={disabled}
                                    onClick={() => onChange(court.code)}
                                    className={cn(
                                        "flex w-full items-center gap-2 rounded-lg px-3 py-1.5 text-left text-sm text-gray-700 transition-colors hover:bg-gray-100/80",
                                        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                                    )}
                                >
                                    {court.name}
                                </button>
                            </li>
                        ))
                    )}
                </ul>
            )}
            {chosen && (
                <p className="mt-1 flex items-center gap-1 px-1 text-xs text-gray-500">
                    <Check aria-hidden="true" className="h-3 w-3" />
                    <span>Court chosen</span>
                </p>
            )}
        </div>
    );
}

import { cn } from "@/app/lib/utils";

// A heading, then paragraphs of uneven lines, as a first page usually opens.
const LINES = [
    "h-4 w-2/5",
    "mt-4 w-full",
    "w-11/12",
    "w-full",
    "w-3/4",
    "mt-4 w-full",
    "w-10/12",
    "w-full",
    "w-11/12",
    "w-1/2",
    "mt-4 w-full",
    "w-full",
    "w-9/12",
    "w-11/12",
    "w-2/3",
];

/**
 * Holds the place of a document while its bytes arrive and its first page is
 * laid out. Paged documents get a sheet on the canvas, cut off at the panel's
 * edge; `sheet={false}` draws only the lines, for text that sits directly on
 * the panel.
 */
export function DocumentLoadingSkeleton({
    className,
    sheet = true,
}: {
    className?: string;
    sheet?: boolean;
}) {
    return (
        <div
            role="status"
            aria-label="Loading document"
            className={cn(
                "flex h-full min-h-0 justify-center overflow-hidden",
                sheet ? "px-3 pt-5" : "p-5",
                className,
            )}
        >
            <div
                aria-hidden="true"
                className={cn(
                    "flex h-full w-full flex-col gap-3",
                    sheet &&
                        "max-w-[816px] rounded-t-sm bg-white px-[9%] pt-[10%] shadow-sm",
                )}
            >
                {LINES.map((line, index) => (
                    <div
                        key={index}
                        className={cn(
                            "h-3 shrink-0 animate-pulse rounded bg-gray-200 motion-reduce:animate-none",
                            line,
                        )}
                    />
                ))}
            </div>
        </div>
    );
}

const CELL_WIDTHS = ["w-16", "w-10", "w-20", "w-12", "w-14"];

/** The same wait for a workbook: a header row and a grid of cells. */
export function SpreadsheetLoadingSkeleton() {
    return (
        <div
            role="status"
            aria-label="Loading document"
            className="h-full overflow-hidden"
        >
            <div aria-hidden="true">
                {Array.from({ length: 24 }, (_, row) => (
                    <div
                        key={row}
                        className={cn(
                            "flex h-7 items-center border-b border-gray-100",
                            row === 0 && "bg-gray-50",
                        )}
                    >
                        <div className="h-full w-10 shrink-0 border-r border-gray-100 bg-gray-50" />
                        {Array.from({ length: 12 }, (_, column) => (
                            <div
                                key={column}
                                className="flex h-full w-28 shrink-0 items-center border-r border-gray-100 px-2"
                            >
                                {row > 0 && (
                                    <div
                                        className={cn(
                                            "h-2.5 animate-pulse rounded bg-gray-200 motion-reduce:animate-none",
                                            CELL_WIDTHS[
                                                (row * 3 + column * 2) %
                                                    CELL_WIDTHS.length
                                            ],
                                        )}
                                    />
                                )}
                            </div>
                        ))}
                    </div>
                ))}
            </div>
        </div>
    );
}

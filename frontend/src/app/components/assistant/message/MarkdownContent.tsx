import { memo, type RefObject, type ComponentProps } from "react";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import remarkMath from "remark-math";
import remarkGfm from "remark-gfm";
import rehypeKatex from "rehype-katex";
import "katex/dist/katex.min.css";
import type {
    AssistantEvent,
    Citation,
    PanelDocument,
} from "../../shared/types";
import { CitationPillUI, EXCERPT_SOURCE_PROPS } from "@mike/ui";
import { withoutMarkdownNode } from "./messageStyles";
import { citationTooltip } from "./CitationSources";
import {
    citationVerificationAriaLabel,
    citationVerificationPillClassName,
} from "./citationVerification";
import { internalCaseHref } from "./citationUtils";

function isSameOrigin(url: string): boolean {
    if (typeof window === "undefined") return false;
    try {
        return (
            new URL(url, window.location.href).origin === window.location.origin
        );
    } catch {
        return false;
    }
}

function MarkdownContentImpl({
    text,
    inlineCitationTargets,
    caseCitations,
    caseDocuments,
    activeCitation,
    onCitationClick,
    onCaseClick,
    divRef,
    excerptSource = false,
}: {
    /** Lets a reader highlight this text to quote it in the composer. */
    excerptSource?: boolean;
    text: string;
    inlineCitationTargets: Citation[];
    caseCitations: Map<
        string,
        Extract<AssistantEvent, { type: "case_citation" }>
    >;
    caseDocuments: Map<number, PanelDocument>;
    activeCitation?: Citation | null;
    onCitationClick?: (c: Citation) => void;
    onCaseClick?: (
        c: Extract<AssistantEvent, { type: "case_citation" }>,
    ) => void;
    divRef?: RefObject<HTMLDivElement | null>;
}) {
    function findCaseCitation(href: string) {
        return caseCitations.get(internalCaseHref(href) ?? "");
    }

    return (
        <div
            ref={divRef}
            {...(excerptSource ? EXCERPT_SOURCE_PROPS : {})}
            className="chat-prose mb-3 max-w-none font-serif text-gray-900"
        >
            <ReactMarkdown
                remarkPlugins={[
                    [remarkMath, { singleDollarTextMath: false }],
                    remarkGfm,
                ]}
                rehypePlugins={[rehypeKatex]}
                urlTransform={(url) =>
                    /^us-case-\d+$/.test(url) ? url : defaultUrlTransform(url)
                }
                components={{
                    pre: (props) => (
                        <pre
                            className="max-w-full overflow-x-auto"
                            {...withoutMarkdownNode(props)}
                        />
                    ),
                    table: (props) => (
                        <div className="chat-prose-block overflow-x-auto rounded-lg">
                            <table
                                className="min-w-full divide-y divide-gray-300 overflow-hidden"
                                {...withoutMarkdownNode(props)}
                            />
                        </div>
                    ),
                    thead: (props) => (
                        <thead
                            className="bg-gray-100"
                            {...withoutMarkdownNode(props)}
                        />
                    ),
                    tbody: (props) => (
                        <tbody
                            className="divide-y divide-gray-200"
                            {...withoutMarkdownNode(props)}
                        />
                    ),
                    tr: (props) => <tr {...withoutMarkdownNode(props)} />,
                    th: (props) => (
                        <th
                            className="px-3 py-2 text-left text-xs font-semibold text-gray-900"
                            {...withoutMarkdownNode(props)}
                        />
                    ),
                    td: (props) => (
                        <td
                            className="whitespace-normal px-3 py-2 text-xs leading-5 text-gray-900"
                            {...withoutMarkdownNode(props)}
                        />
                    ),
                    h1: (props) => (
                        <h1
                            className="font-serif"
                            {...withoutMarkdownNode(props)}
                        />
                    ),
                    h2: (props) => (
                        <h2
                            className="font-serif"
                            {...withoutMarkdownNode(props)}
                        />
                    ),
                    h3: (props) => (
                        <h3
                            {...withoutMarkdownNode(props)}
                        />
                    ),
                    h4: (props) => (
                        <h4
                            {...withoutMarkdownNode(props)}
                        />
                    ),
                    h5: (props) => (
                        <h5
                            {...withoutMarkdownNode(props)}
                        />
                    ),
                    h6: (props) => (
                        <h6
                            className="text-gray-700"
                            {...withoutMarkdownNode(props)}
                        />
                    ),
                    p: ({ node, ...props }) => {
                        const parent =
                            node && typeof node === "object" && "parent" in node
                                ? (node as { parent?: { type?: string } })
                                      .parent
                                : undefined;
                        if (parent?.type === "listItem") {
                            return (
                                <p
                                    className="inline"
                                    {...props}
                                />
                            );
                        }
                        return <p {...props} />;
                    },
                    ul: (props) => (
                        <ul
                            {...withoutMarkdownNode(props)}
                        />
                    ),
                    ol: (props) => (
                        <ol
                            {...withoutMarkdownNode(props)}
                        />
                    ),
                    li: (props) => (
                        <li
                            {...withoutMarkdownNode(props)}
                        />
                    ),
                    strong: (props) => (
                        <strong
                            {...withoutMarkdownNode(props)}
                        />
                    ),
                    em: (props) => (
                        <em
                            className="italic"
                            {...withoutMarkdownNode(props)}
                        />
                    ),
                    code: (props) => {
                        const { children, ...codeProps } =
                            withoutMarkdownNode(props);
                        const text = String(children);
                        const citMatch = text.match(/^§(\d+)§$/);
                        if (citMatch) {
                            const idx = parseInt(citMatch[1]);
                            const annotation = inlineCitationTargets[idx];
                            if (annotation) {
                                const tooltipText = citationTooltip(annotation);
                                return (
                                    <CitationPillUI
                                        active={activeCitation === annotation}
                                        onClick={() =>
                                            onCitationClick?.(annotation)
                                        }
                                        data-citation-ref={annotation.ref}
                                        className={`${citationVerificationPillClassName(annotation)} mx-0.5 align-super`}
                                        aria-label={citationVerificationAriaLabel(
                                            annotation,
                                        )}
                                        title={tooltipText}
                                    >
                                        {annotation.ref}
                                    </CitationPillUI>
                                );
                            }
                        }
                        return (
                            <code
                                className="bg-gray-100 px-1.5 py-0.5 rounded text-[0.9em] font-serif"
                                {...codeProps}
                            >
                                {children}
                            </code>
                        );
                    },
                    blockquote: (props) => (
                        <blockquote
                            {...withoutMarkdownNode(props)}
                        />
                    ),
                    a: (props) => {
                        const { href, children, ...anchorProps } =
                            withoutMarkdownNode(props);
                        if (href) {
                            const isInternalCaseHref = !!internalCaseHref(href);
                            const citation = findCaseCitation(href);
                            if (citation && onCaseClick) {
                                return (
                                    <button
                                        type="button"
                                        onClick={() =>
                                            onCaseClick({
                                                ...citation,
                                                document:
                                                    citation.cluster_id !== null
                                                        ? (caseDocuments.get(
                                                              citation.cluster_id,
                                                          ) ??
                                                          citation.document)
                                                        : citation.document,
                                            })
                                        }
                                        className="text-left text-blue-600 hover:text-blue-700 underline"
                                    >
                                        {children}
                                    </button>
                                );
                            }
                            if (citation) {
                                return (
                                    <a
                                        href={citation.url}
                                        className="text-blue-600 hover:text-blue-700 underline"
                                        target="_blank"
                                        rel="noopener noreferrer"
                                    >
                                        {children}
                                    </a>
                                );
                            }
                            if (isInternalCaseHref) {
                                return (
                                    <span className="text-blue-600 underline">
                                        {children}
                                    </span>
                                );
                            }
                            return (
                                <a
                                    href={href}
                                    className="text-blue-600 hover:text-blue-700 underline"
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    {...anchorProps}
                                >
                                    {children}
                                </a>
                            );
                        }
                        return (
                            <a
                                href={href}
                                className="text-blue-600 hover:text-blue-700 underline"
                                target="_blank"
                                rel="noopener noreferrer"
                                {...anchorProps}
                            >
                                {children}
                            </a>
                        );
                    },
                    img: (props) => {
                        const { src, alt, ...imageProps } =
                            withoutMarkdownNode(props);
                        if (typeof src !== "string" || !src) return null;
                        // Another site's image would load with no click, so
                        // injected text could leak data in its URL.
                        if (!isSameOrigin(src)) {
                            return (
                                <a
                                    href={src}
                                    className="text-blue-600 hover:text-blue-700 underline [overflow-wrap:anywhere] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40"
                                    target="_blank"
                                    rel="noopener noreferrer"
                                >
                                    {alt?.trim() || src}
                                </a>
                            );
                        }
                        return (
                            // eslint-disable-next-line @next/next/no-img-element -- markdown content, not an optimizable page asset
                            <img src={src} alt={alt ?? ""} {...imageProps} />
                        );
                    },
                    hr: (props) => (
                        <hr
                            className="border-gray-200"
                            {...withoutMarkdownNode(props)}
                        />
                    ),
                }}
            >
                {text}
            </ReactMarkdown>
        </div>
    );
}

export const MarkdownContent = memo(MarkdownContentImpl, (previous, next) => {
    for (const key of Object.keys(previous) as (keyof ComponentProps<typeof MarkdownContentImpl>)[]) {
        if (key === "inlineCitationTargets" || key === "caseCitations" || key === "caseDocuments") continue;
        if (previous[key] !== next[key]) return false;
    }
    if (Object.keys(previous).length !== Object.keys(next).length) return false;
    if (previous.inlineCitationTargets.length !== next.inlineCitationTargets.length || previous.inlineCitationTargets.some((value, index) => value !== next.inlineCitationTargets[index])) return false;
    if (previous.caseCitations.size !== next.caseCitations.size || previous.caseDocuments.size !== next.caseDocuments.size) return false;
    for (const [key, value] of previous.caseCitations) if (next.caseCitations.get(key) !== value) return false;
    for (const [key, value] of previous.caseDocuments) if (next.caseDocuments.get(key) !== value) return false;
    return true;
});

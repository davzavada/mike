"use client";

import { createPortal } from "react-dom";
import { WarningPopup } from "../popups/WarningPopup";
import { LIQUID_GLASS_FLOAT_CLASS } from "../ui/liquid-surface";

interface Props {
    open: boolean;
    label?: string;
    warning?: string | null;
    onWarningClose?: () => void;
    /**
     * "cover" dims and blurs the page: one target, the page itself. "hint"
     * only names the drop at the bottom of the window and leaves the page
     * sharp, for a page whose rows (folders) are drop targets themselves.
     */
    variant?: "cover" | "hint";
}

export function UploadOverlay({
    open,
    label = "Drop files here to add to chat",
    warning,
    onWarningClose,
    variant = "cover",
}: Props) {
    return (
        <>
            {open &&
                createPortal(
                    variant === "hint" ? (
                        <div className="pointer-events-none fixed inset-x-0 bottom-6 z-[260] flex justify-center px-6">
                            <p
                                className={`rounded-full px-4 py-2 text-sm text-gray-900 ${LIQUID_GLASS_FLOAT_CLASS}`}
                            >
                                {label}
                            </p>
                        </div>
                    ) : (
                        <div className="pointer-events-none fixed inset-0 z-[260] flex items-center justify-center bg-white/35 p-6 backdrop-blur-md">
                            <p className="font-serif text-xl text-gray-900">
                                {label}
                            </p>
                        </div>
                    ),
                    document.body,
                )}
            <WarningPopup
                open={!!warning}
                onClose={onWarningClose ?? (() => {})}
                message={warning}
            />
        </>
    );
}

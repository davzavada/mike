"use client";

import { useCallback, useMemo, useState, useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { PanelLeft } from "lucide-react";
import { useAuth } from "@/app/contexts/AuthContext";
import { ChatHistoryProvider } from "@/app/contexts/ChatHistoryContext";
import { WorkspaceProvider } from "@/app/contexts/WorkspaceContext";
import { SidebarContext } from "@/app/contexts/SidebarContext";
import { PageChromeContext } from "@/app/contexts/PageChromeContext";
import { AppSidebar } from "@/app/components/shared/AppSidebar";
import { useResponsiveSidebar } from "@/app/hooks/useResponsiveSidebar";
import { preloadSidebarIcons } from "@/app/components/shared/AppSidebarSkeuoIcons";
import { FullScreenLoader } from "@/app/components/shared/FullScreenLoader";
import {
    HeaderButtonUI,
    HeaderButtonsUI,
    LIQUID_GLASS_FLOAT_CLASS,
} from "@mike/ui";
import { cn } from "@/app/lib/utils";

export default function MikeLayout({
    children,
}: {
    children: React.ReactNode;
}) {
    preloadSidebarIcons();
    const { isAuthenticated, authLoading } = useAuth();
    const [hasMounted, setHasMounted] = useState(false);
    useEffect(() => {
        // An outer auth provider may settle before this streamed boundary
        // hydrates. Its first client render must still match the SSR loader.
        // eslint-disable-next-line react-hooks/set-state-in-effect -- one hydration transition, independent of auth or streamed content
        setHasMounted(true);
    }, []);
    const router = useRouter();
    const pathname = usePathname();
    const isChatPage =
        /^\/assistant\/chat\/[^/]+\/?$/.test(pathname) ||
        /^\/projects\/[^/]+\/assistant\/chat\/[^/]+\/?$/.test(pathname);
    const [mobileActionsContainer, setMobileActionsContainer] =
        useState<HTMLDivElement | null>(null);
    const [mobileBackContainer, setMobileBackContainer] =
        useState<HTMLDivElement | null>(null);

    const {
        isOpen: isSidebarOpen,
        toggle: handleSidebarToggle,
        setOpen: setSidebarOpen,
    } = useResponsiveSidebar();

    const handleMobileActionsContainerRef = useCallback(
        (node: HTMLDivElement | null) => {
            setMobileActionsContainer(node);
        },
        [],
    );

    const handleMobileBackContainerRef = useCallback(
        (node: HTMLDivElement | null) => {
            setMobileBackContainer(node);
        },
        [],
    );

    const pageChromeValue = useMemo(
        () => ({ mobileActionsContainer, mobileBackContainer }),
        [mobileActionsContainer, mobileBackContainer],
    );

    const sidebarValue = useMemo(() => ({ setSidebarOpen }), [setSidebarOpen]);

    useEffect(() => {
        if (!authLoading && !isAuthenticated) {
            router.push("/login");
        }
    }, [authLoading, isAuthenticated, router]);

    if (!hasMounted || authLoading) {
        return <FullScreenLoader />;
    }

    if (!isAuthenticated) return null;

    return (
        <WorkspaceProvider>
            <ChatHistoryProvider>
                <PageChromeContext.Provider value={pageChromeValue}>
                    <SidebarContext.Provider value={sidebarValue}>
                        <div className="h-dvh flex flex-col bg-app-background">
                            {/* First tab stop: jumps past the sidebar. Kept
                                off-screen until it has keyboard focus. */}
                            <a
                                href="#main-content"
                                className={cn(
                                    "pointer-events-none fixed left-3 top-3 z-[300] -translate-y-16 rounded-full px-3 py-1.5 text-xs font-medium text-gray-900 opacity-0",
                                    LIQUID_GLASS_FLOAT_CLASS,
                                    "focus-visible:pointer-events-auto focus-visible:translate-y-0 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40 focus-visible:ring-offset-2",
                                )}
                            >
                                Skip to content
                            </a>
                            <div className="flex-1 flex min-w-0 overflow-visible">
                                <AppSidebar
                                    isOpen={isSidebarOpen}
                                    onToggle={handleSidebarToggle}
                                />
                                <div className="flex-1 flex flex-col h-dvh md:overflow-hidden relative w-full">
                                    {/* Mobile header */}
                                    <div
                                        data-slot="mobile-header"
                                        className={cn(
                                            "z-30 flex items-center gap-3 overflow-visible px-4 md:hidden",
                                            isChatPage
                                                ? "pointer-events-none fixed inset-x-0 top-0 bg-transparent pb-2 pt-3"
                                                : "relative shrink-0 pb-2 pt-3",
                                        )}
                                    >
                                        <HeaderButtonsUI
                                            className={cn(
                                                "pointer-events-auto",
                                                // Only the chat page floats this
                                                // bar over scrolling content.
                                                isChatPage && "backdrop-blur-2xl",
                                            )}
                                        >
                                            <HeaderButtonUI
                                                iconOnly
                                                onClick={handleSidebarToggle}
                                                title="Open sidebar"
                                                aria-label="Open sidebar"
                                                aria-expanded={isSidebarOpen}
                                            >
                                                <PanelLeft
                                                    aria-hidden="true"
                                                    className="h-4 w-4"
                                                />
                                            </HeaderButtonUI>
                                        </HeaderButtonsUI>
                                        {/* A page's way back, drawn here by
                                            its breadcrumbs. */}
                                        <div
                                            ref={handleMobileBackContainerRef}
                                            data-slot="mobile-back"
                                            className="pointer-events-auto flex shrink-0 empty:hidden"
                                        />
                                        <div
                                            ref={handleMobileActionsContainerRef}
                                            className="pointer-events-auto ml-auto flex min-w-0 flex-1 items-center justify-end"
                                        />
                                    </div>
                                    <main
                                        id="main-content"
                                        className="flex h-full w-full flex-1 flex-col overflow-y-auto md:overflow-hidden"
                                    >
                                        {children}
                                    </main>
                                </div>
                            </div>
                        </div>
                    </SidebarContext.Provider>
                </PageChromeContext.Provider>
            </ChatHistoryProvider>
        </WorkspaceProvider>
    );
}

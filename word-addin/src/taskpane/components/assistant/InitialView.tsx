import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import quickActionsIcon from "@icons/features/quick-actions.svg";
import { greetingName, workspaceOrgId } from "@mike/client";
import { getOrgPreferences, getUserProfile } from "../../api/mikeApi";
import { MikeIcon } from "../../../shared/chat/mike-icon";
import type { QuickAction } from "../../types";
import { useAddinWorkspace } from "../../lib/addinWorkspace";
import { useQuickActions } from "../../lib/quickActionStore";
import { quickActionDisplayName } from "../../lib/quickActions";

const ICON_SIZE = 26;

/**
 * A suggestion every document gets, beside the user's own quick actions: the
 * pane reads the document's pending tracked changes and comments along with
 * its text (lib/reviewMarkup.ts), so the model can go through them.
 */
export const REVIEW_MARKUP_PROMPT =
  "Go through the pending tracked changes and comments in this document. " +
  "Summarize who changed what, flag the changes that matter legally, and say " +
  "which I should accept, reject or push back on, and why.";

const CHIP_CLASS =
  "inline-flex h-8 items-center justify-center rounded-full border border-white/70 bg-white/55 px-3 font-medium text-gray-600 shadow-[0_3px_9px_rgba(15,23,42,0.06),inset_0_1px_0_rgba(255,255,255,0.86),inset_0_-1px_0_rgba(255,255,255,0.58)] transition-all hover:bg-white hover:text-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40 active:scale-[0.98]";
const GREETING_GAP = 6;

export function InitialView({
  onSelect,
  onPrompt,
  notice = null,
}: {
  onSelect: (action: QuickAction) => void;
  /** Puts a built-in suggestion's prompt in the composer. */
  onPrompt?: (prompt: string) => void;
  /** Why a chat cannot start in this workspace, under the greeting. */
  notice?: string | null;
}): React.ReactElement {
  const [name, setName] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [iconOffset, setIconOffset] = useState(0);
  const [textOffset, setTextOffset] = useState(0);
  const { workspaceId } = useAddinWorkspace();
  const orgId = workspaceOrgId(workspaceId);
  // Whether the quick actions row is on, as set under Settings > Features in
  // the web app: the person's own setting in Personal, the organization's in
  // its workspace. `null` until known, so a row turned off never flashes by.
  const [personalVisible, setPersonalVisible] = useState<boolean | null>(null);
  const [orgVisible, setOrgVisible] = useState<boolean | null>(null);
  const quickActionsVisible = orgId ? orgVisible : personalVisible;
  const quickActions = useQuickActions();
  const textRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    let cancelled = false;
    void getUserProfile()
      .then((profile) => {
        if (cancelled) return;
        setName(greetingName(profile.displayName));
        setPersonalVisible(profile.quickActionsVisible !== false);
      })
      .catch(() => {
        // "Hi there" is a complete greeting and the quick actions are on by
        // default, so a failed profile read needs no interruption.
        if (cancelled) return;
        setName("there");
        setPersonalVisible(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    setOrgVisible(null);
    if (!orgId) return;
    let cancelled = false;
    void getOrgPreferences(orgId)
      .then((preferences) => {
        if (!cancelled) setOrgVisible(preferences.quick_actions_visible);
      })
      .catch(() => {
        // As in the web app: the organization may have turned them off, so
        // they stay out while its setting cannot be read.
        if (!cancelled) setOrgVisible(false);
      });
    return () => {
      cancelled = true;
    };
  }, [orgId]);

  useLayoutEffect(() => {
    const text = textRef.current;
    if (!name || !text) return;
    setLoaded(false);
    // A greeting mounted while the Assistant view is hidden (a workspace
    // switch made from Settings remounts the pane) has no width yet, so the
    // offsets wait until it is laid out.
    const measure = (): void => {
      const textWidth = text.offsetWidth;
      if (!textWidth) return;
      setIconOffset((textWidth + GREETING_GAP) / 2);
      setTextOffset((ICON_SIZE + GREETING_GAP) / 2);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(text);
    return () => observer.disconnect();
  }, [name]);

  useEffect(() => {
    if (!name || !iconOffset) return;
    const timer = window.setTimeout(() => setLoaded(true), 100);
    return () => window.clearTimeout(timer);
  }, [iconOffset, name]);

  return (
    <div className="flex w-full flex-col items-center text-center">
      <div className="relative mb-8 h-10 w-full">
        {name && (
          <>
            <div
              data-testid="initial-mike-icon"
              className="absolute h-[26px] w-[26px]"
              style={{
                left: "50%",
                top: "50%",
                transform: loaded
                  ? `translate(calc(-50% - ${iconOffset}px), -50%)`
                  : "translate(-50%, -50%)",
                transition:
                  "transform 900ms cubic-bezier(0.25, 0.46, 0.45, 0.94)",
              }}
            >
              <MikeIcon size={ICON_SIZE} />
            </div>
            <h1
              ref={textRef}
              className="absolute whitespace-nowrap font-serif text-3xl font-light text-gray-900"
              style={{
                left: "50%",
                top: "50%",
                transform: loaded
                  ? `translate(calc(-50% + ${textOffset}px), -50%)`
                  : "translate(-50%, -50%)",
                opacity: loaded ? 1 : 0,
                transition:
                  "transform 900ms cubic-bezier(0.25, 0.46, 0.45, 0.94), opacity 800ms ease-in-out 300ms",
              }}
            >
              Hi, {name}
            </h1>
          </>
        )}
      </div>
      {notice && (
        <p
          role="status"
          data-testid="workspace-storage-notice"
          className="-mt-4 mb-6 max-w-xs text-xs leading-relaxed text-gray-500"
        >
          {notice}
        </p>
      )}
      {quickActionsVisible !== false && (
        <div className={quickActionsVisible ? undefined : "invisible"}>
          <div className="flex h-5 items-center justify-center">
            <span className="flex items-center gap-1.5 text-xs font-medium text-gray-800">
              <img
                src={quickActionsIcon}
                alt=""
                aria-hidden="true"
                draggable={false}
                className="h-3.5 w-3.5 shrink-0 object-contain"
              />
              Quick actions
            </span>
          </div>
          <div className="mt-3 flex flex-wrap justify-center gap-2 text-xs">
            {onPrompt && (
              <button
                type="button"
                onClick={() => onPrompt(REVIEW_MARKUP_PROMPT)}
                className={CHIP_CLASS}
              >
                Review tracked changes
              </button>
            )}
            {quickActions
              .filter((action) => action.enabled)
              .map((action) => (
                <button
                  key={action.id}
                  type="button"
                  onClick={() => onSelect(action)}
                  className={CHIP_CLASS}
                >
                  {quickActionDisplayName(action)}
                </button>
              ))}
          </div>
        </div>
      )}
    </div>
  );
}

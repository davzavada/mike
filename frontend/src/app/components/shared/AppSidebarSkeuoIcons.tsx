import {
  Building2,
  FilePenLine,
  FolderClosed,
  Library,
  LogOut,
  MessageSquare,
  Plug,
  Settings,
  Signature,
  Table2,
  Workflow,
  BookOpenCheck,
} from "lucide-react";
import { ICON_TONES, lineIcon, type LineIconProps } from "./LineIcon";

// Feature icons, drawn as single-colour line icons (lucide) in the shadcn
// manner. The exported names are kept from the earlier illustrated set so
// every caller follows without changes; the "complete" variants keep their
// green as the one status colour.

type IconProps = LineIconProps;

const ChatLineIcon = lineIcon(MessageSquare, { name: "chat", tone: ICON_TONES.blue });
const ChatCompleteLineIcon = lineIcon(MessageSquare, { name: "chat-complete", tone: "text-emerald-600" });

export function ChatSkeuoIcon({
  tone = "blue",
  ...props
}: IconProps & { tone?: "blue" | "green" }) {
  return tone === "green" ? (
    <ChatCompleteLineIcon {...props} />
  ) : (
    <ChatLineIcon {...props} />
  );
}

export const IdeSkeuoIcon = lineIcon(FilePenLine, { name: "ide", tone: ICON_TONES.violet });
export const FolderSkeuoIcon = lineIcon(FolderClosed, { name: "project", tone: ICON_TONES.amber });
export const SigningSkeuoIcon = lineIcon(Signature, { name: "signing", tone: ICON_TONES.indigo });
export const LibrarySkeuoIcon = lineIcon(Library, { name: "library", tone: ICON_TONES.emerald });
export const TabularReviewSkeuoIcon = lineIcon(Table2, { name: "tabular-review", tone: ICON_TONES.teal });
export const TabularReviewCompleteIcon = lineIcon(Table2, { name: "tabular-review-complete", tone: "text-emerald-600" });
/** The same green as a finished review, for a finished playbook run. */
export const PlaybookRunCompleteIcon = lineIcon(BookOpenCheck, { name: "playbook-complete", tone: "text-emerald-600" });
export const WorkflowSkeuoIcon = lineIcon(Workflow, { name: "workflow", tone: ICON_TONES.orange });
export const PlaybookSkeuoIcon = lineIcon(BookOpenCheck, { name: "playbook", tone: ICON_TONES.rose });
export const ConnectorSkeuoIcon = lineIcon(Plug, { name: "connector", tone: ICON_TONES.sky });
export const OrganizationSkeuoIcon = lineIcon(Building2, { name: "organization", tone: ICON_TONES.indigo });
export const SettingsSkeuoIcon = lineIcon(Settings, { name: "settings" });
export const SignOutSkeuoIcon = lineIcon(LogOut, { name: "sign-out" });

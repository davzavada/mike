import {
  Building2,
  FilePenLine,
  FolderClosed,
  Library,
  LogOut,
  MessageSquare,
  Plug,
  Settings,
  Table2,
  Workflow,
  BookOpenCheck,
} from "lucide-react";
import { lineIcon, type LineIconProps } from "./LineIcon";

// Feature icons, drawn as single-colour line icons (lucide) in the shadcn
// manner. The exported names are kept from the earlier illustrated set so
// every caller follows without changes; the "complete" variants keep their
// green as the one status colour.

type IconProps = LineIconProps;

const ChatLineIcon = lineIcon(MessageSquare, { name: "chat" });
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

export const IdeSkeuoIcon = lineIcon(FilePenLine, { name: "ide" });
export const FolderSkeuoIcon = lineIcon(FolderClosed, { name: "project" });
export const LibrarySkeuoIcon = lineIcon(Library, { name: "library" });
export const TabularReviewSkeuoIcon = lineIcon(Table2, { name: "tabular-review" });
export const TabularReviewCompleteIcon = lineIcon(Table2, { name: "tabular-review-complete", tone: "text-emerald-600" });
/** The same green as a finished review, for a finished playbook run. */
export const PlaybookRunCompleteIcon = lineIcon(BookOpenCheck, { name: "playbook-complete", tone: "text-emerald-600" });
export const WorkflowSkeuoIcon = lineIcon(Workflow, { name: "workflow" });
export const PlaybookSkeuoIcon = lineIcon(BookOpenCheck, { name: "playbook" });
export const ConnectorSkeuoIcon = lineIcon(Plug, { name: "connector" });
export const OrganizationSkeuoIcon = lineIcon(Building2, { name: "organization" });
export const SettingsSkeuoIcon = lineIcon(Settings, { name: "settings" });
export const SignOutSkeuoIcon = lineIcon(LogOut, { name: "sign-out" });

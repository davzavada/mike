import {
    Activity,
    Brain,
    Cpu,
    KeyRound,
    Lock,
    Palette,
    ScrollText,
    Shield,
    SlidersHorizontal,
    Sparkles,
    User,
    UserPen,
    Users,
} from "lucide-react";
import { lineIcon } from "./LineIcon";

// The sections of a person's Settings and of an organization's, shown on
// each area's overview page, as muted line icons.

export const MemorySkeuoIcon = lineIcon(Brain, { name: "memory" });
export const FeaturesSkeuoIcon = lineIcon(Sparkles, { name: "features" });
export const ModelsSkeuoIcon = lineIcon(Cpu, { name: "models" });
export const KeysSkeuoIcon = lineIcon(KeyRound, { name: "keys" });
export const PrivacySkeuoIcon = lineIcon(Shield, { name: "privacy" });
export const AccountSkeuoIcon = lineIcon(User, { name: "account" });
export const PersonalisationSkeuoIcon = lineIcon(UserPen, { name: "personalisation" });
export const AppearanceSkeuoIcon = lineIcon(Palette, { name: "appearance" });
export const SecuritySkeuoIcon = lineIcon(Lock, { name: "security" });
export const ActivitySkeuoIcon = lineIcon(Activity, { name: "activity" });
export const GeneralSkeuoIcon = lineIcon(SlidersHorizontal, { name: "general" });
export const MembersSkeuoIcon = lineIcon(Users, { name: "members" });
export const AuditLogSkeuoIcon = lineIcon(ScrollText, { name: "audit-log" });

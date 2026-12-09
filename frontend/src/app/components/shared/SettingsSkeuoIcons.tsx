import {
    Activity,
    Brain,
    Cpu,
    KeyRound,
    Lock,
    Palette,
    ScrollText,
    Shield,
    Signature,
    SlidersHorizontal,
    Sparkles,
    User,
    UserPen,
    Users,
} from "lucide-react";
import { ICON_TONES, lineIcon } from "./LineIcon";

// The sections of a person's Settings and of an organization's, shown on
// each area's overview page, as muted line icons.

export const MemorySkeuoIcon = lineIcon(Brain, { name: "memory", tone: ICON_TONES.pink });
export const FeaturesSkeuoIcon = lineIcon(Sparkles, { name: "features", tone: ICON_TONES.amber });
export const ModelsSkeuoIcon = lineIcon(Cpu, { name: "models", tone: ICON_TONES.violet });
export const KeysSkeuoIcon = lineIcon(KeyRound, { name: "keys", tone: ICON_TONES.orange });
export const PrivacySkeuoIcon = lineIcon(Shield, { name: "privacy", tone: ICON_TONES.emerald });
export const AccountSkeuoIcon = lineIcon(User, { name: "account", tone: ICON_TONES.blue });
export const PersonalisationSkeuoIcon = lineIcon(UserPen, { name: "personalisation", tone: ICON_TONES.indigo });
export const AppearanceSkeuoIcon = lineIcon(Palette, { name: "appearance", tone: ICON_TONES.rose });
export const SecuritySkeuoIcon = lineIcon(Lock, { name: "security", tone: ICON_TONES.teal });
export const SigningSkeuoIcon = lineIcon(Signature, { name: "signing", tone: ICON_TONES.indigo });
export const ActivitySkeuoIcon = lineIcon(Activity, { name: "activity", tone: ICON_TONES.sky });
export const GeneralSkeuoIcon = lineIcon(SlidersHorizontal, { name: "general", tone: ICON_TONES.slate });
export const MembersSkeuoIcon = lineIcon(Users, { name: "members", tone: ICON_TONES.blue });
export const AuditLogSkeuoIcon = lineIcon(ScrollText, { name: "audit-log", tone: ICON_TONES.slate });

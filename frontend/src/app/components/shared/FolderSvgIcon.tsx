import { FolderClosed, FolderOpen } from "lucide-react";
import { ICON_TONES, lineIcon, type LineIconProps } from "./LineIcon";

// Folder and project icons, drawn as single-colour line icons (lucide) in the
// shadcn manner. The names are kept from the earlier illustrated set.

type FolderStateIconProps = LineIconProps & { open?: boolean };

const ClosedSubfolder = lineIcon(FolderClosed, { name: "folder-closed", tone: ICON_TONES.amber });
const OpenSubfolder = lineIcon(FolderOpen, { name: "folder-open", tone: ICON_TONES.amber });
export const ClosedProjectSvgIcon = lineIcon(FolderClosed, { name: "project-closed", tone: ICON_TONES.amber });
export const OpenProjectSvgIcon = lineIcon(FolderOpen, { name: "project-opened", tone: ICON_TONES.amber });
export const ClosedFolderSvgIcon = ClosedSubfolder;

export function SubfolderSvgIcon({ open = false, ...props }: FolderStateIconProps) {
    return open ? <OpenSubfolder {...props} /> : <ClosedSubfolder {...props} />;
}

export function ProjectSvgIcon({ open = false, ...props }: FolderStateIconProps) {
    return open ? <OpenProjectSvgIcon {...props} /> : <ClosedProjectSvgIcon {...props} />;
}

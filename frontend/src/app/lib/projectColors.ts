// The colours a project's binder icon can have. The choice is the person's
// own, kept with the sidebar's other choices (sidebarPreference.ts): it marks
// a project for them and does not change what anyone else sees.

export const PROJECT_COLORS = [
    { id: "tan", label: "Default", fill: "#eadfca", stroke: "#cbb48c" },
    { id: "red", label: "Red", fill: "#f8d2cd", stroke: "#d9695e" },
    { id: "orange", label: "Orange", fill: "#fbdab8", stroke: "#dd8a3e" },
    { id: "yellow", label: "Yellow", fill: "#f7e7a3", stroke: "#c9a41f" },
    { id: "green", label: "Green", fill: "#cfe8c8", stroke: "#5da358" },
    { id: "teal", label: "Teal", fill: "#c3e8e2", stroke: "#3f9f95" },
    { id: "blue", label: "Blue", fill: "#cbdff7", stroke: "#4d8ad6" },
    { id: "purple", label: "Purple", fill: "#ddd3f5", stroke: "#876cd2" },
    { id: "pink", label: "Pink", fill: "#f7d1e3", stroke: "#d2659c" },
    { id: "gray", label: "Gray", fill: "#e3e3e3", stroke: "#989898" },
] as const;

export type ProjectColorId = (typeof PROJECT_COLORS)[number]["id"];

export const DEFAULT_PROJECT_COLOR: ProjectColorId = "tan";

export function isProjectColorId(value: unknown): value is ProjectColorId {
    return PROJECT_COLORS.some((color) => color.id === value);
}

export function projectColor(id: ProjectColorId | undefined) {
    return (
        PROJECT_COLORS.find((color) => color.id === id) ?? PROJECT_COLORS[0]
    );
}

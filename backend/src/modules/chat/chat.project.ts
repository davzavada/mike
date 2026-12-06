// chat project — implementation behind the module facade.
// Moves a standalone chat into a project, so the project agent (its files,
// memory and members) becomes the chat's context. The database keeps the
// rest consistent: `chats_sync_project_org` sets the chat's org from the
// project and `chats_cleanup_direct_grants` drops direct grants, which is
// why a chat shared directly with someone is refused here rather than have
// those people silently lose it.
import { type Db } from "../../lib/supabase";
import { checkProjectAccess } from "../../lib/access";
import { can } from "../../lib/permissions";
import { failure, internalFailure, ok, type ServiceResult } from "../../lib/serviceResult";
import { getAccessibleChat } from "./chat.access";

// POST /chat/:chatId/project
export async function moveChatToProject(
    db: Db,
    args: {
        chatId: string;
        projectId: string;
        userId: string;
        userEmail: string | null | undefined;
    },
): Promise<ServiceResult<{ project_id: string }>> {
    const access = await getAccessibleChat(db, args);
    if (!access.ok) return failure("not_found", "Chat not found");
    if (access.chat.project_id)
        return failure("conflict", "This chat is already in a project.");
    // Only the person who started the chat moves it: it becomes visible to
    // everyone in the project.
    if (
        access.chat.user_id !== args.userId ||
        !can(access.projectRole, "access.manage")
    )
        return failure(
            "forbidden",
            "Only the person who started this chat can add it to a project.",
        );

    const project = await checkProjectAccess(
        args.projectId,
        args.userId,
        args.userEmail,
        db,
    );
    if (!project.ok) return failure("not_found", "Project not found");
    if (!can(project.projectRole, "content.edit"))
        return failure(
            "forbidden",
            "You do not have permission to write in this project.",
        );
    // A personal chat stays personal and an organization's stays in it.
    if ((project.project.org_id ?? null) !== (access.chat.org_id ?? null))
        return failure("conflict", "This project is in another workspace.");

    const { count, error: grantError } = await db
        .from("chat_access_grants")
        .select("id", { count: "exact", head: true })
        .eq("chat_id", args.chatId)
        .in("role", ["editor", "viewer"]);
    if (grantError) return internalFailure(grantError);
    if (count)
        return failure(
            "conflict",
            "Stop sharing this chat before adding it to a project.",
        );

    // Recheck "still standalone" in the update itself, so two concurrent
    // moves cannot both succeed.
    const { data, error } = await db
        .from("chats")
        .update({ project_id: args.projectId })
        .eq("id", args.chatId)
        .is("project_id", null)
        .select("id")
        .maybeSingle();
    if (error) return internalFailure(error);
    if (!data) return failure("conflict", "This chat is already in a project.");
    return ok({ project_id: args.projectId });
}

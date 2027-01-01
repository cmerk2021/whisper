/**
 * Who may reveal, block, approve and delete.
 *
 * A member is authorized if they have Administrator in the guild, or hold any
 * role listed in the guild's allowed_role_ids. This is evaluated in code for
 * every action; Discord's command-permission UI is never relied upon.
 */
export interface MemberAuthInfo {
  isAdministrator: boolean;
  roleIds: readonly string[];
}

export function isAuthorized(member: MemberAuthInfo, allowedRoleIds: readonly string[]): boolean {
  if (member.isAdministrator) return true;
  if (allowedRoleIds.length === 0) return false;
  const allowed = new Set(allowedRoleIds);
  return member.roleIds.some((r) => allowed.has(r));
}

export const DENIED_MESSAGE = "You don't have permission to do that. Ask a server admin to add your role to Whisper's moderator roles.";

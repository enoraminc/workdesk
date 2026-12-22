export const ROLES = ["owner", "manager", "technician"] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  owner: "Owner",
  manager: "Manager",
  technician: "Technician",
};

export type Permission =
  | "work_order.create"
  | "work_order.assign"
  | "members.manage"
  | "activity.read";

const GRANTS: Record<Role, readonly Permission[]> = {
  owner: ["work_order.create", "work_order.assign", "members.manage", "activity.read"],
  manager: ["work_order.create", "work_order.assign"],
  technician: [],
};

/**
 * What a role may do. The interface uses this to hide what would be refused,
 * and the services use it to give a clear message. The database enforces the
 * same rules on its own; see the policies in db/migrations.
 */
export function can(role: Role, permission: Permission): boolean {
  return GRANTS[role].includes(permission);
}

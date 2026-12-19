import type { Role } from './enums.js';

const ROLE_RANK: Readonly<Record<Role, number>> = {
  viewer: 1,
  member: 2,
  admin: 3,
  owner: 4,
};

export function hasMinRole(actual: Role, required: Role): boolean {
  return ROLE_RANK[actual] >= ROLE_RANK[required];
}

export function canManageTargetRole(actor: Role, target: Role): boolean {
  if (actor === 'owner') {
    return true;
  }
  if (actor === 'admin') {
    return target !== 'owner';
  }
  return false;
}

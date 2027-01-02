import type { PermissionMetadata } from '../decorators/permissions.decorator';
import type { CurrentUserData } from '../types/auth.types';

/** يملك الصلاحية (أو مدير الشركة/المنصة) */
export const can = (
  user: CurrentUserData,
  permission: Pick<PermissionMetadata, 'name'>,
): boolean =>
  !!user.isSuperAdmin ||
  !!user.isSystemAdmin ||
  !!user.permissions?.includes(permission.name);

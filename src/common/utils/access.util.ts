// src/common/utils/access.util.ts
import type { PermissionMetadata } from '../decorators/permissions.decorator';
import type { CurrentUserData } from '../types/auth.types';
import { SYSTEM_PERMISSION_PREFIX } from '../../modules/permissions/utils/permission-scope.util';

type PermissionHolder = Pick<
  CurrentUserData,
  'isSystemAdmin' | 'isSuperAdmin' | 'tenantId' | 'permissions'
>;

/**
 * يملك واحدة على الأقل، بقواعد PermissionsGuard: مالك النظام يملك الكل، ومدير
 * الشركة كل شيء عدا صلاحيات النظام. لإخفاء حقل حساس عمّن لا يملك صلاحيته.
 */
export const hasAnyPermission = (
  user: PermissionHolder,
  permissions: readonly PermissionMetadata[],
): boolean => {
  if (user.isSystemAdmin) return true;
  if (user.isSuperAdmin && user.tenantId) {
    return permissions.some(
      (p) => !p.name.toLowerCase().startsWith(SYSTEM_PERMISSION_PREFIX),
    );
  }
  const owned = user.permissions ?? [];
  return permissions.some((p) => owned.includes(p.name));
};

// src/common/decorators/permissions.decorator.ts
import { applyDecorators, SetMetadata } from '@nestjs/common';
import { ApiExtension } from '@nestjs/swagger';

export interface PermissionMetadata {
  name: string;
  labelAr: string;
}

export const PERMISSIONS_KEY = 'permissions';
/** امتداد OpenAPI يحمل الصلاحيات المطلوبة: منه يكتب Swagger وصف كل مسار */
export const PERMISSIONS_EXTENSION = 'x-permissions';

export const Permissions = (...permissions: (string | PermissionMetadata)[]) =>
  applyDecorators(
    SetMetadata(PERMISSIONS_KEY, permissions),
    ApiExtension(
      PERMISSIONS_EXTENSION,
      permissions.map((p) =>
        typeof p === 'string' ? { name: p, labelAr: p } : p,
      ),
    ),
  );

export const ANY_PERMISSIONS_KEY = 'any_permissions';
/** امتداد OpenAPI: صلاحيات تكفي واحدة منها */
export const ANY_PERMISSIONS_EXTENSION = 'x-any-permissions';

/**
 * تكفي صلاحية واحدة منها (و‎@Permissions‎ تطلبها كلها). لقوائم الاختيار: من يبيع
 * يختار مخزناً دون صلاحية «عرض المخزون». الأولى صاحبة المسار (تُسجَّل به في شاشة
 * الأدوار وباقة ميزتها)، والقوائم نفسها في common/constants/lookup-access.ts.
 */
export const AnyPermission = (...permissions: readonly PermissionMetadata[]) =>
  applyDecorators(
    SetMetadata(ANY_PERMISSIONS_KEY, permissions),
    ApiExtension(ANY_PERMISSIONS_EXTENSION, [...permissions]),
  );

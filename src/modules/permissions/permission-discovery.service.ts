// src/modules/permissions/permission-discovery.service.ts
import { Injectable, OnModuleInit } from '@nestjs/common';
import { DiscoveryService, Reflector } from '@nestjs/core';
import {
  ANY_PERMISSIONS_KEY,
  PERMISSIONS_KEY,
  PermissionMetadata,
} from '../../common/decorators/permissions.decorator';
import { SERVICE_PERMISSIONS } from '../../common/constants/permissions';
import { REQUIRES_FEATURE_KEY } from '../../common/decorators/requires-feature.decorator';
import { PermissionFeaturesRegistry } from './permission-features.registry';
import { PermissionCoreService } from './permission-core.service';
import { PermissionScope } from './entities/permission.entity';
import { SYSTEM_PERMISSION_PREFIX } from './utils/permission-scope.util';

@Injectable()
export class PermissionDiscoveryService implements OnModuleInit {
  constructor(
    private readonly discoveryService: DiscoveryService,
    private readonly reflector: Reflector,
    private readonly permissionCoreService: PermissionCoreService,
    private readonly features: PermissionFeaturesRegistry,
  ) {}

  async onModuleInit(): Promise<void> {
    for (const { name, labelAr } of SERVICE_PERMISSIONS) {
      await this.permissionCoreService.findOrCreate(
        name,
        labelAr,
        PermissionScope.TENANT,
        null,
      );
    }

    const controllers = this.discoveryService.getControllers();

    for (const controller of controllers) {
      if (!controller.instance) continue;

      const prototype = Object.getPrototypeOf(controller.instance) as Record<
        string,
        unknown
      >;

      // ✅ الحل 2: تحديد نوع methodName كـ string
      for (const methodName of Object.getOwnPropertyNames(prototype)) {
        const handler = prototype[methodName];

        // ✅ التحقق من أن handler هو دالة قبل استخدامه
        if (typeof handler !== 'function') continue;

        const target = handler as (...args: unknown[]) => unknown;
        // قائمة اختيار (‎@AnyPermission‎): صاحبتها الأولى وحدها، فالباقي صلاحيات
        // موديولات أخرى لا تُربط بميزة هذا المسار
        const permissions =
          this.reflector.get<(string | PermissionMetadata)[] | undefined>(
            PERMISSIONS_KEY,
            target,
          ) ??
          this.reflector
            .get<PermissionMetadata[] | undefined>(ANY_PERMISSIONS_KEY, target)
            ?.slice(0, 1);

        if (!Array.isArray(permissions)) continue;

        // ميزة الباقة التي يحتاجها هذا المسار (عليه أو على المتحكم كله)
        const feature = this.reflector.getAllAndOverride<string | undefined>(
          REQUIRES_FEATURE_KEY,
          [
            handler as (...args: unknown[]) => unknown,
            ...(controller.metatype ? [controller.metatype] : []),
          ],
        );

        for (const p of permissions) {
          const name = typeof p === 'string' ? p : p.name;
          this.features.register(name, feature);
          const labelAr = typeof p === 'string' ? p : p.labelAr;
          const scope = name.startsWith(SYSTEM_PERMISSION_PREFIX)
            ? PermissionScope.SYSTEM
            : PermissionScope.TENANT;

          await this.permissionCoreService.findOrCreate(
            name,
            labelAr,
            scope,
            null,
          );
        }
      }
    }
  }
}

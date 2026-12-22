// src/modules/reports/report-guards.ts
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { SubscriptionGuard } from '../../common/guards/subscription.guard';
import { TenantScopeGuard } from '../../common/guards/tenant-scope.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';

/** حراس كل مسارات التقارير التجارية: هوية، شركة، باقة، صلاحية */
export const REPORT_GUARDS = [
  JwtAuthGuard,
  TenantScopeGuard,
  SubscriptionGuard,
  PermissionsGuard,
];

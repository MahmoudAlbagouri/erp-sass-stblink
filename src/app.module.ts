// src/app.module.ts
import { Module, NestModule } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { I18nModule } from 'nestjs-i18n';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { MailerModule } from '@nestjs-modules/mailer';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { ScheduleModule } from '@nestjs/schedule';

// الموديولات الخاصة بك
import { DatabaseModule } from './database/database.module';
import { AuthModule } from './modules/auth/auth.module';
import { AuthzModule } from './modules/authz/authz.module';
import { CountriesModule } from './modules/countries/countries.module';
import { TenantsModule } from './modules/tenants/tenants.module';
import { UsersModule } from './modules/users/users.module';
import { PermissionsModule } from './modules/permissions/permissions.module';
import { RolesModule } from './modules/roles/roles.module';
import { AttendanceModule } from './modules/attendance/attendance.module';
import { EmployeesModule } from './modules/employees/employees.module';
import { OffboardingModule } from './modules/offboarding/offboarding.module';
import { CustodyModule } from './modules/custody/custody.module';
import { HrLettersModule } from './modules/hr-letters/hr-letters.module';
import { TalentModule } from './modules/talent/talent.module';
import { ContractsModule } from './modules/contracts/contracts.module';
import { SettlementsModule } from './modules/settlements/settlements.module';

// الإعدادات (Config)
import databaseConfig from './config/database.config';
import { i18nConfig } from './config/i18n.config';

// الفلاتر والـ Interceptors
import { TransformInterceptor } from './common/interceptors/transform.interceptor';
import { I18nExceptionFilter } from './common/filters/i18n-exception.filter';
import { TenantContextInterceptor } from './common/context/tenant-context';
import { LeavesModule } from './modules/leaves/leaves.module';
import { AdvancesModule } from './modules/advances/advances.module';
import { LoansModule } from './modules/loans/loans.module';
import { SalariesModule } from './modules/salaries/salaries.module';
import { FilesModule } from './modules/files/files.module';
import { FileUrlInterceptor } from './modules/files/file-url.interceptor';
import { ShiftsModule } from './modules/shifts/shifts.module';
import { ProfileModule } from './modules/profile/profile.module';
import { QuotationModule } from './modules/quotation/quotation.module';
import { PayrollModule } from './modules/payroll/payroll.module';
import { SubscriptionsModule } from './modules/subscriptions/subscriptions.module';
import { PlansModule } from './modules/plans/plans.module';
import { BonusesModule } from './modules/bonuses/bonuses.module';
import { DeductionsModule } from './modules/deduction/deduction.module';
import { EOSModule } from './modules/eos/eos.module';
import { ResignationsModule } from './modules/resignations/resignations.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { DomainEventsModule } from './common/events/domain-events';
import { DepartmentsModule } from './modules/departments/departments.module';
import { CatalogModule } from './modules/catalog/catalog.module';
import { InventoryModule } from './modules/inventory/inventory.module';
import { PurchasingModule } from './modules/purchasing/purchasing.module';
import { FarmsModule } from './modules/farms/farms.module';
import { ManufacturingModule } from './modules/manufacturing/manufacturing.module';
import { PosModule } from './modules/pos/pos.module';
import { DeliveryModule } from './modules/delivery/delivery.module';
import { AccountingModule } from './modules/accounting/accounting.module';
import { ZatcaModule } from './modules/zatca/zatca.module';
import { SalesModule } from './modules/sales/sales.module';
import { ReportsModule } from './modules/reports/reports.module';
import { DashboardModule } from './modules/dashboard/dashboard.module';
import { BranchesModule } from './modules/branches/branches.module';
import { AuditModule } from './modules/audit/audit.module';
import { ApprovalsModule } from './modules/approvals/approvals.module';
import { HrSettingsModule } from './modules/hr-settings/hr-settings.module';
import { OrgChartModule } from './modules/org-chart/org-chart.module';
import { PayoutsModule } from './modules/payroll/payouts.module';
import { RequestsModule } from './modules/requests/requests.module';
import { IdempotencyModule } from './common/idempotency/idempotency.module';

@Module({
  imports: [
    ScheduleModule.forRoot(),
    EventEmitterModule.forRoot(),
    // أحداث النظام (common/events): الموديولات تعلن، والإشعارات تستمع
    DomainEventsModule,
    ConfigModule.forRoot({
      isGlobal: true,
      load: [databaseConfig],
    }),
    MailerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        transport: {
          host: config.get('MAIL_HOST') || 'smtp.gmail.com',
          port: config.get<number>('MAIL_PORT') || 465,
          secure: true,
          auth: {
            user: config.get('MAIL_USER'),
            pass: config.get('MAIL_PASS'),
          },
        },
        defaults: {
          from: `"No Reply" <${config.get('MAIL_USER')}>`,
        },
      }),
    }),
    DatabaseModule,
    I18nModule.forRoot(i18nConfig),

    // الصلاحيات الفعلية لكل طلب (عام: تحقنه الاستراتيجية وكل من يغيّر صلاحية)
    AuthzModule,
    // ✅ الترتيب الصحيح: AuthModule أولاً لضمان تسجيل الاستراتيجيات قبل استخدامها
    AuthModule,

    CountriesModule,
    TenantsModule,
    UsersModule,
    PermissionsModule,
    RolesModule,
    EmployeesModule,
    OffboardingModule,
    CustodyModule,
    HrLettersModule,
    TalentModule,
    AttendanceModule,
    ContractsModule,
    LeavesModule,
    AdvancesModule,
    LoansModule,
    SalariesModule,
    FilesModule,
    ShiftsModule,
    ProfileModule,
    QuotationModule,
    PayrollModule,
    SettlementsModule,
    SubscriptionsModule,
    PlansModule,
    BonusesModule,
    DeductionsModule,
    EOSModule,
    ResignationsModule,
    NotificationsModule,
    DepartmentsModule,
    BranchesModule,
    HrSettingsModule,
    ApprovalsModule,
    OrgChartModule,
    RequestsModule,
    PayoutsModule,
    AuditModule,

    // ─── الموديولات التجارية ───
    CatalogModule,
    InventoryModule,
    PurchasingModule,
    ManufacturingModule,
    FarmsModule,
    SalesModule,
    ZatcaModule,
    ReportsModule,
    DashboardModule,
    PosModule,
    DeliveryModule,
    AccountingModule,
    // طوابير العمل بلا إنترنت: إعادة إرسال عملية لا تكررها
    IdempotencyModule,
  ],
  providers: [
    {
      provide: APP_FILTER,
      useClass: I18nExceptionFilter,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: TransformInterceptor,
    },
    // الملفات المحمَّلة مع أي رد تصل الواجهة بروابط موقَّعة مؤقتة
    {
      provide: APP_INTERCEPTOR,
      useClass: FileUrlInterceptor,
    },
    // شركة صاحب الطلب في سياقه: منها هوية تقارير PDF (الشعار والاسم)
    {
      provide: APP_INTERCEPTOR,
      useClass: TenantContextInterceptor,
    },
  ],
})
export class AppModule implements NestModule {
  configure() {}
}

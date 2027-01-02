// src/modules/tenants/tenants.controller.ts
import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  ForbiddenException,
  HttpCode,
  ParseUUIDPipe,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { apiTag } from '../../config/swagger.config';
import { TenantsService } from './tenants.service';
import { CreateTenantDto } from './dto/create-tenant.dto';
import { UpdateTenantDto } from './dto/update-tenant.dto';
import { SetTenantLogoDto } from './dto/set-tenant-logo.dto';
import { ResetTenantDto } from './dto/reset-tenant.dto';
import { TenantResetService } from './tenant-reset.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { SystemAdminGuard } from '../../common/guards/system-admin.guard';
import { SystemAdmin } from '../../common/decorators/system-admin.decorator';
import {
  CurrentUser,
  type CurrentUserData,
} from '../../common/decorators/current-user.decorator';

/**
 * ✅ إدارة الشركات (إنشاء / عرض الكل / حذف) محجوزة لمالك النظام.
 * مدير الشركة يستطيع عرض وتعديل بيانات شركته فقط.
 */
@ApiTags(apiTag('TENANTS'))
@Controller('tenants')
@UseGuards(JwtAuthGuard, SystemAdminGuard)
export class TenantsController {
  constructor(
    private readonly tenantsService: TenantsService,
    private readonly tenantReset: TenantResetService,
  ) {}

  /** شركة المستخدم (مالك النظام بلا شركة: في وضع الدعم يحملها توكنه) */
  private ownTenant(user: CurrentUserData): string {
    if (!user.tenantId) {
      throw new ForbiddenException('هذا الإجراء لمستخدمي الشركات');
    }
    return user.tenantId;
  }

  private assertCanAccessTenant(
    tenantId: string,
    user: CurrentUserData,
    requireAdmin = false,
  ): void {
    if (user.isSystemAdmin) return;

    const isOwnTenant = user.tenantId === tenantId;
    if (!isOwnTenant || (requireAdmin && !user.isSuperAdmin)) {
      throw new ForbiddenException('لا تملك صلاحية الوصول لهذه الشركة');
    }
  }

  /** إضافة شركة (لمالك النظام) */
  @Post()
  @SystemAdmin()
  async create(@Body() createTenantDto: CreateTenantDto) {
    const tenant = await this.tenantsService.create(createTenantDto);
    // بنفس شكل صف القائمة (مع حالة الاشتراك) ليظهر الكارت صحيحاً فوراً
    return this.tenantsService.findListItem(tenant.id);
  }

  /** قائمة الشركات (لمالك النظام) مع حالة آخر اشتراك */
  @Get()
  @SystemAdmin()
  findAll() {
    return this.tenantsService.findAll();
  }

  /** اسم الشركة وشعارها للطباعة والتقارير (لأي مستخدم في الشركة) */
  @Get('me/branding')
  branding(@CurrentUser() user: CurrentUserData) {
    return this.tenantsService.branding(this.ownTenant(user));
  }

  /** رفع شعار الشركة أو تغييره (مدير الشركة) */
  @Patch('me/logo')
  setLogo(@Body() dto: SetTenantLogoDto, @CurrentUser() user: CurrentUserData) {
    const tenantId = this.ownTenant(user);
    this.assertCanAccessTenant(tenantId, user, true);
    return this.tenantsService.setLogo(tenantId, dto.logo);
  }

  /** حذف شعار الشركة (مدير الشركة) */
  @Delete('me/logo')
  removeLogo(@CurrentUser() user: CurrentUserData) {
    const tenantId = this.ownTenant(user);
    this.assertCanAccessTenant(tenantId, user, true);
    return this.tenantsService.setLogo(tenantId, null);
  }

  /** شركة واحدة */
  @Get(':id')
  findOne(@Param('id') id: string, @CurrentUser() user: CurrentUserData) {
    this.assertCanAccessTenant(id, user);
    return this.tenantsService.findOne(id);
  }

  /** تعديل بيانات شركة (الدولة تحدد عملتها ومنطقتها الزمنية) */
  @Patch(':id')
  update(
    @Param('id') id: string,
    @Body() updateTenantDto: UpdateTenantDto,
    @CurrentUser() user: CurrentUserData,
  ) {
    this.assertCanAccessTenant(id, user, true);
    // الدولة تحدد عملة كل مبالغ الشركة: تغييرها بعد الإنشاء لمالك النظام فقط
    if (
      !user.isSystemAdmin &&
      updateTenantDto.country &&
      updateTenantDto.country !== user.country
    ) {
      throw new ForbiddenException(
        'لا يمكن تغيير دولة الشركة بعد إنشائها. تواصل مع الدعم.',
      );
    }
    return this.tenantsService.update(id, updateTenantDto);
  }

  /** ما يمنع نقل شركة إلى دولة أخرى وما يحتاج مراجعة بعده (لمالك النظام) */
  @Get(':id/country-change/:to')
  @SystemAdmin()
  countryChange(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('to') to: string,
  ) {
    return this.tenantsService.countryChange(id, to);
  }

  /**
   * معاينة تصفير حساب شركة (لمالك النظام): ما سيُحذف وما يبقى (الشركة، الاشتراك،
   * مديرها الأول)، بلا أي أثر.
   */
  @Get(':id/reset-preview')
  @SystemAdmin()
  resetPreview(@Param('id', ParseUUIDPipe) id: string) {
    return this.tenantReset.preview(id);
  }

  /**
   * تصفير حساب شركة بطلب صاحبها (لمالك النظام): تعود كأنها سجّلت الآن وتبدأ
   * أرقامها من أولها. يتطلب اسم الشركة بالضبط وكلمة مرور مالك النظام، ويُؤرشف
   * المحذوف 30 يوماً على السيرفر.
   */
  @Post(':id/reset')
  @SystemAdmin()
  @HttpCode(200)
  reset(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ResetTenantDto,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.tenantReset.reset(id, dto.confirmName, dto.password, user);
  }

  /** حذف شركة (لمالك النظام) */
  @Delete(':id')
  @SystemAdmin()
  async remove(@Param('id') id: string) {
    await this.tenantsService.remove(id);
    return { message: 'تم حذف الشركة وجميع بياناتها المرتبطة بنجاح' };
  }
}

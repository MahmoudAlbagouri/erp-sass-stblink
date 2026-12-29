// src/modules/roles/roles.controller.ts
import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { apiTag } from '../../config/swagger.config';
import { RolesService } from './roles.service';
import { CreateRoleDto } from './dto/create-role.dto';
import { UpdateRoleDto } from './dto/update-role.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import {
  AnyPermission,
  Permissions,
} from '../../common/decorators/permissions.decorator';
import { LOOKUP_ACCESS } from '../../common/constants/lookup-access';
import {
  CurrentUser,
  type CurrentUserData,
} from '../../common/decorators/current-user.decorator';
import { CurrentTenantId } from '../../common/decorators/current-tenant-id.decorator';
// ✅ استيراد الثوابت
import { PERMS } from '../../common/constants/permissions';
import { CompanyWide } from '../../common/decorators/data-scope.decorator';

@ApiTags(apiTag('ROLES'))
@CompanyWide()
@Controller('roles')
@UseGuards(JwtAuthGuard)
export class RolesController {
  constructor(private readonly rolesService: RolesService) {}

  /** إضافة دور بصلاحياته */
  @Post()
  @Permissions(PERMS.ROLE_CREATE)
  @UseGuards(PermissionsGuard)
  create(
    @Body() dto: CreateRoleDto,
    @CurrentUser() user: CurrentUserData,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.rolesService.create(dto, user, tenantId);
  }

  /** قائمة الأدوار */
  @Get()
  @AnyPermission(...LOOKUP_ACCESS.ROLES)
  @UseGuards(PermissionsGuard)
  findAll(
    @CurrentUser() user: CurrentUserData,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.rolesService.findAll(user, tenantId);
  }

  /** دور واحد بصلاحياته */
  @Get(':id')
  @Permissions(PERMS.ROLE_VIEW)
  @UseGuards(PermissionsGuard)
  findOne(
    @Param('id') id: string,
    @CurrentUser() user: CurrentUserData,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.rolesService.findOne(id, user, tenantId);
  }

  /** تعديل دور أو صلاحياته */
  @Patch(':id')
  @Permissions(PERMS.ROLE_UPDATE)
  @UseGuards(PermissionsGuard)
  update(
    @Param('id') id: string,
    @Body() dto: UpdateRoleDto,
    @CurrentUser() user: CurrentUserData,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.rolesService.update(id, dto, user, tenantId);
  }

  /** حذف دور */
  @Delete(':id')
  @Permissions(PERMS.ROLE_DELETE)
  @UseGuards(PermissionsGuard)
  remove(
    @Param('id') id: string,
    @CurrentUser() user: CurrentUserData,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.rolesService.remove(id, user, tenantId);
  }
}

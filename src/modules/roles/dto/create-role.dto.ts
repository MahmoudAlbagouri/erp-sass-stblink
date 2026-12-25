// src/modules/roles/dto/create-role.dto.ts
import {
  IsString,
  IsNotEmpty,
  IsArray,
  IsEnum,
  IsIn,
  IsOptional,
} from 'class-validator';
import {
  DATA_SCOPES,
  type DataScope,
} from '../../../common/constants/data-scope';
import { PermissionScope } from '../../permissions/entities/permission.entity';

export class CreateRoleDto {
  @IsString()
  @IsNotEmpty()
  name!: string;

  @IsEnum(PermissionScope)
  @IsOptional()
  scope?: PermissionScope = PermissionScope.TENANT;

  @IsArray()
  permissionIds!: string[];

  /**
   * نطاق رؤية الموظفين: `all` كل الموظفين (الافتراضي)، `team` فريقه فقط (من تحته
   * في الهيكل بكل المستويات، ومن ينوب عنهم، وقسمه إن كان رئيسه والشركة فعّلت
   * ذلك). الإجراءات على مستوى الشركة (المسير، الإعدادات، الأدوار…) ممنوعة عليه.
   */
  @IsOptional()
  @IsIn(DATA_SCOPES)
  dataScope?: DataScope;
}

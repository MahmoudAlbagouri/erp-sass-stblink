// src/modules/talent/talent-access.ts
// مساعدات مشتركة: موظفو الشركة داخل فروع المستخدم وفريقه، وهل يملك صلاحية بعينها
// (للمدير المباشر بلا صلاحية: يملأ تقييم فريقه وحده).
import { NotFoundException } from '@nestjs/common';
import { EntityManager, In } from 'typeorm';
import { assertEmployeeVisible } from '../branches/branch-scope';
import type { CurrentUserData } from '../../common/types/auth.types';
import { Employee } from '../employees/entities/employee.entity';

/** موظفو الشركة بالمعرّفات، كلهم داخل فروع المستخدم وفريقه وإلا 404 */
export async function visibleEmployees(
  manager: EntityManager,
  tenantId: string,
  ids: string[],
): Promise<Employee[]> {
  const unique = [...new Set(ids)];
  if (!unique.length) return [];
  const employees = await manager.find(Employee, {
    where: { tenantId, id: In(unique) },
  });
  if (employees.length !== unique.length) {
    throw new NotFoundException('موظف غير موجود');
  }
  for (const employee of employees) {
    assertEmployeeVisible(employee, 'موظف غير موجود');
  }
  return employees;
}

export const hasPermission = (user: CurrentUserData, name: string): boolean =>
  !!user.isSuperAdmin || !!user.permissions?.includes(name);

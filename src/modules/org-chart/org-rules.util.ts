// قواعد تعديل الهيكل: دالة واحدة يمر بها كل من يغيّر مديراً (ملف الموظف،
// التهيئة، وشجرة الهيكل).
import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { Employee } from '../employees/entities/employee.entity';
import { subordinateIds } from '../approvals/org.util';

/** المدير موظف نشط من الشركة، وليس الموظف نفسه ولا أحداً تحته (حلقة) */
export async function assertManagerAllowed(
  manager: EntityManager,
  tenantId: string,
  employeeId: string | null,
  managerId: string,
): Promise<void> {
  const boss = await manager.findOne(Employee, {
    where: { id: managerId, tenantId },
    select: { id: true, fullName: true, status: true },
  });
  if (!boss) throw new NotFoundException('المدير المباشر غير موجود');
  if (boss.status === 'terminated') {
    throw new BadRequestException(
      `${boss.fullName} منتهية خدمته: لا يكون مديراً`,
    );
  }
  if (!employeeId) return;
  if (employeeId === managerId) {
    throw new BadRequestException('الموظف لا يكون مدير نفسه');
  }
  const below = await subordinateIds(manager, tenantId, employeeId);
  if (below.includes(managerId)) {
    throw new BadRequestException(
      `${boss.fullName} يعمل تحت هذا الموظف في الهيكل: لا يكون مديره`,
    );
  }
}

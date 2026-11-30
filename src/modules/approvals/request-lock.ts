// قفل الطلب أثناء البتّ فيه: القرار وحالة الطلب في معاملة واحدة، ومن قرر في اللحظة
// نفسها يُخبَر بأنه سُبق بدل أن يُكتب قراره فوق الأول.
import { ConflictException } from '@nestjs/common';
import type { EntityManager, EntityTarget } from 'typeorm';
import { Employee } from '../employees/entities/employee.entity';

/** يقفل صف الطلب حتى نهاية المعاملة، ويرفض إن تغيّرت حالته عما قُرئ قبلها */
export async function lockRequest(
  manager: EntityManager,
  entity: EntityTarget<{ id: string; tenantId: string; status: string }>,
  ref: { id: string; tenantId: string; status: string },
): Promise<void> {
  // query builder: بلا علاقات eager (قفل مع LEFT JOIN يرفضه PostgreSQL)
  const row = await manager
    .createQueryBuilder(entity, 'r')
    .where('r.id = :id AND r.tenantId = :tenantId', {
      id: ref.id,
      tenantId: ref.tenantId,
    })
    .setLock('pessimistic_write')
    .getOne();
  if (row?.status !== ref.status) {
    throw new ConflictException('بُتّ في هذا الطلب للتو — حدّث الصفحة');
  }
}

/** يقفل صف الموظف: سقوفه (القروض) تُحسب لطلب واحد في المرة */
export async function lockEmployee(
  manager: EntityManager,
  tenantId: string,
  employeeId: string,
): Promise<void> {
  await manager
    .createQueryBuilder(Employee, 'e')
    .select('e.id')
    .where('e.id = :employeeId AND e.tenantId = :tenantId', {
      employeeId,
      tenantId,
    })
    .setLock('pessimistic_write')
    .getOne();
}

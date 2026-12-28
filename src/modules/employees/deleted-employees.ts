// src/modules/employees/deleted-employees.ts
// الموظف المحذوف (حذف ناعم) في سجلاته القديمة: القروض والمسيرات وغيرها تاريخ
// لا يُحذف بحذف صاحبه، لكن TypeORM يُسقط المحذوف من العلاقات فيصل السجل بلا
// صاحب ("-" في القائمة، أو عطل في صفحة المسير). هنا يعود إليه اسمه.
import { In, type EntityManager } from 'typeorm';
import { Employee } from './entities/employee.entity';

interface EmployeeOwned {
  employeeId: string;
  employee?: Employee | null;
}

/**
 * يملأ `employee` لسجلات موظفين محذوفين (و`deletedAt` فيه: به تعرف الواجهة أنه
 * محذوف). السجلات نفسها قُيّدت بالشركة والفروع قبل هذا.
 */
export async function attachDeletedEmployees<T extends EmployeeOwned>(
  manager: EntityManager,
  tenantId: string,
  rows: T[],
): Promise<T[]> {
  const orphans = rows.filter((row) => !row.employee && row.employeeId);
  if (!orphans.length) return rows;
  const employees = await manager.find(Employee, {
    where: { tenantId, id: In([...new Set(orphans.map((r) => r.employeeId))]) },
    relations: { department: true },
    withDeleted: true,
  });
  const byId = new Map(employees.map((employee) => [employee.id, employee]));
  for (const row of orphans) {
    const employee = byId.get(row.employeeId);
    if (employee) row.employee = employee;
  }
  return rows;
}

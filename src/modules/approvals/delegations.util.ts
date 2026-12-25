// صلاحيات مفوَّضة لمستخدم اليوم — تُقرأ عند إصدار توكنه (auth.service) فتدخل مع
// صلاحيات دوره، وتنتهي وحدها بانتهاء الإجازة.
import type { EntityManager } from 'typeorm';

export interface DelegatedAccess {
  permissions: string[];
  /** فروع الغائب المقيَّد: تُضاف لفروع البديل المقيَّد */
  branchIds: string[];
  /** فُوِّض من دور نطاقه «فريقه فقط»: البديل بلا دور يُقيَّد بفريق الغائب */
  teamScoped: boolean;
  /** الموظفون الذين فوّضوه: فرقهم تدخل في فريقه */
  fromEmployeeIds: string[];
}

/**
 * شرط تفويض نافذ في جدول permission_delegations (بالاسم المستعار d): غير ملغى
 * واليوم بين طرفيه.
 */
export const activeDelegationSql = (today: string): string =>
  `d."revokedAt" IS NULL AND d."startDate" <= ${today} AND d."endDate" >= ${today}`;

export async function delegatedAccess(
  manager: EntityManager,
  tenantId: string,
  userId: string,
  today: string,
): Promise<DelegatedAccess> {
  const rows = await manager.query<
    {
      permissions: string[];
      branchIds: string[];
      dataScope: string | null;
      fromEmployeeId: string;
    }[]
  >(
    `SELECT CASE WHEN d.mode = 'custom' THEN d.permissions
                 ELSE ARRAY(SELECT p.name::text
                              FROM roles_permissions_permissions rp
                              JOIN permissions p ON p.id = rp."permissionsId"
                             WHERE rp."rolesId" = u.role_id
                               AND p.name NOT LIKE 'system:%')
            END AS permissions,
            ARRAY(SELECT ub.branch_id::text FROM user_branches ub
                   WHERE ub.user_id = u.id) AS "branchIds",
            (SELECT r.data_scope FROM roles r WHERE r.id = u.role_id) AS "dataScope",
            e.id AS "fromEmployeeId"
       FROM permission_delegations d
       JOIN employees e ON e.id = d."fromEmployeeId"
       LEFT JOIN users u ON u.id = e.user_id
      WHERE d."tenantId" = $1 AND d."toUserId" = $2
        AND ${activeDelegationSql('$3::date')}`,
    [tenantId, userId, today],
  );
  return {
    permissions: [...new Set(rows.flatMap((r) => r.permissions ?? []))],
    branchIds: [...new Set(rows.flatMap((r) => r.branchIds ?? []))],
    teamScoped: rows.some((r) => r.dataScope === 'team'),
    fromEmployeeIds: [...new Set(rows.map((r) => r.fromEmployeeId))],
  };
}

// أسئلة الهيكل التنظيمي المشتركة: سلسلة مديري موظف، ومن تحته، ومن ينوب عن
// مدير في إجازته. دوال على EntityManager (لا خدمة) فيستعملها أي موديول.
import type { EntityManager } from 'typeorm';

export interface OrgManager {
  employeeId: string;
  fullName: string;
  /** حساب دخوله الفعّال (null = لا يستطيع أن يقرر) */
  userId: string | null;
  /** 1 = المدير المباشر */
  level: number;
}

/** أعمق هيكل يُتبع (حماية من حلقة في بيانات قديمة) */
const MAX_DEPTH = 30;

/** مديرو الموظف من المباشر صعوداً (النشطون فقط) */
export async function managerChain(
  manager: EntityManager,
  tenantId: string,
  employeeId: string,
): Promise<OrgManager[]> {
  return manager.query<OrgManager[]>(
    `WITH RECURSIVE chain AS (
       SELECT e.manager_id AS id, 1 AS level, ARRAY[e.id] AS seen
         FROM employees e
        WHERE e.id = $1 AND e.tenant_id = $2
       UNION ALL
       SELECT m.manager_id, c.level + 1, c.seen || m.id
         FROM chain c JOIN employees m ON m.id = c.id
        WHERE c.level < ${MAX_DEPTH} AND NOT m.id = ANY(c.seen))
     SELECT m.id AS "employeeId", m."fullName", u.id AS "userId", c.level
       FROM chain c
       JOIN employees m ON m.id = c.id AND m.tenant_id = $2
                       AND m."deletedAt" IS NULL AND m.status = 'active'
       LEFT JOIN users u ON u.id = m.user_id AND u.deleted_at IS NULL
                        AND u.status = 'active'
      ORDER BY c.level`,
    [employeeId, tenantId],
  );
}

/** كل من تحت الموظف في الهيكل (مباشر وغير مباشر) */
export async function subordinateIds(
  manager: EntityManager,
  tenantId: string,
  employeeId: string,
): Promise<string[]> {
  const rows = await manager.query<{ id: string }[]>(
    `WITH RECURSIVE team AS (
       SELECT e.id, 1 AS level FROM employees e
        WHERE e.manager_id = $1 AND e.tenant_id = $2 AND e."deletedAt" IS NULL
       UNION
       SELECT e.id, t.level + 1 FROM employees e JOIN team t ON e.manager_id = t.id
        WHERE e.tenant_id = $2 AND e."deletedAt" IS NULL
          AND t.level < ${MAX_DEPTH})
     SELECT DISTINCT id FROM team WHERE id <> $1`,
    [employeeId, tenantId],
  );
  return rows.map((r) => r.id);
}

/**
 * مدير قسم الموظف (`departments.manager_id`) إن كان نشطاً — null إن لم يكن له
 * قسم بمدير، أو كان هو نفسه مدير قسمه. لا يقرر إلا إن فعّلت الشركة
 * `departmentHeadApproves`.
 */
export async function departmentHeadOf(
  manager: EntityManager,
  tenantId: string,
  employeeId: string,
): Promise<OrgManager | null> {
  const [head] = await manager.query<OrgManager[]>(
    `SELECT m.id AS "employeeId", m."fullName", u.id AS "userId", 1 AS level
       FROM employees e
       JOIN departments d ON d.id = e.department_id
       JOIN employees m ON m.id = d.manager_id AND m."deletedAt" IS NULL
                       AND m.status = 'active'
       LEFT JOIN users u ON u.id = m.user_id AND u.deleted_at IS NULL
                        AND u.status = 'active'
      WHERE e.id = $1 AND e.tenant_id::text = $2::text AND m.id <> e.id`,
    [employeeId, tenantId],
  );
  return head ?? null;
}

/** موظفو الأقسام التي يرأسها `headEmployeeId` (عداه هو) */
export async function departmentMemberIds(
  manager: EntityManager,
  tenantId: string,
  headEmployeeId: string,
): Promise<string[]> {
  const rows = await manager.query<{ id: string }[]>(
    `SELECT e.id FROM employees e
       JOIN departments d ON d.id = e.department_id
      WHERE d.manager_id = $1 AND e.tenant_id::text = $2::text
        AND e."deletedAt" IS NULL AND e.id <> $1`,
    [headEmployeeId, tenantId],
  );
  return rows.map((r) => r.id);
}

/**
 * الموظفون الذين ينوب عنهم `employeeId` اليوم: اختير بديلاً لهم في إجازة معتمدة
 * جارية. يقرر في طلباتهم بدلاً منهم.
 */
export async function substitutedBy(
  manager: EntityManager,
  tenantId: string,
  employeeId: string,
  today: string,
): Promise<{ employeeId: string; fullName: string }[]> {
  return manager.query(
    `SELECT DISTINCT e.id AS "employeeId", e."fullName"
       FROM leave_requests l
       JOIN employees e ON e.id = l."employeeId"
      WHERE l.tenant_id = $1 AND l.substitute_employee_id = $2
        AND l.status = 'approved'
        AND l."startDate" <= $3::date AND l."endDate" >= $3::date`,
    [tenantId, employeeId, today],
  );
}

/**
 * فريق الموظف كما يراه النظام كله (مركز الطلبات ونطاق «فريقه فقط»): من تحته في
 * الهيكل بكل المستويات، وموظفو قسمه إن كان رئيسه (و`departmentHead` مفعّل في
 * الشركة)، ومثلهم لمن ينوب عنه اليوم — عداه هو.
 */
export async function teamMemberIds(
  manager: EntityManager,
  tenantId: string,
  employeeId: string,
  today: string,
  departmentHead: boolean,
): Promise<string[]> {
  const absent = await substitutedBy(manager, tenantId, employeeId, today);
  const people = [employeeId, ...absent.map((a) => a.employeeId)];
  const teams = await Promise.all(
    people.flatMap((id) => [
      subordinateIds(manager, tenantId, id),
      departmentHead
        ? departmentMemberIds(manager, tenantId, id)
        : Promise.resolve<string[]>([]),
    ]),
  );
  return [...new Set(teams.flat())].filter((id) => id !== employeeId);
}

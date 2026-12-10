// src/modules/permissions/permission-features.registry.ts
// أي ميزة باقة تحتاجها كل صلاحية — مستنتجة من الكود نفسه لا من قائمة يدوية: كل
// مسار يحمل @Permissions و@RequiresFeature معاً، فالصلاحية تتبع ميزات مساراتها.
//
// - صلاحية على مسار بلا ميزة ← أساسية: تظهر لكل باقة (المستخدمون، الأدوار…).
// - على مسارات بميزات ← تظهر إن كانت في الباقة أي ميزة منها.
// قائمة اختيار الصلاحيات للشركة (GET /permissions) لا تعرض ما لا تملكه باقتها.
import { Injectable } from '@nestjs/common';
import { FEATURES } from '../../common/constants/features';
import { PERMS } from '../../common/constants/permissions';

interface Requirement {
  /** على مسار واحد على الأقل بلا ميزة: متاحة لكل باقة */
  core: boolean;
  /** ميزات مساراتها (تكفي أي واحدة) */
  features: Set<string>;
}

/**
 * صلاحيات لا تحرس مساراً بعينه (تُفحص داخل الخدمات): ميزتها هنا. صلاحية جديدة
 * من هذا النوع تُضاف هنا، وإلا عُدّت أساسية.
 */
const SERVICE_ONLY: Record<string, string[]> = {
  [PERMS.LOAN_EXCEED_EOS.name]: [FEATURES.LOANS_MODULE.name],
  [PERMS.SALES_PROFIT_VIEW.name]: [FEATURES.SALES_MODULE.name],
  [PERMS.PRODUCTION_CLOSE.name]: [FEATURES.MANUFACTURING_MODULE.name],
  // الراتب جزء من موديول الموظفين (salaries.controller)
  [PERMS.SALARY_CREATE.name]: [FEATURES.EMPLOYEES_MODULE.name],
};

/** كل أسماء الصلاحيات المعرّفة في الكود (غيرها في القاعدة بقايا قديمة) */
const KNOWN = new Set(
  Object.values(PERMS as Record<string, { name: string }>).map((p) => p.name),
);

@Injectable()
export class PermissionFeaturesRegistry {
  private readonly requirements = new Map<string, Requirement>();

  /** مسار يحرسه `permission` ويحتاج `feature` (غيابها = بلا ميزة) */
  register(permission: string, feature?: string | null): void {
    const entry = this.requirements.get(permission) ?? {
      core: false,
      features: new Set<string>(),
    };
    if (!feature) entry.core = true;
    else for (const name of feature.split('|')) entry.features.add(name);
    this.requirements.set(permission, entry);
  }

  /**
   * هل تظهر الصلاحية لشركة بهذه الميزات؟ `features` null = بلا قيود باقة.
   * صلاحية معرّفة في الكود لا يحرس بها مسار: ميزتها من SERVICE_ONLY وإلا أساسية.
   * اسم غير معروف للكود (بقايا في القاعدة): لا يظهر.
   */
  availableTo(
    permission: string,
    features: ReadonlySet<string> | null,
  ): boolean {
    if (!features) return true;
    const entry = this.requirements.get(permission);
    if (entry) {
      return entry.core || [...entry.features].some((f) => features.has(f));
    }
    const owners = SERVICE_ONLY[permission];
    if (owners) return owners.some((f) => features.has(f));
    return KNOWN.has(permission);
  }
}

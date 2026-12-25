// وجهة كل إشعار: صفحة سجله نفسه لا قائمته — الضغط على الإشعار يفتح الطلب أو
// الموظف أو المستند المقصود مباشرة (الواجهة تقرأ open من الرابط).

type RequestKind =
  | 'leave'
  | 'advance'
  | 'loan'
  | 'resignation'
  | 'bonus'
  | 'deduction'
  | 'attendance';

export const NotificationLink = {
  /** طلب موظف في مركز الطلبات (لصاحبه ولمن يعتمده) */
  request: (kind: RequestKind, id: string): string =>
    `/dashboard/requests?open=${kind}:${id}`,
  employee: (id: string, tab?: string): string =>
    `/dashboard/employees/${id}${tab ? `?tab=${tab}` : ''}`,
  /** ملفي الشخصي على قسم بعينه */
  profile: (tab?: string): string =>
    `/dashboard/profile${tab ? `?tab=${tab}` : ''}`,
  settlement: (id: string): string => `/dashboard/settlements?open=${id}`,
  transfer: (id: string): string => `/dashboard/inventory/transfers?open=${id}`,
  posShift: (id: string): string => `/dashboard/pos/shifts?open=${id}`,
  salesInvoice: (id: string): string => `/dashboard/sales?open=${id}`,
  purchaseInvoice: (id: string): string => `/dashboard/purchasing?open=${id}`,
  stock: (warehouseId: string, search?: string): string =>
    `/dashboard/inventory?warehouseId=${warehouseId}${
      search ? `&search=${encodeURIComponent(search)}` : '&alert=low'
    }`,
  device: (id: string): string =>
    `/dashboard/attendance?tab=devices&open=${id}`,
  orgChart: (employeeId: string): string =>
    `/dashboard?org=${employeeId}#org-chart`,
};

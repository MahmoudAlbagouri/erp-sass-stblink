// src/modules/authz/ttl-cache.ts
// ذاكرة مؤقتة بعمر لكل مدخل وحد أقصى للحجم، مع دمج الطلبات المتزامنة: عشرة طلبات
// لمستخدم واحد عند فتح الصفحة تنتظر نفس الاستعلام بدل عشرة.
//
// عملية واحدة في الإنتاج (PM2 fork): المسح المباشر يكفي. أكثر من عملية يحتاج
// بث المسح بينها (Redis pub/sub) — العمر القصير هو الحد الأقصى للتأخير حتى ذلك.

interface Entry<V> {
  value: V;
  expiresAt: number;
}

export class TtlCache<V> {
  private readonly entries = new Map<string, Entry<V>>();
  private readonly loading = new Map<string, Promise<V>>();
  /** يزيد مع كل مسح: تحميل بدأ قبل المسح لا يُحفظ (قد يحمل بيانات قديمة) */
  private generation = 0;

  constructor(
    private readonly ttlMs: number,
    private readonly maxEntries = 20_000,
  ) {}

  /** القيمة من الذاكرة، أو من `load` (مرة واحدة مهما تزامنت الطلبات) */
  async get(key: string, load: () => Promise<V>): Promise<V> {
    const hit = this.entries.get(key);
    if (hit && hit.expiresAt > Date.now()) return hit.value;

    const pending = this.loading.get(key);
    if (pending) return pending;

    const generation = this.generation;
    const promise = load()
      .then((value) => {
        if (generation === this.generation) this.set(key, value);
        return value;
      })
      .finally(() => this.loading.delete(key));
    this.loading.set(key, promise);
    return promise;
  }

  set(key: string, value: V): void {
    this.entries.delete(key);
    if (this.entries.size >= this.maxEntries) {
      // الأقدم إدخالاً أولاً (Map يحفظ الترتيب)
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    this.entries.set(key, { value, expiresAt: Date.now() + this.ttlMs });
  }

  delete(key: string): void {
    this.generation += 1;
    this.entries.delete(key);
  }

  /** يمسح كل مدخل يطابق الشرط */
  deleteWhere(match: (value: V, key: string) => boolean): void {
    this.generation += 1;
    for (const [key, entry] of this.entries) {
      if (match(entry.value, key)) this.entries.delete(key);
    }
  }

  clear(): void {
    this.generation += 1;
    this.entries.clear();
  }
}

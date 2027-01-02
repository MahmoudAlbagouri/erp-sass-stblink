# الأصناف (`catalog`)

> المنتجات والخدمات: أسعارها، وحداتها، باركوداتها، تصنيفاتها، وضرائبها.

## الغرض

دليل ما تبيعه الشركة وتشتريه. كل الموديولات التجارية تشير إلى أصنافه.

## المفاهيم والقواعد

- **ثلاثة أنواع**: `stocked` بضاعة لها رصيد مخزني، و`service` خدمة بلا مخزون
  (توصيل، رسوم) — لا تدخل مستندات المخزون ولا تخرج منه عند البيع، و`composite`
  **صنف مركّب** (طبق، وجبة): لا رصيد له، وبيعه يخصم مكوّنات وصفته من المخزون
  (انظر [pos.md](pos.md#المطاعم-المتقدمة) و[manufacturing.md](manufacturing.md)).
- **يُشترى أم يُصنَّع** (`procurement`: `buy` / `make`): به يقرر تخطيط الاحتياجات
  هل يقترح شراءه أم يفك قائمة مكوّناته.
- **تتبع الدفعات** (`trackLots`، ميزة `lot_tracking`): للأصناف المخزنية فقط،
  و**مدة الصلاحية** (`shelfLifeDays`) تقترح تاريخ انتهاء كل دفعة. التفاصيل في
  [inventory.md](inventory.md#الدفعات-وتواريخ-الانتهاء-ميزة-lot_tracking).
- **تتبع الأرقام التسلسلية** (`tracksSerials`، IMEI / سيريال): للأصناف المخزنية
  فقط (غيرها ← 400)، و**مدة الضمان** (`warrantyMonths`، 1–240 شهراً، null = بلا
  ضمان) تبدأ من يوم البيع. الأرقام إلزامية عند الشراء واختيارية عند البيع —
  التفاصيل في [inventory.md](inventory.md#الأرقام-التسلسلية-والضمان). ينزلان للكاشير
  مع الصنف (`PosProduct`)، والمتغيرات ترثهما من العائلة.
- **كود الصنف** (SKU) فريد داخل الشركة ويُولَّد تلقائياً إن لم يُدخل.
- **وحدة الأساس**: بها يُحسب المخزون وسعر البيع الأساسي. للصنف **وحدات أخرى**
  (كرتون = 12 قطعة) لكل منها معامل تحويل وسعر خاص اختياري.
- **باركودات** متعددة للصنف، وكل باركود قد يخص وحدة معيّنة.
- **السعر شامل الضريبة أم قبلها**: يُحدَّد على الصنف (المعتاد في التجزئة: شامل).
- **أقل سعر بيع** (اختياري): حد لا ينزل عنه الكاشير بعد الخصم.
- **يُباع بالوزن**: للميزان والباركود الموزون؛ والوحدة تحدد هل تقبل كسوراً.
- **سعر مفتوح** (`openPrice`): لا سعر ثابت (خدمة، خضار بالقيمة) — شاشة الكاشير
  تطلب السعر عند إضافته، وسعر البيع اقتراح فقط. انظر
  [../pos-screen.md](../pos-screen.md#الصنف-بسعر-مفتوح).
- **التصنيفات** شجرية (رئيسي ← فرعي) ولها لون يظهر على زر الكاشير.
- **الضرائب** (تبدأ بنسبة الدولة السارية يوم أول فتح): نسب مع تصنيفها لدى هيئة الزكاة والضريبة، وواحدة افتراضية
  للأصناف الجديدة.
- الحذف منطقي: الفواتير القديمة تبقى تشير للصنف، والفاتورة تنسخ اسمه وكوده
  وضريبته وقت البيع فلا تتغير لو عُدّل لاحقاً.
- حد الباقة: `max_products`.
- `updatedAt` أساس مزامنة شاشة الكاشير ("ما تغيّر منذ آخر سحب").

### متغيرات الأصناف (المقاس واللون)

- **الخاصية** (`product_attributes`) على مستوى الشركة: «المقاس» بقيمه S/M/L،
  «اللون» بقيمه. ترتيب القيم = ترتيب العرض، ولكل قيمة **رمز** قصير اختياري
  (حروف وأرقام، يُحفظ كبيراً) يدخل كود المتغير. خاصية واحدة للشركة كلها تجعل
  تحليل «منحنى المقاسات» ممكناً عبر كل الأصناف.
- **العائلة** (`product_families`) = صنف واحد بمتغيراته. **كل متغير صنف كامل**
  في `products` (رصيد، باركود، سعر، وحدات) مربوط بـ `familyId` ومفتاح تركيبته
  `variantKey` (معرّفات قيمه مرتبة) — فالمخزون والبيع والكاشير والمشتريات لا
  يعرفون شيئاً جديداً. قيم كل متغير في `product_variant_values`.
- **الإنشاء مصفوفة**: تختار حتى 3 خصائص وقيم كل منها، فتُولَّد كل التركيبات
  (حتى 200 في الطلب) بقالب واحد (الوحدة، الضريبة، السعر، التصنيف). الاسم
  «تيشيرت — M / أحمر»، والكود `الأساس-رمز-رمز` (أو ترتيب القيمة بلا رمز). حد
  الخطة يُفحص للعدد كله: تدخل العائلة كلها أو لا يدخل شيء.
- **خصائص العائلة ثابتة**: قيم جديدة (مقاس XL) تضيف التركيبات الناقصة فقط بقالب
  أول متغير، وأي تركيبة موجودة تُتخطى.
- **دفعة واحدة على الكل**: إعادة تسمية العائلة تعيد تسمية متغيراتها، وسعر موحد
  (لا ينزل عن أقل سعر بيع لأي متغير)، وإيقاف/تفعيل. إعادة تسمية قيمة في الخاصية
  تعيد تسمية كل متغير يحملها. كل ذلك يحدّث `updatedAt` فتلتقطه مزامنة الكاشير.
- **لا تُحذف قيمة مستخدمة** في متغيرات (يوقَف المتغير بدلها)، ولا خاصية تستخدمها
  عائلة. حذف العائلة منطقي لها ولمتغيراتها، وباركوداتها تُحرَّر.
- كل متغير يبقى قابلاً للتعديل وحده من صفحة الأصناف (سعر مقاس كبير مختلف).

### قوائم الأسعار

- **القائمة** (`price_lists`): جملة، موزعون، عملاء كبار. أسطرها
  (`price_list_items`) سعر لصنف **ووحدة** من **كمية دنيا** (شرائح: من 1 بسعر،
  ومن 10 بأقل). السعر بأساس سعر الصنف (شامل الضريبة إن كان سعره شاملاً).
- **ترتيب حساب سعر السطر**: أعلى شريحة لا تتجاوز الكمية بوحدة السطر ← وإلا شريحة
  وحدة الأساس × معامل الوحدة (بكمية الأساس) ← وإلا سعر الصنف معدّلاً بنسبة
  القائمة (`adjustmentPercent`: −5 = أقل 5%) ← وإلا سعر الصنف. ولا ينزل الناتج عن
  **أقل سعر بيع** للصنف (يُرفع إليه ويُعلَّم `raisedToMinimum`). سطر في القائمة
  تحت أقل سعر بيع يُرفض عند الحفظ.
- **السريان**: قائمة موقوفة أو خارج فترتها (`validFrom`/`validTo` بتوقيت الشركة
  ويوم المستند) لا تُطبَّق: السعر سعر الصنف مع سبب (`skipReason`).
- **الربط بالعميل** (`customers.priceListId`): اختيار العميل في الفاتورة أو أمر
  البيع أو عرض السعر يجعل قائمته قائمة المستند ويملأ الأسعار؛ والسعر يبقى قابلاً
  للتعديل، والمعدَّل باليد لا يُكتب فوقه. المستند يحفظ `priceListId` في رأسه
  (تاريخ للتحليل)، وينتقل مع التحويل: عرض ← أمر ← فاتورة.
- معرّف القائمة على مسودة يُقبل ولو أُوقفت أو حُذفت بعدها (لا تُرفض مسودة لتغيّر
  القائمة)، أما ربطها بعميل فيحتاج قائمة قائمة. حذف القائمة يفك ربط عملائها.
- **ليست في الكاشير** في هذه المرحلة: الكاشير يبيع بسعر الصنف وعروضه.
- حساب الأسعار: `POST /catalog/price-lists/resolve` (قائمة بعينها، للملصقات)،
  و`POST /sales/prices/resolve` (قائمة العميل، لمستندات البيع؛ بلا أسطر = اسم
  القائمة وحده).

### الباركود الداخلي والملصقات

- **الباركود الداخلي** EAN-13 يبدأ بـ `040` (مدى GS1 للترقيم داخل الشركة) +
  عدّاد 9 خانات + خانة تحقق. يُولَّد لكل صنف مختار بلا باركود لوحدة الأساس
  (الخدمات تُتخطى)، بعدّاد متصل يكمل بعد أكبر رقم داخلي، وبقفل على مستوى الشركة
  فلا يتكرر رقم مع طلبين متزامنين.
- **لا يتعارض مع الميزان**: بادئة ميزان `04` في إعدادات الكاشير تمنع التوليد،
  وحفظ بادئة `04` يُرفض ما دامت أصناف تحمل باركوداً داخلياً.
- **الملصقات** (الويب): رول حراري 38×25 / 50×25 / 50×30 / 58×40 ملم، أو أوراق A4
  لاصقة (24 / 40 / 65 ملصقاً). الخطوط تُرسم SVG في المتصفح (EAN-13 للباركود
  الصحيح و12 خانة، وCode 128 لغيره) بلا مكتبة. تمتلئ الصفحة من فاتورة شراء معتمدة
  (ملصق لكل قطعة مستلمة) أو عائلة متغيرات أو أصناف مختارة، والسعر من سعر الصنف أو
  قائمة أسعار، وشامل الضريبة اختيارياً.

## علاقته بباقي النظام

- يعتمد عليه: `inventory`، `purchasing`، `sales`، `pos`.
- استيراد قائمة أصناف مع رصيدها الافتتاحي: `POST /inventory/stock/import-products`.
- `PriceListsService` مُصدَّرة: المبيعات تتحقق بها من `priceListId` على العميل
  والمستندات وتحسب قائمة العميل. حذف القائمة يفك ربط العملاء في نفس المعاملة.
- `sales_settings.posOptions.scale` يُقرأ هنا للتحقق من تعارض بادئة الميزان مع
  الباركود الداخلي (والعكس في `SalesSettingsService`).

## صفحات الواجهة

- `/dashboard/products` — الأصناف (شارة العائلة على المتغير، و‎`?open=<id>` يفتح
  الصنف للتعديل).
- `/dashboard/products/families` — متغيرات الأصناف: العائلات ومصفوفة المقاس ×
  اللون بالسعر والرصيد.
- `/dashboard/products/price-lists` — قوائم الأسعار.
- `/dashboard/products/labels` — ملصقات الباركود (‎`?invoiceId=` / ‎`?familyId=` /
  ‎`?productIds=`).
- `/dashboard/products/settings` — التصنيفات والوحدات والضرائب والخصائص.

## المرجع

<!-- AUTO:START — يولّده npm run docs:catalog، لا تعدّله باليد -->

### الملفات

- المجلد: `src/modules/catalog/`
- الخدمات: `catalog-settings.service.ts`، `price-lists.service.ts`، `product-variants.service.ts`، `products-import.service.ts`، `products.service.ts`

### جداول قاعدة البيانات

| الجدول | الكيان | الملف |
|---|---|---|
| `price_lists` | `PriceList` | `price-list.entity.ts` |
| `price_list_items` | `PriceListItem` | `price-list.entity.ts` |
| `product_attributes` | `ProductAttribute` | `product-attribute.entity.ts` |
| `product_attribute_values` | `ProductAttributeValue` | `product-attribute.entity.ts` |
| `product_barcodes` | `ProductBarcode` | `product-barcode.entity.ts` |
| `product_categories` | `ProductCategory` | `product-category.entity.ts` |
| `product_families` | `ProductFamily` | `product-family.entity.ts` |
| `product_variant_values` | `ProductVariantValue` | `product-family.entity.ts` |
| `product_units` | `ProductUnit` | `product-unit.entity.ts` |
| `products` | `Product` | `product.entity.ts` |
| `tax_rates` | `TaxRate` | `tax-rate.entity.ts` |
| `units` | `Unit` | `unit.entity.ts` |

### المسارات (37)

**إعدادات الأصناف** — `catalog-settings.controller.ts` (القسم في Swagger: «إعدادات الأصناف»)

| الطريقة | المسار | الوظيفة | الصلاحية | ميزة الباقة |
|---|---|---|---|---|
| GET | `/catalog/categories` | قائمة تصنيفات الأصناف | عرض الأصناف `view_products` أو من يختار منها (`LOOKUP_ACCESS.CATALOG_SETTINGS`) | موديول الأصناف `products_module` |
| POST | `/catalog/categories` | إضافة تصنيف | إدارة التصنيفات والوحدات والضرائب `manage_catalog_settings` | موديول الأصناف `products_module` |
| PATCH | `/catalog/categories/:id` | تعديل تصنيف | إدارة التصنيفات والوحدات والضرائب `manage_catalog_settings` | موديول الأصناف `products_module` |
| DELETE | `/catalog/categories/:id` | حذف تصنيف | إدارة التصنيفات والوحدات والضرائب `manage_catalog_settings` | موديول الأصناف `products_module` |
| GET | `/catalog/units` | قائمة وحدات القياس | عرض الأصناف `view_products` أو من يختار منها (`LOOKUP_ACCESS.CATALOG_SETTINGS`) | موديول الأصناف `products_module` |
| POST | `/catalog/units` | إضافة وحدة قياس | إدارة التصنيفات والوحدات والضرائب `manage_catalog_settings` | موديول الأصناف `products_module` |
| PATCH | `/catalog/units/:id` | تعديل وحدة قياس | إدارة التصنيفات والوحدات والضرائب `manage_catalog_settings` | موديول الأصناف `products_module` |
| DELETE | `/catalog/units/:id` | حذف وحدة قياس | إدارة التصنيفات والوحدات والضرائب `manage_catalog_settings` | موديول الأصناف `products_module` |
| GET | `/catalog/tax-rates` | قائمة نسب الضريبة | عرض الأصناف `view_products` أو من يختار منها (`LOOKUP_ACCESS.CATALOG_SETTINGS`) | موديول الأصناف `products_module` |
| POST | `/catalog/tax-rates` | إضافة نسبة ضريبة | إدارة التصنيفات والوحدات والضرائب `manage_catalog_settings` | موديول الأصناف `products_module` |
| PATCH | `/catalog/tax-rates/:id` | تعديل نسبة ضريبة | إدارة التصنيفات والوحدات والضرائب `manage_catalog_settings` | موديول الأصناف `products_module` |
| DELETE | `/catalog/tax-rates/:id` | حذف نسبة ضريبة | إدارة التصنيفات والوحدات والضرائب `manage_catalog_settings` | موديول الأصناف `products_module` |

**قوائم الأسعار** — `price-lists.controller.ts` (القسم في Swagger: «قوائم الأسعار»)

| الطريقة | المسار | الوظيفة | الصلاحية | ميزة الباقة |
|---|---|---|---|---|
| GET | `/catalog/price-lists` | القوائم مع عدد أسطرها وعدد العملاء المربوطين بها | عرض الأصناف `view_products` أو من يختار منها (`LOOKUP_ACCESS.PRICE_LISTS`) | موديول الأصناف `products_module` |
| POST | `/catalog/price-lists/resolve` | سعر كل سطر بقائمة (أو بسعر الصنف بلا قائمة)، مع مصدره: list / adjustment / product. السعر بأساس سعر الصنف، ولا ينزل عن أقل سعر بيع. لقائمة العميل: POST /sales/prices/resolve | عرض الأصناف `view_products` | موديول الأصناف `products_module` |
| GET | `/catalog/price-lists/:id` | القائمة بأسطرها، وسعر الصنف لكل سطر للمقارنة | عرض الأصناف `view_products` | موديول الأصناف `products_module` |
| POST | `/catalog/price-lists` | — | تعديل صنف `update_product` | موديول الأصناف `products_module` |
| PATCH | `/catalog/price-lists/:id` | تعديل القائمة. `items` إن أُرسلت تستبدل الأسطر كلها | تعديل صنف `update_product` | موديول الأصناف `products_module` |
| DELETE | `/catalog/price-lists/:id` | حذف منطقي؛ عملاؤها يعودون لسعر الصنف | تعديل صنف `update_product` | موديول الأصناف `products_module` |

**متغيرات الأصناف** — `product-variants.controller.ts` (القسم في Swagger: «متغيرات الأصناف»)

| الطريقة | المسار | الوظيفة | الصلاحية | ميزة الباقة |
|---|---|---|---|---|
| GET | `/catalog/attributes` | الخصائص بقيمها مرتبة | عرض الأصناف `view_products` أو من يختار منها (`LOOKUP_ACCESS.CATALOG_SETTINGS`) | موديول الأصناف `products_module` |
| GET | `/catalog/attributes/:id` | — | عرض الأصناف `view_products` | موديول الأصناف `products_module` |
| POST | `/catalog/attributes` | خاصية جديدة بقيمها (ترتيب القيم = ترتيب العرض: S ثم M ثم L) | إدارة التصنيفات والوحدات والضرائب `manage_catalog_settings` | موديول الأصناف `products_module` |
| PATCH | `/catalog/attributes/:id` | تعديل خاصية. `values` تستبدل القائمة: القيمة بـ id تُعدَّل، وبلا id تُضاف، والغائبة تُحذف (إلا المستخدمة في متغيرات ← 400). إعادة تسمية قيمة تعيد تسمية المتغيرات التي تحملها. | إدارة التصنيفات والوحدات والضرائب `manage_catalog_settings` | موديول الأصناف `products_module` |
| DELETE | `/catalog/attributes/:id` | حذف خاصية لا تستخدمها أي عائلة | إدارة التصنيفات والوحدات والضرائب `manage_catalog_settings` | موديول الأصناف `products_module` |
| GET | `/catalog/families` | عائلات الأصناف مع عدد متغيرات كل منها | عرض الأصناف `view_products` | موديول الأصناف `products_module` |
| GET | `/catalog/families/:id` | العائلة كمصفوفة: خصائصها بقيمها، وكل متغير بقيمه وسعره وباركوده ورصيده | عرض الأصناف `view_products` | موديول الأصناف `products_module` |
| POST | `/catalog/families` | عائلة جديدة: كل تركيبات القيم المختارة تصبح أصنافاً (حتى 200 في المرة)، بحد الخطة للعدد كله — تدخل كلها أو لا يدخل شيء. | إضافة صنف `create_product` | موديول الأصناف `products_module` |
| POST | `/catalog/families/:id/variants` | إضافة التركيبات الناقصة (مقاس أو لون جديد) بقالب أول متغير | إضافة صنف `create_product` | موديول الأصناف `products_module` |
| PATCH | `/catalog/families/:id` | إعادة تسمية العائلة (ومتغيراتها)، وسعر موحد، وإيقاف/تفعيل الكل | تعديل صنف `update_product` | موديول الأصناف `products_module` |
| DELETE | `/catalog/families/:id` | حذف العائلة ومتغيراتها (حذف منطقي — المستندات القديمة تبقى سليمة) | حذف صنف `delete_product` | موديول الأصناف `products_module` |

**الأصناف** — `products.controller.ts` (القسم في Swagger: «الأصناف»)

| الطريقة | المسار | الوظيفة | الصلاحية | ميزة الباقة |
|---|---|---|---|---|
| POST | `/catalog/products/import` | استيراد أصناف دفعة واحدة (حتى 1000). الموجود باسمه يُتخطى، والتصنيفات والوحدات تُنشأ بالاسم. للاستيراد مع رصيد افتتاحي: POST /inventory/stock/import-products | إضافة صنف `create_product` + إدارة التصنيفات والوحدات والضرائب `manage_catalog_settings` | موديول الأصناف `products_module` |
| POST | `/catalog/products/barcodes/generate` | باركود داخلي (EAN-13 يبدأ بـ 040، خارج مدى باركود الميزان) لكل صنف مختار ليس له باركود لوحدة الأساس — لطباعة الملصقات. الخدمات تُتخطى. | تعديل صنف `update_product` | موديول الأصناف `products_module` |
| POST | `/catalog/products` | إضافة صنف | إضافة صنف `create_product` | موديول الأصناف `products_module` · حد: `max_products` |
| GET | `/catalog/products` | قائمة الأصناف (بحث وفلترة وترقيم) | عرض الأصناف `view_products` أو من يختار منها (`LOOKUP_ACCESS.PRODUCTS`) | موديول الأصناف `products_module` |
| GET | `/catalog/products/barcode/:barcode` | صنف بباركوده | عرض الأصناف `view_products` أو من يختار منها (`LOOKUP_ACCESS.PRODUCTS`) | موديول الأصناف `products_module` |
| GET | `/catalog/products/:id` | صنف واحد بوحداته وباركوداته | عرض الأصناف `view_products` أو من يختار منها (`LOOKUP_ACCESS.PRODUCTS`) | موديول الأصناف `products_module` |
| PATCH | `/catalog/products/:id` | تعديل صنف | تعديل صنف `update_product` | موديول الأصناف `products_module` |
| DELETE | `/catalog/products/:id` | حذف صنف | حذف صنف `delete_product` | موديول الأصناف `products_module` |

<!-- AUTO:END -->

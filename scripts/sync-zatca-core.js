// scripts/sync-zatca-core.js
// نواة توقيع الفاتورة (src/modules/zatca/core) تعمل أيضاً في كاشير الويب: هذا
// ينسخها له كما هي. المرجع هنا؛ نسخة الويب لا تُعدَّل (core.spec يقارنهما).
const { mkdirSync, readdirSync, readFileSync, writeFileSync } =
  require('fs');
const { join } = require('path');

const source = join(__dirname, '../src/modules/zatca/core');
const target = join(__dirname, '../../../fornt-end/stb-erp/app/zatca/core');
const HEADER =
  '// @ts-nocheck — منسوخ من الباك إند (npm run zatca:sync-web). لا تعدّله هنا.\n';

mkdirSync(target, { recursive: true });
for (const file of readdirSync(source)) {
  if (!file.endsWith('.ts') || file.endsWith('.spec.ts')) continue;
  const text = readFileSync(join(source, file), 'utf8').replace(/\r\n/g, '\n');
  writeFileSync(join(target, file), HEADER + text);
  console.log(file);
}

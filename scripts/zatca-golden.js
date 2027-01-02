// scripts/zatca-golden.js — npm run zatca:golden
// يكتب عيّنات نواة الهيئة التي يقارن بها تطبيق الكاشير (Dart) توقيعه.
// بعد أي تعديل في src/modules/zatca/core شغّله ثم `flutter test test/zatca`.
const { existsSync, writeFileSync } = require('fs');
const { join } = require('path');
require('ts-node').register({ transpileOnly: true });

const { zatcaGolden } = require('../src/modules/zatca/core/testing/golden');

const folder = join(__dirname, '../../../mobile-developer/stb_pos/test/zatca');
if (!existsSync(folder)) {
  console.error(`المجلد غير موجود: ${folder}`);
  process.exit(1);
}
writeFileSync(
  join(folder, 'golden.json'),
  JSON.stringify(zatcaGolden(), null, 1),
);
console.log('كُتبت عيّنات الهيئة لتطبيق الكاشير');

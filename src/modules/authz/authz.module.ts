// src/modules/authz/authz.module.ts
// موديول عام: أي موديول يغيّر ما يمس الصلاحيات (المستخدمون، الأدوار، التفويض،
// الجلسات) يحقن AuthzService ليمسح ذاكرتها، بلا استيراد ولا دوران مع auth.
import { Global, Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { AccessVersionInterceptor } from './access-version.interceptor';
import { AuthzService } from './authz.service';

@Global()
@Module({
  providers: [
    AuthzService,
    { provide: APP_INTERCEPTOR, useClass: AccessVersionInterceptor },
  ],
  exports: [AuthzService],
})
export class AuthzModule {}

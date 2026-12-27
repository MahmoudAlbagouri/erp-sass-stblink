// src/modules/delivery/public-tracking.controller.ts
import { Controller, Get, Header, Param } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { apiTag } from '../../config/swagger.config';
import { DeliveryTrackingService } from './delivery-tracking.service';

/**
 * رابط تتبع العميل: عام بلا تسجيل دخول — المفتاح العشوائي في الرابط هو
 * الإذن. لا يعيد عنواناً ولا جوالاً ولا تفاصيل فاتورة.
 */
@ApiTags(apiTag('DELIVERY_TRACKING'))
@Controller('public/track')
export class PublicTrackingController {
  constructor(private readonly tracking: DeliveryTrackingService) {}

  /** حالة أوردر توصيل وخطه الزمني ومتى يصل وكود تسليمه */
  @Get(':token')
  @Header('Cache-Control', 'no-store')
  track(@Param('token') token: string) {
    return this.tracking.track(token);
  }
}

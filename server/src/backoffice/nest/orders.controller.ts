import {
  Controller,
  Get,
  Header,
  HttpCode,
  HttpException,
  Param,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';

import { PortalOrdersClient } from '../modules/orders/portalOrdersClient';
import { signedInEmployee } from './helpdesk-http';
import type { BackofficeRequest } from './request-context';

function orderPath(orderId: string) {
  if (!/^[A-Za-z0-9_-]{1,160}$/.test(orderId)) {
    throw new HttpException({ code: 'ORDER_INVALID_INPUT' }, 400);
  }
  return `/${orderId}`;
}

@Controller('orders')
export class BackofficeOrdersController {
  constructor(private readonly portal: PortalOrdersClient) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  list(@Query() raw: Record<string, unknown>) {
    const query = new URLSearchParams();
    for (const key of [
      'search',
      'status',
      'product',
      'from',
      'to',
      'page',
      'pageSize',
    ]) {
      const value = raw[key];
      if (value === undefined) continue;
      if (typeof value !== 'string' || value.length > 254) {
        throw new HttpException({ code: 'ORDER_INVALID_INPUT' }, 400);
      }
      query.set(key, value);
    }
    return this.portal.request(`?${query}`);
  }

  @Get(':orderId')
  @Header('Cache-Control', 'private, no-store')
  detail(@Param('orderId') orderId: string) {
    return this.portal.request(orderPath(orderId));
  }

  @Get(':orderId/receipt')
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  async receipt(@Param('orderId') orderId: string, @Res() response: Response) {
    const receipt = await this.portal.request(`${orderPath(orderId)}/receipt`);
    const url =
      typeof receipt.url === 'string' && URL.canParse(receipt.url)
        ? new URL(receipt.url)
        : null;
    if (
      !url ||
      !['https://pay.stripe.com', 'https://invoice.stripe.com'].includes(
        url.origin,
      ) ||
      url.username ||
      url.password
    ) {
      throw new HttpException({ code: 'ORDER_RECEIPT_UNAVAILABLE' }, 404);
    }
    response.redirect(302, url.href);
  }

  @Post(':orderId/confirm-refund')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  confirm(
    @Req() request: BackofficeRequest,
    @Param('orderId') orderId: string,
  ) {
    return this.portal.request(
      `${orderPath(orderId)}/confirm-refund`,
      signedInEmployee(request).employeeId,
    );
  }
}

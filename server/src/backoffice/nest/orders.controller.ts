import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpException,
  Logger,
  Optional,
  Param,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';

import { listCourseCategories } from '../../commerce-courses/course-categories';
import { PrismaService } from '../../prisma/prisma.service';
import { PortalOrdersClient } from '../modules/orders/portalOrdersClient';
import { signedInEmployee } from './helpdesk-http';
import type { BackofficeRequest } from './request-context';

const orderCategoryNames = new Set([
  'Science',
  'Chinese Humanities',
  'European Humanities',
  'Society',
]);

function orderPath(orderId: string) {
  if (!/^[A-Za-z0-9_-]{1,160}$/.test(orderId)) {
    throw new HttpException({ code: 'ORDER_INVALID_INPUT' }, 400);
  }
  return `/${orderId}`;
}

@Controller('orders')
export class BackofficeOrdersController {
  private readonly logger = new Logger(BackofficeOrdersController.name);

  constructor(
    private readonly portal: PortalOrdersClient,
    @Optional() private readonly prisma?: PrismaService,
  ) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  async list(@Query() raw: Record<string, unknown>) {
    const query = new URLSearchParams();
    for (const key of [
      'search',
      'status',
      'product',
      'from',
      'to',
      'dateBasis',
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
    const catalogRequest = this.prisma
      ? listCourseCategories(this.prisma).catch(() => {
          this.logger.warn('Course categories unavailable for order filters');
          return null;
        })
      : null;
    const [orders, catalog] = await Promise.all([
      this.portal.request(`?${query}`),
      catalogRequest,
    ]);
    if (!catalog) return { ...orders, categories: null };
    const names = new Set(
      catalog.flatMap((category) =>
        category && orderCategoryNames.has(category.name)
          ? [category.name]
          : [],
      ),
    );
    const categories = [...names].map((name) => ({
      id: `category:${name}`,
      name,
    }));
    return { ...orders, categories };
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

  // Both actions require EDIT_EXISTING. Ordinary order readers never initiate a Stripe lookup.
  @Post(':orderId/refund-preview')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  preview(
    @Req() request: BackofficeRequest,
    @Param('orderId') orderId: string,
  ) {
    return this.portal.request(
      `${orderPath(orderId)}/refund-preview`,
      signedInEmployee(request).employeeId,
    );
  }

  @Post(':orderId/confirm-refund')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  confirm(
    @Req() request: BackofficeRequest,
    @Param('orderId') orderId: string,
    @Body('revision') revision: unknown,
  ) {
    if (typeof revision !== 'string' || !/^[a-f0-9]{64}$/.test(revision)) {
      throw new HttpException({ code: 'ORDER_REFUND_CHANGED' }, 409);
    }
    return this.portal.request(
      `${orderPath(orderId)}/confirm-refund`,
      signedInEmployee(request).employeeId,
      revision,
    );
  }
}

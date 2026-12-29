import {
  BadRequestException,
  Controller,
  Get,
  Header,
  HttpException,
  NotFoundException,
  Param,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  assertOrderWindow,
  buildReportExport,
} from '../modules/reporting/reportExport';
import {
  readPortalReport,
  ReportError,
  type Report,
} from '../modules/reporting/portalReports';

export function reportingPeriod(raw: unknown): string {
  if (raw === undefined) return '7';
  if (raw === '1' || raw === '7' || raw === '30') return raw;
  throw new BadRequestException('period must be 1, 7 or 30');
}

@Controller('reporting')
export class BackofficeReportingController {
  private async read(
    report: Report,
    raw: unknown,
    options: {
      currency?: unknown;
      coverage?: unknown;
      window?: unknown;
      include?: unknown;
    },
  ): Promise<Record<string, unknown>> {
    const params = new URLSearchParams({ period: reportingPeriod(raw) });
    const { currency, coverage, window, include } = options;
    if (include !== undefined && include !== 'csv') {
      throw new BadRequestException('Invalid report include');
    }
    if (report !== 'orders' && coverage === 'observed')
      params.set('coverage', coverage);
    if (window !== undefined) {
      const allowed =
        report === 'orders'
          ? raw === '1' && coverage === undefined
          : coverage === 'observed';
      if (window !== 'through-today' || !allowed) {
        throw new BadRequestException('Invalid reporting window');
      }
      params.set('window', window);
    }
    const todayOrders = report === 'orders' && window === 'through-today';
    if (currency !== undefined) {
      if (
        typeof currency !== 'string' ||
        !/^[a-zA-Z]{3}$/.test(currency) ||
        (todayOrders && currency.toUpperCase() !== 'USD')
      ) {
        throw new BadRequestException('Invalid currency');
      }
      params.set('currency', currency.toUpperCase());
    }
    try {
      const data = await readPortalReport(report, params);
      if (include === 'csv') {
        return {
          ...data,
          csvExport: buildReportExport(report, data, todayOrders),
        };
      }
      if (report === 'orders') assertOrderWindow(data, todayOrders);
      return data;
    } catch (error) {
      if (error instanceof ReportError)
        throw new HttpException(
          { code: error.code, message: error.message },
          error.status,
        );
      throw error;
    }
  }

  @Get(':report/export')
  @Header('Cache-Control', 'private, no-store')
  async export(
    @Param('report') report: string,
    @Query('period') period: unknown,
    @Query('coverage') coverage: unknown,
    @Query('window') window: unknown,
    @Query('currency') currency: unknown,
    @Res() response: Response,
  ) {
    if (
      report !== 'students' &&
      report !== 'course-views' &&
      report !== 'orders'
    )
      throw new NotFoundException();
    const { csvExport } = await this.read(report, period, {
      coverage,
      window,
      currency,
      include: 'csv',
    });
    const file = csvExport as ReturnType<typeof buildReportExport>;
    response
      .attachment(file.filename)
      .type('text/csv; charset=utf-8')
      .send(file.csv);
  }

  @Get('students')
  @Header('Cache-Control', 'private, no-store')
  async students(
    @Query('period') raw?: unknown,
    @Query('coverage') coverage?: unknown,
    @Query('window') window?: unknown,
    @Query('include') include?: unknown,
  ) {
    return this.read('students', raw, { coverage, window, include });
  }

  @Get('course-views')
  @Header('Cache-Control', 'private, no-store')
  async courseViews(
    @Query('period') raw?: unknown,
    @Query('coverage') coverage?: unknown,
    @Query('window') window?: unknown,
    @Query('include') include?: unknown,
  ) {
    return this.read('course-views', raw, { coverage, window, include });
  }

  @Get('orders')
  @Header('Cache-Control', 'private, no-store')
  async orders(
    @Query('period') raw?: unknown,
    @Query('currency') currency?: unknown,
    @Query('include') include?: unknown,
    @Query('window') window?: unknown,
    @Query('coverage') coverage?: unknown,
  ) {
    return this.read('orders', raw, { currency, include, window, coverage });
  }
}

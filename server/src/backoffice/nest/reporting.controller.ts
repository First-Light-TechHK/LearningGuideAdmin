import {
  BadRequestException,
  Controller,
  Get,
  Header,
  HttpException,
  Query,
} from '@nestjs/common';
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
      evidence?: unknown;
    },
  ) {
    const params = new URLSearchParams({ period: reportingPeriod(raw) });
    const { currency, coverage, window } = options;
    if (coverage === 'observed') params.set('coverage', coverage);
    if (window !== undefined) {
      if (
        window !== 'through-today' ||
        (report !== 'orders' && coverage !== 'observed')
      ) {
        throw new BadRequestException('Invalid reporting window');
      }
      params.set('window', window);
    }
    if (currency !== undefined) {
      if (typeof currency !== 'string' || !/^[a-zA-Z]{3}$/.test(currency)) {
        throw new BadRequestException('Invalid currency');
      }
      params.set('currency', currency.toUpperCase());
    }
    if (options.evidence === 'verified') params.set('evidence', 'verified');
    try {
      return await readPortalReport(report, params);
    } catch (error) {
      if (error instanceof ReportError)
        throw new HttpException(
          { code: error.code, message: error.message },
          error.status,
        );
      throw error;
    }
  }

  @Get('students')
  @Header('Cache-Control', 'private, no-store')
  async students(
    @Query('period') raw?: unknown,
    @Query('coverage') coverage?: unknown,
    @Query('window') window?: unknown,
  ) {
    return this.read('students', raw, { coverage, window });
  }

  @Get('course-views')
  @Header('Cache-Control', 'private, no-store')
  async courseViews(
    @Query('period') raw?: unknown,
    @Query('coverage') coverage?: unknown,
    @Query('window') window?: unknown,
  ) {
    return this.read('course-views', raw, { coverage, window });
  }

  @Get('orders')
  @Header('Cache-Control', 'private, no-store')
  async orders(
    @Query('period') raw?: unknown,
    @Query('currency') currency?: unknown,
    @Query('window') window?: unknown,
    @Query('evidence') evidence?: unknown,
  ) {
    if (evidence !== undefined && evidence !== 'verified') {
      throw new BadRequestException('Invalid reporting evidence');
    }
    return this.read('orders', raw, { currency, window, evidence });
  }
}

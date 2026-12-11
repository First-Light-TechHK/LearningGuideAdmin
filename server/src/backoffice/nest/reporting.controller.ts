import {
  BadRequestException,
  Controller,
  Get,
  Header,
  HttpException,
  Query,
} from '@nestjs/common';
import {
  createPortalStudentsClient,
  StudentsError,
} from '../modules/students/portalStudentsClient';

export function reportingPeriod(raw: unknown): string {
  if (raw === undefined) return '7';
  if (raw === '1' || raw === '7' || raw === '30') return raw;
  throw new BadRequestException('period must be 1, 7 or 30');
}

@Controller('reporting')
export class BackofficeReportingController {
  private async read(
    report: 'students' | 'course-views' | 'orders',
    raw: unknown,
    options: { currency?: unknown; coverage?: unknown },
  ) {
    const params = new URLSearchParams({ period: reportingPeriod(raw) });
    const { currency, coverage } = options;
    if (coverage === 'observed') params.set('coverage', coverage);
    if (currency !== undefined) {
      if (typeof currency !== 'string' || !/^[a-zA-Z]{3}$/.test(currency)) {
        throw new BadRequestException('Invalid currency');
      }
      params.set('currency', currency.toUpperCase());
    }
    try {
      return await createPortalStudentsClient().get(
        `/reporting/${report}?${params.toString()}`,
      );
    } catch (error) {
      if (error instanceof StudentsError)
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
  ) {
    return this.read('students', raw, { coverage });
  }

  @Get('course-views')
  @Header('Cache-Control', 'private, no-store')
  async courseViews(
    @Query('period') raw?: unknown,
    @Query('coverage') coverage?: unknown,
  ) {
    return this.read('course-views', raw, { coverage });
  }

  @Get('orders')
  @Header('Cache-Control', 'private, no-store')
  async orders(
    @Query('period') raw?: unknown,
    @Query('currency') currency?: unknown,
  ) {
    return this.read('orders', raw, { currency });
  }
}

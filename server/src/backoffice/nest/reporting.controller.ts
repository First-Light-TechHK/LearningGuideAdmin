import { BadRequestException, Controller, Get, Header, HttpException, Query, ServiceUnavailableException } from '@nestjs/common';
import { createPortalStudentsClient, StudentsError } from '../modules/students/portalStudentsClient';

export function reportingPeriod(raw: unknown): string {
  if (raw === undefined) return '7';
  if (raw === '1' || raw === '7' || raw === '30') return raw;
  throw new BadRequestException('period must be 1, 7 or 30');
}

@Controller('reporting')
export class BackofficeReportingController {
  @Get('students')
  @Header('Cache-Control', 'private, no-store')
  async students(@Query('period') raw?: unknown) {
    const period = reportingPeriod(raw);
    try { return await createPortalStudentsClient().get(`/reporting/students?period=${period}`); }
    catch (error) {
      if (error instanceof StudentsError) throw new HttpException({ code: error.code, message: error.message }, error.status);
      throw error;
    }
  }

  @Get('course-views')
  @Header('Cache-Control', 'private, no-store')
  async courseViews(@Query('period') raw?: unknown) {
    const period = reportingPeriod(raw);
    try { return await createPortalStudentsClient().get(`/reporting/course-views?period=${period}`); }
    catch (error) {
      if (error instanceof StudentsError) throw new HttpException({ code: error.code, message: error.message }, error.status);
      throw error;
    }
  }

  @Get('orders')
  @Header('Cache-Control', 'private, no-store')
  orders(@Query('period') raw?: unknown) {
    reportingPeriod(raw);
    throw new ServiceUnavailableException('Payment reporting is not connected');
  }
}

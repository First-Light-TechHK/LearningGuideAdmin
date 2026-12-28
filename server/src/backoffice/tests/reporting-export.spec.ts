import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { readFileSync, writeFileSync } from 'node:fs';
import request from 'supertest';
import type { App } from 'supertest/types';
import { configureApp } from '../../common/app-setup';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transform.interceptor';
import type { SessionEmployee } from '../contracts/employee';
import { mapForEmployee } from '../repositories/featureGrantRepository';
import { resolveSession } from '../modules/user-authentication/services/session';
import { BackofficeAccessGuard } from '../nest/backoffice-access.guard';
import { BackofficeReportingController } from '../nest/reporting.controller';

jest.mock('../modules/user-authentication/services/session', () => ({
  resolveSession: jest.fn(),
}));
jest.mock('../repositories/featureGrantRepository', () => ({
  mapForEmployee: jest.fn(),
}));

const live = {
  period: 7,
  startDate: '2026-11-29',
  endDate: '2026-12-05',
  timeZone: 'Asia/Hong_Kong',
  window: 'through-today',
  asOf: '2026-12-04T16:00:01.000Z',
  coverageStatus: 'unverified',
};
const orders = {
  period: 1,
  startDate: '2026-12-04',
  endDate: '2026-12-04',
  timeZone: 'Asia/Hong_Kong',
  scope: 'order_records',
  currency: 'USD',
  recordedOrders: 1,
  recordedAmountMinor: 1750,
  undatedOrders: 1,
  paidOrders: null,
  netCollectedMinor: null,
  daily: [
    {
      date: '2026-12-04',
      recordedOrders: 1,
      paidOrders: null,
      netCollectedMinor: null,
    },
  ],
};
const fixturePath = process.env.M38_EXPORT_PORTAL_PAYLOADS;
const data = fixturePath
  ? JSON.parse(readFileSync(fixturePath, 'utf8'))
  : {
      students: {
        ...live,
        uniqueVisitors: 1,
        newRegistrations: 2,
        totalRegisteredStudents: 2,
        newPayingStudents: null,
        todayDate: '2026-12-05',
        todayRegistrations: 1,
        daily: [
          { date: '2026-12-03', visitors: 0, registrations: 0, paying: null },
          { date: '2026-12-04', visitors: 1, registrations: 1, paying: null },
          { date: '2026-12-05', visitors: 1, registrations: 1, paying: null },
        ],
      },
      'course-views': {
        ...live,
        totalViews: 2,
        uniqueViewers: 1,
        coursesViewed: 1,
        daily: [
          { date: '2026-12-03', views: 0 },
          { date: '2026-12-04', views: 1 },
          { date: '2026-12-05', views: 1 },
        ],
        courses: [
          {
            courseId: 'report-course',
            courseName: '=合成, "課程"',
            totalViews: 2,
            uniqueViewers: 1,
          },
        ],
      },
      orders,
      emptyOrders: {
        ...orders,
        recordedOrders: 0,
        recordedAmountMinor: 0,
        undatedOrders: 0,
        daily: [{ ...orders.daily[0], recordedOrders: 0 }],
      },
    };

const cookie = (name: string) => 'lgbo_session=' + name;
const params = 'period=7&coverage=observed&window=through-today';
const exportBase = '/api/reporting';
const token = 'm38-local-fixture';

function rows(csv: string) {
  return csv
    .trimEnd()
    .split('\r\n')
    .map((line) =>
      [...line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)].map(
        (match) => match[1]?.replaceAll('""', '"') ?? match[2],
      ),
    );
}

describe('Reporting CSV HTTP download', () => {
  let app: INestApplication<App>;
  let portalFetch: jest.SpiedFunction<typeof fetch>;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [BackofficeReportingController],
      providers: [
        { provide: ConfigService, useValue: { get: () => undefined } },
        { provide: APP_GUARD, useClass: BackofficeAccessGuard },
        { provide: APP_FILTER, useClass: AllExceptionsFilter },
        { provide: APP_INTERCEPTOR, useClass: TransformInterceptor },
      ],
    }).compile();
    app = module.createNestApplication({ logger: false });
    configureApp(app);
    await app.init();
  });

  afterAll(async () => app.close());

  beforeEach(() => {
    jest.replaceProperty(process, 'env', {
      ...process.env,
      PORTAL_STUDENTS_BASE_URL: 'https://portal.invalid',
      PORTAL_STUDENTS_TOKEN: token,
    });
    jest.mocked(resolveSession).mockImplementation(async (session) => {
      if (session !== 'reader' && session !== 'restricted') return null;
      return {
        employeeId: session,
        role: 'COURSE_CREATOR',
        loginEmail: session + '@example.test',
        displayName: session,
        accountStatus: 'ACTIVE',
        emailVerification: 'VERIFIED',
        displayStatus: 'Active',
        isBootstrapAdmin: false,
      } satisfies SessionEmployee;
    });
    jest
      .mocked(mapForEmployee)
      .mockImplementation(async (id) =>
        id === 'restricted'
          ? new Map([['module.reporting', false]])
          : new Map(),
      );
    portalFetch = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input, init) => {
        const url = new URL(String(input));
        expect(url.origin).toBe('https://portal.invalid');
        expect(new Headers(init?.headers).get('authorization')).toBe(
          'Bearer ' + token,
        );
        expect(url.searchParams.has('include')).toBe(false);
        const name = url.pathname.split('/').at(-1)!;
        return Response.json({
          ...data[name],
          email: 'private@example.test',
          userId: 'private-user',
          token,
        });
      });
  });

  afterEach(() => jest.restoreAllMocks());

  it.each(['students', 'course-views', 'orders'])(
    'downloads the same %s data as the report and preserves access checks',
    async (report) => {
      const query = report === 'orders' ? 'period=1&currency=usd' : params;
      const summary = await request(app.getHttpServer())
        .get(`${exportBase}/${report}?${query}&include=csv`)
        .set('Cookie', cookie('reader'))
        .expect(200)
        .expect('Cache-Control', 'private, no-store');
      expect(portalFetch).toHaveBeenCalledTimes(1);
      const file = await request(app.getHttpServer())
        .get(`${exportBase}/${report}/export?${query}`)
        .set('Cookie', cookie('reader'))
        .expect(200)
        .expect('Cache-Control', 'private, no-store')
        .expect('Content-Type', /text\/csv; charset=utf-8/i)
        .expect(
          'Content-Disposition',
          `attachment; filename="${summary.body.data.csvExport.filename}"`,
        );
      expect(file.text).toBe(summary.body.data.csvExport.csv);
      const artifact = process.env.M38_EXPORT_DOWNLOAD_DIR;
      if (artifact)
        writeFileSync(`${artifact}/${report}.csv`, file.text, { flag: 'wx' });
      const csv = rows(file.text);
      expect(csv[0]).toEqual([
        'section',
        'metric',
        'date',
        'courseId',
        'courseName',
        'value',
      ]);
      const value = (section: string, metric: string, date = '') =>
        csv.find(
          (row) => row[0] === section && row[1] === metric && row[2] === date,
        )?.[5];
      expect(value('metadata', 'timeZone')).toBe('Asia/Hong_Kong');
      expect(value('metadata', 'endDate')).toBe(summary.body.data.endDate);
      expect(value('metadata', 'asOf')).toBe(
        report === 'orders' ? '2026-12-04T16:00:00.000Z' : live.asOf,
      );
      expect(value('metadata', 'cutoffBoundary')).toBe(
        report === 'orders' ? 'exclusive' : 'inclusive',
      );
      if (report === 'students') {
        expect(value('summary', 'uniqueVisitors')).toBe('1');
        expect(value('summary', 'newRegistrations')).toBe('2');
        expect(value('today', 'todayRegistrations', '2026-12-05')).toBe('1');
        expect(value('daily', 'visitors', '2026-12-03')).toBe('0');
        expect(value('daily', 'paying', '2026-12-03')).toBe('');
        expect(
          csv
            .filter((row) => row[0] === 'daily' && row[1] === 'registrations')
            .reduce((sum, row) => sum + Number(row[5]), 0),
        ).toBe(2);
      } else if (report === 'course-views') {
        expect(value('summary', 'totalViews')).toBe('2');
        expect(value('daily', 'views', '2026-12-04')).toBe('1');
        expect(value('daily', 'views', '2026-12-05')).toBe('1');
        expect(csv).toContainEqual([
          'course',
          'totalViews',
          '',
          'report-course',
          `'=合成, "課程"`,
          '2',
        ]);
      } else {
        expect(value('summary', 'recordedAmountMinor')).toBe('1750');
        expect(value('summary', 'undatedOrders')).toBe('1');
        expect(value('summary', 'netCollectedMinor')).toBe('');
        expect(value('daily', 'recordedOrders', '2026-12-04')).toBe('1');
      }
      expect(file.text).not.toMatch(
        /private@example\.test|private-user|m38-local-fixture/,
      );
      const other = await request(app.getHttpServer())
        .get(`${exportBase}/${report}/export?${query}&userId=reader`)
        .set('Cookie', cookie('restricted'))
        .expect(403);
      expect(other.headers['content-disposition']).toBeUndefined();
      await request(app.getHttpServer())
        .get(`${exportBase}/${report}/export?${query}`)
        .expect(401);
      expect(portalFetch).toHaveBeenCalledTimes(2);
    },
  );

  it('retains a known gross zero and an explicitly unknown net', async () => {
    portalFetch.mockResolvedValueOnce(Response.json(data.emptyOrders));
    const response = await request(app.getHttpServer())
      .get('/api/reporting/orders/export?period=1')
      .set('Cookie', cookie('reader'))
      .expect(200);
    expect(rows(response.text)).toEqual(
      expect.arrayContaining([
        ['summary', 'recordedAmountMinor', '', '', '', '0'],
        ['summary', 'netCollectedMinor', '', '', '', ''],
        ['daily', 'recordedOrders', '2026-12-04', '', '', '0'],
      ]),
    );
  });

  it('rejects invalid filters and malformed cutoffs without a partial download', async () => {
    await request(app.getHttpServer())
      .get('/api/reporting/other/export')
      .set('Cookie', cookie('reader'))
      .expect(404);
    await request(app.getHttpServer())
      .get('/api/reporting/orders/export?period=1&window=through-today')
      .set('Cookie', cookie('reader'))
      .expect(400);
    expect(portalFetch).not.toHaveBeenCalled();
    portalFetch.mockResolvedValueOnce(
      Response.json({ ...data.students, asOf: '2026-12-04T15:59:59.999Z' }),
    );
    const failure = await request(app.getHttpServer())
      .get(`/api/reporting/students/export?${params}`)
      .set('Cookie', cookie('reader'))
      .expect(502);
    expect(failure.headers['content-disposition']).toBeUndefined();
  });
});

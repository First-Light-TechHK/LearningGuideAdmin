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
const todayOrders = {
  ...orders,
  startDate: '2026-12-05',
  endDate: '2026-12-05',
  window: 'through-today',
  asOf: '2026-12-04T16:00:00.000Z',
  daily: [{ ...orders.daily[0], date: '2026-12-05' }],
};
const todayQuery = 'period=1&window=through-today';
const fixturePath = process.env.M38_EXPORT_PORTAL_PAYLOADS;
type ReportFixtures = Record<string, Record<string, unknown>>;
const data: ReportFixtures = fixturePath
  ? (JSON.parse(readFileSync(fixturePath, 'utf8')) as ReportFixtures)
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
    jest.mocked(resolveSession).mockImplementation((session) => {
      if (session !== 'reader' && session !== 'restricted')
        return Promise.resolve(null);
      return Promise.resolve({
        employeeId: session,
        role: 'COURSE_CREATOR',
        loginEmail: session + '@example.test',
        displayName: session,
        accountStatus: 'ACTIVE',
        emailVerification: 'VERIFIED',
        displayStatus: 'Active',
        isBootstrapAdmin: false,
      } satisfies SessionEmployee);
    });
    jest
      .mocked(mapForEmployee)
      .mockImplementation((id) =>
        Promise.resolve(
          id === 'restricted'
            ? new Map([['module.reporting', false]])
            : new Map(),
        ),
      );
    portalFetch = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation((input, init) => {
        const url = new URL(input instanceof Request ? input.url : input);
        expect(url.origin).toBe('https://portal.invalid');
        expect(new Headers(init?.headers).get('authorization')).toBe(
          'Bearer ' + token,
        );
        expect(url.searchParams.has('include')).toBe(false);
        const name = url.pathname.split('/').at(-1)!;
        return Promise.resolve(
          Response.json({
            ...data[name],
            email: 'private@example.test',
            userId: 'private-user',
            token,
          }),
        );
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
      const { data: reportData } = summary.body as {
        data: { endDate: string; csvExport: { filename: string; csv: string } };
      };
      const file = await request(app.getHttpServer())
        .get(`${exportBase}/${report}/export?${query}`)
        .set('Cookie', cookie('reader'))
        .expect(200)
        .expect('Cache-Control', 'private, no-store')
        .expect('Content-Type', /text\/csv; charset=utf-8/i)
        .expect(
          'Content-Disposition',
          `attachment; filename="${reportData.csvExport.filename}"`,
        );
      expect(file.text).toBe(reportData.csvExport.csv);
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
      expect(value('metadata', 'endDate')).toBe(reportData.endDate);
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

  it('uses the same Hong Kong order cutoff for JSON, inline CSV and the download', async () => {
    const url = '/api/reporting/orders';
    portalFetch.mockImplementation(() =>
      Promise.resolve(Response.json(todayOrders)),
    );
    const get = (suffix: string) =>
      request(app.getHttpServer())
        .get(url + suffix)
        .set('Cookie', cookie('reader'))
        .expect(200)
        .expect('Cache-Control', 'private, no-store');
    const report = await get('?' + todayQuery);
    expect(report.body).toMatchObject({ data: todayOrders });
    const inline = await get('?' + todayQuery + '&include=csv');
    const download = await get('/export?' + todayQuery);
    expect(inline.body).toMatchObject({
      data: { csvExport: { csv: download.text } },
    });
    expect(download.headers['content-disposition']).toContain(
      'reporting-orders-2026-12-05-2026-12-05.csv',
    );
    expect(rows(download.text)).toEqual(
      expect.arrayContaining([
        ['metadata', 'window', '', '', '', 'through-today'],
        ['metadata', 'asOf', '', '', '', todayOrders.asOf],
        ['metadata', 'cutoffBoundary', '', '', '', 'inclusive'],
        ['summary', 'recordedAmountMinor', '', '', '', '1750'],
        ['summary', 'netCollectedMinor', '', '', '', ''],
        ['daily', 'recordedOrders', '2026-12-05', '', '', '1'],
      ]),
    );
    expect(portalFetch).toHaveBeenCalledTimes(3);
    for (const [input] of portalFetch.mock.calls) {
      expect(input).toBe(
        'https://portal.invalid/api/integration/reporting/orders?' + todayQuery,
      );
    }
    await request(app.getHttpServer())
      .get(url + '/export?' + todayQuery)
      .set('Cookie', cookie('restricted'))
      .expect(403);
    expect(portalFetch).toHaveBeenCalledTimes(3);
  });

  it('rejects mixed order windows before querying Portal', async () => {
    for (const query of [
      'window=through-today',
      'period=7&window=through-today',
      'period=30&window=through-today',
      'period=1&window=',
      'period=1&window=unknown',
      todayQuery + '&coverage=observed',
      todayQuery + '&currency=HKD',
      todayQuery + '&period=1',
      todayQuery + '&window=through-today',
    ]) {
      for (const path of ['orders', 'orders/export']) {
        await request(app.getHttpServer())
          .get('/api/reporting/' + path + '?' + query)
          .set('Cookie', cookie('reader'))
          .expect(400);
      }
    }
    expect(portalFetch).not.toHaveBeenCalled();
  });

  it('never labels completed or inconsistent Portal data as today', async () => {
    const url = '/api/reporting/orders';
    for (const [suffix, payload] of [
      ['?' + todayQuery, orders],
      ['/export?' + todayQuery, orders],
      ['?' + todayQuery + '&include=csv', orders],
      ['?period=1', todayOrders],
      ['/export?period=7', todayOrders],
      ['?' + todayQuery, { ...todayOrders, period: 7 }],
      ['?' + todayQuery, { ...todayOrders, currency: 'HKD' }],
      ['?' + todayQuery, { ...todayOrders, timeZone: 'UTC' }],
      ['?' + todayQuery, { ...todayOrders, startDate: orders.startDate }],
      ['?' + todayQuery, { ...todayOrders, asOf: undefined }],
      ['?' + todayQuery, { ...todayOrders, asOf: '2026-12-04T15:59:59.999Z' }],
      ['?' + todayQuery, { ...todayOrders, asOf: '2026-12-05' }],
      ['?' + todayQuery, { ...todayOrders, daily: [] }],
      ['?' + todayQuery, { ...todayOrders, daily: orders.daily }],
      ['?' + todayQuery, { ...todayOrders, recordedOrders: 9 }],
      [
        '/export?' + todayQuery,
        { ...todayOrders, daily: [...todayOrders.daily, ...todayOrders.daily] },
      ],
    ] as const) {
      portalFetch.mockResolvedValueOnce(Response.json(payload));
      const result = await request(app.getHttpServer())
        .get(url + suffix)
        .set('Cookie', cookie('reader'))
        .expect(502);
      expect(result.body).toMatchObject({
        error: { code: 'REPORTING_INVALID_RESPONSE' },
      });
      expect(result.headers['content-disposition']).toBeUndefined();
    }
  });

  const week = {
    ...orders,
    period: 7,
    startDate: '2026-11-28',
    undatedOrders: 0,
    netSource: 'stripe_test',
    netCollectedMinor: -250,
    daily: [1750, 0, 0, 0, 0, 0, -2000].map((netCollectedMinor, i) => ({
      date: new Date(Date.UTC(2026, 10, 28 + i)).toISOString().slice(0, 10),
      recordedOrders: i === 0 ? 1 : 0,
      paidOrders: null,
      netCollectedMinor,
    })),
  };

  it('keeps test net separate from gross, including refund-only days and zero', async () => {
    process.env.APP_ENV = 'DEV';
    portalFetch.mockImplementation(() => Promise.resolve(Response.json(week)));
    const get = (path: string) =>
      request(app.getHttpServer())
        .get('/api/reporting/orders' + path)
        .set('Cookie', cookie('reader'))
        .expect(200);
    const inline = await get('?period=7&include=csv');
    const file = await get('/export?period=7');
    expect(inline.body).toMatchObject({
      data: { ...week, csvExport: { csv: file.text } },
    });
    expect(rows(file.text)).toEqual(
      expect.arrayContaining([
        ['metadata', 'netSource', '', '', '', 'stripe_test'],
        ['summary', 'recordedAmountMinor', '', '', '', '1750'],
        ['summary', 'netCollectedMinor', '', '', '', '-250'],
        ['daily', 'netCollectedMinor', '2026-11-29', '', '', '0'],
        ['daily', 'netCollectedMinor', '2026-12-04', '', '', '-2000'],
      ]),
    );
    const today = {
      ...todayOrders,
      undatedOrders: 0,
      netSource: 'stripe_test',
      netCollectedMinor: 0,
      daily: [{ ...todayOrders.daily[0], netCollectedMinor: 0 }],
    };
    for (const env of ['SIT', 'UAT', 'SANDBOX']) {
      process.env.APP_ENV = env;
      portalFetch.mockResolvedValueOnce(Response.json(today));
      const live = await get('?' + todayQuery);
      expect(live.body).toMatchObject({ data: today });
    }
  });

  it('rejects untrusted or incomplete net data in JSON and both CSV paths', async () => {
    process.env.APP_ENV = 'DEV';
    const first = (changes: Record<string, unknown>) => [
      { ...week.daily[0], ...changes },
      ...week.daily.slice(1),
    ];
    for (const [i, changes] of [
      { netSource: undefined },
      { netSource: 'stripe_live' },
      { currency: 'HKD' },
      { undatedOrders: 1 },
      { paidOrders: 1 },
      { period: 30 },
      { startDate: week.daily[1].date },
      { endDate: '2026-12-05' },
      { netCollectedMinor: 250 },
      { netCollectedMinor: null },
      { netCollectedMinor: null, netSource: undefined },
      { daily: week.daily.slice(1) },
      { daily: first({ date: week.daily[1].date }) },
      { daily: first({ paidOrders: 1 }) },
      { daily: first({ netCollectedMinor: null }) },
      { daily: first({ netCollectedMinor: '1750' }) },
      { daily: first({ netCollectedMinor: 1750.5 }) },
      { daily: first({ netCollectedMinor: 2 ** 53 }) },
    ].entries()) {
      const path = ['?', '/export?', '?include=csv&'][i % 3];
      portalFetch.mockResolvedValueOnce(Response.json({ ...week, ...changes }));
      const response = await request(app.getHttpServer())
        .get('/api/reporting/orders' + path + 'period=7')
        .set('Cookie', cookie('reader'))
        .expect(502);
      expect(response.body).toMatchObject({
        error: { code: 'REPORTING_INVALID_RESPONSE' },
      });
      expect(response.headers['content-disposition']).toBeUndefined();
    }
  });

  it('requires an explicit test environment only for verified test net', async () => {
    for (const env of ['', 'typo', 'PPE', 'PROD']) {
      process.env.APP_ENV = env;
      for (const [payload, status] of [
        [week, 502],
        [orders, 200],
      ] as const) {
        portalFetch.mockResolvedValueOnce(Response.json(payload));
        await request(app.getHttpServer())
          .get('/api/reporting/orders?period=' + payload.period)
          .set('Cookie', cookie('reader'))
          .expect(status);
      }
    }
  });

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
      .get('/api/reporting/orders/export?period=7&window=through-today')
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

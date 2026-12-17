import { validateEnv } from './env.validation';

const local = {
  DATABASE_URL: 'postgresql://localhost/dev',
  PORTAL_ORDERS_BASE_URL: 'http://localhost:3014',
  PORTAL_ORDERS_TOKEN: 'fixture-token',
};

describe('local integration configuration', () => {
  it('keeps the same service credentials across independent starts', () => {
    const first = validateEnv({ ...local });
    const second = validateEnv({ ...local });
    expect(first).toEqual(second);
    expect(first.PORTAL_STUDENTS_BASE_URL).toBe(local.PORTAL_ORDERS_BASE_URL);
    expect(first.PORTAL_STUDENTS_TOKEN).toEqual(expect.any(String));
    expect(first.PORTAL_HELPDESK_TOKEN).not.toBe(first.PORTAL_STUDENTS_TOKEN);
    expect(first.PORTAL_NOTIFICATIONS_TOKEN).toEqual(expect.any(String));
  });

  it('keeps explicit integration and mail settings', () => {
    const settings = {
      ...local,
      PORTAL_STUDENTS_TOKEN: 'explicit-students-fixture',
      SMTP_HOST: 'mail.example.test',
    };
    expect(validateEnv(settings)).toMatchObject(settings);
  });

  it.each([
    { APP_ENV: 'UAT' },
    { DATABASE_URL: 'postgresql://db.example.test/dev' },
    { PORTAL_ORDERS_BASE_URL: 'https://portal.example.test' },
    { PORTAL_HELPDESK_BASE_URL: 'https://portal.example.test' },
  ])(
    'skips defaults when a deployment or remote service is configured',
    (overrides) => {
      const config = { ...local, ...overrides };
      expect(validateEnv(config)).toEqual(config);
    },
  );
});

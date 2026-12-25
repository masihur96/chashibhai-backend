import { generateKeyPairSync } from 'crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import * as firebaseApp from 'firebase-admin/app';
import * as firebaseMessaging from 'firebase-admin/messaging';
import { FirebaseService } from './firebase.service';

jest.mock('firebase-admin/app', () => {
  const actual =
    jest.requireActual<typeof import('firebase-admin/app')>(
      'firebase-admin/app',
    );
  return {
    ...actual,
    getApps: jest.fn(() => []),
    initializeApp: jest.fn(),
    cert: jest.fn((arg: unknown) => ({ mockedCert: arg })),
    applicationDefault: jest.fn(() => ({ mockedAdc: true })),
  };
});

jest.mock('firebase-admin/messaging', () => ({
  getMessaging: jest.fn(),
}));

describe('FirebaseService', () => {
  let dummyPem: string;
  let tempDir: string;
  const originalEnv = process.env;

  beforeAll(() => {
    const { privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });
    dummyPem = privateKey;
    tempDir = mkdtempSync(join(tmpdir(), 'firebase-service-test-'));
  });

  afterAll(() => {
    rmSync(tempDir, { recursive: true, force: true });
    process.env = originalEnv;
  });

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = { ...originalEnv };
    delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    delete process.env.FIREBASE_PROJECT_ID;
    delete process.env.FIREBASE_CLIENT_EMAIL;
    delete process.env.FIREBASE_PRIVATE_KEY;
    delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
  });

  async function createService(values: Record<string, string | undefined>) {
    const apps: unknown[] = [];
    (firebaseApp.getApps as jest.Mock).mockImplementation(() => apps);
    (firebaseApp.initializeApp as jest.Mock).mockImplementation(
      (opts: unknown) => {
        apps.push(opts);
        return opts as firebaseApp.App;
      },
    );

    const configMock = {
      get: jest.fn((key: string) => values[key]),
    };

    const moduleRef = await Test.createTestingModule({
      providers: [
        FirebaseService,
        { provide: ConfigService, useValue: configMock },
      ],
    }).compile();

    const service = moduleRef.get(FirebaseService);
    service.onModuleInit();
    return service;
  }

  it('initializes from individual env vars and strips accidental outer quotes', async () => {
    const escapedPem = dummyPem.replace(/\n/g, '\\n');
    const service = await createService({
      FIREBASE_PROJECT_ID: '"chashi-moncho"',
      FIREBASE_CLIENT_EMAIL:
        "'firebase-adminsdk-fbsvc@chashi-moncho.iam.gserviceaccount.com'",
      FIREBASE_PRIVATE_KEY: `"${escapedPem}"`,
    });

    expect(service.isConfigured()).toBe(true);
    expect(firebaseApp.cert).toHaveBeenCalledWith({
      projectId: 'chashi-moncho',
      clientEmail:
        'firebase-adminsdk-fbsvc@chashi-moncho.iam.gserviceaccount.com',
      privateKey: dummyPem,
    });
  });

  it('initializes from raw FIREBASE_SERVICE_ACCOUNT_JSON', async () => {
    const rawJson = JSON.stringify({
      type: 'service_account',
      project_id: 'chashi-moncho',
      client_email:
        'firebase-adminsdk-fbsvc@chashi-moncho.iam.gserviceaccount.com',
      private_key: dummyPem,
    });

    const service = await createService({
      FIREBASE_SERVICE_ACCOUNT_JSON: rawJson,
    });

    expect(service.isConfigured()).toBe(true);
    expect(firebaseApp.cert).toHaveBeenCalledWith(
      expect.objectContaining({
        project_id: 'chashi-moncho',
        private_key: dummyPem,
      }),
    );
  });

  it('initializes from single-quoted and base64-encoded FIREBASE_SERVICE_ACCOUNT_JSON', async () => {
    const rawJson = JSON.stringify({
      type: 'service_account',
      project_id: 'chashi-moncho',
      client_email:
        'firebase-adminsdk-fbsvc@chashi-moncho.iam.gserviceaccount.com',
      private_key: dummyPem,
    });

    const singleQuotedService = await createService({
      FIREBASE_SERVICE_ACCOUNT_JSON: `'${rawJson}'`,
    });
    expect(singleQuotedService.isConfigured()).toBe(true);

    jest.clearAllMocks();
    const base64Service = await createService({
      FIREBASE_SERVICE_ACCOUNT_JSON: Buffer.from(rawJson, 'utf8').toString(
        'base64',
      ),
    });
    expect(base64Service.isConfigured()).toBe(true);
  });

  it('initializes when FIREBASE_SERVICE_ACCOUNT_JSON has literal newlines in private_key', async () => {
    const rawWithLiteralNewlines = `{"type":"service_account","project_id":"chashi-moncho","client_email":"svc@chashi-moncho.iam.gserviceaccount.com","private_key":"${dummyPem}"}`;

    const service = await createService({
      FIREBASE_SERVICE_ACCOUNT_JSON: rawWithLiteralNewlines,
    });

    expect(service.isConfigured()).toBe(true);
    expect(firebaseApp.cert).toHaveBeenCalledWith(
      expect.objectContaining({
        project_id: 'chashi-moncho',
        private_key: dummyPem,
      }),
    );
  });

  it('initializes from a JSON file path in FIREBASE_SERVICE_ACCOUNT_JSON', async () => {
    const filePath = join(tempDir, 'sa.json');
    writeFileSync(
      filePath,
      JSON.stringify({
        type: 'service_account',
        project_id: 'chashi-moncho',
        client_email: 'svc@chashi-moncho.iam.gserviceaccount.com',
        private_key: dummyPem,
      }),
      'utf8',
    );

    const service = await createService({
      FIREBASE_SERVICE_ACCOUNT_JSON: filePath,
    });

    expect(service.isConfigured()).toBe(true);
    expect(firebaseApp.cert).toHaveBeenCalledWith(
      expect.objectContaining({
        project_id: 'chashi-moncho',
        private_key: dummyPem,
      }),
    );
  });

  it('reports missing partial individual env vars in ServiceUnavailableException', async () => {
    const sendMock = jest.fn();
    (firebaseMessaging.getMessaging as jest.Mock).mockReturnValue({
      send: sendMock,
    });

    const service = await createService({
      FIREBASE_PROJECT_ID: 'chashi-moncho',
    });

    expect(service.isConfigured()).toBe(false);
    await expect(
      service.sendToTopic('test', { title: 'Hi', body: 'World' }),
    ).rejects.toThrow(
      new ServiceUnavailableException(
        'Firebase is not configured (Missing environment variable(s): FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY). Please verify FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, and FIREBASE_PRIVATE_KEY (or FIREBASE_SERVICE_ACCOUNT_JSON) in your environment.',
      ),
    );
  });

  it('reports invalid FIREBASE_SERVICE_ACCOUNT_JSON cleanly without leaking secrets', async () => {
    const service = await createService({
      FIREBASE_SERVICE_ACCOUNT_JSON: 'not-valid-json-or-secret-value',
    });

    expect(service.isConfigured()).toBe(false);
    await expect(
      service.sendToTopic('test', { title: 'Hi', body: 'World' }),
    ).rejects.toThrow(/Invalid FIREBASE_SERVICE_ACCOUNT_JSON/);

    try {
      await service.sendToTopic('test', { title: 'Hi', body: 'World' });
    } catch (err) {
      expect((err as Error).message).not.toContain(
        'not-valid-json-or-secret-value',
      );
    }
  });
});

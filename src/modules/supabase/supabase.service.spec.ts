import { Test, TestingModule } from '@nestjs/testing';
import { SupabaseService } from './supabase.service';

describe('SupabaseService', () => {
  let service: SupabaseService;

  beforeAll(() => {
    process.env.SUPABASE_URL =
      process.env.SUPABASE_URL || 'https://mock.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY =
      process.env.SUPABASE_SERVICE_ROLE_KEY || 'mock_service_role_key';
    process.env.SUPABASE_ANON_KEY =
      process.env.SUPABASE_ANON_KEY || 'mock_anon_key';
  });

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [SupabaseService],
    }).compile();

    service = module.get<SupabaseService>(SupabaseService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('should expose anon, soft-delete-wrapped admin, and rawAdmin clients', () => {
    expect(service.getAnonClient()).toBeDefined();
    expect(service.getAdminClient()).toBeDefined();
    expect(service.getRawAdminClient()).toBeDefined();
    expect(service.anon).toBeDefined();
    expect(service.admin).toBeDefined();
    expect(service.rawAdmin).toBeDefined();
    expect(service.getAdminClient()).not.toBe(service.getRawAdminClient());
  });

  it('should return user client with access token', () => {
    const userClient = service.getUserClient('mock-user-jwt');
    expect(userClient).toBeDefined();
  });
});

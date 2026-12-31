/**
 * 认证服务层（G21 登录入口）。
 *
 * 现状（诚实标注）：GitHub Pages 是静态托管、没有后端，
 * 本轮先用**本地模拟**打通完整前端流程——校验、加载、
 * 成功/失败反馈、会话保持、退出。页面上明确标注「本地
 * 模拟登录 · 未接后端」，不假装已接真实认证。
 *
 * 安全边界：
 * - 密码只在提交瞬间存在于内存，**绝不写入任何本地存储**；
 * - 本地只保存模拟会话（邮箱 + 显示名 + 过期时间），
 *   「记住我」只记住邮箱；
 * - 模拟服务不校验真实账号：任意合法邮箱 + 8 位以上密码
 *   即可进入（密码恰为 `wrong-password` 时模拟失败，
 *   供演示错误反馈，页面上有说明）。
 *
 * 后端接入预留：页面只依赖 `AuthService` 接口。接 Supabase
 * 时新增 `SupabaseAuthService` 实现同一接口（signInWithPassword
 * / signUp / signOut / getSession），替换 `authService`
 * 导出即可，页面与表单零改动。方案取舍见 G21 报告。
 */

export type AuthUser = {
  email: string;
  displayName: string;
};

export type AuthSession = {
  user: AuthUser;
  /** 会话过期时刻（epoch ms）。 */
  expiresAt: number;
  /** 本地模拟会话标记：接后端后由真实 token 取代。 */
  simulated: true;
};

export type AuthErrorCode =
  | 'invalid-email'
  | 'weak-password'
  | 'invalid-credentials'
  | 'network';

export class AuthError extends Error {
  readonly code: AuthErrorCode;

  constructor(code: AuthErrorCode, message: string) {
    super(message);
    this.name = 'AuthError';
    this.code = code;
  }
}

export interface AuthService {
  signIn(email: string, password: string): Promise<AuthSession>;
  signUp(email: string, password: string): Promise<AuthSession>;
  signOut(): Promise<void>;
  getSession(): AuthSession | null;
}

export const SESSION_STORAGE_KEY = 'memoria.auth.session.v1';
export const REMEMBERED_EMAIL_KEY = 'memoria.auth.remembered-email.v1';

/** 模拟失败演示密码（页面明示，非真实凭据）。 */
export const MOCK_FAILURE_PASSWORD = 'wrong-password';

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MOCK_LATENCY_MS = 700;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function validateEmail(email: string): string | null {
  const trimmed = email.trim();
  if (!trimmed) return '请填写邮箱。';
  if (!EMAIL_PATTERN.test(trimmed)) return '邮箱格式不太对，请检查后再试。';
  return null;
}

export function validatePassword(password: string): string | null {
  if (!password) return '请填写密码。';
  if (password.length < 8) return '密码至少 8 位。';
  return null;
}

/** 密码强度粗评（仅 UI 提示，不作安全承诺）：0 弱 / 1 中 / 2 强。 */
export function passwordStrength(password: string): 0 | 1 | 2 {
  let score = 0;
  if (password.length >= 8) score += 1;
  if (password.length >= 12) score += 1;
  if (/[a-z]/.test(password) && /[A-Z]/.test(password)) score += 1;
  if (/\d/.test(password)) score += 1;
  if (/[^A-Za-z0-9]/.test(password)) score += 1;
  if (score <= 2) return 0;
  if (score <= 3) return 1;
  return 2;
}

function displayNameFromEmail(email: string): string {
  const local = email.split('@')[0] ?? '旅人';
  return local.length > 0 ? local : '旅人';
}

function readStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function loadSession(now = Date.now()): AuthSession | null {
  const storage = readStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AuthSession>;
    if (
      !parsed.user
      || typeof parsed.user.email !== 'string'
      || typeof parsed.expiresAt !== 'number'
      || parsed.expiresAt <= now
    ) {
      storage.removeItem(SESSION_STORAGE_KEY);
      return null;
    }
    return {
      user: {
        email: parsed.user.email,
        displayName: typeof parsed.user.displayName === 'string'
          ? parsed.user.displayName
          : displayNameFromEmail(parsed.user.email),
      },
      expiresAt: parsed.expiresAt,
      simulated: true,
    };
  } catch {
    return null;
  }
}

function saveSession(session: AuthSession): void {
  readStorage()?.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
}

export function loadRememberedEmail(): string {
  return readStorage()?.getItem(REMEMBERED_EMAIL_KEY) ?? '';
}

export function saveRememberedEmail(email: string | null): void {
  const storage = readStorage();
  if (!storage) return;
  if (email) {
    storage.setItem(REMEMBERED_EMAIL_KEY, email);
  } else {
    storage.removeItem(REMEMBERED_EMAIL_KEY);
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * 本地模拟认证：不发任何网络请求、不存密码。
 * 任意合法邮箱 + 8 位以上密码成功；演示密码触发失败反馈。
 */
export class MockAuthService implements AuthService {
  private readonly latencyMs: number;

  constructor(latencyMs = MOCK_LATENCY_MS) {
    this.latencyMs = latencyMs;
  }

  private async authenticate(
    email: string,
    password: string,
  ): Promise<AuthSession> {
    const emailError = validateEmail(email);
    if (emailError) throw new AuthError('invalid-email', emailError);
    const passwordError = validatePassword(password);
    if (passwordError) throw new AuthError('weak-password', passwordError);

    await delay(this.latencyMs);

    if (password === MOCK_FAILURE_PASSWORD) {
      throw new AuthError(
        'invalid-credentials',
        '邮箱或密码不正确（本地模拟的失败演示）。请换一个密码再试。',
      );
    }

    const normalized = email.trim().toLowerCase();
    const session: AuthSession = {
      user: { email: normalized, displayName: displayNameFromEmail(normalized) },
      expiresAt: Date.now() + SESSION_TTL_MS,
      simulated: true,
    };
    saveSession(session);
    return session;
  }

  signIn(email: string, password: string): Promise<AuthSession> {
    return this.authenticate(email, password);
  }

  signUp(email: string, password: string): Promise<AuthSession> {
    return this.authenticate(email, password);
  }

  async signOut(): Promise<void> {
    readStorage()?.removeItem(SESSION_STORAGE_KEY);
  }

  getSession(): AuthSession | null {
    return loadSession();
  }
}

/**
 * 当前认证服务实例。接后端时只换这一行实现，
 * 页面与表单只认 AuthService 接口。
 */
export const authService: AuthService = new MockAuthService();

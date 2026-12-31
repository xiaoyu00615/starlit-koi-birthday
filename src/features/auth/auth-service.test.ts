import { beforeEach, describe, expect, it } from 'vitest';

import {
  AuthError,
  MOCK_FAILURE_PASSWORD,
  MockAuthService,
  SESSION_STORAGE_KEY,
  loadRememberedEmail,
  loadSession,
  passwordStrength,
  saveRememberedEmail,
  validateEmail,
  validatePassword,
} from './auth-service';

/**
 * G21 登录前端（本地模拟）：校验、会话、失败反馈，
 * 以及最关键的安全边界——密码绝不进本地存储。
 */

describe('auth 校验', () => {
  it('邮箱校验：空/格式错/合法', () => {
    expect(validateEmail('')).toContain('请填写');
    expect(validateEmail('not-an-email')).toContain('格式');
    expect(validateEmail('a@b')).toContain('格式');
    expect(validateEmail('you@example.com')).toBeNull();
    expect(validateEmail('  you@example.com ')).toBeNull();
  });

  it('密码校验与强度', () => {
    expect(validatePassword('')).toContain('请填写');
    expect(validatePassword('short')).toContain('8 位');
    expect(validatePassword('long-enough')).toBeNull();
    expect(passwordStrength('abcdefgh')).toBe(0);
    expect(passwordStrength('Abcdefgh1')).toBe(1);
    expect(passwordStrength('Abcdefgh123!')).toBe(2);
  });
});

describe('MockAuthService 本地模拟', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('合法邮箱+8位密码登录成功，会话可读且不含密码', async () => {
    const service = new MockAuthService(0);
    const session = await service.signIn('You@Example.com', 'starlight-2027');
    expect(session.user.email).toBe('you@example.com');
    expect(session.simulated).toBe(true);
    expect(service.getSession()?.user.email).toBe('you@example.com');

    const raw = localStorage.getItem(SESSION_STORAGE_KEY) ?? '';
    expect(raw).not.toContain('starlight-2027');
    expect(raw.toLowerCase()).not.toContain('password');
  });

  it('演示密码触发失败反馈，不写会话', async () => {
    const service = new MockAuthService(0);
    await expect(service.signIn('you@example.com', MOCK_FAILURE_PASSWORD))
      .rejects.toBeInstanceOf(AuthError);
    expect(service.getSession()).toBeNull();
  });

  it('非法输入在服务层同样被拒', async () => {
    const service = new MockAuthService(0);
    await expect(service.signIn('bad', 'long-enough')).rejects.toBeInstanceOf(AuthError);
    await expect(service.signUp('you@example.com', 'short')).rejects.toBeInstanceOf(AuthError);
  });

  it('注册成功即登录；退出清除会话', async () => {
    const service = new MockAuthService(0);
    await service.signUp('new@example.com', 'starlight-2027');
    expect(service.getSession()?.user.email).toBe('new@example.com');
    await service.signOut();
    expect(service.getSession()).toBeNull();
  });

  it('过期会话自动失效', () => {
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify({
      user: { email: 'you@example.com', displayName: 'you' },
      expiresAt: Date.now() - 1000,
      simulated: true,
    }));
    expect(loadSession()).toBeNull();
    expect(localStorage.getItem(SESSION_STORAGE_KEY)).toBeNull();
  });

  it('记住邮箱只存邮箱，可清除', () => {
    saveRememberedEmail('you@example.com');
    expect(loadRememberedEmail()).toBe('you@example.com');
    saveRememberedEmail(null);
    expect(loadRememberedEmail()).toBe('');
  });
});

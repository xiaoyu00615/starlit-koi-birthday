import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import { Button } from '@/components/common/Button';
import { Panel } from '@/components/common/Panel';
import { paths } from '@/app/router/paths';

import {
  AuthError,
  MOCK_FAILURE_PASSWORD,
  authService,
  loadRememberedEmail,
  passwordStrength,
  saveRememberedEmail,
  validateEmail,
  validatePassword,
} from './auth-service';

import styles from './AuthForm.module.css';

type AuthFormProps = {
  mode: 'sign-in' | 'sign-up';
};

type FieldErrors = {
  email?: string;
  password?: string;
  confirm?: string;
};

const STRENGTH_LABELS = ['弱', '中', '强'] as const;

/**
 * 登录 / 注册表单（G21）。
 *
 * 前端完整流程：字段校验（失焦+提交）、密码显隐与强度、
 * 记住邮箱（只记邮箱、绝不记密码）、加载态、成功跳转
 * 个人星域、失败反馈。当前为本地模拟（未接后端），
 * 面板顶部明示，任意合法邮箱 + 8 位以上密码可进入。
 */
export function AuthForm({ mode }: AuthFormProps) {
  const navigate = useNavigate();
  const isSignUp = mode === 'sign-up';
  const [email, setEmail] = useState(() => loadRememberedEmail());
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [remember, setRemember] = useState(() => loadRememberedEmail().length > 0);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [succeeded, setSucceeded] = useState(false);

  const strength = passwordStrength(password);

  const validateAll = (): boolean => {
    const next: FieldErrors = {};
    const emailError = validateEmail(email);
    if (emailError) next.email = emailError;
    const passwordError = validatePassword(password);
    if (passwordError) next.password = passwordError;
    if (isSignUp && confirm !== password) {
      next.confirm = '两次输入的密码不一致。';
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting || succeeded) return;
    setFormError(null);
    if (!validateAll()) return;

    setSubmitting(true);
    try {
      if (isSignUp) {
        await authService.signUp(email, password);
      } else {
        await authService.signIn(email, password);
      }
      saveRememberedEmail(remember ? email.trim().toLowerCase() : null);
      setPassword('');
      setConfirm('');
      setSucceeded(true);
      // 成功反馈短暂停留后进入个人星域（后续内容入口）。
      setTimeout(() => navigate(paths.app), 650);
    } catch (error) {
      setFormError(
        error instanceof AuthError
          ? error.message
          : '暂时无法登录，请稍后再试。',
      );
      setSubmitting(false);
    }
  };

  return (
    <Panel tone="raised" className={styles.panel}>
      <span className={styles.tag} data-testid="auth-simulated-tag">
        本地模拟 · 未接后端
      </span>
      <h2 className={styles.heading}>{isSignUp ? '创建你的星域' : '欢迎回来'}</h2>
      <p className={styles.note}>
        当前是本地模拟登录：任意合法邮箱 + 8 位以上密码即可进入，
        密码不会被保存（输入 {MOCK_FAILURE_PASSWORD} 可看失败反馈）。
        真实账号将在后端接入后启用。
      </p>

      <form className={styles.form} onSubmit={handleSubmit} noValidate>
        <div className={styles.field}>
          <label className={styles.label} htmlFor="auth-email">邮箱</label>
          <input
            id="auth-email"
            className={styles.input}
            type="email"
            autoComplete="email"
            placeholder="you@example.com"
            value={email}
            disabled={submitting || succeeded}
            aria-invalid={errors.email ? true : undefined}
            aria-describedby={errors.email ? 'auth-email-error' : undefined}
            data-testid="auth-email"
            onChange={(event) => {
              setEmail(event.target.value);
              if (errors.email) setErrors((current) => ({ ...current, email: undefined }));
            }}
            onBlur={() => {
              const message = validateEmail(email);
              setErrors((current) => ({ ...current, email: message ?? undefined }));
            }}
          />
          {errors.email ? (
            <p className={styles.fieldError} id="auth-email-error" role="alert">{errors.email}</p>
          ) : null}
        </div>

        <div className={styles.field}>
          <label className={styles.label} htmlFor="auth-password">密码</label>
          <div className={styles.passwordRow}>
            <input
              id="auth-password"
              className={styles.input}
              type={showPassword ? 'text' : 'password'}
              autoComplete={isSignUp ? 'new-password' : 'current-password'}
              placeholder="至少 8 位"
              value={password}
              disabled={submitting || succeeded}
              aria-invalid={errors.password ? true : undefined}
              aria-describedby={errors.password ? 'auth-password-error' : undefined}
              data-testid="auth-password"
              onChange={(event) => {
                setPassword(event.target.value);
                if (errors.password) {
                  setErrors((current) => ({ ...current, password: undefined }));
                }
              }}
              onBlur={() => {
                const message = validatePassword(password);
                setErrors((current) => ({ ...current, password: message ?? undefined }));
              }}
            />
            <button
              type="button"
              className={styles.toggle}
              aria-pressed={showPassword}
              onClick={() => setShowPassword((value) => !value)}
            >
              {showPassword ? '隐藏' : '显示'}
            </button>
          </div>
          {password.length > 0 ? (
            <p className={styles.strength} data-testid="auth-strength">
              <span
                className={styles.strengthBar}
                data-level={strength}
                aria-hidden="true"
              />
              密码强度：{STRENGTH_LABELS[strength]}
            </p>
          ) : null}
          {errors.password ? (
            <p className={styles.fieldError} id="auth-password-error" role="alert">
              {errors.password}
            </p>
          ) : null}
        </div>

        {isSignUp ? (
          <div className={styles.field}>
            <label className={styles.label} htmlFor="auth-confirm">确认密码</label>
            <input
              id="auth-confirm"
              className={styles.input}
              type={showPassword ? 'text' : 'password'}
              autoComplete="new-password"
              placeholder="再输入一次密码"
              value={confirm}
              disabled={submitting || succeeded}
              aria-invalid={errors.confirm ? true : undefined}
              aria-describedby={errors.confirm ? 'auth-confirm-error' : undefined}
              data-testid="auth-confirm"
              onChange={(event) => {
                setConfirm(event.target.value);
                if (errors.confirm) {
                  setErrors((current) => ({ ...current, confirm: undefined }));
                }
              }}
            />
            {errors.confirm ? (
              <p className={styles.fieldError} id="auth-confirm-error" role="alert">
                {errors.confirm}
              </p>
            ) : null}
          </div>
        ) : null}

        <label className={styles.remember}>
          <input
            type="checkbox"
            checked={remember}
            disabled={submitting || succeeded}
            onChange={(event) => setRemember(event.target.checked)}
          />
          <span>记住我的邮箱（不保存密码）</span>
        </label>

        {formError ? (
          <p className={styles.formError} role="alert" data-testid="auth-form-error">
            {formError}
          </p>
        ) : null}
        {succeeded ? (
          <p className={styles.formSuccess} role="status" data-testid="auth-form-success">
            {isSignUp ? '星域已创建，正在进入…' : '登录成功，正在进入你的星域…'}
          </p>
        ) : null}

        <Button
          type="submit"
          disabled={submitting || succeeded}
          data-testid="auth-submit"
        >
          {submitting
            ? '正在点亮星域…'
            : succeeded
              ? '已进入'
              : isSignUp ? '创建星域并进入' : '进入我的星域'}
        </Button>
      </form>

      <p className={styles.switch}>
        {isSignUp ? (
          <>已经有星域了？<Link to={paths.login}>去登录</Link></>
        ) : (
          <>还没有星域？<Link to={paths.register}>创建一个</Link></>
        )}
      </p>
    </Panel>
  );
}

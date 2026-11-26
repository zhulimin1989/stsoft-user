import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthApiError } from '@/lib/auth';
import type { AliyunCaptchaInitOptions } from '@/lib/aliyun-captcha';
import { DomesticLoginPanel } from '../components/domestic-login-panel';

const mocks = vi.hoisted(() => ({
  passwordLogin: vi.fn(),
  phoneLogin: vi.fn(),
  loadCaptcha: vi.fn(),
}));

vi.mock('@/hooks/use-auth', () => ({
  useAuth: () => ({ loginByLogtoAccount: mocks.passwordLogin, loginByPhoneCode: mocks.phoneLogin, logout: vi.fn() }),
}));
vi.mock('@/lib/aliyun-captcha', async (original) => ({
  ...await original<typeof import('@/lib/aliyun-captcha')>(),
  loadAliyunCaptcha: mocks.loadCaptcha,
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/features/auth/auth-config', () => ({
  getAuthConfig: () => ({ logtoConfigured: true, smsEnabled: true }),
  isDomesticDeployment: () => true,
}));

let activeCaptcha: AliyunCaptchaInitOptions;
let fetchMock: ReturnType<typeof vi.fn>;
let initMock: ReturnType<typeof vi.fn<(options: AliyunCaptchaInitOptions) => void>>;
const hide = vi.fn();
const destroyCaptcha = vi.fn();
const onError = vi.fn();
const onNotice = vi.fn();

function response(data = { captchaVerifyResult: true, bizResult: true }) {
  return new Response(JSON.stringify({ code: 0, data }));
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => {
  mocks.passwordLogin.mockReset();
  mocks.phoneLogin.mockReset();
  mocks.loadCaptcha.mockReset().mockResolvedValue(undefined);
  hide.mockClear();
  destroyCaptcha.mockClear();
  onError.mockClear();
  onNotice.mockClear();
  fetchMock = vi.fn().mockImplementation(async () => response());
  vi.stubGlobal('fetch', fetchMock);
  // Model the SDK's page-wide callbacks: a second init overwrites the first.
  initMock = vi.fn((options: AliyunCaptchaInitOptions) => {
    activeCaptcha = options;
    options.getInstance?.({ hide, destroyCaptcha });
  });
  window.initAliyunCaptcha = initMock;
});

afterEach(() => {
  delete window.initAliyunCaptcha;
  vi.unstubAllGlobals();
});

function panel(agreementAccepted = true) {
  return <DomesticLoginPanel redirect="/activity" agreementAccepted={agreementAccepted}
    onAgreementChange={vi.fn()} onError={onError} onNotice={onNotice} onSuccess={vi.fn()} />;
}

async function mountPanel() {
  const result = render(panel());
  await waitFor(() => expect(initMock).toHaveBeenCalledTimes(1));
  return result;
}

function requestLoginCode() {
  fireEvent.click(screen.getByRole('button', { name: 'auth.smsLogin' }));
  fireEvent.change(document.querySelector('#phone')!, { target: { value: '13800138000' } });
  fireEvent.click(screen.getByRole('button', { name: 'auth.sendSmsCode' }));
}

async function requestRecoveryCode() {
  fireEvent.click(document.querySelector('#forgot-send-btn')!);
  await act(async () => {});
}

async function requireMigration() {
  mocks.passwordLogin.mockRejectedValue(new AuthApiError('Reset required', 'PASSWORD_MIGRATION_REQUIRED'));
  fireEvent.click(screen.getByRole('button', { name: 'auth.passwordLogin' }));
  fireEvent.change(document.querySelector('#account')!, { target: { value: '13800138000' } });
  fireEvent.change(document.querySelector('#password')!, { target: { value: 'Password123!' } });
  fireEvent.submit(document.querySelector('#account')!.closest('form')!);
  await screen.findByRole('heading', { name: 'auth.forgotPasswordTitle' });
  await act(async () => {});
}

async function solveCaptcha() {
  await act(async () => {
    const result = await activeCaptcha.captchaVerifyCallback('test-captcha-ticket');
    activeCaptcha.onBizResultCallback?.(result.bizResult === true);
  });
}

describe('domestic login captcha purpose', () => {
  it('sends a LOGIN code after migration recovery is cancelled and SMS login is selected', async () => {
    await mountPanel();
    await requireMigration();
    fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }));
    requestLoginCode();
    await solveCaptcha();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/auth/logto/sms/send');
    expect(initMock).toHaveBeenCalledTimes(1);
  });

  it('keeps recovery and login endpoints and countdowns separate after a recovery code was sent', async () => {
    await mountPanel();
    await requireMigration();
    await requestRecoveryCode();
    await solveCaptcha();
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      '/api/auth/logto/forgot-password/check-phone', '/api/auth/logto/forgot-password/send',
    ]);
    expect(screen.getByText('auth.smsCodeResend')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }));
    requestLoginCode();
    await solveCaptcha();
    expect(fetchMock.mock.calls[2][0]).toBe('/api/auth/logto/sms/send');
    expect(JSON.parse(fetchMock.mock.calls[2][1].body)).toEqual({
      phone: '13800138000', captchaVerifyParam: 'test-captcha-ticket',
    });
    expect(initMock).toHaveBeenCalledTimes(1);
  });

  it('ignores recovery verification after the dialog is closed, then allows SMS login', async () => {
    await mountPanel();
    await requireMigration();
    await requestRecoveryCode();
    fireEvent.keyDown(document, { key: 'Escape' });
    await solveCaptcha();
    expect(fetchMock).toHaveBeenCalledTimes(1); // Registration check only; no recovery SMS.
    requestLoginCode();
    await solveCaptcha();
    expect(fetchMock.mock.calls[1][0]).toBe('/api/auth/logto/sms/send');
    expect(hide).toHaveBeenCalled();
  });

  it('does not let a late recovery registration check overwrite a pending login request', async () => {
    await mountPanel();
    await requireMigration();
    const check = deferred<Response>();
    fetchMock.mockImplementationOnce(() => check.promise);
    await requestRecoveryCode();
    fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }));
    requestLoginCode();
    await act(async () => { check.resolve(response()); });
    await solveCaptcha();
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      '/api/auth/logto/forgot-password/check-phone', '/api/auth/logto/sms/send',
    ]);
  });

  it('invalidates the old request on a tab switch and clears an entered SMS code', async () => {
    await mountPanel();
    requestLoginCode();
    fireEvent.change(document.querySelector('#smsCode')!, { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'auth.passwordLogin' }));
    await solveCaptcha();
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'auth.smsLogin' }));
    expect(document.querySelector('#smsCode')).toHaveValue('');
  });

  it('closes recovery on a login-method switch without reinitializing the SDK', async () => {
    await mountPanel();
    for (let i = 0; i < 3; i += 1) {
      await requireMigration();
      await requestRecoveryCode();
      fireEvent.click(screen.getByRole('button', { name: 'auth.smsLogin' }));
      expect(screen.queryByRole('heading', { name: 'auth.forgotPasswordTitle' })).not.toBeInTheDocument();
      await solveCaptcha();
    }
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(Array(3).fill('/api/auth/logto/forgot-password/check-phone'));
    requestLoginCode();
    await solveCaptcha();
    expect(fetchMock.mock.calls[3][0]).toBe('/api/auth/logto/sms/send');
    expect(initMock).toHaveBeenCalledTimes(1);
  });

  it('does not reopen recovery when a password-login response arrives after switching to SMS', async () => {
    await mountPanel();
    let rejectLogin!: (error: Error) => void;
    mocks.passwordLogin.mockImplementation(() => new Promise((_, reject) => { rejectLogin = reject; }));
    fireEvent.click(screen.getByRole('button', { name: 'auth.passwordLogin' }));
    fireEvent.change(document.querySelector('#account')!, { target: { value: '13800138000' } });
    fireEvent.change(document.querySelector('#password')!, { target: { value: 'Password123!' } });
    fireEvent.submit(document.querySelector('#account')!.closest('form')!);
    fireEvent.click(screen.getByRole('button', { name: 'auth.smsLogin' }));
    onError.mockClear();
    await act(async () => { rejectLogin(new AuthApiError('Reset required', 'PASSWORD_MIGRATION_REQUIRED')); });
    expect(screen.queryByRole('heading', { name: 'auth.forgotPasswordTitle' })).not.toBeInTheDocument();
    expect(onError).not.toHaveBeenCalled();
  });

  it('does not send a code to a different phone changed during the challenge', async () => {
    await mountPanel();
    requestLoginCode();
    fireEvent.change(document.querySelector('#phone')!, { target: { value: '13900139000' } });
    await solveCaptcha();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('still requires the agreement when CAPTCHA verification finishes', async () => {
    const view = await mountPanel();
    requestLoginCode();
    view.rerender(panel(false));
    await solveCaptcha();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith('auth.agreementRequired');
  });

  it('does not start the login countdown from a late cancelled recovery response', async () => {
    await mountPanel();
    await requireMigration();
    await requestRecoveryCode();
    const send = deferred<Response>();
    fetchMock.mockImplementationOnce(() => send.promise);
    let verification!: ReturnType<AliyunCaptchaInitOptions['captchaVerifyCallback']>;
    act(() => { verification = activeCaptcha.captchaVerifyCallback('test-captcha-ticket'); });
    fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'auth.smsLogin' }));
    await act(async () => { send.resolve(response()); await verification; });
    expect(onNotice).not.toHaveBeenCalledWith('auth.smsCodeSent');
    expect(screen.queryByText('auth.smsCodeResend')).not.toBeInTheDocument();
    requestLoginCode();
    await solveCaptcha();
    expect(fetchMock.mock.calls[fetchMock.mock.calls.length - 1][0]).toBe('/api/auth/logto/sms/send');
  });

  it('reports a failed send without starting a countdown and allows a new attempt', async () => {
    await mountPanel();
    requestLoginCode();
    fetchMock.mockRejectedValueOnce(new Error('Rate limited'));
    await solveCaptcha();
    expect(onError).toHaveBeenCalledWith('Rate limited');
    expect(screen.queryByText('auth.smsCodeResend')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'auth.sendSmsCode' }));
    await solveCaptcha();
    expect(onNotice).toHaveBeenCalledWith('auth.smsCodeSent');
  });

  it('does not send without CAPTCHA approval and preserves retries after rejection', async () => {
    await mountPanel();
    requestLoginCode();
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockImplementationOnce(async () => response({ captchaVerifyResult: false, bizResult: false }));
    await solveCaptcha();
    expect(onNotice).not.toHaveBeenCalledWith('auth.smsCodeSent');
    await solveCaptcha();
    expect(onNotice).toHaveBeenCalledWith('auth.smsCodeSent');
  });

  it('destroys the shared instance and ignores callbacks after unmount', async () => {
    const view = await mountPanel();
    requestLoginCode();
    view.unmount();
    await solveCaptcha();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(destroyCaptcha).toHaveBeenCalledTimes(1);
  });

  it('fails closed when the CAPTCHA SDK cannot load', async () => {
    mocks.loadCaptcha.mockRejectedValue(new Error('SDK unavailable'));
    render(panel());
    await act(async () => {});
    fireEvent.change(document.querySelector('#phone')!, { target: { value: '13800138000' } });
    expect(screen.getByRole('button', { name: 'auth.sendSmsCode' })).toBeDisabled();
    expect(initMock).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

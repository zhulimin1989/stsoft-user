import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Component, StrictMode, useState, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AliyunCaptchaInitOptions } from '@/lib/aliyun-captcha';
import { useLoginSmsCaptcha } from '../use-login-sms-captcha';

const mocks = vi.hoisted(() => ({ load: vi.fn() }));
const verify = vi.fn();
vi.mock('@/lib/aliyun-captcha', async (original) => ({
  ...await original<typeof import('@/lib/aliyun-captcha')>(),
  loadAliyunCaptcha: mocks.load,
}));

class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? <p>Page crashed</p> : this.props.children; }
}

function Login() {
  const captcha = useLoginSmsCaptcha();
  return <>
    <p>{captcha.ready ? 'CAPTCHA ready' : 'CAPTCHA loading'}</p>
    <button onClick={captcha.cancel}>Switch method</button>
    <button onClick={() => captcha.request({ verify, onSuccess() {}, onError() {} })}>Request code</button>
    <button ref={captcha.triggerRef} id={captcha.buttonId} type="button" hidden />
    <div id={captcha.containerId} />
  </>;
}

function Session() {
  const [account, setAccount] = useState<string | null>(null);
  return <Boundary>
    {account ? <p>Activity {account}</p> : <Login />}
    <button onClick={() => setAccount('A')}>Sign in A</button>
    <button onClick={() => setAccount('B')}>Sign in B</button>
    <button onClick={() => setAccount(null)}>Sign out</button>
  </Boundary>;
}

let options: AliyunCaptchaInitOptions;

beforeEach(() => {
  mocks.load.mockReset().mockResolvedValue(undefined);
  verify.mockReset().mockResolvedValue({ captchaResult: true, bizResult: true });
  // The real SDK can expose a wrapper before its inner challenge exists.
  window.initAliyunCaptcha = vi.fn((next) => {
    options = next;
    next.getInstance?.({
      hide() { throw new TypeError("Cannot read properties of undefined (reading 'hide')"); },
      destroyCaptcha() { throw new TypeError("Cannot read properties of undefined (reading 'destroyCaptcha')"); },
    });
  });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  delete window.initAliyunCaptcha;
  vi.restoreAllMocks();
});

describe('login CAPTCHA lifecycle', () => {
  it('keeps the activity page working when SDK cleanup throws on sign-in and account switching', async () => {
    render(<Session />);
    await screen.findByText('CAPTCHA ready');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in A' }));
    expect(screen.queryByText('Page crashed')).not.toBeInTheDocument();
    expect(screen.getByText('Activity A')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await screen.findByText('CAPTCHA ready');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in B' }));
    expect(screen.getByText('Activity B')).toBeInTheDocument();
    expect(screen.queryByText('Page crashed')).not.toBeInTheDocument();
  });

  it('keeps switching methods working when hide throws, and cancels the pending verification', async () => {
    render(<Session />);
    await screen.findByText('CAPTCHA ready');
    fireEvent.click(screen.getByRole('button', { name: 'Request code' }));
    expect(() => fireEvent.click(screen.getByRole('button', { name: 'Switch method' }))).not.toThrow();
    await act(async () => {
      await expect(options.captchaVerifyCallback('unused-ticket')).resolves.toEqual({ captchaResult: true, bizResult: false });
    });
    expect(verify).not.toHaveBeenCalled();
    expect(screen.queryByText('Page crashed')).not.toBeInTheDocument();
  });

  it('does not call methods on a missing SDK instance or enable code sending', async () => {
    window.initAliyunCaptcha = vi.fn((next) => {
      options = next;
      next.getInstance?.();
      next.getInstance?.(null);
    });
    render(<Session />);
    await waitFor(() => expect(window.initAliyunCaptcha).toHaveBeenCalledTimes(1));
    expect(screen.getByText('CAPTCHA loading')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Request code' }));
    await act(async () => { await options.captchaVerifyCallback('unused-ticket'); });
    expect(verify).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in A' }));
    expect(screen.getByText('Activity A')).toBeInTheDocument();
  });

  it('tolerates SDK variants with no cleanup methods', async () => {
    window.initAliyunCaptcha = vi.fn((next) => { next.getInstance?.({}); });
    render(<Session />);
    await screen.findByText('CAPTCHA ready');
    fireEvent.click(screen.getByRole('button', { name: 'Switch method' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sign in B' }));
    expect(screen.getByText('Activity B')).toBeInTheDocument();
  });

  it('isolates errors from an instance delivered after the login page has unmounted', async () => {
    window.initAliyunCaptcha = vi.fn((next) => { options = next; });
    render(<Session />);
    await waitFor(() => expect(window.initAliyunCaptcha).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: 'Sign in A' }));
    const destroy = vi.fn(() => { throw new TypeError('inner instance is undefined'); });
    const late = { destroyCaptcha: destroy };
    expect(() => options.getInstance?.(late)).not.toThrow();
    expect(() => options.getInstance?.(late)).not.toThrow();
    expect(() => options.getInstance?.()).not.toThrow();
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Activity A')).toBeInTheDocument();
  });

  it('preserves the SDK receiver and only destroys the instance once', async () => {
    const instance = {
      hide: vi.fn(function (this: unknown) { expect(this).toBe(instance); }),
      destroyCaptcha: vi.fn(function (this: unknown) { expect(this).toBe(instance); }),
    };
    window.initAliyunCaptcha = vi.fn((next) => { options = next; next.getInstance?.(instance); });
    render(<Session />);
    await screen.findByText('CAPTCHA ready');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in A' }));
    options.getInstance?.(instance);
    expect(instance.hide).toHaveBeenCalledTimes(1);
    expect(instance.destroyCaptcha).toHaveBeenCalledTimes(1);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('does not initialize a stale SDK after the loader resolves on another page', async () => {
    let resolve!: () => void;
    mocks.load.mockReturnValue(new Promise<void>((done) => { resolve = done; }));
    render(<Session />);
    fireEvent.click(screen.getByRole('button', { name: 'Sign in A' }));
    await act(async () => { resolve(); });
    expect(window.initAliyunCaptcha).not.toHaveBeenCalled();
    expect(screen.getByText('Activity A')).toBeInTheDocument();
  });

  it('survives StrictMode mount cleanup and subsequent navigation', async () => {
    render(<StrictMode><Session /></StrictMode>);
    await screen.findByText('CAPTCHA ready');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in A' }));
    expect(screen.getByText('Activity A')).toBeInTheDocument();
    expect(screen.queryByText('Page crashed')).not.toBeInTheDocument();
  });
});

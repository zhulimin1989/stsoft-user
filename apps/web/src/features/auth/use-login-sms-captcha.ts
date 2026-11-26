import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { destroyAliyunCaptcha, hideAliyunCaptcha, loadAliyunCaptcha } from '@/lib/aliyun-captcha';
import type { AliyunCaptchaInstance, AliyunCaptchaVerifyResult } from '@/lib/aliyun-captcha';

export interface LoginSmsCaptchaRequest {
  verify: (ticket: string) => Promise<AliyunCaptchaVerifyResult>;
  onSuccess: () => void;
  onError: (error: unknown) => void;
}

// Login and password recovery must share one SDK instance, not overwrite its callbacks.
export function useLoginSmsCaptcha() {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const buttonId = `login-captcha-trigger-${id}`;
  const containerId = `login-captcha-popup-${id}`;
  const triggerRef = useRef<HTMLButtonElement>(null);
  const instanceRef = useRef<AliyunCaptchaInstance | null>(null);
  const pendingRef = useRef<LoginSmsCaptchaRequest | null>(null);
  const verifyingRef = useRef(false);
  const [ready, setReady] = useState(false);

  const cancel = useCallback(() => {
    pendingRef.current = null;
    hideAliyunCaptcha(instanceRef.current);
  }, []);

  useEffect(() => {
    let disposed = false;
    loadAliyunCaptcha({ prefix: '1r1m9i', region: 'cn' }).then(() => {
      if (disposed || !window.initAliyunCaptcha) return;
      window.initAliyunCaptcha({
        SceneId: 'kbvmxe6k',
        prefix: '1r1m9i',
        mode: 'popup',
        element: `#${containerId}`,
        button: `#${buttonId}`,
        language: 'cn',
        region: 'cn',
        slideStyle: { width: 320, height: 40 },
        // Handle results in the captured request, not an SDK callback for a later request.
        onBizResultCallback: () => {},
        getInstance: (instance) => {
          if (!instance || typeof instance !== 'object') return;
          if (disposed) {
            destroyAliyunCaptcha(instance);
            return;
          }
          instanceRef.current = instance;
          setReady(true);
        },
        captchaVerifyCallback: async (ticket) => {
          const request = pendingRef.current;
          if (disposed || !request || verifyingRef.current) {
            return { captchaResult: true, bizResult: false };
          }
          verifyingRef.current = true;
          try {
            const result = await request.verify(ticket);
            if (disposed || pendingRef.current !== request) {
              return { captchaResult: true, bizResult: false };
            }
            if (result.captchaResult) pendingRef.current = null;
            if (result.captchaResult && result.bizResult) request.onSuccess();
            return result;
          } catch (error) {
            if (!disposed && pendingRef.current === request) {
              pendingRef.current = null;
              request.onError(error);
            }
            return { captchaResult: true, bizResult: false };
          } finally {
            verifyingRef.current = false;
          }
        },
      });
    }).catch(() => {
      if (!disposed) setReady(false);
    });
    return () => {
      disposed = true;
      pendingRef.current = null;
      const instance = instanceRef.current;
      instanceRef.current = null;
      destroyAliyunCaptcha(instance);
    };
  }, [buttonId, containerId]);

  const request = useCallback((next: LoginSmsCaptchaRequest) => {
    if (!instanceRef.current || !triggerRef.current || verifyingRef.current) return false;
    pendingRef.current = next;
    triggerRef.current.click();
    return true;
  }, []);

  return { ready, request, cancel, triggerRef, buttonId, containerId };
}

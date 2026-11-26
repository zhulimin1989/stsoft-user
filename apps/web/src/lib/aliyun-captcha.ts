// 阿里云验证码 2.0（Web/H5 V2 架构）前端加载器与类型。
// 文档：https://help.aliyun.com/zh/captcha/web-and-h5-client-v2-architecture-access
// 国内版登录和密码找回共用；SceneId / prefix 是公开客户端标识。
const ALIYUN_CAPTCHA_SDK_URL =
  "https://o.alicdn.com/captcha-frontend/aliyunCaptcha/AliyunCaptcha.js";

/** captchaVerifyCallback 必须返回的结构：captchaResult=人机是否通过（必填），bizResult=业务结果（选填）。 */
export interface AliyunCaptchaVerifyResult {
  captchaResult: boolean;
  bizResult?: boolean;
}

export interface AliyunCaptchaInstance {
  hide?: () => void;
  destroyCaptcha?: () => void;
}

const disposedInstances = new WeakSet<AliyunCaptchaInstance>();

function callCaptchaCleanup(instance: AliyunCaptchaInstance, method: 'hide' | 'destroyCaptcha') {
  try {
    const action = instance[method];
    if (typeof action === 'function') action.call(instance);
  } catch {
    // SDK wrappers can exist without an inner challenge (e.g. traceless/partial init).
    // Best-effort cleanup must never break login navigation or method switching.
    console.warn(`[auth] CAPTCHA ${method} failed during cleanup`);
  }
}

export function hideAliyunCaptcha(instance: AliyunCaptchaInstance | null) {
  if (instance && !disposedInstances.has(instance)) callCaptchaCleanup(instance, 'hide');
}

export function destroyAliyunCaptcha(instance: AliyunCaptchaInstance | null) {
  if (!instance || disposedInstances.has(instance)) return;
  disposedInstances.add(instance);
  callCaptchaCleanup(instance, 'hide');
  callCaptchaCleanup(instance, 'destroyCaptcha');
}

export interface AliyunCaptchaInitOptions {
  SceneId: string;
  prefix: string;
  mode: "popup" | "embed";
  /** 验证码渲染容器选择器 */
  element: string;
  /** 触发验证的按钮选择器（点击即弹出拼图） */
  button: string;
  /** 用户过验证后回调；把 captchaVerifyParam 原样交后端校验，返回 {captchaResult,bizResult} */
  captchaVerifyCallback: (
    captchaVerifyParam: string,
  ) => Promise<AliyunCaptchaVerifyResult>;
  /** captchaVerifyCallback 之后、用 bizResult 做业务后续（如启动倒计时） */
  onBizResultCallback?: (bizResult: boolean) => void;
  getInstance?: (instance?: AliyunCaptchaInstance | null) => void;
  slideStyle?: { width: number; height: number };
  language?: string;
  region?: string;
}

declare global {
  interface Window {
    initAliyunCaptcha?: (options: AliyunCaptchaInitOptions) => void;
    // V2 接入要求脚本「加载前」就配置 prefix/region，脚本 onload 时读取它定位资源与区域，
    // 否则部分环境初始化失败。仅传入 initAliyunCaptcha 的同名参数不足以替代它。
    AliyunCaptchaConfig?: { prefix: string; region: string };
  }
}

let loaderPromise: Promise<void> | null = null;

/**
 * 按需注入阿里云验证码脚本（幂等）；resolve 后 window.initAliyunCaptcha 可用。
 * 必须在注入脚本「之前」设置 window.AliyunCaptchaConfig（prefix/region）——见文档要求。
 */
export function loadAliyunCaptcha(config: { prefix: string; region?: string }): Promise<void> {
  if (typeof window !== "undefined") {
    // 脚本加载前先写好全局配置（即便脚本已加载，幂等重设也无副作用）
    window.AliyunCaptchaConfig = { prefix: config.prefix, region: config.region ?? "cn" };
    if (window.initAliyunCaptcha) return Promise.resolve();
  }
  if (loaderPromise) return loaderPromise;
  loaderPromise = new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = ALIYUN_CAPTCHA_SDK_URL;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      loaderPromise = null;
      reject(new Error("阿里云验证码脚本加载失败"));
    };
    document.head.appendChild(script);
  });
  return loaderPromise;
}

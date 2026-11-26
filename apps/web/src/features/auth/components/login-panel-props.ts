// 编排者(LoginPage)传给国内/国际登录面板的共用 props。
// 面板自管各自的输入 state;协议勾选、error/notice 显示、登录后导航都由编排者统一处理。
export interface LoginPanelProps {
  /** 登录成功后的目标(已校验)。面板内的 OIDC 跳转也用它。 */
  redirect: string;
  /** 用户是否已勾选服务协议(编排者持有)。 */
  agreementAccepted: boolean;
  /** 协议勾选状态变更(由 panel 内紧贴登录按钮上方的 AuthAgreement 触发)。 */
  onAgreementChange: (checked: boolean) => void;
  /** 写父级 AuthLayout 的错误条(传空串清除)。 */
  onError: (message: string) => void;
  /** 写父级 AuthLayout 的提示条(传空串清除)。 */
  onNotice: (message: string) => void;
  /** 登录成功后调用,由编排者执行 external redirect / navigate。 */
  onSuccess: () => void;
}

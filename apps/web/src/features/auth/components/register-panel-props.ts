// 编排者(RegisterPage)传给国内/国际注册面板的共用 props。
// 面板自管各自的输入 state；协议勾选、error/notice 显示、注册后导航都由编排者统一处理。
export interface RegisterPanelProps {
  /** 用户是否已勾选服务协议(编排者持有)。 */
  agreementAccepted: boolean;
  /** 写父级 AuthLayout 的错误条(传空串清除)。 */
  onError: (message: string) => void;
  /** 写父级 AuthLayout 的提示条(传空串清除)。 */
  onNotice: (message: string) => void;
  /** 注册成功后调用,由编排者执行 navigate。 */
  onSuccess: () => void;
}

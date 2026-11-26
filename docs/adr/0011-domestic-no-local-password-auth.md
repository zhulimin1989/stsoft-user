# 国内平面关闭本地密码注册与登录

部署区域为 `domestic` 时，`POST /auth/login` 与 `/auth/register` 禁止。密码与 OTP 真相在 Logto；本地 bcrypt 通道只在 `auth0` 平面保留。若国内仍开放本地注册，未验证手机/邮箱可抢占唯一列，并绕过 IdP。

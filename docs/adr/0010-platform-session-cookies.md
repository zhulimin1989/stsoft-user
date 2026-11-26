# 浏览器会话以 httpOnly Platform Session 为主

门户登录（本地密码、Auth0、Logto）成功后一律签发平台 JWT，写入 httpOnly cookie。User API 常规鉴权读 `access_token` cookie；`Authorization: Bearer` 的 Auth0 校验只作为回退，且必须已有 `User Identity` 绑定，守卫路径不自动开户。把浏览器会话做成可脚本读取的 Bearer，或在守卫里现场建用户，都会绕过登录/回调上的邮箱验证与显式绑户。

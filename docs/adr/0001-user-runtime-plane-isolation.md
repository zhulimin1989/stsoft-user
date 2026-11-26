# User 运行面隔离

本包部署的是面向用户的 API 进程。Fastify 的 runtime-plane 守卫只放行 user 路由前缀，并在该部署上拒绝 admin 与 gateway 风格路径（例如 chat completions）。管理端 UI/API 在独立仓库/进程中。跨平面暴露会混杂鉴权模型，并把运营面泄漏到公开门户。

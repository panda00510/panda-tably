# syntax=docker/dockerfile:1
# 多阶段构建，一份 Dockerfile 出两个镜像：
#   --target app    Next.js 服务（standalone 产物，只含运行必需的文件，非 root 运行）
#   --target tools  运维工具镜像：数据库迁移（drizzle-kit）、通知 worker、建管理员账号。带完整依赖和源码，体积大，但只在内部跑。
# 构建不需要任何密钥：运行时变量（DATABASE_URL、APP_URL、WHATSAPP_*…）全部在容器启动时注入，见 compose.prod.yaml。
ARG NODE_VERSION=24

FROM node:${NODE_VERSION}-alpine AS base
# pnpm 版本与 package.json 的 packageManager 保持一致。
RUN npm install -g pnpm@12.29.0
WORKDIR /app

FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

FROM deps AS build
ENV NEXT_TELEMETRY_DISABLED=1
# next build 会加载服务端模块，模块里创建数据库连接池需要一个形式合法的 DATABASE_URL；构建期不会真的连库，这个值也不会进镜像的运行环境。
ARG BUILD_DATABASE_URL=postgres://build:build@localhost:5432/build
COPY . .
# next build 会把加载到的 .env 拷进 standalone 产物；.dockerignore 已排除 .env*，这里再删一遍兜底。
RUN mkdir -p public && DATABASE_URL=$BUILD_DATABASE_URL pnpm build && rm -f .next/standalone/.env*

# ---- 运维工具镜像 ----
FROM deps AS tools
ENV NODE_ENV=production
COPY package.json tsconfig.json drizzle.config.ts ./
COPY drizzle ./drizzle
COPY scripts ./scripts
COPY src ./src
COPY messages ./messages
USER node
# 默认命令 = 通知 worker。迁移：node_modules/.bin/drizzle-kit migrate；建管理员：node --import tsx scripts/create-staff.mts
CMD ["node", "--import", "tsx", "scripts/worker.mts"]

# ---- 应用镜像（放在最后：不指定 --target 时构建的就是它）----
FROM node:${NODE_VERSION}-alpine AS app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build --chown=node:node /app/public ./public
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]

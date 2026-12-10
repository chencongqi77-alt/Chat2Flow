# 生产部署与数据恢复

## 从源码启动

在 Linux 或 WSL2 准备 Bash、Python 3、flock、Docker Engine、BuildKit 和 Compose 2.24.4 或以上版本。按 README 做深度 1 稀疏检出，保留完整元数据和三篇演示原件。源码模式从仓库内编译 JDK 21、React、FastAPI 和 PageIndex 对应的应用镜像，Java 运行层使用 JRE 21。第一次构建需访问基础镜像与 Maven、npm、PyPI 软件仓库。[轻量检出](../README.md#只下载三篇演示原件) · [源码与许可](upstream.md)

```bash
./scripts/prod.sh init
# 按实际服务器修改 .env，下面示例使用共享服务器配置
export LOW_RESOURCE=1 COMPOSE_PROFILES=pageindex
./scripts/prod.sh doctor
./scripts/prod.sh build
./scripts/prod.sh up
./scripts/prod.sh status
curl --noproxy '*' -fsS http://127.0.0.1:32000/api/status
```

### Maven 下载与 CI 缓存

`backend/maven` 先启动固定版本的 Wrapper 并校验新下载的发行包。发行包遇到限流、网关或连接故障时，最多再试两次，分别等待 2 秒和 4 秒。默认备用源是 Google 托管的 Maven Central 镜像。设置 `MVNW_REPOURL` 可指定发行包来源。

Wrapper 启动后，`backend/.mvn/settings.xml` 将 Central 的父 POM、项目依赖和构建插件指向 Google 镜像。使用自有仓库或代理时，可在 `backend/` 执行 `./maven -s /path/to/settings.xml ...`。项目的 Maven Resolver 配置对单次 HTTP 408、429、502、503、504 传输最多重试三次，默认分别等待 2、4、6 秒。服务端给出 `Retry-After` 时采用该值，超过 30 秒则报错。持续限流可从日志中的仓库 URL 和 HTTP 状态码定位。缺失制品或无效 POM 会保留解析错误，编译及测试错误会保留对应插件的原始失败信息。

PR 的新提交触发一次完整验收并取消该 PR 过时的运行。`main` 的推送、`v*` 标签和手动运行也执行验收。开发验收按运行平台、JDK、Wrapper、镜像配置和 POM 缓存 `~/.m2/repository` 与 `~/.m2/wrapper/dists`。生产作业在独立 runner 上执行深度 1 稀疏检出，将已恢复的依赖注入 Compose 使用的 BuildKit 缓存挂载，再从源码编译。缓存缺失时按同一配置下载。缓存中不含应用 JAR、编译输出或业务源码。

新配置默认 Web 监听 127.0.0.1:32000。旧配置缺少 WEB_PORT 时沿用其 FRONTEND_PORT。在旧 .env 设置 WEB_PORT=32000 后重启即可切换到新端口。向局域网或公网提供 HTTP 时，在 .env 设置以下值，将示例 IP 换成实际服务器地址，再执行 up。防火墙和安全组应只允许所需入口。

```dotenv
WEB_BIND=0.0.0.0
WEB_PORT=32000
CHAT2FLOW_PUBLIC_ORIGINS=http://203.0.113.10:32000
```

使用宿主 TLS 反向代理时，将 WEB_BIND 设置为 127.0.0.1，代理以 HTTP 转给 127.0.0.1:32000 并保留浏览器 Host。将 CHAT2FLOW_PUBLIC_ORIGINS 配为准确的 HTTPS Origin，多个来源用逗号分隔。设置 SESSION_COOKIE_SECURE=true。HTTPS 是公开登录和传输账号数据的推荐方式。TLS Nginx 的 location 示例可放入已有的 HTTPS server 中。

```nginx
location / {
    proxy_pass http://127.0.0.1:32000;
    proxy_set_header Host $http_host;
    client_max_body_size 200m;
    proxy_read_timeout 180s;
}
```

应用校验 Host、浏览器 Origin、Spring 会话、CSRF、所有者及 worker token。Java 不用来自客户端的转发头决定授权。内置 Nginx 限制注册、登录和高消耗 POST。前置反向代理会让后端限速看到代理地址，在前置入口另行按真实连接来源限流。生产仅发布 Web 和可选的回环 Grafana，MySQL、RabbitMQ、Redis、两个 Python 服务、管理和指标端口都在项目网络内。

## 从版本化镜像启动

发布工作流面向 Linux amd64，版本标签 v* 同时触发开发与生产验收。两项通过后向 GHCR 推送四个应用镜像、Git SHA 标签，并向 Release 上传绑定版本的部署包和 SHA256SUMS。仓库需准许 Actions 写 Packages 与 Releases。首次发布记录见整改报告。[GitHub 发布镜像说明](https://docs.github.com/en/actions/tutorials/publish-packages/publish-docker-images) · [发布工作流](../.github/workflows/verify.yml)

取得同一 Release 的两个附件后执行以下命令。包中含四份 Compose 文件、配置模板、运维脚本、监控配置、题录、清单、许可证与三个读本。模板已写入对应镜像前缀与版本。

```bash
sha256sum -c SHA256SUMS
tar xzf chat2flow-deploy.tar.gz
cd chat2flow
./scripts/prod.sh init
# 编辑 .env 的来源、监听地址及可选模型密钥
./scripts/prod.sh doctor
./scripts/prod.sh pull
./scripts/prod.sh up
```

已检出源码也可在 .env 选 DEPLOY_MODE=images，设置 CHAT2FLOW_IMAGE_PREFIX 与 CHAT2FLOW_VERSION。镜像名为 `<前缀>-backend`、`<前缀>-web`、`<前缀>-kesearch`、`<前缀>-pageindex`。项目私有镜像源可单独设置 MYSQL_IMAGE、REDIS_IMAGE、RABBITMQ_IMAGE、PROMETHEUS_IMAGE、GRAFANA_IMAGE，建议保留摘要。内网服务器可使用已同步的私有仓库。离线传输时在联网的同架构机器预拉相同标签、启用相同 profiles，再用 save-images / load-images 传送。仅以 digest 寻址的镜像在部分 Engine 上导入后会丢失仓库摘要，因此完全离线交付应给这些镜像添加项目私有版本标签并设置上述五项，先用 `up --pull never` 验收。镜像包不含用户数据。

本次本机交付的离线包已将应用与基础镜像引用写入模板。将部署包、镜像包和 SHA256SUMS 放在同一目录，然后执行以下命令。配置中只包含版本与镜像名称，所有账户凭据在目标机初始化。

```bash
sha256sum -c SHA256SUMS
tar xzf chat2flow-deploy.tar.gz
cd chat2flow
./scripts/prod.sh init
# 编辑 .env，设置服务器实际监听地址及浏览器 Origin
./scripts/prod.sh doctor
./scripts/prod.sh load-images ../chat2flow-images-linux-amd64.tar
LOW_RESOURCE=1 COMPOSE_PROFILES=pageindex ./scripts/prod.sh up --pull never
```

构建自己的内网包时，可先导出上述五个以 _IMAGE 结尾的项目镜像引用，然后执行 `scripts/package-deployment.sh 前缀 版本 新归档路径`。模板只嵌入明确列出的镜像名称。

## 命令、配置与资源

| 命令或配置 | 行为 |
|---|---|
| init、doctor | 幂等创建私有配置与凭据，或只读校验 Compose、端口、磁盘、目录权限、配置与 Docker 内存。 |
| build、pull、up、update | 编译源码镜像、拉取发布镜像、启动现有镜像、更新并重新启动。普通 up 使用 --no-build。 |
| status、logs、down | 只读列出状态、显示最近日志、停止此项目并保留数据卷。 |
| COMPOSE_PROFILES | pageindex 开启物理页索引，monitoring 开启 Prometheus 与回环 Grafana，mineru-fallback 开启受限 CDN 下载容器。正式业务生命周期由 Compose 管理。 |
| LOW_RESOURCE=1 | 串行编译默认构建清单，限制 Java、计算 worker、MySQL、RabbitMQ、PageIndex 的内存和 CPU。模型全局并发降为 1。具体值见 compose.small.yaml。 |
| 模型与存储 | ALIYUN_REPORT_MODEL 管理摘要，ALIYUN_MODEL 是回退。MODEL_CONCURRENCY、USER_MODEL_CONCURRENCY、MODEL_DAILY_CALLS、USER_DAILY_MODEL_CALLS 和 MINERU_DAILY_DOCUMENTS 在提供商调用侧生效。USER_DAILY_TASKS、GLOBAL_DAILY_TASKS、USER_PENDING_UPLOADS、USER_DAILY_MODEL_REQUESTS、USER_DAILY_UPLOAD_MIB 和 STORAGE_RESERVE_MIB 用于准入。 |
| 日志及监控 | 生产日志按大小轮转。Grafana 初始用户 admin，密码从私有配置或运行目录获取。低资源模式限制 Prometheus 留存，Redis 公共缓存有容量和有效期。 |

配置优先级为调用进程导出的变量、模式配置文件、模板和应用默认值。Compose 负责解析 dotenv。包含空格、# 或字面美元符号的密钥可使用单引号。JAVACAM_CONFIG_FILE 显式选择文件。默认生产使用 .env，开发使用 .env.dev。生产和开发分别使用 chat2flow-prod 和 chat2flow-dev，宿主运行目录默认为 data/runtime/prod 和 data/runtime/dev。项目名和数据根目录可由 COMPOSE_PROJECT_NAME、JAVACAM_RUNTIME_DIR 指定。dev 下的私有凭据文件保留原名以兼容旧部署。状态命令只读，首次初始化执行 init。生产设置修改后以相同的 profiles 执行 up。[Compose 配置求值](https://docs.docker.com/reference/cli/docker/compose/config/) · [完整参数模板](../.env.example)

开发命令为 scripts/dev.sh init、up --pageindex、status、down。开发入口默认 5173。DEV_TASK_TRANSPORT=rabbit 启用与生产一致的 RabbitMQ 任务执行方式，broker 仅向回环发布 RABBITMQ_DEV_PORT。默认 local 保留原本地开发模式。切换前排空任务，避免丢失尚未移交的作业。

## 备份升级和回退

1. 记录实际项目名、镜像版本、profiles 和绝对运行目录。使用旧版本脚本停止原部署，包括旧版宿主备用下载进程。用原配置及项目名运行冷备份。已有 .env 和 data/dev/local-config 均可复用。存在旧 local-config 和 java-cam_mysql-data 时脚本能识别旧项目。对自定义旧部署显式设置项目名和运行目录。
2. 停止服务后执行 `scripts/prod.sh backup /backup/chat2flow-before-upgrade`。目标应在数据根以外且尚未存在。备份包含 MySQL、已有 RabbitMQ 卷、整个 KESearch 和 PageIndex 工作区及校验和。另行私下备份 dotenv、dev 目录的凭据文件、监控卷及自有镜像。避免将已展开的 Compose 环境或私钥写入公共日志。
3. 在**空的新目录和项目名**恢复。使用原 MySQL 账号、密码和数据库名，以及原 worker、RabbitMQ 和 Grafana 凭据。将 dev 目录的原凭据复制到目标的 dev 子目录。用 JAVACAM_CONFIG_FILE 指向原私有配置的副本。首次启动由 Flyway 以基线 0 接管旧库，再按版本运行兼容建表、预算表和索引迁移。迁移脚本由摘要跟踪，后续结构变化新增版本文件。
4. 核对原账户登录、原件 SHA-256、旧阅读页、笔记修订、双链及任务积压。发生回退时停止新版本，用原镜像和升级前冷备份在独立目标恢复。另行保全升级以后的新增数据。

```bash
export COMPOSE_PROJECT_NAME=chat2flow-restored
export JAVACAM_RUNTIME_DIR=/srv/chat2flow/restored
export JAVACAM_CONFIG_FILE=/srv/private/restored.env
# 先将旧凭据复制至 "$JAVACAM_RUNTIME_DIR/dev/"
./scripts/prod.sh restore /backup/chat2flow-before-upgrade
./scripts/prod.sh doctor
# 镜像部署使用原发布版本。源码部署先 build 或指定已有应用镜像前缀和标签。
./scripts/prod.sh up
```

工作区仅授予服务 UID/GID 和备份管理员读写权限。Java 与 Python 只读挂载同一份 SurveyLibrary 目录。未检出的原件从固定数据提交或 CATALOG_PDF_BASE_URL 配置的 HTTPS 镜像按需下载，核验 SHA-256 后原子发布为该任务的 source.pdf，重复打开复用该文档。两条仅有来源页的题录继续跳转到出版页面。历史 ID 和 PDF 原件仍保留。独立切换镜像渠道前应按清单逐份核对。[存储边界](architecture.md) · [数据清单](../data/SurveyLibrary/manifest.tsv)

## 运维验收

使用单独项目运行故障测试，测试会暂停 Redis/RabbitMQ 并终止本项目的 Java/worker。test-production.py 核对前端入口、题录、原件、监控和缓存回源，test-task-delivery.py 检查重试、重复消息及私有资源，test-upgrade.py seed/check 比对冷备份前后的账号、页码和修订。需要开真实账号或调用付费模型的检查均应使用专门测试配置。[测试计划与实测结果](refactoring-report.md) · [任务协议与人工恢复](task-protocol.md)

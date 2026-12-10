# 部署与数据恢复

## 本次交付的本机实例

应用在 [127.0.0.1:15177](http://127.0.0.1:15177/) 提供服务，监控在 [127.0.0.1:13007](http://127.0.0.1:13007/)。项目 `chat2flow-production` 使用单独的数据库、离线配置和三篇预装演示读本，首次访问可直接注册。原开发实例保留自己的账号和阅读记录。Grafana 登录名为 `admin`，首次密码保存在本实例的 `data/production/dev/grafana-password`。[交付时的健康与演示数据](experiments/local-deployment.json)

从仓库根目录在同一终端执行以下命令管理此实例。

```bash
export COMPOSE_PROJECT_NAME=chat2flow-production
export JAVACAM_RUNTIME_DIR="$PWD/data/production"
export JAVACAM_CONFIG_FILE="$JAVACAM_RUNTIME_DIR/dev/config.env"
export COMPOSE_PROFILES=pageindex,monitoring
./scripts/prod.sh status
# 需要停机时执行 ./scripts/prod.sh down，重新启动执行 ./scripts/prod.sh up
```

## 从轻量检出启动

沿用 README 的 sparse-checkout 清单，包括全部题录、分类、校验清单以及三篇演示 PDF 和对应压缩包。正式部署需要支持 `!override` 和额外构建上下文的 Docker Compose 2.24.4+、BuildKit、Bash、Git、Python 3、flock。JDK 21 和 Node 24 在构建容器内。镜像由 Dockerfile、依赖锁和 digest 固定。开发模式的 Java/Vite 在宿主机运行。[轻量检出](../README.md#快速开始) · [上游固定提交](upstream.md)

```bash
./scripts/prod.sh init
./scripts/fetch-python-refs.sh
COMPOSE_PROFILES=pageindex,monitoring ./scripts/prod.sh up
./scripts/prod.sh status
curl --noproxy '*' -fsS http://127.0.0.1:5173/api/status
```

默认应用为 `http://127.0.0.1:5173`，Grafana 为 `http://127.0.0.1:3000`。不设置 `COMPOSE_PROFILES` 时启动 Web、Java、KESearch、MySQL、RabbitMQ、Redis。PageIndex 未启用时 `/api/status` 会显示它为 down；已缓存页面问答和其他业务可继续使用。运行 `./scripts/prod.sh down` 停止整个项目并保留卷。更新代码后重新执行相同的 up 命令。构建使用 Maven、npm 和 pip 的 BuildKit 缓存。开发模式使用 `./scripts/dev.sh up [--pageindex]`、`./scripts/dev.sh down`。两种模式默认共用项目名与数据，切换前先停止原模式并排空正在处理的任务。

脚本默认使用 `.env` 或 `data/dev/local-config`，新建凭据文件的权限为 0600。沿用旧 MySQL 卷时必须使用创建该卷时的 MySQL 用户名、密码和数据库名。worker token 保存在 `data/dev/worker-token`。额外的 RabbitMQ 和 Grafana 密码默认分别保存在 `data/dev/rabbit-password`、`data/dev/grafana-password`，也可在本地配置文件中指定。Grafana 首次登录名为 `admin`。修改已有数据库或 broker 的密码时同步更新服务本身及私有配置。避免把展开后的 `docker compose config` 或带凭据的容器环境保存到公共日志。配置样例仅含占位。[配置样例](../.env.example)

Nginx 只代理 `/api/`，保留浏览器 Host，过滤外来转发头。允许的 SPA 深链接回落到 index.html，静态资源 miss 返回 404。只有 Web 和可选 Grafana 绑定到宿主机回环接口。Java 的 9090 管理端口、Python 的 9091 指标端口和 RabbitMQ 的 15692 指标端口仅在容器网络可达。Spring 管理监听器仅开放抓取和健康探针。Redis 限制缓存容量为 64 MiB，单项公共缓存有 5 分钟 TTL。正式配置下浏览器仍需登录，修改请求仍需 CSRF，用户所有权检查及 worker token 检查仍执行。默认来源为 HTTP 本机工作台，反代到自定义域名或 TLS 需要另行配置并验证来源边界。

模型端点由 KESearch 读取。离线模式使用本地 PDF 文本层和演示读本。启用 MinerU 后，结果 CDN 直连失败时可使用宿主机受限 Unix socket。该进程与服务共用运行目录，生产和开发脚本都管理它的生命周期。原有模型可用性、额度及外部服务延迟会影响在线请求。[算法与数据来源](upstream.md)

## 健康、监控和故障

```bash
./scripts/prod.sh compose --profile '*' ps
./scripts/prod.sh compose logs --tail=80 backend kesearch rabbitmq
./scripts/prod.sh compose exec -T prometheus wget -qO- http://localhost:9090/api/v1/targets
./scripts/prod.sh compose exec -T rabbitmq rabbitmqctl list_queues name messages_ready messages_unacknowledged
```

MySQL 探针使用应用账号执行 SQL。RabbitMQ 检查运行状态和监听端口。KESearch 在消息模式报告 broker 与执行线程状态；PageIndex 返回模块和版本。Java readiness 包含数据库检查，web 检查静态入口和经代理的数据库状态。Prometheus/Grafana 通过各自的就绪 API 探测。Grafana 的 Chat2Flow 面板提供 HTTP 延迟/错误、连接等待、公共缓存、队列积压、执行时间、模型耗时和进程资源指标。尚未发生相应事件时面板可能为空。Python 排队计时从本地持久交接开始，模型耗时包含等待并发槽和提供商时间。[抓取配置](../deploy/monitoring/prometheus.yml) · [面板配置](../deploy/monitoring/grafana/dashboards/chat2flow.json) · [RabbitMQ 指标说明](https://www.rabbitmq.com/docs/prometheus)

Redis 不可用时公共读取回源 MySQL。RabbitMQ 暂停时已登记的任务及结果保留在持久 outbox，恢复连接后重投。用户可在有权访问的文档下查询 `/api/jobs/{id}/tasks`。达到重试上限后，依据错误码、attempt 和对应文档的重试操作排查。切换任务模式前检查队列、MySQL 未发送 outbox 和 Python 持久执行记录。[任务状态与人工恢复](task-protocol.md)

## 备份、升级和回退

```bash
# 先停止正运行的模式。旧版开发部署可使用 ./scripts/dev.sh down。
./scripts/prod.sh down
./scripts/prod.sh backup /backup/chat2flow-before-upgrade
```

备份路径须为运行目录外的新目录。冷备包含 MySQL 数据卷、已有 RabbitMQ 卷、KESearch 工作区（含 SQLite、原件、历史快照）、PageIndex 目录及校验和。脚本兼容尚无 RabbitMQ 卷的旧部署。Redis 仅保存公共缓存。另在私有位置备份本地配置、worker token、RabbitMQ/Grafana 凭据、镜像 digest、代码版本和自行补充的馆藏原件。监控时序、Grafana 用户及人工新增面板如需保留，另备份监控命名卷。业务备份包含用户数据，限制访问。恢复时使用同版本兼容的 MySQL/RabbitMQ 镜像以及旧凭据。

```bash
# 新运行目录和新项目名避免覆盖原卷。
export COMPOSE_PROJECT_NAME=chat2flow-restored
export JAVACAM_RUNTIME_DIR=/srv/chat2flow-restored
export JAVACAM_CONFIG_FILE=/srv/private/restored.env
mkdir -p "$JAVACAM_RUNTIME_DIR/dev"
# restored.env 复制自原私有配置；按需改 FRONTEND_PORT。
# 将原 worker-token、rabbit-password、grafana-password 恢复到新 dev 目录。
./scripts/prod.sh restore /backup/chat2flow-before-upgrade
COMPOSE_PROFILES=pageindex,monitoring ./scripts/prod.sh up
```

恢复会验证摘要，要求目标业务目录和业务卷为空。中断时保留原备份，选择新的空恢复目标重试。首次升级添加新的任务表和查询索引，已有笔记、所有者、聊天、文档 ID 和移动前的版本仍可读取。回退时排空任务、停止新版，再在独立检出和空目标中恢复升级前的整套备份。升级后新写入的业务必须另外保留并核对后才能切回。不要对包含真实用户数据的项目执行 `down -v`。

## 隔离验收

使用独立项目名、运行目录、配置文件和端口。故障测试会暂停指定项目的 Redis/RabbitMQ 并终止 Java/worker，测试账号和上传文件写入该隔离环境。

```bash
export COMPOSE_PROJECT_NAME=chat2flow-accept
export JAVACAM_RUNTIME_DIR=/tmp/chat2flow-accept-data
export JAVACAM_CONFIG_FILE=/tmp/chat2flow-accept.env
./scripts/prod.sh init
# 在该专用配置中选择空闲 FRONTEND_PORT、GRAFANA_PORT；示例沿用默认 5173。
COMPOSE_PROFILES=pageindex,monitoring ./scripts/prod.sh up
python3 scripts/test-production.py --base http://127.0.0.1:5173 --fault-project "$COMPOSE_PROJECT_NAME" --monitoring
python3 -m venv /tmp/chat2flow-test-tools
/tmp/chat2flow-test-tools/bin/pip install jsonschema==4.25.1
/tmp/chat2flow-test-tools/bin/python scripts/test-task-delivery.py --base http://127.0.0.1:5173 --fault-project "$COMPOSE_PROJECT_NAME"
./scripts/prod.sh down
```

正式链路的双账号检查包含列表隐藏、十个私有资源请求和原账号重登后的 PDF 比对。回执实验只改动此次脚本刚创建的合成任务。冷备份前运行 `scripts/test-upgrade.py seed`，私密账号状态保存在项目外。空卷恢复完成后运行 `check --output restored.json`，核对页码、正文、双链、修订号和旧修订冲突。

输出的状态、时间和计数可写入 `--output` 指定的 JSON。远程 GitHub Actions 在 push/PR 或手动触发时执行相同的离线链路。已执行的本机验收及未覆盖项分别列在验收报告。[最终验收报告](report-evidence.md) · [历史重构记录](refactoring-report.md)

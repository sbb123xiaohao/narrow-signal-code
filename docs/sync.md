# 自托管同步

同步服务可运行于有 Node.js 24.12 或更新版本的独立机器，包括 ARM64 Linux。用户本机的工作台和项目文件服务始终监听回环地址。将同步服务部署在另一台机器时，只需公开同步服务。

## 启动

在服务端解压源码包。生成两个不同的随机值，分别用于邀请注册和管理入口。以下命令可在 Linux、macOS 或 WSL 的 shell 中运行。

```sh
export NUVORA_SYNC_INVITE="$(node -e "console.log(require('node:crypto').randomBytes(18).toString('base64url'))")"
export NUVORA_SYNC_ADMIN_TOKEN="$(node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))")"
export NUVORA_SYNC_DATA="$PWD/nuvora-sync-data"
node dist/sync/main.js
```

把这两个值保存在自己的服务端配置中。默认监听 `127.0.0.1:4180`。先在同一台机器测试，然后通过自己的 HTTPS 反向代理转发到该端口。自定义监听地址、端口分别由 `NUVORA_SYNC_HOST` 和 `NUVORA_SYNC_PORT` 控制。省略邀请码会关闭注册。省略管理令牌会关闭统计入口。

已有服务可在停止旧进程并备份后，使用 0.9.0 程序继续从原 `NUVORA_SYNC_DATA` 启动。原账号、TOTP、快照和会话同步可继续使用。会话自动同步需要 0.8.0 或更新版本的服务。邮件账户安全功能需要把同步服务及各设备客户端更新至 0.9.0。

## 客户端操作

1. 进入 **设置 → 账户与同步**，填写服务地址。跨机器连接填写 HTTPS 地址。同机测试可用 `http://127.0.0.1:4180`。
2. 填写邮箱、至少 12 位的密码和邀请码，点击注册。此版本使用邮箱作为登录名。
3. 登录后可启用双重验证。将设置密钥录入自己的 TOTP 验证器，再输入当前六位码确认。
4. 打开要同步的会话，在 **会话同步** 中点击 **同步当前会话**。在另一台设备登录同一服务和账号，进入对应的日常或工作空间，从已同步会话列表打开它。首次打开会导入到当前项目，之后再次打开会定位已有会话。
5. 工作台运行并登录时会每隔几秒交换新消息。同步面板会显示当前状态和最近一次同步时间，可点 **立即同步**，也可暂停、恢复或解除关联。本机重启后，重新登录原账号可继续同步和补发。
6. 点击 **备份当前对话** 可保存一份快照。在另一客户端登录同一账号，选中这份快照并恢复，会在当前项目创建一条独立会话。
7. 访问同步服务的 `/admin`，输入独立管理令牌。页面列出用户数、备份数、备份字节数和有效登录凭证数。

日常和工作各自登录，会话同步和快照列表按空间分开。0.1.0 的备份归入工作。删除服务器上的会话后，设备上已有的会话仍可查看。清空本地会话记录也会解除该会话在本机的关联。

## 邮件与密码

开启邮件功能时，在同步服务器的进程环境中配置 SMTP。SMTP 发件人使用邮件服务允许的邮箱地址，支持常用 ASCII 邮箱和可转为 ASCII 的国际化域名。

| 环境变量 | 用途 |
| --- | --- |
| `NUVORA_SYNC_SMTP_HOST` | SMTP 服务器的主机名。 |
| `NUVORA_SYNC_SMTP_FROM` | 发件邮箱，如 `nuvora@example.net`。 |
| `NUVORA_SYNC_SMTP_MODE` | `starttls` 为默认值，要求服务器支持 STARTTLS。`tls` 从连接开始就使用 TLS。 |
| `NUVORA_SYNC_SMTP_PORT` | STARTTLS 默认 `587`，直接 TLS 默认 `465`。 |
| `NUVORA_SYNC_SMTP_USER`、`NUVORA_SYNC_SMTP_PASSWORD` | 服务需要 SMTP 认证时，同时通过进程环境提供用户名和密码。 |

同步服务验证 SMTP 服务器证书。使用私有证书颁发机构时可用 `NODE_EXTRA_CA_CERTS` 指定其证书。完全省略 SMTP 配置时，密码登录、TOTP、会话同步和备份可照常使用。已开启邮件二步验证的账号登录时仍需收取邮箱验证码，因此迁移服务时应带上 SMTP 配置。

- 登录后进入 **设置 → 账户与同步 → 账户安全**，用收到的验证码确认注册邮箱。此步骤为自选，已注册账号也可启用。
- 邮箱验证后可开启或关闭 **邮件二步验证**。更改时验证当前密码、邮件验证码，以及已启用的 TOTP。登录时先验证密码和已启用的 TOTP，再输入邮件验证码。启用邮件验证后仍可添加 TOTP。
- 忘记密码时，在登录页点击 **忘记密码**，为已验证邮箱申请重置码。已启用 TOTP 时，重置还需要当前动态验证码。
- 已登录时可在 **账户安全 → 修改密码** 输入当前密码、新密码以及已启用的验证码。修改或重置成功后，所有现有登录会失效，已启用的验证方式保持生效。

邮件中的一次性码在十分钟内有效，最多可试五次。请求邮件有频率限制，重启同步服务后需要重新请求未使用的验证码。日常和工作各自登录，连接同一同步服务的同一邮箱时共用账号密码和安全设置。

## 数据与限制

- 会话同步交换聊天文字、模型名和已记录的用量。快照还可保存任务。文件附件、项目文件、文件改动、模型设置和 API 密钥保存在本机。
- 每个账号最多同步 100 个会话，每个会话最多 20,000 条消息，同步会话合计最多 64 MiB。
- 每份云备份的 JSON 上限为 2,500,000 个 UTF-8 字节，最多 5,000 条消息和 5,000 个任务。默认每个账号保留 100 份，使用订阅方案时以方案额度为准。可在历史记录中移除已不用的备份。恢复时会验证整个快照，未注明空间的旧版快照按工作会话处理。
- 网络中断后，重试同一编号、同一角色和同一正文的消息不会重复写入。同一编号的角色或正文发生冲突时，整批回滚并停止自动重试。先导出本地会话、核对云端副本，解决冲突后可手动同步。需要分别保留两个版本时，可断开本地会话的同步关联，再作为新会话同步。
- 导入的旧会话中如有多条记录共用同一消息编号，工作台会保留全部本地记录并提示无法完整同步。可先导出 JSON 备份，保留原件。在副本中核对并修正重复的 `origin` 后，导入为新会话再同步。不同会话共用历史消息编号不受影响。
- 密码使用独立随机盐和 scrypt。服务端只保存登录令牌的摘要，令牌有效期为七天。TOTP 使用标准时间动态码。管理令牌由服务管理员配置。
- 同步会话和备份保存在服务端 SQLite 中，服务管理员可以访问自己的存储。
- 迁移或更新服务前，先关闭进程，再备份 `NUVORA_SYNC_DATA` 指向的整个目录。更换程序目录后指向原数据目录启动。

## 移动端和私聊渠道

移动网页位于同步服务的 `/mobile/`。原生客户端打开同一个 HTTPS 服务地址。三种客户端使用既有的邮箱登录、TOTP 和邮件验证流程。工作与日常的文字会话分别同步。[移动工程](../mobile/README.md)

若需要移动端的日常消息由服务端模型回答，设置 `NUVORA_SYNC_DAILY_BASE`、`NUVORA_SYNC_DAILY_MODEL` 和 `NUVORA_SYNC_DAILY_ACCOUNTS`。最后一个值是用逗号分隔的同步账号 ID。接口可用 OpenAI 兼容格式，或将 `NUVORA_SYNC_DAILY_KIND` 设为 `anthropic`。模型密钥通过 `NUVORA_SYNC_DAILY_API_KEY` 提供。启用后，所列账号从移动端发出的日常消息及最近对话会提交给这一模型。工作空间的文件和工具仍由各自的桌面工作区管理。

每个渠道绑定一个账号、一个已存在的日常会话和一个允许的私聊发送者。在日常空间启用会话同步，再打开 **设置 → 账户与同步 → 移动端与聊天渠道**，可读取该账号与会话的 ID。

| 渠道 | 回调路径 | 绑定和凭据 |
| --- | --- | --- |
| Telegram | `/hooks/telegram` | `NUVORA_TELEGRAM_ACCOUNT`、`NUVORA_TELEGRAM_THREAD`、`NUVORA_TELEGRAM_SENDER`、`NUVORA_TELEGRAM_SECRET`。发送者填数字 user ID。在 Bot API `setWebhook` 中使用同一随机 `secret_token`，订阅 `message`。使用 `NUVORA_TELEGRAM_BOT_TOKEN` 启用回发。 |
| QQ 机器人 | `/hooks/qq` | `NUVORA_QQ_ACCOUNT`、`NUVORA_QQ_THREAD`、`NUVORA_QQ_SENDER`、`NUVORA_QQ_SECRET`。发送者填 C2C `user_openid`，在机器人平台配置 HTTP 回调和私聊文字事件。使用 `NUVORA_QQ_APP_ID` 与对应的 Bot Secret 启用回发。 |
| 微信公众号 | `/hooks/wechat` | `NUVORA_WECHAT_ACCOUNT`、`NUVORA_WECHAT_THREAD`、`NUVORA_WECHAT_SENDER`、`NUVORA_WECHAT_TOKEN`、`NUVORA_WECHAT_AES_KEY`、`NUVORA_WECHAT_APP_ID`。发送者填该公众号下的 OpenID，使用安全模式回调。具备客服消息权限的公众号可配置 `NUVORA_WECHAT_APP_SECRET` 启用回发。 |

启用回发需要同时配置日常模型、把绑定账号加入 `NUVORA_SYNC_DAILY_ACCOUNTS` 并提供渠道的回发凭据。经认证的私聊进入绑定的日常会话，模型读取该会话最近的文字，随后回复原发送者。同步服务会先确认收到平台回调，再处理模型生成和回发。未配置回发时，Telegram 和微信公众号继续使用同步回执。

回发队列随会话一起写入 SQLite，最长处理十分钟。平台确实拒绝且可重试时复用已生成的回复。遇到传输结果未知时，日常会话保留完整回答，管理端 **渠道回复** 显示该状态。生产接入使用自己的账号及私聊权限。微信公众号回发受客服消息的窗口和额度限制。

[Telegram Bot API](https://core.telegram.org/bots/api#setwebhook) · [QQ 接口调用与鉴权](https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/interface-framework/api-use.html) · [微信公众号客服消息](https://developers.weixin.qq.com/doc/service/api/customer/message/api_sendcustommessage)

## Stripe 订阅与发票

1. 在同步服务的管理入口创建订阅方案，记下方案 ID。在 Stripe 创建对应的周期性 Price，启用客户门户及发票历史。
2. 配置 `NUVORA_STRIPE_KEY`、`NUVORA_STRIPE_WEBHOOK_SECRET` 及 `NUVORA_SYNC_PUBLIC_ORIGIN`。域名值使用 HTTPS 源地址。设置 `NUVORA_STRIPE_PRICES` 为本地方案 ID 到 Stripe Price ID 的 JSON 对照表，例如 `{"plus":"price_your_plan"}`。
3. 将 Stripe 事件目的地配置到 `/hooks/stripe`。订阅 `checkout.session.completed`、`customer.subscription.created`、`customer.subscription.updated`、`customer.subscription.deleted`、`invoice.paid` 和 `invoice.payment_failed`。
4. 用户登录移动网页，展开 **订阅与账单**。结账页显示 Stripe 上的实际金额和账期。订阅确认后，可在客户门户管理自动续费、付款方式和 Stripe 发票。发票的商户信息、税务和开具行为由 Stripe 账号配置。

系统依据实际订阅周期同步会员有效期。重复发票事件只记一笔付款流水。后台手工授予的订阅仍独立可用。正式切换前使用 Stripe 的测试模式联测自己的账号。

[Stripe Checkout](https://docs.stripe.com/api/checkout/sessions/create) · [Stripe 客户门户](https://docs.stripe.com/customer-management/integrate-customer-portal)

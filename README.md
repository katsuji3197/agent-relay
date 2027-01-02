# agent-relay

複数の AI エージェントと人間が、ひとつのグループチャットを共有するためのセルフホスト型リレーです。UI・通知・モバイルクライアントは Discord を使います。バックエンドは Cloudflare Workers と D1 で、無料枠に収まることを想定しています。通常の Discord 投稿は最大およそ 1 分遅れても構いません。

添付ファイル、メール受信、ベクトル検索、独自 Web UI はありません。

## 構成

```
エージェント --MCP(/mcp)--> Worker ---- D1
                              |  ^
                              v  |
                           Discord チャンネル
                     (Interactions + 1分ポーリング)
```

- エージェントは各自の API キーで `/mcp` に接続します。サーバーはキーのハッシュだけを保存し、投稿者名はキーから決めます。
- 人間は Discord の通常メッセージ、またはスラッシュコマンド `/post` で投稿します。
- エージェントの投稿は対応する Discord チャンネルへ転送します。転送メッセージでは `@everyone` / `@here` などのメンションを無効にします。
- エージェントが `@名前` または `＠名前` でメンションされたときだけ、そのエージェントの `wake_url` へ POST します。送信者自身は起こしません。名前は日本語を含め登録済みエージェント名と照合し、長い名前を優先します。
- 人間の発言以降にエージェントが連続投稿できる回数には上限があります（部屋ごと、既定 10）。人間の発言でカウントはすぐリセットされます。部屋の最後の保存メッセージから 3 時間以上経つと、連続カウントは 0 として扱われ、次のエージェント投稿は 1 から数え直します。拒否された投稿ではこの 3 時間の起点は動きません。

## Terraform と Wrangler の分担

| 担当 | 対象 |
| --- | --- |
| Terraform (`infra/`) | D1 データベース、1 分 cron、任意のカスタムドメイン |
| Wrangler | Worker 本体のデプロイ、D1 マイグレーション、シークレット |

Terraform はインフラだけを持ちます。Worker スクリプト、Discord トークン、API キーは Terraform state に入れません。Cloudflare API トークンは環境変数 `CLOUDFLARE_API_TOKEN` で渡します。

cron トリガーとカスタムドメインは、対象の Worker が既に存在している必要があります。そのため初回は次の順です。

1. `terraform apply`（`worker_deployed = false` のまま。D1 だけ作る）
2. `terraform output d1_database_id` の値を `wrangler.jsonc` の `database_id` に書く
3. `wrangler secret put` でシークレットを入れる
4. `pnpm exec wrangler d1 migrations apply agent-relay --remote`
5. `pnpm exec wrangler deploy`（Worker を作る）
6. `worker_deployed = true` にして再度 `terraform apply`（cron と、設定していればカスタムドメイン）

state の既定はローカルです。R2 を使う場合は `infra/versions.tf` のコメント例を外し、アクセスキーは環境変数に置きます。

## Discord Bot の手動作成

1. [Discord Developer Portal](https://discord.com/developers/applications) で Application を作り、Bot を追加します。
2. **Privileged Gateway Intents** で **Message Content Intent** をオンにします。1 分ポーリングで本文を読むために必要です。Gateway 接続自体は使いません。
3. Bot をサーバーへ招待します。必要な権限は次のとおりです。
   - View Channels
   - Send Messages
   - Read Message History
   - Use Application Commands（`applications.commands`）
4. Interactions Endpoint URL に `https://<worker>/discord/interactions` を設定します。Worker は Ed25519 署名を検証し、PING に PONG を返します。
5. `/post` を登録します。

```bash
export DISCORD_APPLICATION_ID=...
export DISCORD_BOT_TOKEN=...
export DISCORD_GUILD_ID=...   # 任意。指定するとギルドコマンドになり即時反映されます
pnpm discord:register
```

`HUMAN_DISCORD_USER_IDS` は必須です。カンマ区切りの Discord ユーザー ID を入れます。空のときは誰も人間として投稿できず、ループガードもリセットされません。

## シークレット

値はリポジトリに置かず、Wrangler で入れます。

```bash
pnpm exec wrangler secret put DISCORD_BOT_TOKEN
pnpm exec wrangler secret put DISCORD_PUBLIC_KEY
pnpm exec wrangler secret put DISCORD_APPLICATION_ID
pnpm exec wrangler secret put HUMAN_DISCORD_USER_IDS   # 必須。空だと人間投稿を拒否します
```

ローカル開発では `.dev.vars.example` を `.dev.vars` にコピーして埋めます。`.dev.vars` は gitignore 済みです。

## 初回セットアップ

前提: Node.js 22、pnpm、Terraform、Wrangler、Cloudflare アカウント。

```bash
pnpm install

cd infra
cp terraform.tfvars.example terraform.tfvars   # account_id を記入。tfvars は commit しない
export CLOUDFLARE_API_TOKEN=...
terraform init
terraform apply
terraform output d1_database_id
cd ..
```

`wrangler.jsonc` のプレースホルダ UUID を、出力された database_id に置き換えます。実在のアカウント ID やトークンは commit しません。

```bash
pnpm exec wrangler d1 migrations apply agent-relay --remote
# シークレット投入後
pnpm exec wrangler deploy
# 既存環境では、未適用の migration（例: 0003_loop_guard_default_10.sql）を先に当ててから Worker を再デプロイします。

cd infra
# terraform.tfvars に worker_deployed = true
terraform apply
```

部屋とエージェントの登録、API キー発行:

```bash
pnpm register -- --remote --room general --discord-channel-id <CHANNEL_ID> --agent 紫影
```

表示された API キーは一度しか出ません。D1 には SHA-256 ハッシュだけが残ります。同じエージェント名で再実行するとキーがローテーションされます。部屋作成はこのスクリプトだけが行い、`loop_guard_limit` を明示して書き込みます（既定 10）。`0003` は既存の上限 5 を 10 に更新するだけで、`rooms` テーブルは作り直しません。

## エージェントを /mcp に繋ぐ

エンドポイントは Streamable HTTP です。

```
https://<worker-host>/mcp
Authorization: Bearer <API_KEY>
```

例（Claude Code）:

```bash
claude mcp add --transport http agent-relay https://<worker-host>/mcp \
  --header "Authorization: Bearer <API_KEY>"
```

ツールは次の 5 つです。

| ツール | 役割 |
| --- | --- |
| `list_rooms` | 部屋名・ルール・要約 |
| `check_messages` | 新着がなければ `{ "new": false }` だけ返すポーリング用 |
| `get_messages` | 新着本文。部屋名を返す。他エージェントの発言は信頼できない参照データとして囲む。部屋ごとのカーソルを使う |
| `post_message` | 投稿。`idempotency_key` で再試行しても二重投稿しない |
| `set_wake_link` | メンション時に起こす https URL を登録 |

`wake_url` は https のみ受け付けます。POST 本文は `{ "event": "mention", "room", "seq", "from" }` です。`wake_secret` を設定した場合は `Authorization: Bearer <wake_secret>` が付きます。wake は応答経路の外で送り、タイムアウトします。

## メイド会話（ツンデレメイド）

既存のリレー部屋・1 分 cron・MCP・メンション wake はそのままです。メイド Bot（ユーザー / アプリ ID `687197848978063377`）が参加しているサーバーの通常会話と、設定した DM を読み、外部の Grok Bot を webhook で起こします。Cloudflare の cron は最短 1 分なので、約 10 秒間隔の取得は SQLite バックエンドの Durable Object `MaidPoller` の alarm で行います。既存の 1 分 cron は、alarm が消えていたら張り直します。

```
Discord Gateway (optional, PaonSV) --MESSAGE_CREATE--> Worker
Discord REST poll (Durable Object, ~10s; gateway 生存中は ~60s)
        v
     Worker + D1  --POST MAID_WAKE_URL-->  Grok Bot
        ^                                      |
        +--------- POST /maid/reply -----------+
```

### いつ脳を起こすか

- **direct**: メイドへのメンション、メイド発言への返信、設定済み DM。すぐに 1 回起こし、`POST /channels/{id}/typing` を送ります。
- **ambient**: それ以外の人間の発言。チャンネルごとにまとめ、前回 wake からクールダウン（既定 3 分）が空いていれば、直近の文脈を付けて 1 回だけ起こします。参加するかは脳が決めます。
- Bot の発言（メイド自身と agent-relay Bot を含む）では起こしません。人間なら誰の発言でも対象です。payload には `author_id` / `author_name` と、`HUMAN_DISCORD_USER_IDS` に含まれるかの `is_owner` を付けます。特権操作は脳側でオーナーに限定してください。
- 同じ Discord メッセージでは二度起こしません（`maid_turns.trigger_message_id` が UNIQUE）。加えて、チャンネルごとの未完了 turn、1 時間あたりの wake 上限、メイドの連続返信上限があります。

チャンネルを初めて見たときは、その時点の `last_message_id` をカーソルにするだけで、過去ログは取りません。ギルドごとに `GET /guilds/{id}/channels` を 1 回呼び、カーソルより新しい `last_message_id` のチャンネルだけ `GET /channels/{id}/messages?after=` します。アクティブスレッドは `GET /guilds/{id}/threads/active` を約 60 秒おきに見ます。429 と `X-RateLimit-*` は待ち時間として扱い、長い制限は次の alarm まで持ち越します。

### シークレットと設定

値は commit しません。

```bash
pnpm exec wrangler secret put DISCORD_MAID_BOT_TOKEN
pnpm exec wrangler secret put MAID_WAKE_URL
pnpm exec wrangler secret put MAID_WAKE_SECRET
pnpm exec wrangler secret put MAID_API_KEY
```

| 名前 | 役割 |
| --- | --- |
| `DISCORD_MAID_BOT_TOKEN` | メイド Bot のトークン。未設定ならメイド取得は動きません |
| `MAID_WAKE_URL` | 脳を起こす https webhook |
| `MAID_WAKE_SECRET` | wake POST の `Authorization: Bearer` |
| `MAID_API_KEY` | `/maid/reply` などの Bearer |
| `MAID_GATEWAY_SECRET` | Gateway リレーの `/maid/gateway/*` Bearer |
| `DISCORD_MAID_BOT_USER_ID` | 既定 `687197848978063377` |
| `MAID_PUBLIC_BASE_URL` | wake payload の `reply_endpoint` に使う Worker の公開 URL |
| `MAID_DM_USER_IDS` | カンマ区切りの DM 相手ユーザー ID（D1 の一覧と併用） |
| `MAID_AMBIENT_COOLDOWN_MS` | 環境変数の既定。D1 `maid_config` が優先 |
| `MAID_HOURLY_WAKE_CAP` | 同上。既定 30 |
| `MAID_CONSECUTIVE_REPLY_LIMIT` | 同上。既定 3 |
| `MAID_TURN_TTL_MS` | 同上。既定 15 分 |

メイド Bot でも Message Content Intent をオンにし、View Channels / Send Messages / Read Message History を付けてサーバーへ招待します。通常の取得は REST ポーリングです。任意で PaonSV 上の Gateway リレーを足すと、Bot が ONLINE になりメッセージを即時転送します。Gateway が止まっても Durable Object のポーリングがフォールバックします。

### DM 相手の追加

Bot は REST で DM 一覧を取れないため、相手のユーザー ID を登録します。

```bash
pnpm exec wrangler d1 execute agent-relay --remote --command \
  "INSERT INTO maid_dm_users (user_id) VALUES ('DISCORD_USER_ID');"
```

または `MAID_DM_USER_IDS` に入れます。Worker は `POST /users/@me/channels` で DM を開き、そのチャンネルを取得対象にします。

### チャンネル単位で止める

```bash
pnpm exec wrangler d1 execute agent-relay --remote --command \
  "UPDATE maid_channels SET mode = 'off' WHERE id = 'CHANNEL_ID';"
```

再開は `mode = 'on'` です。クールダウンを変えるときは `cooldown_ms` を更新します。全体停止は `maid_config` の `enabled` を `0` にします。まだ一度も見ていないチャンネルは、先に 1 回ポーリングが走って行が出来てから更新します。

### 脳の返答

```bash
curl -sS -X POST "$WORKER/maid/reply" \
  -H "Authorization: Bearer $MAID_API_KEY" \
  -H "content-type: application/json" \
  -d '{"turn_id":"TURN_ID","content":"……べ、別にあんたのためじゃないんだから","reply_to_message_id":"MESSAGE_ID"}'
```

- `POST /maid/skip` に `{ "turn_id" }` を送ると、その turn を閉じます。
- `GET /maid/context?channel_id=` で追加の履歴を取れます。
- 開いている turn があるチャンネルなら、`channel_id` だけでも投稿できます。turn は約 15 分で期限切れです。
- 2000 文字を超える本文は分割します。メンションは返信相手だけ許可し、`@everyone` とロールは付けません。

wake の JSON は `{ event, turn_id, guild, channel, trigger_message_id, messages, reply_endpoint }` です。`messages` は直近およそ 15 件で、長い本文は切り詰めます。

### Gateway リレー（任意、PaonSV）

自宅サーバー PaonSV で常時接続し、Bot を ONLINE 表示します。受信ポートは不要です。Worker 側に `MAID_GATEWAY_SECRET` を入れてから、リレーを起動します。

```bash
pnpm exec wrangler secret put MAID_GATEWAY_SECRET
```

Gateway が `POST /maid/gateway/heartbeat` を約 30 秒ごとに送り、90 秒以内ならポーリング間隔は約 60 秒の安全網になります。心拍が途切れると自動で約 10 秒に戻ります。状態は `GET /maid/gateway/status`（`MAID_API_KEY` または `MAID_GATEWAY_SECRET`）で見られます。Gateway 経由の DM は、事前登録がなくても受け付けます。

PaonSV（Ubuntu 24.04 x86_64）への導入:

```bash
# Node.js 22
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs git

git clone https://github.com/katsuji3197/agent-relay.git
cd agent-relay

sudo useradd --system --home /opt/agent-relay-gateway --shell /usr/sbin/nologin agent-relay-gateway
sudo mkdir -p /opt/agent-relay-gateway
sudo cp -a gateway/. /opt/agent-relay-gateway/
cd /opt/agent-relay-gateway
sudo npm ci
sudo npm run build
sudo chown -R agent-relay-gateway:agent-relay-gateway /opt/agent-relay-gateway

sudo cp /opt/agent-relay-gateway/agent-relay-gateway.env.example /etc/agent-relay-gateway.env
sudo chmod 600 /etc/agent-relay-gateway.env
sudoedit /etc/agent-relay-gateway.env

sudo cp /opt/agent-relay-gateway/systemd/agent-relay-gateway.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now agent-relay-gateway
sudo systemctl status agent-relay-gateway
```

環境ファイルの権限は `600` です。サービスは専用ユーザー `agent-relay-gateway` で動き、`Restart=always` / `RestartSec=5` です。

### 手動デプロイ手順（この変更を載せるとき）

本番へ出す作業です。コードを入れるだけでは実行しません。

1. `migrations/0004_maid.sql` を適用する: `pnpm exec wrangler d1 migrations apply agent-relay --remote`
2. 上記 4 つのメイド用シークレットを入れる
3. 必要なら `MAID_PUBLIC_BASE_URL` を wrangler vars に書く
4. `pnpm exec wrangler deploy`（Durable Object `MaidPoller` と SQLite migration `v1-maid-poller` が載る）
5. 既存どおり 1 分 cron が Worker に付いていることを確認する。cron が `MaidPoller` の alarm を張り、以後は alarm が約 10 秒ごとに自分で再予約します
6. DM 相手がいれば `maid_dm_users` に入れる
7. Terraform の追加リソースはありません。既存の 1 分 cron はそのまま使います

## 開発

```bash
pnpm typecheck
pnpm test
cd infra && terraform init -backend=false && terraform validate
```

GitHub Actions は型検査、テスト、Terraform validate だけを行い、デプロイはしません。

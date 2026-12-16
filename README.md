# SUS-GPU利用スケジュール管理

NVIDIA H100 8基を共同利用するための、PCブラウザー向けの予約・稼働状況ダッシュボードです。GPUごとの予約枠と実機の稼働をひとつの画面で確認できます。日本語の画面で、日時は日本標準時（JST）で表示します。

[デモと利用ガイド](#デモと利用ガイド) · [ローカルで動かす](#ローカルで動かす) · [システム構成](#システム構成) · [配備手順](#プライベートネットワークに配備する) · [開発と検証](#開発と検証) · [仕様書・UML](#仕様書とuml)

## デモと利用ガイド

クリックして空き枠を選び、時間帯をまとめて指定する場合は同じGPUの行を横にドラッグします。以下は架空の予約を表示したデモ画面です。

![予約カレンダーの日表示。GPU 0〜7の空きと予約時間帯を日本標準時で確認できる](docs/images/user-guide/03-calendar.jpg)

- SSH接続、ワンタイムコードの取得、予約や稼働状況の確認を、画面例とともに確認できます。[利用ガイド](docs/user-guide.md)
- 予約の登録、上限を超えた場合の修正、計測時刻の自動更新、管理者設定を約2分35秒で確認できます。[操作説明動画（MP4）](docs/videos/sus-gpu-operation-guide.mp4)

## 主な機能

| 機能 | 確認・操作できること |
| --- | --- |
| 予約 | GPU 0〜7の週・日カレンダーから枠を確保します。予約が重複した場合は、フォームに対象GPUと時間帯を表示します。自分の予約は一覧から編集・取り消しでき、利用中は残りの枠を解放できます |
| 稼働状況 | 予約上の空きと、実測で稼働中のGPUを別々に表示します。GPUごとの使用率、VRAM、温度、最終計測時刻と、実行中のプロセスのLinuxユーザー名を確認できます |
| 終了見込み | 同じジョブから進捗の増加を複数回受信したときに、終了見込みを表示します |
| 認証と管理 | 対象者はGPUサーバーのLinuxアカウントで発行したワンタイムコードでログインします。管理者は部局・研究室タグを設定し、GPU利用ログと予約操作履歴を確認できます |

GPUを使い始める前に、自分の予約と実測の稼働状況を確認してください。ジョブの起動・停止はGPUサーバー側で行います。

### 運用版の予約上限

動画と利用ガイドには、予約上限を導入した運用版の画面を含みます。運用版ではLinuxユーザー名ごとに次の初期値が適用され、管理者が各項目を変更できます。

| 項目 | 初期値 | 数え方 |
| --- | ---: | --- |
| 予約1件の長さ | 48時間 | 開始から終了までの時間 |
| 未終了の予約 | 3件 | 開始前と利用中の予約の合計 |
| 同時に予約できるGPU | 4基 | 同じ時刻に重なる自分の予約のGPU数の合計 |

上限を確認する場所と、制限に達した場合の修正手順は利用ガイドにあります。[運用版の予約上限](docs/user-guide.md#運用版の予約上限)

## ローカルで動かす

公開ソース版のログイン入口とテーマ切り替えを、GPU実機や外部アカウントを用意する前に確認できます。Git、Node.js 22.19.0以降、npmを用意します。Node.jsの組み込みSQLiteで起動するため、下記のコマンドだけで始められます。

```sh
git clone https://github.com/yanagihalab/gpu-reservation-scheduler.git
cd gpu-reservation-scheduler
npm run serve:private
```

PCのブラウザーで `http://127.0.0.1:8788/` を開きます。既定のデータベースは `.local-runtime/data/reservations.sqlite` で、未適用のマイグレーションは起動時に実行されます。終了するときは、起動したターミナルで `Ctrl+C` を押します。

利用者としてログインして実測値を確認するには、アカウント同期・コード発行・計測を構成します。[GPUサーバーを接続する](#gpuサーバーを接続する)

### Worker版のプレビュー（任意）

Workerを使用する環境向けのローカルプレビューもできます。依存関係をインストールしてビルドします。

```sh
npm ci
npm run build
```

空のローカルD1に、`drizzle/` 内のマイグレーションをファイル名順で一度ずつ適用します。

```sh
for migration in drizzle/*.sql; do
  npx --no-install wrangler d1 execute DB --local \
    --config dist/server/wrangler.json --persist-to .wrangler/state \
    --file "$migration" || exit 1
done
npm start
```

起動時に表示されるループバックURLをPCのブラウザーで開きます。`npm start` はこの開発・検証用の起動方法です。[D1のローカル開発](https://developers.cloudflare.com/d1/best-practices/local-development/)

### 管理者画面のローカル開発

開発用ログインが必要な場合は、同じ端末のループバック上で次のように起動します。

```sh
GPU_SCHEDULER_LOCAL_AUTH=1 npm run dev
```

開発用の `.dev.vars` に `GPU_ACCESS_TRUST_GATEWAY=1`、`GPU_ACCESS_OWNER_EMAIL=developer@example.test`、`GPU_ACCESS_OWNER_USERNAME=developer` を設定します。`developer` は開発用の架空アカウントです。開発用データベースにこのアカウントを同期すると、ログイン画面の **管理者ログイン** から管理画面に入れます。開発用ログインと `.dev.vars` はローカル環境専用です。

## システム構成

```mermaid
flowchart LR
    PC[利用者・管理者のブラウザー] -->|HTTPS| Entry[許可したネットワークのHTTPS入口]
    Entry --> Web[予約Webアプリ]
    GPU[GPUサーバーの認証・計測サービス] -->|同期・コード発行・計測送信| Entry
    Web --> DB[(予約・アカウント・観測履歴のDB)]
```

Node.js版はSQLiteを使用し、同じホストのリバースプロキシがHTTPSを受け付けます。Worker版はD1を使用します。GPUサーバー側では、認証ブローカーが対象アカウントを同期してコードを発行し、計測サービスが `nvidia-smi` から得た値を送信します。[プライベートネットワークの配置図](docs/uml/svg/07-vpn-deployment.svg)

## プライベートネットワークに配備する

1. 運用担当が、利用を認めるネットワーク、内部DNS名、TLS証明書と、Node.js 22.19.0以降が動くWebホストを用意します。PCブラウザーとGPUサーバーの両方から、同じHTTPSオリジンに到達できるようにします。
2. Webホスト上で `npm run serve:private` を実行します。待受先は `127.0.0.1` 固定です。永続ストレージ上にDBを置き、環境変数はサービスマネージャーなどを使って設定します。
3. 同じホストでHTTPSのリバースプロキシを構成し、許可したネットワークからの接続だけを転送します。転送時は入口の `Host` を保持し、`X-GPU-Proxy-Key` を配備先で設定した値で上書きします。
4. ブローカー用と計測用に別々の機密値を設定し、[GPUサーバーを接続する](#gpuサーバーを接続する)に従って両サービスを起動します。

| Node.jsサーバーの環境変数 | 設定内容 |
| --- | --- |
| `GPU_SERVER_PORT` | ループバックで待ち受けるポート。既定は `8788` |
| `GPU_DB_PATH` | SQLiteの保存先。既定は `.local-runtime/data/reservations.sqlite` |
| `GPU_PUBLIC_ORIGIN` | 入口のHTTPSオリジン。例は `https://gpu-scheduler.example.org` |
| `GPU_PROXY_KEY` | プロキシとNode.jsサーバーで共有する、URLに使える32〜512文字のランダムな機密値 |
| `GPU_ACCESS_BROKER_KEY` | 対象アカウント同期・コード発行用の機密値 |
| `GPU_TELEMETRY_INGEST_KEY` | GPU計測受信用の機密値 |

既存環境から移行する場合は、切り替え前に予約や利用ログのバックアップを取得し、配備先で復元を確認します。Worker版を使う場合は、配備先でD1を `DB` としてバインドし、[マイグレーション](drizzle/)を適用します。

### 管理者の認証ゲートウェイ

管理者ログインを有効にする場合は、組織の認証ゲートウェイに `/admin/sign-in` と `/admin/sign-out` を設定します。ゲートウェイは外部から指定された `X-GPU-Authenticated-Id` と `X-GPU-Authenticated-Email` を破棄し、管理者認証後のリクエストに認証済みの値を設定します。Node.jsサーバーではHTTPSの `GPU_PUBLIC_ORIGIN` と `GPU_PROXY_KEY` が必要です。アプリへの直通経路を遮断したうえで、`GPU_ACCESS_TRUST_GATEWAY=1`、照合する `GPU_ACCESS_OWNER_EMAIL` と `GPU_ACCESS_OWNER_USERNAME` を設定します。管理者に対応するLinuxアカウントも、認証ブローカーの同期対象に含めます。

配備先では、許可したネットワーク内からログイン、予約、GPUの最終計測時刻を確認します。許可範囲外からのアクセスと一般利用者による管理APIへのアクセスが拒否されることも、[検証手順](docs/requirements.md#5-要求と検証の対応)に沿って確認します。

## GPUサーバーを接続する

Linux、Python 3.8以降、`nvidia-smi` から参照できるGPU 0〜7が必要です。まずサンプル収集を確認します。このコマンドは外部にデータを送信しません。

```sh
python3 ops/gpu-telemetry.py --sample
```

1. サービス実行アカウントの `~/.local/share/gpu-reservations/` に、[ops/](ops/) から `gpu-access-broker.py`、`gpu-telemetry.py`、`gpu_processes.py`、`gpu_http.py` を配置します。systemdのユーザーサービスを使う場合は、各ユニットを同じアカウントの `~/.config/systemd/user/` に配置します。
2. [ブローカーの設定例](ops/broker.env.example) と [計測サービスの設定例](ops/telemetry.env.example) をもとに、`~/.config/gpu-reservations/` に `broker.env` と `telemetry.env` を用意します。`GPU_SCHEDULER_ORIGIN` に配備先のHTTPSオリジンを指定します。対象ホームの親ディレクトリと配備先に登録した機密値も設定し、実行アカウントだけが設定ファイルを読み取れるようにします。
3. [ログインコマンド](ops/gpu-reservation-login.py) をGPUサーバーで `gpu-reservation-login` として実行できるようにします。ブローカーの実行アカウントが既定の `gpu-reservations` と異なる場合は、利用者に対応する `--broker-user` を案内します。
4. systemdを使用する場合は、サービス実行アカウントで `systemctl --user daemon-reload` のあと、`systemctl --user enable --now h100-gpu-access.service h100-gpu-telemetry.service` を実行します。対象となるLinuxアカウントでワンタイムコードを取得してログインし、GPU 8基の計測時刻が更新されることを確認します。

以前の `GPU_TELEMETRY_SITE_URL` は、`GPU_SCHEDULER_ORIGIN` が未設定の場合に読み込みます。

## GPUジョブの終了見込み

予約画面から取得できる `gpu_progress.py` をジョブのコードと同じディレクトリに置きます。GPUを使っているプロセス自身から、学習ステップなどの進捗を定期的に報告します。

```python
from gpu_progress import report_progress

report_progress(completed_steps, total_steps)
```

進捗の増え方から終了時刻を推定します。報告が一度だけの場合、進捗が止まった場合、処理済みの場合は終了見込みを表示できません。

## 表示や接続に問題があるとき

| 状況 | 確認すること |
| --- | --- |
| ローカルで接続できない | ターミナルで `node --version` と起動時の待受ポートを確認し、表示された `127.0.0.1` のURLを開きます |
| ワンタイムコードでログインできない | コードを発行してから5分以内に入力します。期限切れや使用済みの場合は、SSH接続先で新しいコードを発行します |
| 計測時刻が進まない | GPUサーバーで `nvidia-smi` と計測サービスの稼働を確認し、GPUサーバーからHTTPS入口への接続を確認します |

## 開発と検証

```sh
npm test
```

SQLiteのマイグレーション、JSTの日付処理、空き枠の計算、クリック・ドラッグの予約時刻などを検証します。[予約カレンダーの計算モジュール](public/reservation-calendar.js)

変更後は、空の開発DBで予約の登録・変更・取消、重複予約、アクセス制限、計測更新と終了見込みを確認します。実機で確認する場合は、空きGPUを予約し、試験ジョブと予約を終了してから操作・利用ログを照合します。[要求と検証の対応表](docs/requirements.md#5-要求と検証の対応)

### ソースの構成

| ディレクトリ | 役割 |
| --- | --- |
| `app/`・`public/` | ログイン、予約、実測、管理の画面とブラウザー側の処理 |
| `lib/` | 認可、予約、計測、履歴のサーバー側ロジック |
| `drizzle/` | SQLiteとD1のマイグレーション |
| `ops/` | GPUサーバー上の計測・アカウント同期とサービス定義 |
| `server/` | Node.jsの入口、HTTP処理、SQLite接続 |
| `worker/`・`scripts/` | Workerのエントリーポイントと開発時の起動設定 |
| `test/` | カレンダーとサーバーの自動テスト |
| `docs/` | 利用ガイド、操作説明動画、要求仕様書、機能・運用仕様書、UML図 |

## 仕様書とUML

| 資料 | 内容 |
| --- | --- |
| [要求仕様書](docs/requirements.md) | 利用者要求、要求ID、受入条件、検証手順 |
| [機能・運用仕様書](docs/system-specification.md) | システム構成、画面とデータの仕様、配備後の確認項目 |
| [要求仕様書・UML図（Word）](docs/requirements-and-uml.docx) | 要求と検証結果、UML図7点 |
| [UML図一覧](docs/uml/README.md) | 図ごとのSVGと編集用のPlantUMLファイル |

同梱するNoto Sans JPのライセンスは [SIL Open Font License](public/fonts/OFL.txt) を参照してください。

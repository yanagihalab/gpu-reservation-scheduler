# H100 GPU予約管理

NVIDIA H100 8基を共同利用するための、PCブラウザー向けの予約・稼働状況ダッシュボードです。学内ネットワークやVPN経由で利用する構成に対応します。画面は日本語で、日時は日本標準時（JST）で表示します。

- GPUごとの週・日カレンダーから空き枠をクリック、またはドラッグして予約します。予約が重複した場合は、フォームで対象のGPUと時間帯を確認できます。
- 予約上の空きと、GPUの使用率、メモリ、温度、実行中のプロセスなどの実測値を個別に表示します。定期的に進捗を報告するジョブには終了見込みを表示できます。
- 対象のLinux利用者は、GPUサーバーの自分のアカウントで発行したワンタイムコードでログインします。管理者は部局・研究室タグの設定、GPU利用ログと予約操作履歴の確認ができます。

## 文書

- [利用ガイド](docs/user-guide.md) に、ログインからGPU予約・稼働状況の確認までを画面付きでまとめています。
- [要求仕様書](docs/requirements.md) に要求ID、受入条件、検証手順をまとめています。
- [機能・運用仕様書](docs/system-specification.md) にシステム構成、画面、データ、運用時の確認項目をまとめています。
- [要求仕様書とUML図（Word）](docs/requirements-and-uml.docx) に、利用者要求、受入条件、検証結果、UML図7点をまとめています。
- [UML図一覧](docs/uml/README.md) から、図ごとのSVGと編集用のPlantUMLソースを参照できます。

## ローカルで動かす

Node.js 22.19.0以降とnpmを用意し、クローンしたディレクトリで起動します。Node.jsの組み込みSQLiteを使い、この起動方法では依存パッケージのインストールやビルドは不要です。

```sh
npm run serve:private
```

PCのブラウザーで `http://127.0.0.1:8788/` を開きます。既定のDBは `.local-runtime/data/reservations.sqlite` です。起動時に未適用のマイグレーションをファイル名順に実行します。GPU実機や外部アカウントを準備する前でも、初回のテーマ表示、ライト・ダークの切り替え、ログイン入口を確認できます。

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

## ソースの構成

| ディレクトリ | 役割 |
| --- | --- |
| `app/`・`public/` | ログイン、予約、実測、管理の画面とブラウザー側の処理 |
| `lib/` | 認可、予約、計測、履歴のサーバー側ロジック |
| `drizzle/` | SQLiteとD1のマイグレーション |
| `ops/` | GPUサーバー上の計測・アカウント同期とサービス定義 |
| `server/` | Node.jsの入口、HTTP処理、SQLite接続 |
| `worker/`・`scripts/` | Workerのエントリーポイントと開発時の起動設定 |
| `test/` | カレンダーとサーバーの自動テスト |
| `docs/` | 利用ガイド、要求仕様書、機能・運用仕様書、UML図 |

実装を変更したら `npm test` を実行します。たとえば、JSTの日付処理、空き時間と重複の計算、クリック・ドラッグの予約時刻は [予約カレンダーの計算モジュール](public/reservation-calendar.js) にあり、画面を起動せずに単体テストできます。

変更後は、[要求と検証の対応表](docs/requirements.md#5-要求と検証の対応)を使い、空の開発DBで予約の登録・変更・取消、重複予約、アクセス制限、計測更新と終了見込みを確認します。実機での確認時は、空きGPUを予約し、試験ジョブと予約を終了してから操作・利用ログを照合します。

同梱するNoto Sans JPのライセンスは [SIL Open Font License](public/fonts/OFL.txt) を参照してください。

# CHANGELOG

English CHANGELOG: [CHANGELOG.md](./CHANGELOG.md)

上が最新ビルド、下へ行くほど古いビルド。

## v0.1.0 build.129 (2026-12-14)
- CodexのWindowsサンドボックスを初めて使う環境では、初回セットアップが必要な場合があります。Windowsの管理者承認が表示されることがあるため、遠隔運用を始める前に、DiscordAgentを動かすWindowsユーザーでCodexを対話起動し、サンドボックス内でコマンドが実行できることを確認してください。
- **Codexが作業中でも、次のターンを待たずに回答できます。** コマンド `!now <回答や補足>` で、Codexからの質問への返事、指示の訂正、添付ファイルを実行中のターンに送れます。通常の投稿は今までどおり順番待ちになります。`!ok` で昇格したターンには `!now !ok <追加入力>` を使います。
- Codexが正常終了しても、DiscordAgentが完了結果を返せず、次の依頼が待ち続ける問題を修正しました。
- Triggerの実行結果にも、実行時の設定と取得できた利用残量を表示します。
- モデル一覧にGPT-6.3 Astraを追加し、GPT-5.6 Sol／Terraを削除しました。GPT-5.6 Lunaは引き続き選べます。
- Discord接続に使うWebSocketライブラリをセキュリティ修正版に更新しました。

## v0.1.0 build.117 (2026-11-26)
- GPT-6.2 Astra／Solをモデル一覧に追加しました。
- 対応モデルで推論量 `ultra` を選択できるようにしました。
- `!model` の一覧末尾に使い方を表示するようにしました。

## v0.1.0 build.116 (2026-11-15)
- Windowsのタスクスケジューラからタスクを先に削除した場合も、`!trigger delete`で残った登録を削除できるようにしました。
- 時計の違いによる生存確認の誤判定を防ぎ、判定不能時の診断情報を追加しました。

## v0.1.0 build.114 (2026-10-27)
- 脆弱性に対応するため依存ライブラリを更新し、必要なNode.jsのバージョンをセキュリティ修正済みの系列へ変更しました。Node.js本体も対応版へ更新してください。
- コーディング用・事務用のモデルと推論量を共通定義として設定し、`!model c` / `!model o` で切り替えられるようにしました。モデルと推論量を常に表示し、個別指定した設定のみ警告します。
- `!stop`（`!stop this`）で、このスレッドの実行と待機指示だけを停止できるようにしました。
- 週間利用残量を進行中にも表示し、当初と完了時の残量を比較表示するようにしました。
- キューと生存確認を見直し、停止を確認できないまま次の処理が始まる問題、一時的な監視エラーから復帰できない問題、無関係なCodexプロセスを検出して完了後も進行中のままになる問題を修正しました。
- 複数スレッドの同時実行時の監視負荷を軽減しました。
- 画像などを含む巨大な会話ログで同期が停止する問題を修正し、実行開始時のメモリ使用量を抑えました。
- 新規セッションの初回処理中に次のメッセージを送ると、並行実行されてエラーになることがある問題を修正しました。
- `!attach` のファイルパスを引用符で囲んだ場合に、添付できない問題を修正しました。
- CLI経由のCodex実行を経過時間だけで停止しないようにしました。生存確認ができない場合も停止せず、実行ロックを保持して再確認します。`CODEX_TIMEOUT_SEC` はCLI実行に適用されなくなり、生存確認間隔は `CODEX_LIVENESS_CHECK_SEC`（既定60秒）で設定できます。

## v0.1.0 build.96 (2026-10-08)
- `!model`・`!effort` の一覧で、default欄にCodexの`config.toml`で指定された値を表示するようにしました。

## v0.1.0 build.95 (2026-09-30)
- `!model` の一覧を日英対応し、GPT-6.1 Solを追加しました。説明文とCodexクレジット単価を分けて管理します。

## v0.1.0 build.93 (2026-09-28)
- `!effort` でセッションごとに reasoning effort を切り替えられるようにしました。モデル上書きとあわせ、上書き中の設定を完了メッセージ前に赤字で表示します。

## v0.1.0 build.92 (2026-09-04)
- 利用状況に、5分以内の直近観測値がある場合は今回完了時までの残量変化を `20%→16%` 形式で表示するようにしました。
- `!model` の一覧に GPT-6 Astra を追加しました。

## v0.1.0 build.91 (2026-09-01)
- Discordのリアルタイム受信が停止し、未読回収によって応答が遅延している場合に、自動再接続するようにしました。

## v0.1.0 build.90 (2026-08-28)
- Codex実行失敗時の処理を見直し、エラーの成功扱い、同一セッションでの処理重複、トリガー結果の取りこぼしを防止しました。
- 設定したworking_directoryが利用できない場合、別のフォルダへフォールバックせず、安全にエラー終了するようにしました。

## v0.1.0 build.89 (2026-08-21)
- Discord通信が不安定なとき、同じ実行中メッセージが複数表示されることがある問題を修正しました。
- External Syncの履歴読込を最適化し、未変更のCodexセッション履歴を繰り返し解析しないようにしました。常駐時のCPU・メモリ負荷と応答遅延を改善します。

## v0.1.0 build.87 (2026-08-11)
- `!sandbox dir` で、日本語Windowsの円記号（`¥`）をパス区切りとして入力できるようにしました。パス表示のMarkdown崩れも防止しています。
- `!sandbox dir` の追加・削除では、Windowsのパス規則に合わせて大文字小文字を区別しないようにしました。

## v0.1.0 build.85 (2026-08-09)
- External Sync の判定をCodexターン単位へ見直し、DiscordAgent経由で実行したメッセージが `[External ...]` として二重表示される問題を大幅に抑制しました。外部クライアントの更新は、Codexターンの完了を確認してから、ユーザー入力と最終回答のみを同期します。
- Codexが空の `agent_message` を返した場合に、内部JSONを本文として表示しないよう修正しました。
- `!model` の一覧を更新し、GPT-5.6 Terra / Luna の最新料金目安を反映しました。利用対象外となった `gpt-5.4-mini` は一覧から削除しました。

## v0.1.0 build.82 (2026-07-11)
- Codex セッションの working_directory 解決を `workspace_roots` 優先に変更。これまでと異なる working_directory が採用される既存セッションが一部にあるため、必要に応じて `!session current` で確認してください。

## v0.1.0 build.80 (2026-07-10)
- セッションごとに、ワーキングディレクトリを任意のディレクトリへ変更できるようにしました。`!session workdir set <absolute_path>` / `!session workdir clear` に対応し、`!session current` で現在の設定を確認できます。
- `!queue stopall` の短縮コマンドとして `!stopall` / `!allstop` を追加。
- `!ok` に prompt 付き書式を追加し、`!ok <minutes> <prompt>` / `!ok <prompt>` を受け付けるようにした。
- External Sync について、External ではないメッセージが External 扱いで拾われてしまうことがあった問題の抑止を改善。なお、まだ完全には抑えきれていない。

## v0.1.0 build.76 (2026-06-19)
- `!trigger` 機能を実装し、定期・単発実行の設定、一覧確認、詳細表示、停止、削除、編集に対応。（Agentからもユーザからも実行可能）
- `!sandbox dir` を追加し、workspace-write 実行時にセッションごとの追加許可ディレクトリを設定できるようにした。
- `!help agent` を追加し、Agent に DiscordAgent 専用コマンドの使い方を教えられるようにした。
- DiscordAgent から Codex へ送る system prompt を整理し、詳細な運用説明を `!help agent` 側へ寄せて軽量化した。

## v0.1.0 build.70 (2026-05-26)
- `!trigger` コマンド（add/list/stop/delete）を追加し、daily/weekly の定期実行設定に対応。
- Windows タスクスケジューラ連携を追加し、発火イベントをDA経由で取り込んで実行できるようにした。
- トリガー実行結果を、対象 codex_thread_id に紐づくDiscord文脈へ投稿する処理を追加。

## v0.1.0 build.69 (2026-05-11)
- !okの改善を行いました（権限不足によるエラーを検出できる範囲を広げました）。

## v0.1.0 build.68 (2026-05-11)
- サンドボックス設定を追加し、セッション単位で `workspace-write` / `danger-full-access` を切り替えられるようにした。
- 本アプリケーションのデフォルトを、サンドボックス有効にした（従来は、サンドボックス無効のみ）。FORCE_LEGACY_FULL_ACCESS=trueとすることで、従来通りの動作にすることも可能。
- 権限不足の可能性がある実行について、`!ok` / `!ok <minutes>` / `!ng` による再実行・一時許可・破棄に対応。
- 実行ごとの完了ヘッダに sandbox / 承諾状態を表示。
- アプリが新規作成するセッションの既定 working_directory を `DEFAULT_AGENT_WORKDIR_ROOT/<session_id>` に変更（従来は、本アプリケーションのルートフォルダがworking directoryであり、アプリケーション自体へのアクセス権があったが、これを分離した）。

## v0.1.0 build.63 (2026-05-04)
- 利用状況の残量が危険水域のとき、完了ヘッダで強調表示するよう修正（5%以下は赤、10%以下は黄）。
- `!model` コマンドを追加し、セッション単位で利用モデルを切り替えられるようにした。

## v0.1.0 build.60 (2026-05-03)
- 5時間LIMIT、週間LIMITの利用状況を完了ヘッダに表示。
- `SHOW_FINAL_STREAM_LOG` を追加し、ストリーム完了時に `stream_log` 部分をクリアしてBody全文のみを表示する設定を可能にした（デフォルトはストリームを残す）。
- `EXTERNAL_SYNC_ENABLED=false` が正しく反映されないバグを修正。

## v0.1.0 build.45 (2026-03-15)
- 添付ファイルだけの投稿も実行対象として扱い、画像やファイルのみのメッセージでもCodexへ渡せるよう修正。

## v0.1.0 build.44 (2026-03-14)
- `!queue stopall` / `!queue fix` の復旧性を改善し、停止後に同一セッションのキューが詰まり続ける問題を修正。

## v0.1.0 build.43 (2026-03-08)
- 他のクライアント（Codex CLI / Windows App）で同一 codex_thread_id が更新された場合に、Discordへ同期する !sync 機能を追加。
- 同期モードは future-only 固定。初回起動時と !sync reset は現在位置へアンカーし、過去履歴は送信しない。
- !sync / !sync on / !sync off / !sync reset を追加。
- .env に EXTERNAL_SYNC_ENABLED と EXTERNAL_SYNC_POLL_SEC を追加。

## v0.1.0 build.36 (2026-03-06)
- Codex CLI (`--json`) の stdout JSONL を逐次読み取りできるようにし、ストリーミング表示に対応した。
- `!queue` の status 出力に `working_directory` を追加。
- `working_directory` は、`codex_thread_id` から解決できる場合はそれを優先し、解決できない場合は `preferred_working_directory` を表示。

## v0.1.0 build.32 (2026-03-05)
- Discord添付ファイルを受信して保存し、Codexプロンプトへ絶対パスで連携する機能を追加。
- `INCOMING_ATTACH_DIR` / `INCOMING_ATTACH_TTL_HOURS` / `INCOMING_ATTACH_MAX_BYTES` を追加。
- 期限超過添付のクリーンアップ処理を追加。
- 添付ファイル参照のプロンプト文言を改善し、`latest_attachment_path` を導入。
- 「このファイル / これ / そのファイル」を `latest_attachment_path` に解決するルールを追加。

## v0.1.0 build.30 (2026-03-03)
- `ALLOWED_USER_IDS` を実装し、許可ユーザーのみBot操作を許可。
- `!queue` / `!queue status` / `!queue stopall` / `!queue fix` を追加。
- Codexプロセスの緊急停止とキュー復旧手段を整備。

## v0.1.0 build.29 (2026-02-28)
- Codex の WebSocket→HTTPS フォールバック時に、`agent_message` が取得できていれば成功扱いにする改善を実施。
- `Falling back from WebSockets to HTTPS transport` / `stream disconnected before completion` を警告扱いへ統一。

## v0.1.0 build.28 (2026-02-27)
- `!help` と README の基本コマンド説明を整理。
- `!ask <instruction>` と通常発話の関係を明確化。

## v0.1.0 build.26 (2026-02-24)
- 履歴ログ `history-YYYY-MM-DD.log` を日次運用前提で整備。
- 実行キューのロックキーを `codex:<codex_thread_id>` / `session:<session_id>` で明確化。
- `!session current` に `queue_lock_key` 表示を追加。

## v0.1.0 build.25 (2026-02-24)
- `!codex session <codex_thread_id>` / `!codex pick <no>` を追加。
- `SessionService.rebindCurrentSessionCodexThread()` を実装し、既存セッションへの thread 再紐付けを可能化。
- セッション切替導線を整理し、運用時の誤操作を低減。

## v0.1.0 build.19 (2026-02-14)
- `!codex search/pick` と `!session new` の `working_directory` 引き継ぎを改善し、セッション運用を安定化。
- AI出力の `!attach <absolute_path>` 指示（8MB制限）を整備し、ユーザー側 `!attach` は無効化。
- `!help` と README を更新し、ビルド番号を `build.19` に更新。

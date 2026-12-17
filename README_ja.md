# Andrea_NanoBot 日本語サマリー

プライベート iMessage の試験運用を再開する前に、[Mac 側の復旧手順](docs/ANDREA_PRIVATE_BRIDGE.md#restored-gateway-checkpoint)を確認してください。既存のメッセージサービスは稼働させたままにします。オフラインでのインストールだけでは、送信は許可されません。

Andrea_NanoBot は、NanoClaw の分離ランタイムを土台にした Andrea の実運用向けアシスタントです。

## 現在の要点

- Telegram が標準の会話フロントドアです
- `/cursor` は主要なオペレーター向けワークフローです
- Codex/OpenAI ランタイムは統合済みですが、`/runtime-*` は補助的な明示コマンドです

## まず読むドキュメント

- 英語の全体 README: [README.md](README.md)
- ユーザー向け: [docs/USER_GUIDE.md](docs/USER_GUIDE.md)
- 管理者向け: [docs/ADMIN_GUIDE.md](docs/ADMIN_GUIDE.md)
- セットアップ: [docs/SETUP_AND_FEATURES_GUIDE.md](docs/SETUP_AND_FEATURES_GUIDE.md)

詳細は英語 README を正本として参照してください。

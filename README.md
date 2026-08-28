# FANZA Affiliate OS v1.0

FANZAアフィリエイトの市場調査、ニッチ採点、KPI学習、Studio需要検証を統合するCloudflare Workers + D1アプリです。

## 構成

- 公開SEOページ: `public/index.html`
- 管理ダッシュボード: `public/app.html`（`noindex`）
- API: `src/worker.js`
- D1スキーマ: `migrations/0001_initial.sql`
- 純粋ロジック: `src/core.js`

## ローカル確認

```powershell
npm install
Copy-Item .dev.vars.example .dev.vars
npm run db:local
npm run dev
```

## 必要な秘密情報

Cloudflare Worker secretsとして次を設定します。リポジトリへは保存しません。

- `ADMIN_TOKEN`
- `DMM_API_ID`（本番商品同期を使う場合）
- `DMM_AFFILIATE_ID`（本番商品同期を使う場合）

## KPI CSV

日本語・英語の代表的な列名に対応します。

```csv
日付,ニッチ,表示数,クリック数,注文件数,報酬額,再訪数
2026-08-28,初心者向けキュレーション,1000,80,4,3200,120
```

同一内容はSHA-256で検出し、HTTP 409で重複取込を拒否します。

## 公開前確認

- `wrangler.jsonc` のD1 `database_id` を実IDへ置換
- `ADMIN_TOKEN` をWorker secretへ設定
- 必要に応じてDMMの2つの秘密情報を設定
- リモートD1 migrationを適用
- `npm test` / `npm run check` / 本番URLの主要導線を確認

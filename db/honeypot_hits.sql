-- 蜜罐命中紀錄（ADR-0006）：掃描器請求 .env、*.php、/admin-backup/ 等路徑時由 /api/trap 寫入。
--
-- 執行目標：DATABASE_URL 指向的本專案主資料庫（與 query_logs 同一個）。
--   psql "$DATABASE_URL" -f db/honeypot_hits.sql
--
-- /api/gate 每次簽票前查「這個 IP 24 小時內有沒有命中」，有就不發票（只停即時資料，
-- 時刻表與頁面照常）。寫入與查詢都是 best-effort：表不存在時只剩各 instance 記憶體內的
-- 紀錄，不會擋到任何人，也不會報錯 —— 部署後請實際打一次 /.env 再 count(*) 確認。
--
-- 長度與 src/lib/honeypotStore.ts 的 trunc() 一致，改一邊要同時改另一邊。

CREATE TABLE IF NOT EXISTS honeypot_hits (
  id           BIGSERIAL PRIMARY KEY,
  ip           VARCHAR(64) NOT NULL,
  path         VARCHAR(300) NOT NULL,
  -- 'secrets' | 'bait' | 'bomb'（src/lib/honeypot.ts 的 TrapKind）。
  kind         VARCHAR(20) NOT NULL,
  user_agent   VARCHAR(300),
  country_code VARCHAR(10),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- /api/gate 的封鎖查詢與 /api/trap 的「24 小時內第幾次」都靠它。
CREATE INDEX IF NOT EXISTS honeypot_hits_ip_idx
  ON honeypot_hits (ip, created_at DESC);

-- 看攻擊趨勢用：
--   SELECT date_trunc('day', created_at) d, kind, count(*), count(DISTINCT ip)
--   FROM honeypot_hits GROUP BY 1, 2 ORDER BY 1 DESC;

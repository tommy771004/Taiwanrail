-- AI 乘車助理每日用量（src/lib/assistantQuota.ts）：每人每天 10 則、每個網路位址每天 60 則。
--
-- 執行目標：DATABASE_URL 指向的本專案主資料庫（與 query_logs 同一個）。
--   psql "$DATABASE_URL" -f db/assistant_usage.sql
--
-- 沒有這張表時，上限退回各 Function instance 的記憶體計數（仍有上限，但 instance 各算各的），
-- 不會報錯也不會擋人 —— 部署後問一次助理，再 SELECT * FROM assistant_usage 確認有寫入。
--
-- client_key 是裝置 id（kind = 'device'）或加了伺服器密鑰的 IP 雜湊（kind = 'address'），
-- 不存原始 IP，也不存問題內容。

CREATE TABLE IF NOT EXISTS assistant_usage (
  -- 台北日曆日；0 點換新的一列，舊的列不再更新。
  usage_day  DATE NOT NULL,
  -- 'device' | 'address'
  kind       VARCHAR(8) NOT NULL,
  client_key VARCHAR(64) NOT NULL,
  questions  INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (usage_day, kind, client_key)
);

-- 舊資料用不到，可以定期清掉（只看今天的列）：
--   DELETE FROM assistant_usage WHERE usage_day < CURRENT_DATE - 7;
-- 看用量：
--   SELECT usage_day, kind, count(*) AS clients, sum(questions) AS questions
--   FROM assistant_usage GROUP BY 1, 2 ORDER BY 1 DESC;

-- Phase 14: market-scoped symbols. Backfill meta.market_type for known
-- symbols and seed forex/stock/index/commodity lists so commodity never
-- shows crypto. Idempotent (INSERT OR IGNORE + targeted UPDATEs).
-- Run AFTER 0007 and 0008 if those have not run yet, in order, once each:
--   0007_order_type_custom.sql, 0008_phase13.sql, then this file.

INSERT OR IGNORE INTO trading_variables (kind, value, label, meta_json, sort_order) VALUES
  ('symbol','XPTUSD','Platinum (XPT)','{"market_type":"commodity"}',25),
  ('symbol','XPDUSD','Palladium (XPD)','{"market_type":"commodity"}',26),
  ('symbol','BZ','Brent','{"market_type":"commodity"}',27),
  ('symbol','ZC','Corn','{"market_type":"commodity"}',28),
  ('symbol','ZW','Wheat','{"market_type":"commodity"}',29),
  ('symbol','ZS','Soybean','{"market_type":"commodity"}',30),
  ('symbol','KC','Coffee','{"market_type":"commodity"}',31),
  ('symbol','SB','Sugar','{"market_type":"commodity"}',32),
  ('symbol','CC','Cocoa','{"market_type":"commodity"}',33),
  ('symbol','GBPUSD','GBP/USD','{"market_type":"forex"}',41),
  ('symbol','USDJPY','USD/JPY','{"market_type":"forex"}',42),
  ('symbol','USDCHF','USD/CHF','{"market_type":"forex"}',43),
  ('symbol','AUDUSD','AUD/USD','{"market_type":"forex"}',44),
  ('symbol','USDCAD','USD/CAD','{"market_type":"forex"}',45),
  ('symbol','NZDUSD','NZD/USD','{"market_type":"forex"}',46),
  ('symbol','EURGBP','EUR/GBP','{"market_type":"forex"}',47),
  ('symbol','EURJPY','EUR/JPY','{"market_type":"forex"}',48),
  ('symbol','GBPJPY','GBP/JPY','{"market_type":"forex"}',49),
  ('symbol','AAPL','Apple','{"market_type":"stock"}',60),
  ('symbol','MSFT','Microsoft','{"market_type":"stock"}',61),
  ('symbol','NVDA','NVIDIA','{"market_type":"stock"}',62),
  ('symbol','AMZN','Amazon','{"market_type":"stock"}',63),
  ('symbol','GOOGL','Alphabet','{"market_type":"stock"}',64),
  ('symbol','META','Meta','{"market_type":"stock"}',65),
  ('symbol','TSLA','Tesla','{"market_type":"stock"}',66),
  ('symbol','AMD','AMD','{"market_type":"stock"}',67),
  ('symbol','NFLX','Netflix','{"market_type":"stock"}',68),
  ('symbol','SPX500','S&P 500','{"market_type":"index"}',51),
  ('symbol','US30','Dow Jones 30','{"market_type":"index"}',52),
  ('symbol','GER40','DAX 40','{"market_type":"index"}',53),
  ('symbol','UK100','FTSE 100','{"market_type":"index"}',54),
  ('symbol','JP225','Nikkei 225','{"market_type":"index"}',55);

-- Backfill rows that exist without a market tag.
UPDATE trading_variables SET meta_json='{"market_type":"commodity"}'
 WHERE kind='symbol' AND value IN ('XAUUSD','XAGUSD','XPTUSD','XPDUSD','HG','CL','BZ','NG','ZC','ZW','ZS','KC','SB','CC')
   AND meta_json NOT LIKE '%market_type%';
UPDATE trading_variables SET meta_json='{"market_type":"forex"}'
 WHERE kind='symbol' AND value IN ('EURUSD','GBPUSD','USDJPY','USDCHF','AUDUSD','USDCAD','NZDUSD','EURGBP','EURJPY','GBPJPY','AUDJPY','EURCHF')
   AND meta_json NOT LIKE '%market_type%';
UPDATE trading_variables SET meta_json='{"market_type":"stock"}'
 WHERE kind='symbol' AND value IN ('AAPL','MSFT','NVDA','AMZN','GOOGL','META','TSLA','AMD','NFLX','AVGO')
   AND meta_json NOT LIKE '%market_type%';
UPDATE trading_variables SET meta_json='{"market_type":"index"}'
 WHERE kind='symbol' AND value IN ('NAS100','SPX500','US30','GER40','UK100','JP225')
   AND meta_json NOT LIKE '%market_type%';
UPDATE trading_variables SET meta_json='{"market_type":"crypto"}'
 WHERE kind='symbol' AND value LIKE '%USDT' AND meta_json NOT LIKE '%market_type%';

CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);
INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES
  ('0009_symbol_markets', datetime('now'));

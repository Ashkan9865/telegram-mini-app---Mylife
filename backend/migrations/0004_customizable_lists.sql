-- Phase 4 feature batch: customizable lists, mindful meals, activity/wellness/trading journal
CREATE TABLE IF NOT EXISTS app_lists (
 id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, value TEXT NOT NULL, label TEXT NOT NULL DEFAULT '',
 meta_json TEXT NOT NULL DEFAULT '{}', sort_order INTEGER NOT NULL DEFAULT 50, is_active INTEGER NOT NULL DEFAULT 1,
 created_at TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '', UNIQUE(kind,value));
CREATE INDEX IF NOT EXISTS idx_app_lists_kind ON app_lists(kind,is_active,sort_order,id);
CREATE TABLE IF NOT EXISTS activity_logs (
 id INTEGER PRIMARY KEY AUTOINCREMENT, local_date TEXT NOT NULL, timestamp TEXT NOT NULL, title TEXT NOT NULL,
 category TEXT NOT NULL DEFAULT '', duration_minutes INTEGER, note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, deleted_at TEXT);
CREATE TABLE IF NOT EXISTS wellness_logs (
 id INTEGER PRIMARY KEY AUTOINCREMENT, local_date TEXT NOT NULL, timestamp TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('pill','supplement','water')), name TEXT NOT NULL, amount REAL, unit TEXT NOT NULL DEFAULT '',
 note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, deleted_at TEXT);
CREATE TABLE IF NOT EXISTS trading_journal_entries (
 id INTEGER PRIMARY KEY AUTOINCREMENT, local_date TEXT NOT NULL, timestamp TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('analysis','scenario','no_position','note','mistake','rule')),
 title TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '', symbol TEXT NOT NULL DEFAULT '', timeframe TEXT NOT NULL DEFAULT '',
 created_at TEXT NOT NULL, deleted_at TEXT);
ALTER TABLE meal_logs ADD COLUMN attention_level INTEGER;
ALTER TABLE meal_logs ADD COLUMN distraction_level INTEGER;
ALTER TABLE meal_logs ADD COLUMN satisfaction_level INTEGER;
ALTER TABLE meal_logs ADD COLUMN intention TEXT NOT NULL DEFAULT '';
ALTER TABLE meal_logs ADD COLUMN eating_speed INTEGER;
ALTER TABLE sleep_logs ADD COLUMN dream_text TEXT NOT NULL DEFAULT '';
ALTER TABLE sleep_logs ADD COLUMN dream_mood TEXT NOT NULL DEFAULT '';
ALTER TABLE sleep_logs ADD COLUMN awakenings_note TEXT NOT NULL DEFAULT '';

INSERT OR IGNORE INTO app_lists(kind,value,label,sort_order) VALUES
('exercise_push','پرس سینه هالتر','پرس سینه هالتر',1),('exercise_push','پرس بالا سینه دمبل','پرس بالا سینه دمبل',2),('exercise_push','پرس سرشانه دمبل','پرس سرشانه دمبل',3),('exercise_push','نشر جانب','نشر جانب',4),('exercise_push','فلای سینه دستگاه','فلای سینه دستگاه',5),('exercise_push','پشت بازو سیم‌کش','پشت بازو سیم‌کش',6),('exercise_push','پشت بازو طناب','پشت بازو طناب',7),('exercise_push','دیپ','دیپ',8),('exercise_push','شنا سوئدی','شنا سوئدی',9),('exercise_push','پرس سینه دستگاه','پرس سینه دستگاه',10),
('exercise_pull','لت سیم‌کش','لت سیم‌کش',1),('exercise_pull','زیربغل قایقی','زیربغل قایقی',2),('exercise_pull','بارفیکس','بارفیکس',3),('exercise_pull','زیربغل هالتر خم','زیربغل هالتر خم',4),('exercise_pull','فیس پول','فیس پول',5),('exercise_pull','نشر خم','نشر خم',6),('exercise_pull','جلو بازو هالتر','جلو بازو هالتر',7),('exercise_pull','جلو بازو دمبل','جلو بازو دمبل',8),('exercise_pull','جلو بازو چکشی','جلو بازو چکشی',9),('exercise_pull','ددلیفت','ددلیفت',10),
('exercise_legs','اسکوات','اسکوات',1),('exercise_legs','پرس پا','پرس پا',2),('exercise_legs','جلو پا دستگاه','جلو پا دستگاه',3),('exercise_legs','پشت پا دستگاه','پشت پا دستگاه',4),('exercise_legs','لانج','لانج',5),('exercise_legs','ددلیفت رومانیایی','ددلیفت رومانیایی',6),('exercise_legs','هیپ تراست','هیپ تراست',7),('exercise_legs','ساق پا ایستاده','ساق پا ایستاده',8),('exercise_legs','ساق پا نشسته','ساق پا نشسته',9),('exercise_legs','هاک اسکوات','هاک اسکوات',10),
('finance_expense','غذا','غذا',1),('finance_expense','کافه','کافه',2),('finance_expense','رفت‌وآمد','رفت‌وآمد',3),('finance_expense','مکمل و دارو','مکمل و دارو',4),('finance_expense','باشگاه','باشگاه',5),('finance_expense','ابزار و اشتراک','ابزار و اشتراک',6),('finance_expense','کتاب و آموزش','کتاب و آموزش',7),('finance_expense','تفریح','تفریح',8),('finance_expense','سلامت','سلامت',9),('finance_expense','سایر خرج','سایر خرج',99),
('finance_income','حقوق','حقوق',1),('finance_income','درآمد ترید','درآمد ترید',2),('finance_income','پروژه','پروژه',3),('finance_income','هدیه','هدیه',4),('finance_income','فروش','فروش',5),('finance_income','سایر درآمد','سایر درآمد',99),
('finance_saving','پس‌انداز اضطراری','پس‌انداز اضطراری',1),('finance_saving','سرمایه ترید','سرمایه ترید',2),('finance_saving','هدف خرید','هدف خرید',3),('finance_saving','سرمایه‌گذاری بلندمدت','سرمایه‌گذاری بلندمدت',4),('finance_saving','سایر پس‌انداز','سایر پس‌انداز',99),
('activity_preset','مطالعه پزشکی','مطالعه پزشکی',1),('activity_preset','ترید و تحلیل','ترید و تحلیل',2),('activity_preset','باشگاه','باشگاه',3),('activity_preset','زبان','زبان',4),('activity_preset','برنامه‌نویسی','برنامه‌نویسی',5),('activity_preset','پیاده‌روی','پیاده‌روی',6),('activity_preset','استراحت','استراحت',7),('activity_preset','خانواده و خانوم','خانواده و خانوم',8),
('pill','قرص روزانه','قرص روزانه',1),('supplement','کراتین','کراتین',1),('supplement','پروتئین','پروتئین',2),('supplement','ویتامین D','ویتامین D',3),('supplement','منیزیم','منیزیم',4),('supplement','امگا ۳','امگا ۳',5);

INSERT OR IGNORE INTO trading_variables(kind,value,label,meta_json,sort_order) VALUES
('symbol','DOGEUSDT','DOGE','{"market_type":"crypto"}',10),('symbol','AVAXUSDT','AVAX','{"market_type":"crypto"}',11),('symbol','LINKUSDT','LINK','{"market_type":"crypto"}',12),('symbol','DOTUSDT','DOT','{"market_type":"crypto"}',13),('symbol','MATICUSDT','MATIC','{"market_type":"crypto"}',14),('symbol','NEARUSDT','NEAR','{"market_type":"crypto"}',15),('symbol','APTUSDT','APT','{"market_type":"crypto"}',16),('symbol','ARBUSDT','ARB','{"market_type":"crypto"}',17),('symbol','OPUSDT','OP','{"market_type":"crypto"}',18),('symbol','SUIUSDT','SUI','{"market_type":"crypto"}',19),('symbol','PEPEUSDT','PEPE','{"market_type":"crypto"}',20),('symbol','WIFUSDT','WIF','{"market_type":"crypto"}',21),('symbol','TONUSDT','TON','{"market_type":"crypto"}',22),('symbol','TRXUSDT','TRX','{"market_type":"crypto"}',23),('symbol','XLMUSDT','XLM','{"market_type":"crypto"}',24),('symbol','ATOMUSDT','ATOM','{"market_type":"crypto"}',25),('symbol','INJUSDT','INJ','{"market_type":"crypto"}',26),('symbol','FILUSDT','FIL','{"market_type":"crypto"}',27),('symbol','AAVEUSDT','AAVE','{"market_type":"crypto"}',28),('symbol','UNIUSDT','UNI','{"market_type":"crypto"}',29),('symbol','SHIBUSDT','SHIB','{"market_type":"crypto"}',30),('symbol','BCHUSDT','BCH','{"market_type":"crypto"}',31),('symbol','ETCUSDT','ETC','{"market_type":"crypto"}',32),('symbol','HBARUSDT','HBAR','{"market_type":"crypto"}',33),('symbol','VETUSDT','VET','{"market_type":"crypto"}',34),('symbol','ICPUSDT','ICP','{"market_type":"crypto"}',35),('symbol','RENDERUSDT','RENDER','{"market_type":"crypto"}',36),('symbol','TAOUSDT','TAO','{"market_type":"crypto"}',37),('symbol','FETUSDT','FET','{"market_type":"crypto"}',38),('symbol','SEIUSDT','SEI','{"market_type":"crypto"}',39),('symbol','TIAUSDT','TIA','{"market_type":"crypto"}',40),('symbol','JUPUSDT','JUP','{"market_type":"crypto"}',41),('symbol','PYTHUSDT','PYTH','{"market_type":"crypto"}',42),('symbol','ONDOUSDT','ONDO','{"market_type":"crypto"}',43),('symbol','ENAUSDT','ENA','{"market_type":"crypto"}',44),('symbol','WLDUSDT','WLD','{"market_type":"crypto"}',45),('symbol','ORDIUSDT','ORDI','{"market_type":"crypto"}',46),('symbol','STXUSDT','STX','{"market_type":"crypto"}',47),('symbol','IMXUSDT','IMX','{"market_type":"crypto"}',48),('symbol','GRTUSDT','GRT','{"market_type":"crypto"}',49),('symbol','SANDUSDT','SAND','{"market_type":"crypto"}',50);
INSERT OR IGNORE INTO trading_variables(kind,value,label,sort_order) VALUES
('exchange','OKX','OKX',5),('exchange','KuCoin','KuCoin',6),('exchange','Gate.io','Gate.io',7),('exchange','MEXC','MEXC',8),('exchange','Bitget','Bitget',9),('exchange','Hyperliquid','Hyperliquid',10),
('timeframe','1m','1 min',0),('timeframe','3m','3 min',1),('timeframe','30m','30 min',4),('timeframe','2h','2 h',6),('timeframe','6h','6 h',7),('timeframe','12h','12 h',8),('timeframe','3d','3 day',10),('timeframe','1M','1 month',12);

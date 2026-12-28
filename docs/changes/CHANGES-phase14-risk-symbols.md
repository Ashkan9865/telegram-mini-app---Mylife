# فاز ۱۴ — محاسبه ریسک داخل فرم پوزیشن، نماد به تفکیک بازار، تشخیص migration

## ۱) درصد ریسک داخل فرم «پوزیشن جدید»
- باکس «درصد ریسک» با پیش‌فرض قابل‌ویرایش (از تنظیمات ترید: ریسک ثابت) داخل خود فرم.
- اهرم و کارمزد هم پیش‌فرض قابل‌ویرایش دارند و بعد از ثبت/ریست فرم دوباره اعمال می‌شوند (قبلاً خالی می‌شدند).
- با واردکردن قیمت ورود و SL، خودکار حساب می‌شود: ریسک دلاری، حجم (Qty)، حجم سرمایه درگیر (ارزش سفارش)، مارجین لازم و درصدش از حساب، فاصله SL، کارمزد ورود و خروج در SL، ضرر کل در SL.
- مارجین خودکار پر می‌شود؛ ویرایش دستی ممکن است و دکمه برگرداندن به مقدار خودکار هست. تغییر درصد ریسک دوباره خودکار می‌کند.
- فرمول‌ها زیر پنل نمایش داده می‌شوند:
  - `risk$ = balance × risk%`
  - `qty = risk$ ÷ (|entry−SL| + entry×fee + SL×fee)` (کارمزد هر دو طرف داخل ریسک است؛ ضرر در SL ≈ همان ریسک دلاری)
  - `orderValue = qty × entry`
  - `margin = orderValue ÷ leverage`
- موجودی مبنا = موجودی فعلی محاسبه‌شده حساب.

## ۲) نماد فقط از بازار خودش
- انتخاب commodity دیگر نماد کریپتو نشان نمی‌دهد؛ همین برای forex/stock/index/crypto.
- تغییر بازار، نمادِ بازار قبلی را پاک می‌کند.
- لیست‌های داخلی کامل‌تر: کامودیتی (طلا/نقره/پلاتین/مس/نفت/گاز/ذرت...)، فارکس (جفت‌های اصلی)، سهام، شاخص.
- در ⚙ تنظیمات ترید، نمادها به تفکیک بازار جدا شدند و نماد سفارشی در همان بازار ذخیره می‌شود (`meta.market_type`).
- migration `0009_symbol_markets.sql` (idempotent): سید لیست‌های تازه + برچسب بازار برای نمادهای موجود بدون برچسب.

## ۳) خطای داخلی سرور (امروز/داشبورد/چرت)
- تشخیص زنده ۲۰۲۶-۱۲-۲۶: بک‌اند و فرانت فاز ۱۳ منتشر شده‌اند ولی migrationهای 0007/0008 روی D1 اجرا نشده‌اند؛ کوئری‌های فاز ۱۳ (مثل `daily_tasks.is_template` و `sleep_kind` چرت) روی ستون ناموجود می‌خورند و 500 می‌دهند. مرور هفتگی که `SELECT *` می‌زند سالم است.
- بک‌اند حالا این حالت را با کد `SCHEMA_MIGRATION_REQUIRED` و پیام فارسی واضح برمی‌گرداند، نه «خطای داخلی سرور» مبهم.
- درمان: اجرای migrationها به ترتیب (پایین)، هر کدام دقیقاً یک‌بار.

## انتشار (از وضعیت فعلی زنده)
```powershell
cd backend
npx.cmd wrangler d1 export life_tracker_db --remote --output=backup-before-phase14.sql
npx.cmd wrangler d1 execute life_tracker_db --remote --command "SELECT id FROM schema_migrations ORDER BY id;"
```
اگر جدول `schema_migrations` نبود یعنی هیچ‌کدام اجرا نشده‌اند. هر migrationی که در خروجی نیست را به همین ترتیب اجرا کن (اگر هست، ردش کن):
```powershell
npx.cmd wrangler d1 execute life_tracker_db --remote --file=./migrations/0007_order_type_custom.sql
npx.cmd wrangler d1 execute life_tracker_db --remote --file=./migrations/0008_phase13.sql
npx.cmd wrangler d1 execute life_tracker_db --remote --file=./migrations/0009_symbol_markets.sql
npm.cmd run deploy
cd ../frontend
npm.cmd run build
npx.cmd wrangler pages deploy dist --project-name=mylife
```
هشدار: 0007 را بعد از 0008 دوباره اجرا نکن (جدول trades را بازسازی می‌کند و ستون‌های فاز ۱۳ را می‌اندازد)؛ ترتیب بالا مهم است.

## تست
- بک‌اند ۶۷/۶۷، فرانت‌اند ۸/۸ (۳ تست تازه: فرمول ریسک، ورودی نامعتبر، commodity بدون کریپتو)، typecheck و build سبز.

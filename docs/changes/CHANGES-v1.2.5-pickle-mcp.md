# V1.2.5 — سرور MCP برای Pickle (دسترسی گسترده)

- اندپوینت تازه `POST /mcp` روی همان Worker: پروتکل MCP با JSON-RPC 2.0
  (`initialize`/`ping`/`tools/list`/`tools/call`، نوتیفیکیشن 202، بدون SSE).
- احراز جدا با سکرت `PICKLE_MCP_TOKEN` (نه توکن Muse): هدر
  `Authorization: Bearer` یا `X-Pickle-Token`، مقایسه constant-time؛
  سکرت تنظیم‌نشده/کوتاه‌تر از ۳۲ کاراکتر = 503 و توکن غلط = 401 (fail-closed).
- ۹ ابزار: `list_modules`، `describe_schema`، `query_records` (سقف ۲۰۰ ردیف)،
  `get_record`، `create_record`، `update_record`، `delete_record`،
  `today_summary`، `weekly_full_data`. روی ۳۴ جدول داده‌ای: خواب/خواب‌دیدن/
  بیداری‌ها، غذا، احساسات، تسک‌ها، تمرین و برنامه هفتگی باشگاه، فعالیت،
  قرص/مکمل (wellness)، مالی (تراکنش/حساب/بودجه/هدف)، تریدینگ (معامله/خروج/
  چک‌این/ژورنال/حساب/استراتژی/ستاپ)، تنظیمات و لیست‌ها.
- حذف مجاز است ولی فقط تک‌رکورد و فقط با `confirm:true`؛ Pickle اول باید
  تأیید صریح همان حذف را در چت از اشکان بگیرد. بدون confirm هیچ‌چیز پاک
  نمی‌شود. رکورد حذف‌شده در پاسخ برمی‌گردد تا قابل برگرداندن دستی باشد.
- جدول/ستون فقط از allowlist سمت سرور (`backend/src/lib/pickleRegistry.ts`،
  برگرفته از schema.sql + مایگریشن‌های ۰۰۱۴/۰۰۱۵)؛ جدول‌های بکاپ/لاگ/
  idempotency/migration و ستون ناشناخته رد می‌شوند. همه مقدارها پارامتر
  بایندشده‌اند.
- لاگ ممیزی تازه `pickle_mcp_log` (مایگریشن ۰۰۱۸): فقط ابزار/جدول/شناسه/
  وضعیت/زمان؛ بدون payload و بدون توکن.
- راهنمای کامل اتصال و لغو/چرخش توکن: `PICKLE-MCP.md` در ریشه ریپو.
- نشانه نسخه در تنظیمات: V1.2.5. داده‌ها و رفتار بقیه اپ دست‌نخورده.

## تست
- بک‌اند ۱۲۹/۱۲۹ (۸ تست تازه V1.2.5: fail-closed بودن auth، پروتکل و
  tools/list، رفت‌وبرگشت create/query/get/update/delete، رد حذف بدون
  confirm، رد جدول ممنوع/ستون ناشناخته، سقف limit و پنهان‌بودن soft-delete)،
  فرانت ۳۴/۳۴، تایپ‌چک هر دو و بیلد سبز.

## دیپلوی
از زیپ تجمیعی، به همین ترتیب. مایگریشن ۰۰۱۸ فقط یک بار؛ ۰۰۱۱ تا ۰۰۱۷ را
دوباره اجرا نکن (اگر عقب‌تری، اول اجرنشده‌ها را به ترتیب و هرکدام یک بار):

```powershell
cd backend
npx.cmd wrangler d1 execute life_tracker_db --remote --file=./migrations/0018_v1_2_5_pickle_mcp.sql
npx.cmd wrangler secret put PICKLE_MCP_TOKEN
npm.cmd run deploy
cd ../frontend
npm.cmd run build
npx.cmd wrangler pages deploy dist --project-name=mylife
```

توکن را خودت با یک رشته تصادفی بلند بساز و فقط در پرامپت wrangler وارد کن؛
در هیچ چتی (نه اینجا، نه Pickle) پیستش نکن. جزئیات: `PICKLE-MCP.md`.

## چک‌لیست Pickle و گوشی
- در چت Pickle آدرس `https://life-tracker-api.tim258270.workers.dev/mcp`
  را بفرست، اتصال را تأیید کن و توکن را فقط در UI تأیید/سکرت Pickle وارد
  کن (نه متن چت). اگر Pickle جای سکرت ندارد، توکن را در چت نفرست.
- از Pickle بخواه `list_modules` و بعد `today_summary` را صدا بزند؛ هر دو
  باید جواب بدهند.
- یک تسک آزمایشی با Pickle بساز (`create_record` روی `daily_tasks`) و در اپ
  ببینش؛ بعد ویرایشش کن (`update_record`).
- حذف همان تسک آزمایشی: اول بدون تأیید تو نباید پاک شود؛ بعد از تأیید
  صریح تو در چت، با `confirm:true` پاک شود و از اپ برود.
- نشانه نسخه در تنظیمات اپ: V1.2.5.

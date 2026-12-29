# V1.2.1 — اصلاح ثبت چرت و دلیل تمایل به غذا

## چرت
- یک فیلد تایپی مدت (دقیقه) فیلد اصلی است.
- پیشنهادهای ۲۰/۳۰/۴۵/۶۰/۹۰ فقط زیر همان فیلد و هنگام فوکوس/تایپ دیده می‌شوند؛ دیوار گزینه آماده حذف شد.
- شروع و پایان شمسی و مدت با هم همگام‌اند؛ تغییر هرکدام بقیه را اصلاح می‌کند.
- چرت‌های اخیر دکمه ویرایش دارند و شروع، پایان و مدت کامل ویرایش می‌شود.

## دلیل تمایل به غذا
- گزینه «ترکیبی» حذف شد.
- چند دلیل هم‌زمان انتخاب می‌شود؛ پیشنهاد فقط هنگام تایپ و دلیل شخصی هم قابل تایپ است.
- ستون `eating_reasons_json` با مهاجرت ۰۰۱۶ اضافه شد. مقدار قدیمی تک‌دلیلی خوانده می‌شود؛ مقدار قدیمی «ترکیبی» چون اجزایش معلوم نیست به دلیل ساختگی تبدیل نمی‌شود.
- تحلیل غذا فراوانی هر دلیل را جدا می‌شمارد.

## دیپلوی تجمیعی از فاز ۱۷ / V1.1.7 تا V1.2.1
فاز ۱۷ دیپلوی شده و مهاجرت ۰۰۱۱ اجرا شده است؛ دوباره اجراش نکن. این بسته همه V1.1.8 تا V1.2.1 را یکجا می‌آورد.

اول وضعیت مهاجرت‌ها را فقط بخوان (هیچ تغییری نمی‌دهد):
```powershell
cd backend
npx.cmd wrangler d1 execute life_tracker_db --remote --command "SELECT id, applied_at FROM schema_migrations ORDER BY id"
```
باید ۰۰۱۲ تا ۰۰۱۶ در خروجی نباشند. اگر هرکدام بود، همان را دوباره اجرا نکن و اول خبر بده. نکته: ۰۰۱۱ خودش را در این دفتر ثبت نمی‌کرد، پس نبودنش در خروجی یعنی اجرا نشده نیست؛ مبنا دیپلوی فاز ۱۷ است.

بعد دقیقاً به همین ترتیب. اگر هر دستور خطا داد همان‌جا بایست و دستور بعدی را اجرا نکن:
```powershell
npx.cmd wrangler d1 export life_tracker_db --remote --output=backup-before-v1.2.1.sql
npx.cmd wrangler d1 execute life_tracker_db --remote --file=./migrations/0012_v1_1_8_sleep_journal.sql
npx.cmd wrangler d1 execute life_tracker_db --remote --file=./migrations/0013_v1_1_9_emotion_journal.sql
npx.cmd wrangler d1 execute life_tracker_db --remote --file=./migrations/0014_v1_2_0_trading_journal.sql
npx.cmd wrangler d1 execute life_tracker_db --remote --file=./migrations/0015_v1_2_0_finance_journal.sql
npx.cmd wrangler d1 execute life_tracker_db --remote --file=./migrations/0016_v1_2_1_nap_eating_reasons.sql
npm.cmd run deploy
cd../frontend
npm.cmd run build
npx.cmd wrangler pages deploy dist --project-name=mylife
```

## چک‌لیست گوشی
- ثبت چرت: اول فقط فیلد مدت دیده شود؛ روی آن بزن تا پیشنهادها زیرش بیایند.
- مدت دلخواه تایپ کن؛ شروع خودکار عقب برود. شروع/پایان را عوض کن؛ مدت عوض شود.
- یک چرت اخیر را ویرایش و ذخیره کن.
- قبل غذا: دو دلیل با تایپ انتخاب کن، دلیل شخصی اضافه کن و ذخیره/ویرایش کن؛ «ترکیبی» نباید باشد.

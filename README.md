# Світло зараз

Графіки відключень світла за адресою на Київщині.

- `scraper/` — збирач: раз на ~10 хв відкриває сайт ДТЕК Київські регіональні електромережі в headless Chrome (GitHub Actions), забирає графіки всіх черг, список вулиць і черги будинків на вулицях, які шукали відвідувачі, і пише їх у Supabase.
- `supabase/` — код бази й функцій Supabase, які ще не були в репозиторії: міграції (`migrations/`) і функція `send-push`, що надсилає пуш-сповіщення за збереженими адресами. Міграції застосовуються вручну (SQL Editor або `supabase db push`), функція розгортається `supabase functions deploy send-push`. Тест логіки send-push: `node --experimental-strip-types --test supabase/functions/send-push/run.test.ts`.
- `site/` — сайт: головна (`index.html`, `app.js`), калькулятор заряду (`zaryad.html`, `zaryad.js`), політика приватності, офлайн-копія й сповіщення (`sw.js`). Збірки немає, файли віддаються як є. Адреса: https://svitlozaraz.com.ua, хостинг Vercel. Нові статичні файли, потрібні без інтернету, додавайте в `SHELL` у `sw.js`.

Секрет `INGEST_TOKEN` (Settings → Secrets and variables → Actions) дозволяє збирачу записувати дані.

Дані неофіційні: під час аварійних вимкнень діє інформація на офіційному сайті ДТЕК.

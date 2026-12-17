# Налаштування LABINCOINS — Steam-вхід і демобали

Сайт підтримує лише демонстраційні бали. Тут немає платежів, грошового виведення, купівлі/продажу або передачі Steam-предметів.

## 1. Supabase

У проєкті Supabase:
1. Виконай `supabase/schema.sql` у SQL Editor, якщо схема ще не застосована.
2. У `supabase-config.js` мають бути Project URL і публічний publishable/anon key.
3. У **Authentication → URL Configuration → Redirect URLs** додай адресу Render із `/**`, наприклад `https://ТВІЙ-СЕРВІС.onrender.com/**`.

Email-вхід більше не використовується. Steam-акаунти створюються сервером як Supabase users.

## 2. Render — обов'язкові змінні середовища

У Render відкрий Web Service → **Environment** і додай:

- `PUBLIC_SITE_URL` — повна адреса сайту, наприклад `https://labinskins.onrender.com` (без слеша в кінці).
- `SUPABASE_URL` — Project URL з Supabase.
- `SUPABASE_SERVICE_ROLE_KEY` — секретний legacy `service_role` JWT key з Supabase → Project Settings → API. Не використовуй publishable key.

**Ніколи не додавай service role key у GitHub, HTML, JavaScript для браузера або повідомлення чату.** Він має бути тільки в Environment Variables Render. Після збереження Render перезапустить сервіс.

## 3. Steam OpenID

Вхід використовує Steam OpenID 2.0. Користувач вводить Telegram username, сервер створює одноразовий стан входу, перенаправляє на офіційний Steam, перевіряє OpenID-відповідь на сервері та створює Supabase-сесію. Пароль Steam сайт не отримує.

Telegram username зберігається як контакт, введений самим користувачем; він не підтверджує володіння Telegram-акаунтом. Не використовуйте його як фактор безпеки.

## 4. Адміністратор

Steam-користувач має внутрішню адресу виду `steam-STEAMID@users.labincoins.invalid`. Щоб призначити адміна, спочатку один раз увійди через Steam, потім у Supabase SQL Editor виконай запит, замінивши 17-значний SteamID на свій:

```sql
update auth.users
set raw_app_meta_data =
  coalesce(raw_app_meta_data, '{}'::jsonb) || '{"role":"admin"}'::jsonb
where email = 'steam-ТВІЙ_STEAMID@users.labincoins.invalid';
```

Вийди та зайди знову, щоб оновити токен ролі. Нікому іншому не призначай роль admin.

## 5. Перевірка

Після деплою відкрий `/health` — сервер має повернути JSON з `"ok":true`. Потім перевір вхід через Steam. Якщо з'явиться помилка, надішли текст помилки або Render Logs; секретні ключі не надсилай.

## Безпека та обмеження

- Сайт не просить пароль Steam і не отримує доступ до Steam-інвентарю.
- Steam OpenID підтверджує SteamID, а не право власності на будь-який предмет.
- Telegram username — самостійно введена контактна інформація, без перевірки Telegram.
- Баланси та заявки — лише тестові бали без грошової вартості.

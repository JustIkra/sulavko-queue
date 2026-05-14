# API

Все ответы — JSON (UTF-8). Время в Europe/Moscow ISO-8601.

## Страницы (HTML)

| URL        | Назначение |
|------------|-----------|
| `/`        | Публичная регистрация: ФИО + группа → талон |
| `/display` | Окно (full-screen): текущий талон + следующие, голосовое объявление |
| `/admin`   | Панель оператора: вызвать следующего / пропустить / сбросить |

## REST

### `POST /api/register`

Регистрирует талон. Открытый эндпоинт.

```json
// request
{ "fio": "Иванов Иван Иванович", "group": "ИС-21" }

// 200
{ "ok": true, "number": 7, "fio": "Иванов Иван Иванович", "group": "ИС-21" }
```

Валидация: `fio` 2..200 символов, `group` 1..50. Пробелы нормализуются.

### `GET /api/state`

Текущее состояние очереди (без аутентификации, доступно всем — `/display` использует это для первичной отрисовки до подключения WS).

```json
{
  "current": { "number": 7, "fio": "...", "group": "...", "status": "current", "called_at": "..." } | null,
  "next":    [ { "number": 8, "fio": "...", "group": "...", "status": "waiting", "created_at": "..." }, ... ],
  "waiting_count": 12,
  "ts": "2026-05-14T15:42:11+03:00"
}
```

### Админ-аутентификация

Защита через `ADMIN_PASSWORD` (env). Сессия — HttpOnly-cookie `queue_admin`, действует 8 часов.

- `POST /api/admin/login` `{password}` → 200 `{ok:true, auth_required:bool}`, ставит cookie. 401 при неверном пароле.
- `POST /api/admin/logout` → удаляет cookie.
- `GET  /api/admin/whoami` → `{auth_required: bool, authenticated: bool}`.

Если `ADMIN_PASSWORD` не задан — все админ-эндпоинты открыты (только для dev/демо). В этом случае `whoami` возвращает `auth_required:false, authenticated:true`.

### `POST /api/next`

Закрыть текущий (`served`) и вызвать следующий из `waiting`. Требует cookie-сессию администратора. Возвращает 401, если не залогинен.

```json
{ "ok": true, "called": { "number": 8, "fio": "...", "group": "..." } | null, "state": { ... } }
```

### `POST /api/recall`

Повторное объявление текущего талона (broadcast события `recall` — клиенты на `/display` повторно озвучат). Требует cookie-сессию.

### `POST /api/skip`

Текущий не явился — статус `skipped`, `current` становится пустым. Следующий вызывается отдельным `POST /api/next`. Требует cookie-сессию.

### `POST /api/reset`

Полный сброс — удаляет все талоны и счётчик `number` стартует заново. Использовать в конце дня / при перезапуске сессии. Требует cookie-сессию.

## WebSocket

### `GET /api/ws` (Upgrade: websocket)

Сразу после `accept` сервер отправляет снапшот `{ "event": "init", ... }`.
Далее любая мутация рассылается всем подключённым клиентам с тем же форматом, но с `event`:

| event       | когда |
|-------------|-------|
| `init`      | при подключении (только данному клиенту) |
| `registered`| `POST /api/register` |
| `next`      | `POST /api/next` |
| `recall`    | `POST /api/recall` |
| `skip`      | `POST /api/skip` |
| `reset`     | `POST /api/reset` |

Клиент может слать `"ping"` — сервер ответит `{ "event": "pong" }`. Нужно, чтобы держать соединение в reverse-proxy с короткими idle-таймаутами.

## Коды ошибок

- `401 unauthorized` — нет валидной cookie-сессии при включённом `ADMIN_PASSWORD`.
- `422` — pydantic-валидация (например, пустое ФИО).

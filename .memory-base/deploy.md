# Развёртывание

## Локальный запуск (dev)

```bash
cp .env.example .env
# по желанию: измените HTTP_PORT и ADMIN_TOKEN
docker compose -p queue up -d --build
```

> **Внимание:** имя каталога — кириллическое (`Подожди.ркси.рф`), поэтому Docker Compose не может вывести `project name` автоматически. Используйте флаг `-p queue` (или переменную `COMPOSE_PROJECT_NAME=queue`).

После запуска:

- регистрация — `http://localhost:8088/`
- окно-дисплей — `http://localhost:8088/display`
- админ-панель — `http://localhost:8088/admin`

## Прод — за внешним reverse-proxy домена

```
Интернет 443 → Caddy/Traefik/Cloudflare Tunnel (TLS) → host:HTTP_PORT → nginx → app
```

Минимум в `.env` на проде:

```
HTTP_PORT=8088                                  # любой свободный порт хоста; снаружи закрыт фаерволом
ADMIN_PASSWORD=$(openssl rand -hex 24)          # пароль для входа на /admin
```

### Пример Caddy перед стеком

```caddy
podozhdi.rksi.рф {
    reverse_proxy localhost:8088
}
```

Caddy сам тянет Let's Encrypt-сертификат. WebSocket-апгрейд работает «из коробки» (Caddy его поддерживает).

### Пример Traefik label (если у вас уже есть Traefik)

Добавьте в `docker-compose.yml` для сервиса `nginx`:

```yaml
    labels:
      - traefik.enable=true
      - traefik.http.routers.queue.rule=Host(`podozhdi.rksi.рф`)
      - traefik.http.routers.queue.entrypoints=websecure
      - traefik.http.routers.queue.tls.certresolver=le
      - traefik.http.services.queue.loadbalancer.server.port=80
```

И подключите `nginx` к внешней сети Traefik вместо/в дополнение к `queue-net`.

## Жизненные операции

```bash
docker compose -p queue ps              # статус
docker compose -p queue logs -f app     # логи backend
docker compose -p queue logs -f nginx   # логи nginx
docker compose -p queue restart app     # рестарт без передеплоя
docker compose -p queue down            # остановить
docker compose -p queue down -v         # остановить + стереть БД
```

## Что внутри named volume

- `queue-data` → `/data/queue.db` — SQLite-БД талонов. При `down -v` удаляется.

## Бэкап / восстановление БД

```bash
# выгрузить
docker compose -p queue cp app:/data/queue.db ./queue.db.backup

# восстановить
docker compose -p queue cp ./queue.db.backup app:/data/queue.db
docker compose -p queue restart app
```

## Smoke-тест

```bash
# регистрация
curl -sX POST http://localhost:8088/api/register \
  -H 'Content-Type: application/json' \
  -d '{"fio":"Иванов Иван","group":"ИС-21"}'

# текущее состояние
curl -s http://localhost:8088/api/state | jq

# залогиниться (сохраняет cookie в jar) и вызвать следующего
curl -s -c /tmp/queue.cookies -X POST http://localhost:8088/api/admin/login \
  -H 'Content-Type: application/json' \
  -d '{"password":"devpass"}'
curl -s -b /tmp/queue.cookies -X POST http://localhost:8088/api/next | jq
```

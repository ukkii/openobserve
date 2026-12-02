# Форк ukkii/openobserve: что перепроверить при слиянии с upstream

Обновлено: 2026-12-02. Ветка `feat/google-auto-provision`, последний коммит `399c1de69`, образ `ykki/openobserve:5`.

Upstream: `openobserve/openobserve` (remote `upstream`). Форк ответвился от `29cfe5898`.
Подробная история первой части работ (приватность, MCP, брендинг) — в `CHANGES.md`.

## Как сливать

```bash
git fetch upstream
git checkout -b merge/upstream-$(date +%F) feat/google-auto-provision
git merge upstream/main
```

1. При конфликтах в файлах из разделов ниже сохраняем поведение форка, а не upstream.
2. Upstream мог добавить новый код в тех же местах: новые GET-ручки с секретами, новую телеметрию, новые enterprise-пункты меню. Это не конфликт, git сольёт молча — поэтому ниже есть разделы «что искать нового».
3. После слияния пройти раздел «Проверки» в конце.

## 1. Телеметрия и автоматические внешние запросы удалены

Сделано в коммитах `516f22ce9`…`95f38b5e3`, `d811899c5`.

- Удалены `src/common/src/meta/telemetry.rs` и удалённая отправка usage (`src/usage_reporting`, `src/telemetry.rs`).
- Удалены `web/src/services/product_analytics.ts`, `web/src/services/reodotdev_analytics.ts`, `web/src/utils/rum/initBrowserRum.ts` (RUM самого UI), `web/src/utils/query/editorSuggestStats.ts`, `web/src/components/WebinarBanner.vue`.
- Убрано автоскачивание GeoIP: `src/jobs/src/job/mmdb_downloader.rs` заменён на `mmdb_loader.rs` (только локальные файлы).
- Убрана синхронизация цен моделей с удалённого источника: `src/builtins/src/model_pricing.rs`.
- Внешние тайлы карт по умолчанию отключены (`GeoMapRenderer.vue`).
- Экспорт трейсов наружу только при явной настройке (`src/config/src/config.rs`, `src/telemetry.rs`).

**Что искать нового в upstream:** новые `fetch`/`axios` к внешним доменам во фронте, новые вызовы аналитики (`posthog`, `segment`, `reo`, `rum`, `telemetry`), новые фоновые джобы, которые что-то скачивают.

```bash
git diff 29cfe5898 upstream/main --stat | grep -iE 'telemetry|analytics|rum|webinar|mmdb|pricing|usage_report'
grep -rnE 'reo\.dev|posthog|segment\.io|initBrowserRum|product_analytics|WebinarBanner' web/src src | grep -v spec
```

## 2. Удалены GitHub Actions upstream

Коммит `b1514b9c0`. Удалены `.github/workflows/*`, `.github/actions/*`, `.github/dependabot.yml`, чтобы форк не запускал CI с отправкой данных третьим сторонам.

**При слиянии:** upstream постоянно меняет workflows — все конфликты вида «modified in upstream / deleted in fork» решать удалением (`git rm`). После слияния `ls .github/workflows` должен ничего не показывать.

## 3. Google-вход

### Вход для заранее созданных пользователей (`d811899c5` и ранее)

- `src/api/management/src/request/google_auth.rs`, `web/src/views/GoogleCallback.vue`.
- Authorization Code + PKCE, state, nonce, проверка через JWKS, одноразовое pending-состояние, rate limit.
- Переменные: `ZO_GOOGLE_CLIENT_ID`, `ZO_GOOGLE_CLIENT_SECRET`, `ZO_GOOGLE_REDIRECT_URL`, `ZO_GOOGLE_LOGIN_RPM`.

### ID сессий помещаются в VARCHAR(36) (`b1514b9c0`)

`sessions.session_id` имеет тип VARCHAR(36); Postgres и strict MySQL отвергали ключи длиной 64 и 79 символов. Теперь session ID — 18 случайных байт (36 hex), ключ pending-входа — префикс плюс усечённый SHA-256 от state.

**Проверить:** если upstream меняет `src/infra/src/table/sessions.rs` или формат session ID, длина любого ключа должна остаться ≤ 36 символов.

### Автосоздание пользователей (`58e9fdfe6`)

- `src/api/management/src/request/google_provision.rs`, переменные в `src/config/src/config.rs`:
  - `ZO_GOOGLE_AUTO_CREATE_USERS` — создавать аккаунт при первом входе;
  - `ZO_GOOGLE_ALLOWED_DOMAINS` — домены, которым разрешён вход (если задано, проверяется при каждом входе вместе с claim `hd`);
  - `ZO_GOOGLE_DEFAULT_ROLE` — только `viewer`, `editor` или `admin`;
  - `ZO_GOOGLE_DEFAULT_ORGS` — неизвестные организации пропускаются.
- Существующие аккаунты не меняются, пароль случайный и не логируется, параллельные первые входы создают один аккаунт.

## 4. Встроенные роли и доступ Viewer (OSS-сборка)

В OSS-сборке нет OpenFGA, поэтому всё разграничение держится на коде форка.

- Роли Admin/Editor/Viewer/User сохраняются как есть (upstream в OSS превращал всех в Admin): `src/config/src/meta/user.rs`, `src/common/src/meta/user.rs`, `src/core/src/users.rs`.
- `src/core/src/authz.rs`, `check_permissions` для OSS: Viewer может любой GET, кроме `/{org_id}/passcode` и `/{org_id}/rumtoken`; POST — только по allowlist чтения/запросов. Остальные роли проходят.
- `src/core/src/viewer_mutation_routes.txt` — инвентаризация мутирующих маршрутов из OpenAPI для тестов.
- Роль User — только логин, всё остальное закрыто. Повышение роли через Editor запрещено.
- Фронт: `web/src/composables/useBuiltInRole.ts` (`isViewer`, `builtInRoleCanMutate`).

**Важно:** в OSS роль `ServiceAccount` получает полный доступ (как Admin); `post_user` принимает `ServiceAccount` (`399c1de69`).

**Что искать нового в upstream:** новые GET-ручки, которые отдают секреты (токены, пароли, URL с ключами, заголовки авторизации). Они автоматически станут доступны Viewer. Каждую такую ручку нужно закрыть через `require_credential_access` или маскировать для Viewer (см. раздел 5).

```bash
git diff 29cfe5898 upstream/main -- 'src/api/**/request/**' | grep -E '^\+.*(get|GET).*fn |^\+.*#\[utoipa::path' | head -50
```

## 5. Секреты не утекают Viewer (`9fed59e22`)

- `src/api/management/src/request/organization/mod.rs`:
  - `require_credential_access` — пускает только Admin/Root;
  - `can_read_credentials` — false для Viewer и User.
- **Synthetics:** `src/api/management/src/request/synthetics/mod.rs`
  - `list_agent_tokens`, `create_agent_token`, `rotate_agent_token`, `set_agent_token_enabled` — только Admin/Root;
  - `get_synthetic` — 403 для Viewer в OSS (ответ содержит расшифрованные пароли, Bearer, секретные переменные, cookies, SSH-ключи).
- **Alert destinations:** `src/api/management/src/models/destinations.rs` (`Destination::redact_secrets`) и `src/api/management/src/request/alerts/destinations.rs` (`get_destination`, `list_destinations`). Viewer видит от URL только origin, без `headers`, `metadata` и `slack_app.previous_webhook`.
- Не закрыто (утечка только если пользователи сами положили туда секреты): KV `GET /{org_id}/kv[/{key}]`, URL источников в `GET /{org_id}/enrichment_tables/status`, `GET /{org_id}/synthetics/{id}/artifact` (`trace.zip`).

**При слиянии:** если upstream поменял сигнатуры этих ручек, добавил поля в `Destination` или новые поля с секретами в synthetics — перепроверить, что маскирование их покрывает. Новое поле с секретом в `Destination` нужно очищать в `redact_secrets`.

## 6. MCP для всех ролей, включая Viewer (`d811899c5`, `d076c3639`, `f46f20e1b`)

- `src/core/src/mcp_credentials.rs`: отдельный токен `o2mcp.` на пользователя и организацию, срок `ZO_MCP_CREDENTIAL_LIFETIME_DAYS` (по умолчанию 183 дня), хранится только хеш.
- Токен ограничен read-only allowlist `READ_GET_ROUTES` / `READ_POST_ROUTES`. Новые маршруты upstream туда не попадают автоматически — так задумано.
- MCP-инструменты проксируют HTTP с `Authorization` вызывающего, поэтому ограничения маршрутов действуют и через MCP.
- Фронт: `web/src/composables/useMcpCredential.ts`, `web/src/components/ingestion/ai/McpServerCard.vue`.
- Поддерживаемые версии MCP-протокола: `2025-11-25`, `2026-07-28` (заголовок `MCP-Protocol-Version`).

**Проверить:** если upstream меняет MCP-хендлер (`src/api/http/src/handler/http/request/mcp/mod.rs`) или авторизацию (`src/api/common/src/auth/validator.rs`), Bearer `o2mcp.` должен по-прежнему проходить во внутренние вызовы и не давать записи.

## 7. Роутер: 404 вместо 401 для несуществующих путей (`9fed59e22`)

`src/api/http/src/handler/http/router/mod.rs`:

- `auth_middleware` возвращает 404, если у запроса нет `MatchedPath` (иначе префикс пути принимался за org, и Viewer видел 401 и выкидывался на логин);
- `local_routes()` имеет `.fallback(|| async { StatusCode::NOT_FOUND })`;
- тест `unrouted_api_paths_are_404_before_authentication`.

## 8. Скрытие enterprise-интерфейса

Сделано в коммитах Codex и `9fed59e22`.

- Убраны кнопка Enterprise upgrade в шапке, заблокированные enterprise-пункты в главном меню, вложенных меню и `SectionRail` (Settings, IAM).
- Скрыты Service Graph, Patterns в логах, Scheduled Search, вкладки корреляции, Alert Insights, Agent mode, AI-кнопка в шапке.
- **Главная:** вкладка Overview только в enterprise/cloud (`web/src/views/HomeView.vue`, `if (isEnterpriseOrCloud)`).
- **Диалог сервисного аккаунта:** выбор ролей и групп и кнопка «New role» показываются только при `rbacAccess.allowed` (`web/src/components/iam/serviceAccounts/AddServiceAccount.vue`).

**Что искать нового в upstream:** новые пункты меню и вкладки с `useLockedAffordance`, `useEnterpriseUpgradeDialog`, `config.isEnterprise`, «Get Enterprise». В OSS они должны быть скрыты, а не заблокированы с предложением купить.

```bash
git diff 29cfe5898 upstream/main -- web/src | grep -E '^\+.*(useLockedAffordance|useEnterpriseUpgradeDialog|isEnterprise)' | head -40
```

## 9. IAM для Viewer (`9fed59e22`)

- `web/src/views/IdentityAccessManagement.vue`: Users, Service Accounts, Ingestion Tokens, Synthetics Tokens скрыты для Viewer; корень IAM у Viewer ведёт на `mcpServer`.
- `web/src/composables/shared/useEnterpriseRoutes.ts`: `viewerHiddenGuard` редиректит Viewer на `mcpServer` с `users`, `serviceAccounts`, `ingestionTokens`, `syntheticsTokens`.
- `web/src/layouts/MainLayout.vue`: в списке скрытых для Viewer пунктов меню нет `iam` — он нужен для MCP. Список: `["ingestion", "settings", "pipelines", "functions"]`.

**Проверить:** если upstream добавит в IAM новый раздел с секретами, его нужно скрыть для Viewer и в `IdentityAccessManagement.vue`, и guard'ом маршрута.

## 10. Шрифт и брендинг

- Шрифт NotoSans локально: `web/src/styles/fonts/NotoSans-*.ttf`, `NotoSans-OFL.txt`, объявления в `web/src/lib/styles/tokens/base.css`, копирование лицензии в `web/vite.config.ts`. Geist Sans удалён, Geist Mono остался.
- Логотип HT: `web/src/assets/images/common/openobserve_latest_{light,dark}_2.svg`, alt-текст.

**При слиянии:** если upstream перерисует логотипы или сменит шрифтовой стек — вернуть наши.

## 11. Не код, но важно для эксплуатации

- Падение `MemoryTableOverflowError` на RC: в коде не исправлено, обходится переменными `ZO_MEM_TABLE_MAX_SIZE=1536`, `ZO_MAX_FILE_SIZE_IN_MEMORY=128`, `ZO_MAX_FILE_RETENTION_TIME=300` и лимитом памяти 4Gi. Если upstream поменяет дефолты memtable — пересмотреть эти значения.
- Сборка образа: release-бинарник для `x86_64-unknown-linux-gnu`, собирается в контейнере `o2-xbuild:amd64`, плюс `web/dist`. После коммита обновить время изменения `src/config/build.rs`: он перезапускается только при своём изменении, иначе в бинарнике останется старый `commit_hash`, а по нему фронт решает, что вкладку надо перезагрузить.
- Известный падающий тест, не связанный с форком: `web/src/composables/shared/router.spec.ts` («exactly these 10 parentRoutes»).

## Проверки после слияния

```bash
# Rust
cargo fmt --all
cargo clippy --workspace --all-targets -- -W clippy::too_many_lines -W clippy::cognitive_complexity -W clippy::excessive_nesting -D warnings
cargo test -p openobserve-core authz
cargo test -p openobserve-core mcp_credentials
cargo test -p openobserve-api-management destination
cargo test -p openobserve-api-management google
cargo test -p openobserve-api-http unrouted_api_paths

# Frontend (из web/)
npm run format:check
NODE_OPTIONS=--max-old-space-size=12288 npm run type-check:app
npx vitest run src/views/IdentityAccessManagement.spec.ts src/components/iam/serviceAccounts src/layouts src/composables/useBuiltInRole.spec.ts src/views/GoogleCallback.spec.ts

# Ничего лишнего не вернулось
ls .github/workflows 2>/dev/null
grep -rnE 'reo\.dev|posthog|initBrowserRum|product_analytics|WebinarBanner' web/src src | grep -v spec
```

Живая проверка на запущенном сервере, под Viewer:

- [ ] `GET /api/{org}/synthetics/agent-tokens` → 403
- [ ] `GET /api/{org}/synthetics/{id}` → 403
- [ ] `GET /api/{org}/alerts/destinations` → `url` только origin, без `headers`
- [ ] `GET /api/{org}/passcode`, `/rumtoken`, ingestion tokens → 403
- [ ] `GET /api/{org}/no_such_route` → 404, а не 401
- [ ] В UI нет Users / Service Accounts / Ingestion Tokens / Synthetics Tokens, IAM открывается на MCP
- [ ] MCP: выпуск токена, `initialize`, `tools/list`, `StreamList`, `SearchSQL` работают; мутации и `ListDestinations` через `o2mcp.` дают 403
- [ ] Под Root destinations и synthetics отдаются полностью
- [ ] Google-вход и автосоздание пользователя с ролью из `ZO_GOOGLE_DEFAULT_ROLE`
- [ ] На главной нет вкладки Overview; в диалоге сервисного аккаунта нет выбора роли и кнопки «New role»

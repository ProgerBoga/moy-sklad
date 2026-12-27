# «Мой склад» · ER-диаграмма и словарь данных

[Архитектура](ARCHITECTURE.md) · [API](API_CONTRACTS.md) · [Операции и пример](BUSINESS_PROCESSES.md#example)

Одна база PostgreSQL для одного склада. Ниже показан путь от заказа к товарному и денежному факту. На обзорной схеме опущены поперечные связи, для чтения всех ключей служат пять фрагментов одной ER-модели. Повторяющееся имя во фрагментах означает одну таблицу.

![Обзор связей заказов, остатков, документов, долгов и платежей](ER_OVERVIEW.svg)

### Обозначения

- В каждой таблице есть первичный ключ `id` типа UUID. Каждая линия Mermaid подписана именем внешнего ключа в правой таблице и ведёт к `id` левой. Две черты означают ровно одну запись, кружок с чертой — ноль или одну, кружок с разветвлением — ноль или много. Более строгие требования к проведённым записям указаны отдельно.
- `?` означает допустимое отсутствие значения, `U` — уникальность. Удаление связанных фактов запрещено. Справочники архивируются, учётные записи блокируются. Время хранится как `timestamptz`, момент учёта задаёт сервер. Вводимая дата платежа хранится отдельно от времени регистрации.
- `version` — возрастающий номер версии агрегата. Изменение строки заказа меняет версию заказа. Количества — целые единицы по D2, суммы с суффиксом `_minor` — целые минимальные денежные единицы в `bigint`. Цена и итог проверяются до записи. Для валюты с двумя знаками 100,00 передаётся как 10000.
- Снимки реквизитов и ограниченное описание предложенной поправки могут храниться в JSONB с версией формата. Остатки, ссылки на основания и суммы остаются типизированными полями. Для вспомогательных ссылок `object_type/object_id`, `target_type/target_id` и `result_ref` приложение проверяет допустимый тип и наличие цели. Они не заменяют внешние ключи учёта.

## Пользователи и доступ

```mermaid
erDiagram
    app_user ||--o{ user_session : "user_id"
    app_user ||--o{ activation : "user_id"
    app_user |o--o{ task : "assignee_id"
    app_user ||--o{ task : "created_by"
    trade_order |o--o{ task : "order_id"
    stock_count |o--o{ task : "count_id"
    delivery |o--o{ task : "delivery_id"
    customer_return |o--o{ task : "return_id"
    document |o--o{ task : "shipment_id"
    task ||--o{ task_history : "task_id"
    app_user ||--o{ task_history : "actor_id"
    app_user |o--o{ task_history : "assignee_id"
    business_event |o--o{ task_history : "event_id"
    app_user ||--o{ alert : "user_id"
```

| Таблица | Основные поля помимо id | Назначение и ограничения |
| --- | --- | --- |
| `app_user` | `login_key U`, `display_name`, `role`, `state`, `password_hash`, `mfa_ref?`, `auth_epoch`, `version` | Личная учётная запись. Роль owner или worker. Нельзя отключить последнего активного владельца. |
| `user_session` | `user_id`, `token_hash U`, `csrf_hash`, `auth_epoch`, `created_at`, `expires_at`, `revoked_at?` | Сырой ключ остаётся у браузера. Любой отзыв проверяется до повторной выдачи данных. |
| `activation` | `user_id`, `purpose`, `token_hash U`, `expires_at`, `used_at?` | Однократная активация или восстановление. Истечение и отзыв не удаляют историю. |
| `task` | `assignee_id?`, `created_by`, `action`, `order_id?`, `count_id?`, `delivery_id?`, `return_id?`, `shipment_id?`, `status`, `due_at`, `note?`, `version` | Один допустимый объект и вид поручения. Один активный исполнитель. После отзыва ответственный может временно отсутствовать до переназначения. |
| `task_history` | `task_id`, `actor_id`, `assignee_id?`, `status`, `at`, `reason?`, `event_id?` | Хронология назначения, препятствий, решения и результата. |
| `alert` | `user_id`, `reason`, `object_type`, `object_id`, `opened_at`, `read_at?`, `resolved_at?` | Частичная уникальность по получателю, причине и объекту для незакрытых сигналов. |

## Справочники и заказы

```mermaid
erDiagram
    warehouse_settings
    category ||--o{ product : "category_id"
    party ||--o{ trade_order : "party_id"
    trade_order ||--o{ order_line : "order_id"
    product ||--o{ order_line : "product_id"
```

| Таблица | Основные поля помимо id | Назначение и ограничения |
| --- | --- | --- |
| `warehouse_settings` | `singleton U`, `name`, `timezone`, `currency`, `amount_scale`, `cutover_at` | Одна запись с ограничением singleton = true. Единая учётная валюта и дата начала. |
| `category` | `name_key U`, `title`, `archived_at?`, `version` | Плоский справочник MVP. |
| `product` | `category_id`, `sku_key U`, `title`, `unit`, `suggested_price_minor?`, `archived_at?`, `version` | Нормализованный артикул уникален и в архиве. Единица неизменна после использования. |
| `party` | `name`, `customer`, `supplier`, `contact?`, `details?`, `archived_at?`, `version` | Хотя бы один признак роли. Имя не уникально. Контакт выдаётся только по назначению. |
| `trade_order` | `kind`, `number U`, `party_id`, `state`, `ordered_at`, `due_at`, `payment_due_at`, `fulfillment?`, `destination?`, `version` | purchase или sale. Для доставки нужен адрес. Закрытие количества независимо от расчётов. |
| `order_line` | `order_id`, `line_no`, `product_id`, `qty`, `unit_price_minor`, `cancelled_qty`, `fulfilled_qty` | Уникально по заказу и номеру строки. Открыто = qty − cancelled_qty − fulfilled_qty ≥ 0. Цена фиксируется при подтверждении. |

## Склад и исполнение

```mermaid
erDiagram
    product ||--|| stock_balance : "product_id"
    order_line ||--o| reservation : "order_line_id"
    business_event ||--o{ stock_entry : "event_id"
    product ||--o{ stock_entry : "product_id"
    order_line |o--o{ stock_entry : "order_line_id"
    app_user ||--o{ stock_count : "started_by"
    app_user |o--o{ stock_count : "approved_by"
    stock_count ||--o{ count_line : "count_id"
    product ||--o{ count_line : "product_id"
    document ||--o{ customer_return : "shipment_id"
    app_user ||--o{ customer_return : "requested_by"
    app_user |o--o{ customer_return : "decision_by"
    customer_return ||--o{ return_line : "return_id"
    document_line ||--o{ return_line : "shipment_line_id"
    document ||--o| delivery : "shipment_id"
    delivery ||--o{ delivery_event : "delivery_id"
    business_event ||--o| delivery_event : "event_id"
```

| Таблица | Основные поля помимо id | Назначение и ограничения |
| --- | --- | --- |
| `stock_balance` | `product_id U`, `on_hand`, `isolated`, `reserved`, `hold`, `version` | Одна строка на товар создаётся вместе с карточкой. Доступно вычисляется при чтении. hold блокирует расход при конфликте. |
| `reservation` | `order_line_id U`, `reserved_qty`, `picked_qty`, `version` | Только строка продажи. После полного исполнения сохраняется с нулевыми значениями. |
| `stock_entry` | `event_id`, `line_no`, `product_id`, `order_line_id?`, `delta_hand`, `delta_isolated`, `delta_reserved`, `delta_picked` | Неизменяемые дельты. Уникально по событию и номеру. Резерв и подбор не меняют физический запас. |
| `stock_count` | `number U`, `state`, `started_by`, `approved_by?`, `version` | Срез, ввод, конфликт, утверждение или отмена. Решение владельца ссылается на факт. |
| `count_line` | `count_id`, `product_id`, `expected_version`, `expected_hand`, `expected_isolated`, `actual_good?`, `actual_isolated?`, `closed_at?` | Уникально по ведомости и товару. Частичный уникальный индекс по товару при closed_at IS NULL. |
| `customer_return` | `shipment_id`, `state`, `requested_by`, `decision_by?`, `reason`, `version` | Ссылка на документ выдачи. До подтверждения количество отделено физически и исключено из среза. |
| `return_line` | `return_id`, `shipment_line_id`, `qty`, `released_qty`, `written_off_qty`, `state` | Строка той же выдачи. Сумма решений по осмотру не больше принятого. Строка возврата уникальна внутри заявки по исходной строке. |
| `delivery` | `shipment_id U`, `method`, `due_at`, `contact?`, `address?`, `state`, `version` | Одна передача на отгрузку. Для самовывоза сразу вручено. Смена статуса не меняет запас. |
| `delivery_event` | `delivery_id`, `event_id U`, `state`, `at`, `reason?` | События вручения, срыва и повторной попытки. |

## Факты, документы и контроль

```mermaid
erDiagram
    app_user ||--o{ request_log : "actor_id"
    task |o--o{ request_log : "task_id"
    request_log ||--o{ business_event : "request_id"
    app_user ||--o{ business_event : "actor_id"
    trade_order |o--o{ business_event : "order_id"
    business_event |o--o{ business_event : "correction_of"
    business_event ||--o| document : "event_id"
    document |o--o{ document : "original_id"
    document ||--o{ document_line : "document_id"
    product |o--o{ document_line : "product_id"
    order_line |o--o{ document_line : "order_line_id"
    document_line |o--o{ document_line : "source_line_id"
    business_event ||--o{ change_request : "target_event_id"
    app_user ||--o{ change_request : "author_id"
    app_user |o--o{ change_request : "resolved_by"
    business_event |o--o{ change_request : "result_event_id"
    app_user |o--o{ audit_entry : "actor_id"
    request_log |o--o{ audit_entry : "request_id"
    business_event ||--o{ outbox : "event_id"
```

| Таблица | Основные поля помимо id | Назначение и ограничения |
| --- | --- | --- |
| `request_log` | `actor_id`, `key`, `operation`, `task_id?`, `fingerprint`, `result_ref`, `result_version`, `committed_at` | Уникальность (actor_id, key). Хранит ссылку на результат и отпечаток команды, без персональных ответов. Записывается при успехе в той же транзакции. |
| `business_event` | `request_id`, `ordinal`, `kind`, `actor_id`, `occurred_at`, `order_id?`, `correction_of?`, `reason?` | Уникально по запросу и ordinal. Общий идентификатор факта для всех регистров. При исправлении ссылка на старый факт. |
| `document` | `event_id U`, `number U`, `kind`, `original_id?`, `issued_at`, `external_ref?`, `snapshot` | Первичное управленческое основание. Исторический снимок реквизитов. Исправление создаёт отдельный документ. |
| `document_line` | `document_id`, `line_no`, `product_id?`, `order_line_id?`, `source_line_id?`, `qty?`, `amount_minor?`, `snapshot` | Уникально по документу и номеру. Исходная строка для возвратов и поправок. Снимок хранит цену и единицу. |
| `change_request` | `target_event_id`, `author_id`, `reason`, `proposed_change`, `state`, `resolved_by?`, `result_event_id?`, `version` | Запрос на исправление. Подтверждение заново проверяет права, документ, зависимые записи и возможность поправки. |
| `audit_entry` | `actor_id?`, `action`, `target_type`, `target_id?`, `request_id?`, `outcome`, `at`, `trace_id` | Зафиксированы выдача прав, отказ, просмотр экспорта и автор изменения. Без паролей, токенов и полного тела запроса. |
| `outbox` | `event_id`, `purpose`, `available_at`, `attempts`, `processed_at?` | Уникально по событию и назначению. Для повторяемых производных действий, например уведомления. |

## Расчёты и движение средств

```mermaid
erDiagram
    document ||--o| obligation : "source_document_id"
    party ||--o{ obligation : "party_id"
    obligation ||--o{ settlement_entry : "obligation_id"
    business_event ||--o{ settlement_entry : "event_id"
    payment_part |o--o| settlement_entry : "allocation_id"
    business_event ||--o| payment : "event_id"
    cash_account ||--o{ payment : "account_id"
    party |o--o{ payment : "party_id"
    payment |o--o| payment : "reverses_id"
    payment ||--o{ payment_part : "payment_id"
    obligation ||--o{ payment_part : "obligation_id"
```

| Таблица | Основные поля помимо id | Назначение и ограничения |
| --- | --- | --- |
| `cash_account` | `name U`, `currency`, `balance_minor`, `version` | Один остаток на счёт. Ввод стартовой суммы — отдельная запись в журнале. |
| `obligation` | `source_document_id U`, `party_id`, `side`, `due_at`, `outstanding_minor`, `version` | Открытая сумма по приёмке или выдаче. Положительная сумма в исходном направлении, отрицательная — в обратном. |
| `settlement_entry` | `obligation_id`, `event_id`, `delta_minor`, `allocation_id? U`, `kind` | Неизменяемые начисления, уменьшения долга, возвраты и исправления. Обязательство и событие образуют уникальную пару. |
| `payment` | `event_id U`, `account_id`, `party_id?`, `paid_at`, `direction`, `kind`, `amount_minor`, `external_ref`, `expense_category?`, `reverses_id? U` | Один факт движения денег. Сумма положительна, направление задаёт знак. Обязательна уникальная ссылка на перевод в пределах счёта. Полная отмена — одна встречная запись. |
| `payment_part` | `payment_id`, `obligation_id`, `amount_minor` | Уникально по платежу и обязательству. Сумма положительных частей равна сумме платежа для расчётов с контрагентом. Для прочих расходов и ввода денег частей нет. |

## Что проверяет база, а что проверяет операция

| Правило | Место проверки |
| --- | --- |
| Один склад, одна валюта | Единственная запись настроек при запуске. Для счетов допустима только указанная валюта. Изменение масштаба валюты после первого движения исключено |
| Товар | Строчные ограничения в БД для `on_hand ≥ isolated + reserved`, `isolated ≥ 0`, `reserved ≥ 0`, `0 ≤ picked_qty ≤ reserved_qty`. Приложение под блокировкой сверяет резерв с открытым количеством и суммой резервов по товару |
| Событие | Одно подтверждение может иметь несколько фактов. Каждое движение связано с конкретным событием. Отгрузка ссылается на заказ продажи, приёмка — на закупку. Строки принадлежат именно этому заказу и товару. Печать и повтор ответа не создают событие |
| Изоляция | Принятый возврат увеличивает наличие и изоляцию на одно количество. Заявка до решения не входит ни в одно из них. Проверка лимита суммирует только подтверждённые возвраты под блокировкой исходных строк |
| Деньги | Обязательство ведётся на документ, сторона и направление выводятся из него. Положительная часть распределения относится к одному обязательству. Все части по одной стороне и направлению сверяются в одной транзакции. Расход или начальная сумма не погашают долг |
| Исправление | Исходное событие неизменно. Новый факт с причиной и ссылкой формирует только разницу. При возврате переплаты не перезаписывается исходная сумма платежа |
| Производные значения | Для сверки суммировать дельты запаса, дельты обязательств и платежи с направлением. Проекции обновляются в той же транзакции. Расхождение требует разбирательства владельцем, автоматической замены истории нет |

### Индексы и изменения схемы

Кроме первичных и уникальных ключей нужны индексы по внешним ключам в направлениях поиска. Приоритетны журнал товара по `(product_id, event_id)`, события по `(occurred_at, id)`, открытые заказы по сроку и стороне, задолженности по `(party_id, due_at)` при ненулевом балансе, очередь исполнителя по `(assignee_id, status, due_at)` и необработанные события по `available_at`. Нужность дополнительных индексов проверяется на характерных объёмах.

Alembic ведёт одну последовательность ревизий для всех модулей. Порядок зависимостей — настройки и пользователи, справочники и заказы, запросы и события, документы и остатки, исполнения и обязательства, платежи, поручения и уведомления. Связи добавлять после создания обеих таблиц. Начальные остатки проводить отдельными операциями, не миграцией схемы. Применённые ревизии не переписывать. Для риска потери данных действуют [правила выпуска и восстановления](DEPLOYMENT.md).

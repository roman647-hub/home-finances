# Аналитический CSV 0.4.0

Локальная выгрузка по действию «Экспорт CSV» из выбранного периода вкладки «Отчеты». Файл — аналитическое представление, не резервная копия и не формат восстановления. Исходные SMS, изображения, коды доступа и полные банковские реквизиты не выгружаются. Универсальные примеры ниже синтетические.

## Версии и колонки

`csv_version=1`, `accounting_contract_version=2`. Контракт учета 2 уточняет E01–E14, mandatory/additional, необязательный источник, назначения накоплений и явно подтвержденное историческое финансирование. Номер схемы JSON от версии CSV не зависит. Расширение набора колонок в будущем требует новой версии CSV.

Фиксированный порядок 47 колонок:

```text
csv_version;accounting_contract_version;operation_id;allocation_id;event_id;date;time;currency;amount;amount_minor;expense_effect_minor;salary_effect_minor;bank_type;economic_type;category_id;category_name;category_revision;priority;regularity;personal;counterparty;account_kind;account_mask;account_id;funding_source_id;funding_source_label;funding_source_state;source_account_id;destination_account_id;direction;savings_purpose;savings_effect_minor;purpose;object;comment;classification_status;analytics_status;related_operation_ids;related_allocation_ids;is_fee;is_refund;decision_origin;rule_id;rule_version;funding_role;funding_purpose;funding_effect_minor
```

| Поля | Контракт |
|---|---|
| operation_id, allocation_id, event_id | Устойчивые ID владельца учета, составляющей и события. Текст, не порядковый номер строки |
| date, time, currency | Сохраненные календарные YYYY-MM-DD, HH:mm, RUB; без пересчета часового пояса |
| amount, amount_minor | Знаковая величина части в рублях с десятичной запятой и целых копейках. Минус только у подтвержденного связанного возврата |
| expense_effect_minor, salary_effect_minor | Целочисленные вклады в чистые расходы и зарплату; неприменимый вклад равен 0 |
| bank_type | payment, sbp_payment, transfer, incoming, withdrawal, debit |
| economic_type | expense, salary, internal_transfer, savings, capital_return, purchase_refund; unknown при отсутствии экономического решения |
| category_id, category_name, category_revision | E01–E14 либо SALARY; пустой ID для pending, not_applicable для прочих типов. Ревизия сохраняет различие старого общего E09 и нового транспорта; подпись старого E09 явно требует уточнения |
| priority | mandatory, additional, unknown, not_applicable. Старые priority/basic/nonessential сохраняются дословно, в новых группировках относятся к unknown и требуют явной переклассификации |
| regularity, personal | recurring/one_off/unknown/not_applicable; yes/no/unknown/not_applicable |
| counterparty, account_kind, account_mask, account_id | Контрагент, card/account/unknown, маска и однозначная подтвержденная локальная ссылка основного факта. При неоднозначности account_id пуст |
| funding_source_id, funding_source_label, funding_source_state | Необязательный источник и known/unknown/not_applicable. Отсутствие источника не ухудшает обязательную полноту |
| source_account_id, destination_account_id, direction | Явно выбранные стороны движения; in/out/unknown, без вывода из произвольной маски |
| savings_purpose, savings_effect_minor | investment/pension/insurance/unknown для накоплений; not_applicable иначе. Вклад подтвержденных перечислений, без оценки активов |
| purpose, object, comment | Необязательные тексты. Отсутствие = пустая ячейка |
| classification_status, analytics_status | confirmed/pending и complete/incomplete/not_applicable. Неполная аналитика не исключает подтвержденный расход |
| related_operation_ids, related_allocation_ids | Отсортированные JSON-массивы связанных ID внутри текстовой ячейки, без текущего ID части в related_allocation_ids |
| is_fee, is_refund | 0/1; самостоятельные части, не дополнительные строки поверх той же суммы |
| decision_origin, rule_id, rule_version | migration/manual/rule/restore и историческое основание. Отсутствующее правило — пустые ячейки |
| funding_role, funding_purpose, funding_effect_minor | fnb и personal/living/repair/other/unknown только при сохраненном подтвержденном снимке. Иначе not_applicable/not_applicable/0. Комиссии в финансирование не входят |

## Период, строки и сверка

Включительные календарные границы: день, месяц, год, диапазон; у всей истории границ нет. Неверный диапазон вызывает ошибку. Период, детали и CSV используют один снимок графа и `effectiveParts`. Одна учитываемая часть — одна строка. Подавленные плечи и подтверждающие платежи не создают повторных строк. Остатки pending выгружаются с явным статусом. Сортировка: дата, время, ID события, ID части.

Сумма expense_effect_minor = чистый расход. Группировки статей, приоритетности (с описанной трактовкой старых кодов), регулярности, личного признака — суммы тех же расходных вкладов. Личные расходы входят в общий итог. E09/E12/E13/E14 — промежуточный итог путешествий, не дополнительное слагаемое. При общем расходе <= 0 доли не вычисляются; при положительном итоге отрицательные и >100% не обрезаются.

Зарплата, накопления, финансирование — суммы своих отдельных вкладов. Нельзя складывать все amount_minor и называть результат общим доходом или расходом. Pending: число строк и сумма абсолютных amount_minor отдельно для in/out/unknown.

Полнота: положительные confirmed-части economic_type=expense, включая комиссии; возвраты исключены из числителя и знаменателя. Известные значения — mandatory/additional, recurring/one_off, yes/no. Для трех признаков отдельно и всех вместе сверяются количество/сумма известных и база. Нулевая база — «Нет данных». Источник, объект, назначение и комментарий в обязательную полноту не входят.

Возврат покупки прошлого месяца дает отрицательный расход на дату возврата, без зарплаты и без положительной базы полноты в новом месяце. Накопления отражают подтвержденные перечисления. ФНБ учитывается только после явного подтверждения, по сохраненному историческому снимку; смена роли счета не меняет прошлые итоги.

## Файл и защита текста

UTF-8 BOM, `;`, CRLF между записями, машинные заголовки без `sep=;` и итоговых строк. Текст заключен в двойные кавычки, внутренние кавычки удвоены; переносы внутри поля сохраняются. Рубли — 123,45; копейки — 12345. Числа создаются только из проверенных safe integers. Пустой период — BOM, заголовок и CRLF.

Все тексты недоверенные. Начальные TAB/CR/LF в исходном пробельном/управляющем префиксе заменяются видимыми `\t`, `\r`, `\n`. Если исходный текст после начальных пробелов/управляющих символов начинается с `=`, `+`, `-`, `@` или `＝`, `＋`, `－`, `＠`, перед экспортным текстом добавляется настоящий TAB внутри кавычек. Аналогично нейтрализуются начала http:, https:, file:, data:, www. Защита меняет только экспортное представление.

Примеры: `=1+1` → кавычки + TAB + `=1+1` + кавычки; начальный TAB перед обычным текстом → видимые символы `\t`. Числовой возврат -4,00 остается числом, без TAB. Никаких формул вида `="*9001"` для масок/ID. Анализатор должен учитывать документированный защитный TAB текстовых ячеек; исходные данные для восстановления находятся в JSON.

Excel: импортировать файл как UTF-8 с разделителем `;` и десятичной запятой, ID/маски — как текст. BOM не унифицирует региональные настройки. Автоматическая сверка независимым Python csv-парсером выполняется отдельно; фактическое открытие в настольном Excel и поведение стороннего повторного сохранения не подтверждены средой агента. После пересохранения редактором защита может измениться.

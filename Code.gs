/**
 * БРЕЙКИДС72 — посещаемость, дети и оплаты.
 * Скрипт живёт ВНУТРИ таблицы: Расширения → Apps Script.
 *
 * Порядок столбцов на листе филиала (строка 2 — заголовки):
 *   Имя · Баланс · [даты тренировок] · Посещений · Остаток · Группа ·
 *   Телефон 1 · Телефон 2 · Тип оплаты · Цена/визит · ID
 * Скрипт ищет столбцы ПО ЗАГОЛОВКАМ, поэтому их можно переставлять как удобно —
 * ничего не сломается. Меню «БРЕЙКИДС72 → Упорядочить столбцы» вернёт порядок выше.
 *
 * Формул в таблице нет: «Посещений» и «Остаток» считает скрипт — при правке руками
 * (onEdit) и при каждом открытии приложения.
 * Настройки (месяц, цены, филиалы, дни тренировок) — лист «Настройки» в этой же таблице.
 * Расписание ведущее: добавили день недели в «Настройках» — столбец с датой сам появится
 * в календаре (и в приложении), убрали — пустые столбцы этого дня уберутся,
 * а столбцы с отметками останутся.
 * Новый месяц: текущий лист уходит в архивную вкладку «<Филиал> — <Месяц>»,
 * рабочий лист очищается, остаток переносится в баланс. Файл и адрес сервера те же.
 *
 * Версия 2.4 — надёжные даты:
 *  • все даты и дни недели считаются в часовом поясе ТАБЛИЦЫ (раньше часть — в поясе скрипта,
 *    из-за чего даты могли съезжать на день, а месяц «Ноябрь» читался как «Октябрь»);
 *  • «Текущий месяц» хранится текстом — таблица больше не превращает его в дату;
 *  • столбцы дат нового месяца сразу получают формат dd.mm (раньше брали формат «Баланса»
 *    и переставали распознаваться как даты);
 *  • «Новый месяц» можно безопасно повторить после сбоя: архивы не перезаписываются,
 *    уже обработанные филиалы не обрабатываются второй раз;
 *  • после нового месяца и смены расписания календарь проверяется и чинится сам.
 *
 * Версия 2.5:
 *  • тренерский доступ: отдельный «Ключ тренера» (лист «Настройки»). По нему можно только
 *    получить список детей без денег и телефонов и ставить отметки за сегодня/вчера;
 *  • история прошлого месяца (из архива) — чтобы «ходят» и «давно не было» не обнулялись 1-го числа;
 *  • автоматические задачи: отметки «сделано» хранятся в свойствах документа.
 *
 * Версия 2.8:
 *  • отдельный журнал корректировок баланса с причиной, значениями до/после и защитой повторного запроса;
 *  • зачисление из заявки с первым платежом в одной серверной операции;
 *  • история операций объединяет оплаты и корректировки, не смешивая их финансовые итоги.
 *
 * Версия 2.7:
 *  • защита от повторной записи операций по requestId при сетевых таймаутах;
 *  • проверка повторного ID сверяет отпечаток действия и параметров;
 *  • сервер передаёт приложению текущую дату в часовом поясе таблицы (включая тренерский доступ);
 *  • удаление оплаты из журнала с безопасной проверкой записи и пересчётом баланса ребёнка.
 */

var VERSION = '2.8';
var ROLE = 'owner';          // кто прислал запрос: owner (ключ доступа) или coach (ключ тренера)
var COACH_BACK_DAYS = 1;    // тренер отмечает только сегодня и вчера

var SET_SHEET = 'Настройки';
var LOG_SHEET = 'Платежи';
var BALANCE_LOG_SHEET = 'Корректировки';
var LEAD_SHEET = 'Записались';
var LEAD_HEAD = ['Дата записи', 'Филиал', 'Имя', 'Телефон', 'Пробное занятие', 'Статус', 'Группа', 'Комментарий', 'ID', 'Возраст', 'Родитель', 'Источник'];
var LEAD_NEW = 'Записался';
var LEAD_DONE = 'Занимается';
var DATA_START = 3;
var MARK = '\u2713';   // галочка в ячейке вместо TRUE/FALSE

// ключ → заголовок в строке 2
var FIELDS = {
  name: 'Имя', balance: 'Баланс', visits: 'Посещений', remainder: 'Остаток',
  group: 'Группа', phone1: 'Телефон 1', phone2: 'Телефон 2',
  payType: 'Тип оплаты', price: 'Цена/визит', id: 'ID'
};
var HEAD_FIRST = ['name', 'balance'];                                            // до календаря
var HEAD_TAIL = ['visits', 'remainder', 'group', 'phone1', 'phone2', 'payType', 'price', 'id']; // после

var DEF_ADDR = {
  'Широтная 61а': 'г. Тюмень, ул. Широтная, 61а/1',
  'Жк Биография': 'г. Тюмень, п. Патрушева, ул. Трактовая, 137 — Соседский центр'
};
var DEF_TIME = {                                   // начало занятий — подставляется в форму записи
  'Широтная 61а': '12:00',
  'Жк Биография': '19:00'
};

var MONTHS_RU = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
var DOW_RU = ['ВС', 'ПН', 'ВТ', 'СР', 'ЧТ', 'ПТ', 'СБ'];

// ==================== МЕНЮ И ТРИГГЕР ====================

function onOpen() {
  SpreadsheetApp.getUi().createMenu('БРЕЙКИДС72')
    .addItem('Пересчитать посещения и остатки', 'menuRecalc_')
    .addItem('Починить таблицу (подписи столбцов)', 'menuRepair_')
    .addItem('Обновить календарь по расписанию', 'menuSyncDates_')
    .addItem('Очистить календарь от лишних записей', 'menuCleanCalendar_')
    .addItem('Упорядочить столбцы', 'menuReorder_')
    .addItem('Новый месяц', 'menuNewMonth_')
    .addItem('Показать / скрыть архивы', 'menuShowArchives_')
    .addItem('Обнулить балансы (месяц с нуля)', 'menuZeroBalances_')
    .addItem('Вернуть месяц из архива…', 'menuRestoreMonth_')
    .addItem('Удалить пустые архивы', 'menuCleanArchives_')
    .addToUi();
}

function menuRecalc_() {
  cfgDrop_();
  var cfg = config_();
  ensureAutoMonth_(); arrangeSheets_(cfg);
  var added = 0;
  cfg.branches.forEach(function (b) {
    var sh = branchSheet_(b.name);
    if (needsFix_(sh, b, cfg)) autoFix_(sh, b, cfg);
    added += syncDates_(sh, b.name, cfg, true); format_(sh, b.name, cfg); recalc_(sh);
  });
  SpreadsheetApp.getActive().toast(added ? 'Готово — пересчитано, календарь обновлён по расписанию' : 'Готово — пересчитано');
}

/** Календарь = расписание с листа «Настройки»: добавить недостающие дни, убрать лишние пустые. */
function menuSyncDates_() {
  var cfg = config_(), ui = SpreadsheetApp.getUi(), n = 0;
  var drop = ui.alert('Обновить календарь', 'Добавить недостающие дни по расписанию.\n\nПустые столбцы прежних дней будут удалены, а столбцы с отметками — скрыты, чтобы сохранить историю посещений.', ui.ButtonSet.YES_NO) === ui.Button.YES;
  if (drop && ui.alert('Удалить историю?', 'Удалить также скрытые столбцы со старыми отметками? Посещения в них и их вклад в расчёт баланса будут потеряны.', ui.ButtonSet.YES_NO) === ui.Button.YES) drop = 'all';
  cfg.branches.forEach(function (b) {
    var sh = branchSheet_(b.name);
    n += syncDates_(sh, b.name, cfg, drop);
    format_(sh, b.name, cfg); recalc_(sh);
  });
  SpreadsheetApp.getActive().toast(n ? 'Календарь обновлён, изменено столбцов: ' + n : 'Календарь уже совпадает с расписанием');
}

/** Убирает из календаря ВСЁ, кроме галочек (включая рукописные пометки). */
function menuCleanCalendar_() {
  var ui = SpreadsheetApp.getUi();
  if (ui.alert('Очистить календарь', 'В столбцах с датами останутся только галочки, любые другие записи будут удалены. Продолжить?', ui.ButtonSet.YES_NO) !== ui.Button.YES) return;
  var cfg = config_(), total = 0;
  cfg.branches.forEach(function (b) {
    var sh = branchSheet_(b.name);
    total += cleanCalendar_(sh, layout_(sh, cfg.month.year));
    format_(sh, b.name, cfg);
    recalc_(sh);
  });
  SpreadsheetApp.getActive().toast(total ? 'Удалено лишних записей в календаре: ' + total : 'В календаре только галочки — чистить нечего');
}

/** Стирает в столбцах дат всё, что не является отметкой. Возвращает число очищенных ячеек. */
function cleanCalendar_(sheet, L) {
  var lastRow = sheet.getLastRow(), n = lastRow - DATA_START + 1, cleaned = 0;
  if (n < 1) return 0;
  L.dates.forEach(function (dc) {
    var rg = sheet.getRange(DATA_START, dc.col, n, 1), vals = rg.getValues(), hit = false;
    var out = vals.map(function (r) {
      var v = r[0];
      if (isMark_(v)) { if (v !== MARK) hit = true; return [MARK]; }
      if (v === '' || v === null) return [''];
      hit = true; cleaned++; return [''];
    });
    if (hit) rg.setValues(out);
  });
  return cleaned;
}

function menuReorder_() {
  var cfg = config_();
  cfg.branches.forEach(function (b) { reorder_(branchSheet_(b.name), b.name, cfg); });
  SpreadsheetApp.getActive().toast('Столбцы упорядочены: имя, баланс, календарь, остальное');
}

function menuNewMonth_() {
  var ui = SpreadsheetApp.getUi();
  if (ui.alert('Новый месяц', 'Текущий месяц уйдёт в архивную вкладку, рабочие листы очистятся. Продолжить?', ui.ButtonSet.YES_NO) !== ui.Button.YES) return;
  var r = createNextMonthCopy_();
  SpreadsheetApp.getActive().toast('Начат месяц: ' + r.newName + (r.problems && r.problems.length ? ' — проверьте: ' + r.problems.join('; ') : ''));
}

/** Простой триггер — работает по последнему сохранённому коду, без публикации. */
function onEdit(e) {
  if (!e || !e.range || typeof e.range.getSheet!=='function') return;
  return withLock_(function(){return editSheet_(e);});
}
function editSheet_(e) {
  try {
    var sh = e.range.getSheet();
    if (sh.getName() === SET_SHEET) {                                 // правка расписания или месяца
      cfgDrop_();
      if (monthTransition_()) return;                                // идёт смена месяца — не мешаем
      var c = config_(true);
      if (c) {
        c.branches.forEach(function (b) {
          var s = SpreadsheetApp.getActive().getSheetByName(b.name);
          if (s && (syncDates_(s, b.name, c, true) || layout_(s, c.month.year).needFormat)) { format_(s, b.name, c); recalc_(s); }
        });
        try {
          var cache = CacheService.getDocumentCache();
          if (cache) { cache.put('schedule_sig', scheduleSignature_(c), 21600); cache.put('maint', '1', 120); }
        } catch (cacheErr) {}
      }
      return;
    }
    if (e.range.getLastRow() < DATA_START) return;
    if (txt_(sh.getRange(2, 1).getValue()) !== FIELDS.name) return;   // не лист филиала
    if (/ — /.test(sh.getName())) return;                             // архивная вкладка
    var L = layout_(sh, config_(true) ? config_(true).month.year : nowMonth_().year);
    var c1 = e.range.getColumn(), c2 = e.range.getLastColumn();
    if ((c1 === L.col.visits || c1 === L.col.remainder) && (c2 === L.col.visits || c2 === L.col.remainder)) return;
    recalc_(sh, e.range.getRow(), e.range.getLastRow());
  } catch (err) {}
}

// ==================== API ДЛЯ ПРИЛОЖЕНИЯ ====================

var ACTIONS = {
  getAppData: getAppData_, setAttendance: setAttendance_, addChild: addChild_, updateChild: updateChild_,
  addPayment: addPayment_, deletePayment: deletePayment_, adjustBalance: adjustBalance_, getPaymentLog: getPaymentLog_, createNextMonthCopy: createNextMonthCopy_,
  diagnose: diagnose_, getLeads: getLeads_, addLead: addLead_, updateLead: updateLead_,
  deleteLead: deleteLead_, convertLead: convertLead_, repairSheets: repairSheets_, moveChild: moveChild_,
  archives: archiveLabels_, restoreMonth: restoreMonth_, zeroBalances: zeroBalances_, submitLead: submitLead,
  enableAuto: function () { return { on: ensureAutoMonth_() }; }, setBranchDays: setBranchDays_,
  taskDone: taskDone_, resetCoachKey: resetCoachKey_
};
/** Что разрешено по ключу тренера. Всё остальное сервер отклоняет. */
var COACH_ACTIONS = { getAppData: 1, setAttendance: 1 };

function colLetter_(c) { var s = ''; while (c > 0) { var m = (c - 1) % 26; s = String.fromCharCode(65 + m) + s; c = (c - m - 1) / 26; } return s; }

/** Что скрипт видит в таблице — для проверки из приложения. */
function diagnose_() {
  var ss = SpreadsheetApp.getActive(), cfg = config_(), out = { month: cfg.month.label, sheets: [], branches: [], version: VERSION };
  try {
    out.tzSheet = tz_();
    out.tzScript = Session.getScriptTimeZone();
    out.today = todayIso_();
    out.transition = !!monthTransition_();
  } catch (eTz) {}
  ss.getSheets().forEach(function (s) { out.sheets.push(s.getName()); });
  cfg.branches.forEach(function (b) {
    var r = { name: b.name, days: b.days.map(function (d) { return DOW_RU[d]; }).join(' ') };
    try {
      var sh = branchSheet_(b.name), L = layout_(sh, cfg.month.year);
      var head = sh.getRange(2, 1, 1, Math.max(sh.getLastColumn(), 2)).getValues()[0], hs = [];
      head.forEach(function (v, i) {
        var t = isDate_(v) ? Utilities.formatDate(v, tz_(), 'dd.MM.yyyy') : txt_(v);
        if (t) hs.push(colLetter_(i + 1) + ': ' + t);
      });
      r.headers = hs;
      r.fields = [];
      Object.keys(FIELDS).forEach(function (k) { r.fields.push(FIELDS[k] + ' → ' + (L.col[k] ? colLetter_(L.col[k]) : 'НЕ НАЙДЕН')); });
      r.dates = L.dates.map(function (d) { return d.dow + ' ' + d.label; });
      r.rows = Math.max(sh.getLastRow() - DATA_START + 1, 0);
      r.issue = calendarIssue_(sh, b, cfg);
    } catch (e) { r.error = e.message; }
    out.branches.push(r);
  });
  return out;
}

/** Публичная страница записи: этот же адрес /exec, открытый в браузере. */
function doGet(e) {
  var src = (e && e.parameter && e.parameter.src) ? String(e.parameter.src).slice(0, 60) : '';
  var data;
  try { data = formData_(); } catch (err) { data = { month: '', branches: [] }; }
  var html = FORM_HTML
    .replace('/*DATA*/', JSON.stringify(data).replace(/</g,'\\u003c'))
    .replace('/*SRC*/', JSON.stringify(src).replace(/</g,'\\u003c'));
  return HtmlService.createHtmlOutput(html)
    .setTitle('CREW — запись на пробное занятие')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover');
}

var FORM_HTML = [
"<!doctype html>",
"<html lang=\"ru\">",
"<head>",
"<meta charset=\"utf-8\">",
"<meta name=\"viewport\" content=\"width=device-width, initial-scale=1, viewport-fit=cover\">",
"<meta name=\"theme-color\" content=\"#f4f6fa\">",
"<meta name=\"color-scheme\" content=\"light\">",
"<title>CREW — запись на пробное занятие</title>",
"<style>",
":root{--ink:#151b2b;--muted:#778398;--line:#e5eaf2;--paper:#fff;--canvas:#f4f6fa;--blue:#526dff;--blue-dark:#4058e8;--blue-soft:#eef1ff;--red:#c83d4d;--shadow:0 18px 50px rgba(26,39,70,.08)}",
"*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}",
"html{scroll-behavior:smooth}",
"body{margin:0;min-height:100vh;background:var(--canvas);color:var(--ink);font:15px/1.5 Inter,-apple-system,BlinkMacSystemFont,\"Segoe UI\",Roboto,Arial,sans-serif}",
"button,input,textarea{font:inherit}button{touch-action:manipulation}",
".page{width:min(1120px,calc(100% - 48px));margin:0 auto;padding:26px 0 34px}",
".topbar{display:flex;align-items:center;justify-content:space-between;margin-bottom:20px;padding:0 2px}",
".brand{display:flex;align-items:center;gap:12px;color:var(--ink)}",
".brand-name{font-size:27px;font-weight:950;letter-spacing:-1.7px;font-style:italic;line-height:1}",
".brand-mark{display:block;width:17px;height:24px;background:var(--blue);transform:skew(-26deg);border-radius:2px}",
".brand-caption{padding-left:12px;border-left:1px solid #dce2ec;color:#8792a5;font-size:9px;font-weight:800;line-height:1.4;letter-spacing:1.1px;text-transform:uppercase}",
".top-meta{color:#9aa4b5;font-size:10px;font-weight:800;letter-spacing:1.1px}",
".layout{display:grid;grid-template-columns:minmax(280px,.78fr) minmax(0,1.22fr);gap:18px;align-items:stretch}",
".hero{position:relative;overflow:hidden;display:flex;flex-direction:column;justify-content:space-between;min-height:600px;padding:34px 32px 26px;border-radius:27px;background:var(--ink);color:#fff;box-shadow:0 24px 60px rgba(18,27,48,.14);isolation:isolate}",
".hero:before,.hero:after{content:\"\";position:absolute;z-index:-1;pointer-events:none;transform:skew(-24deg)}",
".hero:before{width:145px;height:410px;right:-78px;top:105px;background:var(--blue)}",
".hero:after{width:46px;height:360px;right:38px;top:145px;background:#8796ff;opacity:.42}",
".hero-kicker{display:inline-flex;align-items:center;gap:9px;color:#aebaff;font-size:9px;font-weight:900;letter-spacing:1.35px;text-transform:uppercase}",
".live-dot{width:7px;height:7px;border-radius:50%;background:#8fa0ff;box-shadow:0 0 0 5px rgba(143,160,255,.13)}",
".hero h1{max-width:390px;margin:27px 0 12px;font-size:clamp(35px,4vw,50px);line-height:1.02;letter-spacing:-2.2px;font-weight:950}",
".hero h1 span{color:#91a0ff}",
".hero-desc{max-width:310px;margin:0;color:#c2c9d8;font-size:13px;line-height:1.65}",
".hero-bottom{position:relative;z-index:1;display:flex;justify-content:space-between;gap:12px;margin-top:35px;color:#8e99ad;font-size:9px;font-weight:800;letter-spacing:1.25px;text-transform:uppercase}",
".booking{min-width:0;display:flex;flex-direction:column;padding:29px 31px;background:var(--paper);border:1px solid #e8edf5;border-radius:27px;box-shadow:var(--shadow)}",
".booking-top{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:23px;padding-bottom:18px;border-bottom:1px solid var(--line)}",
".booking-label{color:var(--blue);font-size:9px;font-weight:900;letter-spacing:1.3px;text-transform:uppercase}",
".booking-top strong{color:#5b6780;font-size:10px;font-weight:850;white-space:nowrap}",
"#wizard{min-height:400px;display:flex;flex-direction:column;flex:1}",
".wizard-head{margin-bottom:24px}",
".step-meta{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px}",
".step-label{color:var(--blue);font-size:9px;font-weight:900;letter-spacing:1.2px;text-transform:uppercase}",
".step-count{color:#9aa4b5;font-size:10px;font-weight:750}",
".progress{height:5px;overflow:hidden;border-radius:99px;background:#edf0f6}",
".progress span{display:block;height:100%;border-radius:99px;background:var(--blue);transition:width .25s ease}",
".wizard-head h2{margin:20px 0 5px;font-size:27px;line-height:1.14;letter-spacing:-.9px}",
".wizard-head p{margin:0;color:var(--muted);font-size:12px}",
".step-body{flex:1;animation:appear .22s ease}",
"@keyframes appear{from{opacity:.3;transform:translateY(5px)}to{opacity:1;transform:none}}",
".fields-grid{display:grid;grid-template-columns:1.45fr .75fr;gap:12px}",
".field{min-width:0}",
".field label{display:block;margin:0 0 7px;color:#5c687d;font-size:11px;font-weight:800}",
".field input,.field textarea{display:block;width:100%;min-width:0;min-height:53px;padding:13px 15px;border:1px solid #dfe5ef;border-radius:14px;background:#fbfcfe;color:var(--ink);font-size:15px;outline:none;transition:border-color .18s,box-shadow .18s,background .18s}",
".field input::placeholder,.field textarea::placeholder{color:#a7b0bf}",
".field input:focus,.field textarea:focus{border-color:var(--blue);background:#fff;box-shadow:0 0 0 4px rgba(82,109,255,.10)}",
".field-hint{margin-top:7px;color:#9aa4b4;font-size:10px}",
".branch-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px}",
".branch-option{display:flex;flex-direction:column;align-items:stretch;gap:8px;min-width:0;min-height:100px;padding:13px;border:1px solid #e1e6ef;border-radius:15px;background:#fff;color:#3d4960;text-align:left;cursor:pointer;transition:.18s ease}",
".branch-option:hover{border-color:#b9c4ff;background:#fafbff}",
".branch-option.on{border-color:var(--blue);background:var(--blue-soft);color:#3149d2;box-shadow:inset 0 0 0 1px rgba(82,109,255,.08)}",
".branch-topline{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;font-weight:850;line-height:1.3}",
".branch-radio{flex:none;width:17px;height:17px;border:1.5px solid #c5ccda;border-radius:50%;background:#fff;position:relative}",
".branch-option.on .branch-radio{border-color:var(--blue)}",
".branch-option.on .branch-radio:after{content:\"\";position:absolute;inset:4px;border-radius:50%;background:var(--blue)}",
".branch-address{color:#8b96a8;font-size:10px;font-weight:500;line-height:1.45}",
".branch-option.on .branch-address{color:#6472bc}",
".selected-place{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:10px;padding:10px 12px;border-radius:12px;background:#f8f9fd}",
".selected-time{color:#64718a;font-size:10px;font-weight:750}",
".map-links{display:flex;gap:6px;flex:none}",
".map-link{padding:6px 8px;border:1px solid #e1e6ef;border-radius:8px;background:#fff;color:#657188;text-decoration:none;font-size:9px;font-weight:800;white-space:nowrap}",
".map-link:hover{border-color:#b9c4ff;color:var(--blue)}",
".field-title{margin:22px 0 9px;color:#5d6980;font-size:11px;font-weight:850}",
".days-grid{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:7px}",
".day-option{display:flex;min-width:0;flex-direction:column;align-items:center;justify-content:center;gap:2px;min-height:76px;padding:8px 3px;border:1px solid #e1e6ef;border-radius:13px;background:#fff;color:#47546a;cursor:pointer;transition:.18s ease}",
".day-option:hover{border-color:#b9c4ff;background:#fafbff}",
".day-option.on{border-color:var(--blue);background:var(--blue);color:#fff;box-shadow:0 7px 15px rgba(82,109,255,.18)}",
".day-number{font-size:21px;line-height:1;font-weight:900;letter-spacing:-.8px}",
".day-month{font-size:9px;font-weight:750;opacity:.72}",
".day-week{margin-top:3px;font-size:9px;font-weight:800;letter-spacing:.3px;text-transform:uppercase}",
".day-time{font-size:8px;opacity:.8}",
".day-option.on .day-month,.day-option.on .day-week,.day-option.on .day-time{color:#fff}",
".empty-days{padding:12px 13px;border:1px dashed #dce2ed;border-radius:12px;color:#7d899d;font-size:11px}",
".field-note{margin-top:9px;color:#929daf;font-size:10px}",
".contact-stack{display:grid;gap:14px;max-width:460px}",
".field textarea{min-height:72px;resize:vertical}",
".optional-details{margin-top:15px;border:1px solid #e7ebf2;border-radius:12px;background:#fbfcfe}",
".optional-details summary{padding:12px 14px;color:#68758b;font-size:11px;font-weight:800;cursor:pointer;list-style:none}",
".optional-details summary::-webkit-details-marker{display:none}",
".optional-details summary:after{content:\"+\";float:right;color:var(--blue);font-size:16px;line-height:12px}",
".optional-details[open] summary:after{content:\"−\"}",
".optional-details .field{padding:0 12px 12px}",
".price-card{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:20px;padding:15px 16px;border:1px solid #dfe5ff;border-radius:15px;background:#f6f7ff}",
".price-copy{min-width:0}",
".price-title{color:#263251;font-size:12px;font-weight:900}",
".price-sub{margin-top:3px;color:#77839c;font-size:10px;line-height:1.4}",
".price-value{flex:none;color:var(--blue);font-size:25px;font-weight:950;letter-spacing:-1px}",
".err{display:none;margin:0 0 13px;padding:11px 13px;border:1px solid #f4d1d6;border-radius:12px;background:#fff4f5;color:var(--red);font-size:12px;font-weight:650}",
".wizard-nav{display:flex;align-items:center;gap:10px;margin-top:25px;padding-top:17px;border-top:1px solid #edf0f5}",
".nav-back{flex:none;min-width:112px;min-height:51px;padding:12px 16px;border:1px solid #e0e5ef;border-radius:13px;background:#fff;color:#64718a;font-size:12px;font-weight:850;cursor:pointer}",
".nav-back:hover{background:#f8f9fc;border-color:#cbd3e1}",
".nav-back[hidden]{display:none}",
".nav-next{display:flex;align-items:center;justify-content:center;gap:9px;flex:1;min-height:53px;padding:13px 18px;border:0;border-radius:14px;background:var(--blue);color:#fff;font-size:13px;font-weight:900;cursor:pointer;box-shadow:0 9px 19px rgba(82,109,255,.20);transition:background .18s,transform .18s}",
".nav-next:hover{background:var(--blue-dark);transform:translateY(-1px)}",
".nav-next:disabled{opacity:.62;cursor:wait;transform:none}",
".nav-arrow{font-size:18px;font-weight:500}",
".privacy{margin:11px 0 0;color:#9aa4b4;font-size:9px;line-height:1.5;text-align:center}",
".success-wrap{display:grid;gap:12px;animation:appear .22s ease}",
".success-main{padding:27px 20px;border-radius:19px;background:var(--ink);color:#fff;text-align:center;position:relative;overflow:hidden}",
".success-main:after{content:\"\";position:absolute;width:110px;height:250px;right:-44px;top:-55px;background:var(--blue);transform:skew(-23deg);opacity:.85}",
".success-check{position:relative;z-index:1;display:grid;place-items:center;width:51px;height:51px;margin:0 auto 13px;border-radius:17px;background:rgba(255,255,255,.13);color:#aebaff;font-size:26px;font-weight:900}",
".success-label{position:relative;z-index:1;color:#aebaff;font-size:9px;font-weight:900;letter-spacing:1.3px}",
".success-main h2{position:relative;z-index:1;margin:8px 0;font-size:24px;letter-spacing:-.6px}",
".success-main p{position:relative;z-index:1;max-width:390px;margin:0 auto;color:#c5ccda;font-size:11px;line-height:1.6}",
".success-details{padding:16px 17px;border:1px solid var(--line);border-radius:16px;background:#fbfcfe}",
".success-row{display:flex;justify-content:space-between;gap:12px;padding:8px 0;border-bottom:1px solid #edf0f5;font-size:11px}",
".success-row:last-child{border-bottom:0}",
".success-row span{color:#8490a2}.success-row strong{text-align:right;color:#263149}",
".success-hint{margin:11px 0 0;color:#738096;font-size:10px;line-height:1.55}",
".footer{display:flex;justify-content:space-between;gap:12px;margin-top:15px;padding:0 3px;color:#9aa4b4;font-size:8px;font-weight:750;letter-spacing:.8px;text-transform:uppercase}",
"@media(max-width:900px){.page{width:min(680px,calc(100% - 32px));padding-top:18px}.layout{grid-template-columns:1fr}.hero{min-height:0;padding:25px 28px 20px}.hero:before{right:-90px;top:30px;height:270px;width:110px}.hero:after{right:23px;top:60px;height:240px;width:36px}.hero h1{max-width:580px;margin:16px 0 8px;font-size:39px}.hero-desc{max-width:500px}.hero-bottom{margin-top:20px}.booking{padding:25px 27px}.wizard-head h2{font-size:25px}}",
"@media(max-width:600px){body{font-size:14px}.page{width:100%;padding:11px 10px 20px}.topbar{margin:0 4px 11px}.brand-name{font-size:23px}.brand-mark{height:21px;width:15px}.brand-caption{font-size:7px;letter-spacing:.8px}.top-meta{display:none}.layout{gap:10px}.hero{padding:18px 18px 15px;border-radius:18px}.hero:before{right:-100px;top:15px;height:205px;width:91px}.hero:after{right:8px;top:38px;height:185px;width:29px}.hero-kicker{font-size:8px}.hero h1{max-width:310px;margin:12px 0 7px;font-size:29px;letter-spacing:-1.2px}.hero-desc{max-width:290px;font-size:11px;line-height:1.5}.hero-bottom{margin-top:13px;font-size:7px}.booking{padding:17px 15px;border-radius:18px}.booking-top{margin-bottom:17px;padding-bottom:13px}.booking-label{font-size:8px}.booking-top strong{font-size:9px}.wizard-head{margin-bottom:18px}.step-meta{margin-bottom:8px}.wizard-head h2{margin:16px 0 4px;font-size:23px}.wizard-head p{font-size:11px}.fields-grid{grid-template-columns:1fr;gap:12px}.field input,.field textarea{min-height:51px;padding:12px 13px;font-size:15px}.branch-grid{grid-template-columns:1fr}.branch-option{min-height:76px;padding:11px 12px;gap:6px}.branch-topline{font-size:12px}.branch-address{font-size:10px}.selected-place{align-items:flex-start;flex-direction:column;gap:8px}.map-links{padding-left:0}.field-title{margin-top:18px}.days-grid{grid-template-columns:repeat(3,minmax(0,1fr));gap:6px}.day-option{min-height:67px}.day-number{font-size:20px}.contact-stack{gap:12px}.price-card{margin-top:16px;padding:13px 14px}.price-value{font-size:23px}.wizard-nav{gap:8px;margin-top:20px;padding-top:14px}.nav-back{min-width:88px;min-height:49px;padding:10px 11px;font-size:11px}.nav-next{min-height:50px;font-size:12px}.privacy{font-size:8px}.footer{font-size:7px;margin-top:11px}.success-main{padding:23px 15px}.success-main h2{font-size:21px}}",
"@media(prefers-reduced-motion:reduce){*,*:before,*:after{scroll-behavior:auto!important;transition:none!important;animation:none!important}}",
"</style>",
"</head>",
"<body>",
"<div class=\"page\">",
"<header class=\"topbar\">",
"  <div class=\"brand\"><span class=\"brand-name\">CREW</span><span class=\"brand-mark\"></span><span class=\"brand-caption\">BREAKING KIDS<br>ТЮМЕНЬ</span></div>",
"  <div class=\"top-meta\">ДВИЖЕНИЕ · КОМАНДА · РОСТ</div>",
"</header>",
"<main class=\"layout\">",
"  <aside class=\"hero\">",
"    <div>",
"      <div class=\"hero-kicker\"><span class=\"live-dot\"></span> ПЕРВОЕ ЗАНЯТИЕ — ЗНАКОМСТВО</div>",
"      <h1>Твой первый шаг.<br><span>Твой ритм.</span></h1>",
"      <p class=\"hero-desc\">Брейк-данс для детей. Попробуйте тренировку и познакомьтесь с командой CREW.</p>",
"    </div>",
"    <div class=\"hero-bottom\"><span>CREW / BREAKING KIDS</span><span>ТЮМЕНЬ</span></div>",
"  </aside>",
"  <section class=\"booking\">",
"    <div class=\"booking-top\"><span class=\"booking-label\">ЗАПИСЬ НА ПРОБНОЕ</span><strong>ВСЕГО 3 ШАГА</strong></div>",
"    <div id=\"wizard\" aria-live=\"polite\"></div>",
"    <p class=\"privacy\">Контакты нужны только для подтверждения записи. Отправляя заявку, вы соглашаетесь на обработку данных.</p>",
"  </section>",
"</main>",
"<footer class=\"footer\"><span>CREW — ДВИЖЕНИЕ В ТВОЁМ РИТМЕ</span><span>ПЕРВОЕ ЗАНЯТИЕ</span></footer>",
"</div>",
"<script>",
"var D=/*DATA*/,SRC=/*SRC*/;",
"var st={step:1,b:0,day:\"\",busy:false,form:{name:\"\",age:\"\",phone:\"+7 \",parent:\"\",note:\"\"}};",
"if(!D||!Array.isArray(D.branches))D={branches:[],trialPrice:650};",
"function el(id){return document.getElementById(id);}",
"function esc(s){return String(s==null?\"\":s).replace(/[&<>\\\"]/g,function(c){return {\"&\":\"&amp;\",\"<\":\"&lt;\",\">\":\"&gt;\",\"\\\"\":\"&quot;\"}[c];});}",
"function price(){var p=Number(D.trialPrice);return isFinite(p)&&p>0?p:650;}",
"function money(){return Math.round(price()).toLocaleString(\"ru-RU\")+\" ₽\";}",
"function branches(){return D.branches||[];}",
"function selectedBranch(){return branches()[st.b]||{};}",
"function ylink(a){return \"https://yandex.ru/maps/?mode=search&text=\"+encodeURIComponent(a);}",
"function glink(a){return \"https://2gis.ru/tyumen/search/\"+encodeURIComponent(a);}",
"function mapLinksHtml(b){if(!b||!b.addr)return \"\";return '<div class=\"map-links\"><a class=\"map-link\" target=\"_blank\" rel=\"noopener\" href=\"'+ylink(b.addr)+'\">Яндекс Карты ↗</a><a class=\"map-link\" target=\"_blank\" rel=\"noopener\" href=\"'+glink(b.addr)+'\">2ГИС ↗</a></div>';}",
"function startAt(b){var m=String((b&&b.time)||\"\").match(/\\d{1,2}[:.]\\d{2}/);return m?m[0].replace(\".\",\":\"):\"\";}",
"function branchHtml(){if(!branches().length)return '<div class=\"empty-days\">Площадки пока не загружены. Мы уточним адрес по телефону.</div>';return branches().map(function(b,i){return '<button type=\"button\" class=\"branch-option'+(i===st.b?' on':'')+'\" data-b=\"'+i+'\" aria-pressed=\"'+(i===st.b?'true':'false')+'\"><span class=\"branch-topline\"><span>'+esc(b.name||\"Площадка\")+'</span><span class=\"branch-radio\" aria-hidden=\"true\"></span></span>'+(b.addr?'<span class=\"branch-address\">'+esc(b.addr)+'</span>':'')+'</button>';}).join(\"\");}",
"function selectedPlaceHtml(){var b=selectedBranch();if(!b.name&&!b.addr&&!b.time)return \"\";return '<div class=\"selected-place\"><span class=\"selected-time\">'+(b.time?'Обычно занятия: '+esc(b.time):'Выбранная площадка')+'</span>'+mapLinksHtml(b)+'</div>';}",
"function daysHtml(){var b=selectedBranch(),a=b.dates||[];if(!a.length)return '<div class=\"empty-days\">Доступные даты сейчас не указаны. Уточним удобный день по телефону.</div>';var s=startAt(b);return a.map(function(d){var p=String(d.label||\"\").split(\".\");return '<button type=\"button\" class=\"day-option'+(d.iso===st.day?' on':'')+'\" data-d=\"'+esc(d.iso)+'\" aria-pressed=\"'+(d.iso===st.day?'true':'false')+'\"><span class=\"day-number\">'+esc(p[0]||\"\")+'</span><span class=\"day-month\">'+esc(p[1]||\"\")+'</span><span class=\"day-week\">'+esc(d.dow||\"\")+'</span>'+(s?'<span class=\"day-time\">'+esc(s)+'</span>':'')+'</button>';}).join(\"\");}",
"function headHtml(){var titles={1:['Кого записываем?','Имя и возраст ребёнка'],2:['Где встретимся?','Выберите площадку и удобный день'],3:['Как с вами связаться?','Оставьте номер — подтвердим запись']};var t=titles[st.step];return '<div class=\"wizard-head\"><div class=\"step-meta\"><span class=\"step-label\">ШАГ '+st.step+' ИЗ 3</span><span class=\"step-count\">'+st.step+'/3</span></div><div class=\"progress\" aria-label=\"Прогресс заполнения\"><span style=\"width:'+(st.step*100/3)+'%\"></span></div><h2>'+t[0]+'</h2><p>'+t[1]+'</p></div>';}",
"function step1Html(){return '<div class=\"step-body\"><div class=\"fields-grid\"><div class=\"field\"><label for=\"name\">Имя ребёнка</label><input id=\"name\" autocomplete=\"off\" maxlength=\"80\" value=\"'+esc(st.form.name)+'\" placeholder=\"Например, Миша\"></div><div class=\"field\"><label for=\"age\">Возраст</label><input id=\"age\" inputmode=\"numeric\" maxlength=\"2\" value=\"'+esc(st.form.age)+'\" placeholder=\"7 лет\"></div></div></div>';}",
"function step2Html(){return '<div class=\"step-body\"><div class=\"field-title\" style=\"margin-top:0\">Площадка</div><div class=\"branch-grid\" id=\"branches\">'+branchHtml()+'</div><div id=\"selected-place\">'+selectedPlaceHtml()+'</div><div class=\"field-title\">Удобный день <span style=\"font-weight:500;color:#9aa4b4\">· можно выбрать позже</span></div><div class=\"days-grid\" id=\"days\">'+daysHtml()+'</div><div class=\"field-note\">Точное время мы подтвердим по телефону.</div></div>';}",
"function step3Html(){return '<div class=\"step-body\"><div class=\"contact-stack\"><div class=\"field\"><label for=\"phone\">Телефон родителя</label><input id=\"phone\" type=\"tel\" inputmode=\"tel\" autocomplete=\"tel\" value=\"'+esc(st.form.phone)+'\" placeholder=\"+7 900 000-00-00\"></div><div class=\"field\"><label for=\"parent\">Как к вам обращаться <span style=\"font-weight:500;color:#9aa4b4\">· необязательно</span></label><input id=\"parent\" autocomplete=\"name\" maxlength=\"80\" value=\"'+esc(st.form.parent)+'\" placeholder=\"Ваше имя\"></div></div><details class=\"optional-details\" '+(st.form.note?'open':'')+'><summary>Добавить комментарий · необязательно</summary><div class=\"field\"><textarea id=\"note\" maxlength=\"300\" placeholder=\"Например, есть ли опыт занятий\">'+esc(st.form.note)+'</textarea></div></details><div class=\"price-card\"><div class=\"price-copy\"><div class=\"price-title\">Пробное занятие</div><div class=\"price-sub\">Считается разовым занятием</div></div><div class=\"price-value\">'+money()+'</div></div></div>';}",
"function navHtml(){return '<div class=\"wizard-nav\"><button type=\"button\" class=\"nav-back\" id=\"back\" '+(st.step===1?'hidden':'')+'>← Назад</button><button type=\"button\" class=\"nav-next\" id=\"next\"><span>'+(st.step===3?'Отправить заявку':'Продолжить')+'</span><span class=\"nav-arrow\" aria-hidden=\"true\">→</span></button></div>';}",
"function draw(){var body=st.step===1?step1Html():(st.step===2?step2Html():step3Html());el(\"wizard\").innerHTML='<div class=\"err\" id=\"err\" role=\"alert\"></div>'+headHtml()+body+navHtml();if(st.step===1){el(\"name\").focus({preventScroll:true});}}",
"function capture(){['name','age','phone','parent','note'].forEach(function(k){var n=el(k);if(n)st.form[k]=n.value;});}",
"function fail(m){var e=el(\"err\");if(!e)return;e.textContent=m;e.style.display=\"block\";e.scrollIntoView({behavior:\"smooth\",block:\"nearest\"});}",
"function next(){if(st.busy)return;capture();var e=el(\"err\");if(e)e.style.display=\"none\";if(st.step===1&&!st.form.name.trim())return fail(\"Напишите имя ребёнка, пожалуйста.\");if(st.step===3)return send();if(st.step===2&&!branches().length)return fail(\"Не удалось загрузить площадки. Попробуйте обновить страницу.\");st.step++;draw();var box=el(\"wizard\");if(box)box.scrollIntoView({behavior:\"smooth\",block:\"start\"});}",
"function back(){if(st.step<=1||st.busy)return;capture();st.step--;draw();}",
"function fmtPhone(s){var d=String(s).replace(/\\D/g,\"\");if(!d)return \"+7 \";if(d.charAt(0)===\"7\"||d.charAt(0)===\"8\")d=d.slice(1);while(d.length>10&&(d.charAt(0)===\"7\"||d.charAt(0)===\"8\"))d=d.slice(1);d=d.slice(0,10);var o=\"+7\";if(d.length)o+=\" \"+d.slice(0,3);if(d.length>3)o+=\" \"+d.slice(3,6);if(d.length>6)o+=\"-\"+d.slice(6,8);if(d.length>8)o+=\"-\"+d.slice(8,10);return o;}",
"function send(){capture();if(st.form.phone.replace(/\\D/g,\"\").length<11)return fail(\"Проверьте номер телефона — нужны 10 цифр после +7.\");st.busy=true;var btn=el(\"next\");if(btn){btn.disabled=true;btn.innerHTML='<span>Отправляем…</span>';}google.script.run.withSuccessHandler(done).withFailureHandler(function(e){st.busy=false;var b=el(\"next\");if(b){b.disabled=false;b.innerHTML='<span>Отправить заявку</span><span class=\"nav-arrow\" aria-hidden=\"true\">→</span>';}fail(e&&e.message?e.message:\"Не получилось отправить заявку. Попробуйте ещё раз.\");}).submitLead({name:st.form.name,age:st.form.age,phone:st.form.phone,parent:st.form.parent,note:st.form.note,branch:(selectedBranch()||{}).name||\"\",trial:st.day,source:SRC});}",
"function done(r){var b=null;branches().forEach(function(x){if(x.name===((r&&r.branch)||\"\"))b=x;});b=b||selectedBranch()||{};var when=(r&&r.trial)?(r.trial.slice(8,10)+\".\"+r.trial.slice(5,7)):\"\";var sa=startAt(b);el(\"wizard\").innerHTML='<div class=\"success-wrap\"><div class=\"success-main\"><div class=\"success-check\">✓</div><div class=\"success-label\">ЗАЯВКА ОТПРАВЛЕНА</div><h2>До встречи в CREW!</h2><p>Мы получили заявку и свяжемся с вами, чтобы подтвердить пробное занятие'+(when?' на '+esc(when):'')+'.</p></div><div class=\"success-details\"><div class=\"success-row\"><span>Площадка</span><strong>'+esc(b.name||\"Уточним по телефону\")+'</strong></div>'+(when?'<div class=\"success-row\"><span>День и время</span><strong>'+esc(when)+(sa?' · '+esc(sa):'')+'</strong></div>':'')+'<div class=\"success-row\"><span>Пробное занятие</span><strong>'+money()+' · разовое</strong></div>'+(b.addr?'<div class=\"success-row\"><span>Адрес</span><strong>'+esc(b.addr)+'</strong></div>':'')+mapLinksHtml(b)+'<p class=\"success-hint\">Приходите за 10 минут до начала. Одежда — удобная спортивная, сменная обувь обязательна.</p></div></div>';var p=el(\"wizard\");if(p)p.scrollIntoView({behavior:\"smooth\",block:\"start\"});}",
"document.addEventListener(\"click\",function(e){var t=e.target;while(t&&t!==document.body){if(t.id===\"next\"){next();return;}if(t.id===\"back\"){back();return;}if(t.getAttribute&&t.getAttribute(\"data-b\")!==null){capture();st.b=Number(t.getAttribute(\"data-b\"));st.day=\"\";var bg=el(\"branches\");if(bg)bg.innerHTML=branchHtml();var sp=el(\"selected-place\");if(sp)sp.innerHTML=selectedPlaceHtml();var dg=el(\"days\");if(dg)dg.innerHTML=daysHtml();return;}if(t.getAttribute&&t.getAttribute(\"data-d\")!==null){var iso=t.getAttribute(\"data-d\");st.day=(st.day===iso?\"\":iso);var dg2=el(\"days\");if(dg2)dg2.innerHTML=daysHtml();return;}t=t.parentNode;}});",
"document.addEventListener(\"input\",function(e){var t=e.target;if(!t||!t.id)return;if(t.id===\"phone\")t.value=fmtPhone(t.value);if(Object.prototype.hasOwnProperty.call(st.form,t.id))st.form[t.id]=t.value;});",
"document.addEventListener(\"keydown\",function(e){if(e.key===\"Enter\"&&e.target&&e.target.tagName===\"INPUT\"&&e.target.id!==\"note\"){e.preventDefault();next();}});",
"draw();",
"</script>",
"</body>",
"</html>"
].join("\n");

/**
 * Защита от повторного выполнения запросов после таймаута/обрыва ответа.
 * Клиент передаёт один requestId при всех повторах одной операции.
 * Маркер хранится в ScriptProperties, а ScriptLock не допускает параллельной
 * обработки одинакового requestId. Сохраняем только отпечаток и факт выполнения,
 * а не полный ответ (ответ addChild может содержать весь список учеников).
 */
var IDEMPOTENT_ACTIONS = {
  setAttendance: 1, addPayment: 1, deletePayment: 1, adjustBalance: 1, updateChild: 1, addLead: 1,
  addChild: 1, moveChild: 1, deleteLead: 1, convertLead: 1
};
function requestFingerprint_(action, params) {
  var raw = JSON.stringify({ action: action, params: params || [] });
  return Utilities.base64EncodeWebSafe(
    Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, raw)
  ).replace(/=+$/g, '');
}
function pruneRequestMarkers_(props) {
  var all = props.getProperties(), entries = [];
  Object.keys(all).forEach(function (k) {
    if (k.indexOf('bk72_req_') !== 0) return;
    try { var v = JSON.parse(all[k]); entries.push({ key: k, t: Number(v.t) || 0 }); }
    catch (e) { entries.push({ key: k, t: 0 }); }
  });
  if (entries.length <= 450) return;
  entries.sort(function (a, b) { return a.t - b.t; });
  entries.slice(0, entries.length - 400).forEach(function (x) { props.deleteProperty(x.key); });
}

// Журнал добавляется отдельно. Существующие листы и их столбцы не перестраиваются.
function reserveOperation_(rid, hash) {
  var ss = SpreadsheetApp.getActive(), title = '_BK72_operations_v1';
  var sh = ss.getSheetByName(title);
  if (!sh) {
    sh = ss.insertSheet(title);
    sh.appendRow(['requestId','fingerprint','state','created']);
    SpreadsheetApp.flush();
  }
  if (sh.getRange(1,1,1,4).getValues()[0].join('|') !== 'requestId|fingerprint|state|created')
    throw new Error('Проверьте служебный журнал операций');
  var n = sh.getLastRow();
  var cell = n > 1 && sh.getRange(2,1,n-1,1).createTextFinder('id:'+rid).matchCase(true).matchEntireCell(true).findNext();
  if (cell) {
    var old = sh.getRange(cell.getRow(),2,1,2).getValues()[0];
    if (old[0] !== hash) throw new Error('Конфликт ID операции');
    if (old[1] !== 'done') throw new Error('Операция требует сверки. Не повторяйте платёж. ID '+rid);
    return null;
  }
  sh.appendRow(['id:'+rid,hash,'pending',new Date()]);
  SpreadsheetApp.flush();
  return sh.getRange(n+1,3);
}
function scope_(cfg) {
  return SpreadsheetApp.getActive().getId() + '/' + cfg.month.year + '/' + cfg.month.monthIdx;
}
function dispatch_(body) {
  var action = body.action, params = body.params || [], rid = txt_(body.requestId);
  if (typeof action !== 'string' || !Object.prototype.hasOwnProperty.call(ACTIONS,action) || !Array.isArray(params))
    throw new Error('Неизвестное действие');
  var fn = ACTIONS[action];
  if (action === 'submitLead') return {ok:true,result:fn(params[0])};
  CFG_CACHE = null;
  var cfg = config_(true, true);
  if (!cfg || !cfg.key || cfg.key === cfg.coachKey) throw new Error('Проверьте ключи в Настройках таблицы');
  if (txt_(body.key) === cfg.key) ROLE = 'owner';
  else if (cfg.coachKey && txt_(body.key) === cfg.coachKey) {
    ROLE = 'coach';
    if (!COACH_ACTIONS[action]) throw new Error('Для тренера доступны только отметки');
  } else return {ok:false,needKey:true,error:'Проверьте ключ доступа'};
  var read = ['getAppData','getPaymentLog','diagnose','getLeads','archives'].indexOf(action)>=0;
  if (action==='getAppData' && params[2]===true)
    return {ok:true,result:{scope:scope_(cfg),ssName:SpreadsheetApp.getActive().getName(),monthLabel:cfg.month.label,role:ROLE}};
  if (!read) {
    if (body.scope !== scope_(cfg)) throw new Error('Другая таблица или месяц. Обновите приложение и сверьте запись.');
    if (monthTransition_() && action !== 'createNextMonthCopy') throw new Error('Идёт смена месяца');
  }
  if (!IDEMPOTENT_ACTIONS[action]) return {ok:true,result:fn.apply(null,params)};
  if (!/^[A-Za-z0-9_-]{8,120}$/.test(rid)) throw new Error('Обновите приложение. Нужен ID операции');
  var hash = requestFingerprint_(action,params);
  var props = PropertiesService.getScriptProperties(), key = 'bk72_req_'+rid, saved = props.getProperty(key);
  if (saved) {
    if (JSON.parse(saved).h !== hash) throw new Error('Конфликт ID операции');
    if(action==='adjustBalance') return {ok:true,result:fn.apply(null,params)};
    return {ok:true,result:{duplicate:true}};
  }
  var durable = ['addPayment','deletePayment','adjustBalance','convertLead','addChild'].indexOf(action)>=0;
  if (durable && (action==='addPayment'||action==='convertLead'||action==='addChild') &&
      (body.singlePrice!==cfg.single || body.abonPrice!==cfg.abon)) throw new Error('Тариф изменился. Проверьте сумму.');
  var marker = durable && reserveOperation_(rid,hash);
  if (durable && !marker) {
    if (action === 'adjustBalance') {
      var sh = branchSheet_(params[0]), layout = layout_(sh,cfg.month.year);
      return {ok:true,result:kidResult_(sh,layout,rowById_(sh,layout,params[1]))};
    }
    return {ok:true,result:{duplicate:true}};
  }
  var result = fn.apply(null,params);
  SpreadsheetApp.flush();
  if (durable) { marker.setValue('done'); SpreadsheetApp.flush(); }
  else {
    props.setProperty(key,JSON.stringify({h:hash,t:Date.now()}));
    try { pruneRequestMarkers_(props); } catch(ignore) {}
  }
  return {ok:true,result:result};
}
function doPost(e) {
  var out;
  try {
    var body = JSON.parse(e.postData.contents);
    out = withLock_(function(){ return dispatch_(body); });
  } catch(err) { out = {ok:false,error:String(err.message || err)}; }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

// ==================== ЛИСТ «НАСТРОЙКИ» ====================

var CFG_CACHE = null;
function cfgDrop_() { CFG_CACHE = null; try { var c = CacheService.getDocumentCache(); if (c) c.remove('cfg'); } catch (e) {} }

/** Распознаёт сокращения и полные русские названия дней недели в листе «Настройки». */
function parseDays_(value) {
  var tokens = String(value == null ? '' : value).toLowerCase().replace(/ё/g, 'е').split(/[^а-я0-9]+/);
  var out = [];
  function add(day) { if (out.indexOf(day) < 0) out.push(day); }
  tokens.forEach(function (t) {
    if (!t) return;
    if (t === 'вс' || /^воскрес/.test(t)) add(0);
    else if (t === 'пн' || /^понедельник/.test(t)) add(1);
    else if (t === 'вт' || /^вторник/.test(t)) add(2);
    else if (t === 'ср' || /^сред/.test(t)) add(3);
    else if (t === 'чт' || /^четверг/.test(t)) add(4);
    else if (t === 'пт' || /^пятниц/.test(t)) add(5);
    else if (t === 'сб' || /^суббот/.test(t)) add(6);
  });
  return out;
}

/** Стабильная подпись расписания для определения изменений настроек. */
function scheduleSignature_(cfg) {
  var branches = (cfg && cfg.branches ? cfg.branches : []).map(function (b) {
    var days = (b.days || []).map(function (d) { return Number(d); });
    days = days.filter(function (d, i) { return days.indexOf(d) === i; }).sort(function (a, c) { return a - c; });
    return { name: txt_(b.name), days: days };
  });
  branches.sort(function (a, b) { return a.name < b.name ? -1 : (a.name > b.name ? 1 : 0); });
  return JSON.stringify({
    month: cfg && cfg.month ? cfg.month.label : '',
    branches: branches
  });
}

function config_(noCreate, fresh) {
  if (CFG_CACHE) return CFG_CACHE;                       // в пределах одного запроса
  try {
    var cc = CacheService.getDocumentCache(), raw = !fresh && cc && cc.get('cfg');
    if (raw) { var o = JSON.parse(raw); o.month.first = new Date(o.month.first); return (CFG_CACHE = o); }
  } catch (e) {}
  var ss = SpreadsheetApp.getActive();
  var sh = ss.getSheetByName(SET_SHEET);
  if (!sh) { if (noCreate) return null; sh = createSettings_(ss); }
  var rows = sh.getRange(1, 1, Math.max(sh.getLastRow(), 1), 2).getValues();
  var cfg = { month: null, single: 650, abon: 500, carry: false, key: '', coachKey: '', branches: [], addr: {}, time: {} };   // carry: переносить ли остаток в новый месяц
  var hasCarry = false, hasKey = false, hasCoach = false;
  rows.forEach(function (r) {
    var k = txt_(r[0]).toLowerCase(), v = r[1];
    // Таблица любит превращать «Ноябрь 2026» в дату 01.11.2026 00:00. Месяц такой даты берём
    // в поясе ТАБЛИЦЫ: в поясе скрипта (часто Москва или Нью-Йорк) это ещё 31 октября.
    if (k === 'текущий месяц' && txt_(v)) cfg.month = month_(isDate_(v) ? MONTHS_RU[+Utilities.formatDate(v, tz_(), 'M') - 1] + ' ' + Utilities.formatDate(v, tz_(), 'yyyy') : v);
    else if (k.indexOf('разов') === 0) cfg.single = num_(v) || 650;
    else if (k.indexOf('абонемент') === 0) cfg.abon = num_(v) || 500;
    else if (k.indexOf('остаток при смене месяца') === 0) { cfg.carry = /перенос/i.test(txt_(v)); hasCarry = true; }
    else if (k.indexOf('ключ доступа') === 0) { cfg.key = txt_(v); hasKey = true; }
    else if (k.indexOf('ключ тренера') === 0) { cfg.coachKey = txt_(v); hasCoach = true; }
    else if (k.indexOf('адрес:') === 0) cfg.addr[txt_(r[0]).slice(6).trim()] = txt_(v);
    else if (k.indexOf('время:') === 0) cfg.time[txt_(r[0]).slice(6).trim()] = txt_(v);
    else if (k.indexOf('филиал:') === 0) {
      var branchName = txt_(r[0]).slice(7).trim();
      var rawDays = txt_(v);
      var days = parseDays_(rawDays);
      if (!days.length) {
        if (rawDays) throw new Error('Не удалось распознать дни занятий для филиала «' + branchName + '». Укажите сокращения (например, ПН, ВС) или полные названия (понедельник, воскресенье). Сейчас в настройке: «' + rawDays + '».');
        days = [6, 0]; // прежнее значение по умолчанию только для пустой ячейки
      }
      cfg.branches.push({ name: branchName, days: days });
    }
  });
  if (!hasCarry && !noCreate) sh.appendRow(['Остаток при смене месяца', 'сгорает']);   // параметр появится сам
  if (!hasKey && !noCreate) {                                    // ключ для приложения — чтобы данные детей не открывались по ссылке
    cfg.key = Utilities.getUuid().replace(/-/g, '').slice(0, 10);
    sh.appendRow(['Ключ доступа', cfg.key]);
  }
  if (!hasCoach && !noCreate) {                                  // ключ тренера: только отметки, без денег и телефонов
    cfg.coachKey = newKey_();
    sh.appendRow(['Ключ тренера', cfg.coachKey]);
  }
  if (!noCreate) cfg.branches.forEach(function (b) {                                   // адрес и время — тоже настройка
    if (cfg.addr[b.name] === undefined) { cfg.addr[b.name] = DEF_ADDR[b.name] || ''; sh.appendRow(['Адрес: ' + b.name, cfg.addr[b.name]]); }
    if (cfg.time[b.name] === undefined) { cfg.time[b.name] = DEF_TIME[b.name] || ''; sh.appendRow(['Время: ' + b.name, cfg.time[b.name]]); }
    else if (!cfg.time[b.name] && DEF_TIME[b.name]) {                                  // строка есть, но пустая — подставим начало занятий
      cfg.time[b.name] = DEF_TIME[b.name];
      var kk = ('время: ' + b.name).toLowerCase();
      for (var ri = 0; ri < rows.length; ri++) if (txt_(rows[ri][0]).toLowerCase() === kk) { sh.getRange(ri + 1, 2).setValue(cfg.time[b.name]); break; }
    }
  });
  cfg.branches.forEach(function (b) { b.addr = cfg.addr[b.name] || ''; b.time = cfg.time[b.name] || ''; });
  if (fresh && !cfg.month) throw new Error('Проверьте текущий месяц в Настройках');
  if (!cfg.month) cfg.month = month_('');
  CFG_CACHE = cfg;
  try { var c2 = CacheService.getDocumentCache(); if (c2) c2.put('cfg', JSON.stringify(cfg), 30); } catch (e) {}
  return cfg;
}

function newKey_() { return Utilities.getUuid().replace(/-/g, '').slice(0, 12); }

/** Новый ключ тренера: старая ссылка перестаёт работать. */
function resetCoachKey_() {
  return withLock_(function () {
    var sh = SpreadsheetApp.getActive().getSheetByName(SET_SHEET), key = newKey_(), row = 0;
    var rows = sh.getRange(1, 1, Math.max(sh.getLastRow(), 1), 1).getValues();
    rows.forEach(function (r, i) { if (txt_(r[0]).toLowerCase().indexOf('ключ тренера') === 0) row = i + 1; });
    if (row) sh.getRange(row, 2).setNumberFormat('@').setValue(key); else sh.appendRow(['Ключ тренера', key]);
    cfgDrop_();
    return { coachKey: key };
  });
}

/** Ключ доступа прямо из листа «Настройки» — на случай, если остальные настройки не читаются. */
function accessKey_() {
  try {
    var sh = SpreadsheetApp.getActive().getSheetByName(SET_SHEET);
    if (!sh) return '';
    var rows = sh.getRange(1, 1, Math.max(sh.getLastRow(), 1), 2).getValues();
    for (var i = 0; i < rows.length; i++) if (txt_(rows[i][0]).toLowerCase().indexOf('ключ доступа') === 0) return txt_(rows[i][1]);
  } catch (e) {}
  return '';
}

function createSettings_(ss) {
  var sh = ss.insertSheet(SET_SHEET, 0);
  var month = '';
  ss.getSheets().forEach(function (s) {
    if (month || txt_(s.getRange(2, 1).getValue()) !== FIELDS.name) return;
    var v = s.getRange(1, 2).getValue();
    month = isDate_(v) ? MONTHS_RU[+Utilities.formatDate(v, tz_(), 'M') - 1] + ' ' + Utilities.formatDate(v, tz_(), 'yyyy') : txt_(v);
  });
  if (!month) month = month_('').label;
  var rows = [['Параметр', 'Значение'], ['Текущий месяц', month], ['Разовое занятие, ₽', 650], ['Абонемент, ₽ за занятие', 500],
    ['Остаток при смене месяца', 'сгорает']];
  ss.getSheets().forEach(function (s) {
    if (txt_(s.getRange(2, 1).getValue()) !== FIELDS.name || / — /.test(s.getName())) return;
    var dows = [], lastCol = Math.max(s.getLastColumn(), 2);
    s.getRange(1, 1, 1, lastCol).getValues()[0].forEach(function (d) {
      d = txt_(d).toUpperCase();
      if (DOW_RU.indexOf(d) >= 0 && dows.indexOf(d) < 0) dows.push(d);
    });
    rows.push(['Филиал: ' + s.getName(), dows.length ? dows.join(', ') : 'СБ, ВС']);
  });
  sh.getRange(2, 2).setNumberFormat('@');                       // месяц — текстом, иначе станет датой
  sh.getRange(1, 1, rows.length, 2).setValues(rows);
  sh.getRange(1, 1, 1, 2).setFontWeight('bold').setBackground('#1f232b').setFontColor('#f5f2ea');
  sh.setColumnWidth(1, 270); sh.setColumnWidth(2, 170);
  sh.getRange(rows.length + 2, 1).setValue('Дни тренировок — через запятую: ПН, ВТ, СР, ЧТ, ПТ, СБ, ВС. Новый филиал: строка «Филиал: Название» + лист с тем же названием.');
  sh.getRange(rows.length + 3, 1).setValue('«Остаток при смене месяца»: «сгорает» — новый месяц у всех начинается с баланса 0; «переносится» — остаток становится балансом нового месяца.');
  return sh;
}

function setMonth_(label) {
  cfgDrop_();
  var ss = SpreadsheetApp.getActive();
  var sh = ss.getSheetByName(SET_SHEET) || createSettings_(ss);
  var rows = sh.getRange(1, 1, Math.max(sh.getLastRow(), 1), 1).getValues();
  for (var i = 0; i < rows.length; i++) {
    if (txt_(rows[i][0]).toLowerCase() === 'текущий месяц') { sh.getRange(i + 1, 2).setNumberFormat('@').setValue(label); cfgDrop_(); return; }
  }
  sh.appendRow(['Текущий месяц', '']);
  sh.getRange(sh.getLastRow(), 2).setNumberFormat('@').setValue(label);
  cfgDrop_();
}

// ==================== ОБЩЕЕ ====================

/*
 * ДАТЫ. Главное правило: всё считается в часовом поясе ТАБЛИЦЫ.
 * У скрипта свой пояс (Настройки проекта), и он может не совпадать с поясом таблицы.
 * Поэтому здесь нет new Date(год, месяц, день) и getDay()/getMonth(): дата хранится как
 * строка «yyyy-MM-dd», день недели считается из неё арифметикой, а в ячейку пишется
 * момент «полдень этого дня в поясе таблицы» — ячейка покажет ровно эту дату.
 */
var TZ_CACHE = null;
function tz_() {
  if (!TZ_CACHE) { try { TZ_CACHE = SpreadsheetApp.getActive().getSpreadsheetTimeZone(); } catch (e) {} }
  return TZ_CACHE || 'Asia/Yekaterinburg';
}
function pad2_(n) { return (n < 10 ? '0' : '') + n; }
/** Дата календаря строкой: isoYMD_(2026, 10, 3) → '2026-11-03'. Переполнение дней/месяцев допускается. */
function isoYMD_(y, m, d) {
  var t = new Date(Date.UTC(y, m, d));
  return t.getUTCFullYear() + '-' + pad2_(t.getUTCMonth() + 1) + '-' + pad2_(t.getUTCDate());
}
/** Сдвиг даты-строки на n дней. */
function addDaysIso_(iso, n) { var p = iso.split('-'); return isoYMD_(+p[0], +p[1] - 1, +p[2] + n); }
/** Значение для ячейки: полдень этого дня в поясе таблицы. */
function cellDate_(iso) { return Utilities.parseDate(iso + ' 12:00:00', tz_(), 'yyyy-MM-dd HH:mm:ss'); }
function todayIso_() { return Utilities.formatDate(new Date(), tz_(), 'yyyy-MM-dd'); }
/** Сегодняшний месяц по часам таблицы: { year, monthIdx }. */
function nowMonth_() { var t = todayIso_().split('-'); return { year: +t[0], monthIdx: +t[1] - 1 }; }
function month_(label) {
  var p = String(label || '').trim().split(/\s+/), now = nowMonth_();
  var m = MONTHS_RU.map(function (x) { return x.toLowerCase(); }).indexOf(String(p[0] || '').toLowerCase().replace(/ё/g, 'е'));
  var y = parseInt(p[1], 10);
  if (m < 0) m = now.monthIdx;
  if (isNaN(y)) y = now.year;
  return { monthIdx: m, year: y, label: MONTHS_RU[m] + ' ' + y };
}
function noon_(y, m, d) { return cellDate_(isoYMD_(y, m, d)); }
function isDate_(v) { return Object.prototype.toString.call(v) === '[object Date]' && !isNaN(v.getTime()); }
function iso_(d) { return Utilities.formatDate(d, tz_(), 'yyyy-MM-dd'); }
function dowIso_(iso) { var p = iso.split('-'); return new Date(Date.UTC(+p[0], +p[1] - 1, +p[2])).getUTCDay(); }
/** Число-дата таблицы (дни от 30.12.1899) → 'yyyy-MM-dd'. Так выглядит дата в ячейке с числовым форматом. */
function serialIso_(n) {
  var t = new Date(Date.UTC(1899, 11, 30) + Math.floor(n) * 86400000);
  return t.getUTCFullYear() + '-' + pad2_(t.getUTCMonth() + 1) + '-' + pad2_(t.getUTCDate());
}
function isMark_(v) { return v === true || v === 1 || /^(\u2713|\u2714|\+|TRUE|ИСТИНА|1|V|X|Х|ДА)$/i.test(String(v).trim()); }
/** Мусор в календаре: числа, FALSE и служебные слова — остатки старой таблицы. Пометки словами не трогаем. */
function isJunk_(v) {
  if (v === false) return true;
  if (typeof v === 'number') return true;
  var t = txt_(v);
  if (!t) return false;
  return /^(АБОНЕМЕНТ|РАЗОВОЕ|FALSE|ЛОЖЬ|НЕТ|-?\d+([.,]\d+)?)$/i.test(t);
}
function txt_(v) { return v === null || v === undefined ? '' : String(v).trim(); }
function num_(v) { var n = Number(v); return isNaN(n) ? 0 : n; }
/**
 * Приводит телефон к виду «+7 922 111-22-33».
 * Таблица считает «+7…» формулой, поэтому столбцы телефонов держим в текстовом формате.
 */
function phone_(v) {
  var raw = txt_(v);
  if (!raw) return '';
  var d = raw.replace(/\D/g, '');
  if (d.length === 11 && (d.charAt(0) === '8' || d.charAt(0) === '7')) d = d.slice(1);
  if (d.length !== 10) return raw;                              // не российский номер — оставляем как есть
  return '+7 ' + d.slice(0, 3) + ' ' + d.slice(3, 6) + '-' + d.slice(6, 8) + '-' + d.slice(8, 10);
}
/** Запись телефона: сначала текстовый формат ячейки, иначе «+7…» превратится в формулу. */
function setPhone_(range, val) { range.setNumberFormat('@'); range.setValue(phone_(val)); }
var insideLock_ = false;
function withLock_(fn) {
  if (insideLock_) return fn();
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  insideLock_ = true;
  try { return fn(); }
  finally {
    try { SpreadsheetApp.flush(); }
    finally { insideLock_ = false; lock.releaseLock(); }
  }
}

function asDate_(v, year) {
  if (isDate_(v)) return v;
  // Дата в ячейке с числовым форматом (столбец унаследовал формат «Баланса») читается числом.
  if (typeof v === 'number' && v >= 36526 && v < 73051) return cellDate_(serialIso_(v));
  var t = String(v == null ? '' : v).trim();
  if (/^\d{4}-\d{2}-\d{2}T/.test(t)) {                 // дата, сохранённая текстом (бывает после копирования вкладки)
    var d = new Date(t);
    if (!isNaN(d.getTime())) return cellDate_(iso_(d));
  }
  var m = t.match(/^(\d{1,2})\.(\d{1,2})(?:\.(\d{2,4}))?$/);
  if (!m) return null;
  var dd = +m[1], mm = +m[2], yy = m[3] ? +m[3] : year;
  if (yy < 100) yy += 2000;
  if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return null;
  return noon_(yy, mm - 1, dd);
}

/** Если один и тот же день попал в два столбца — оставляем один, отметки сводим вместе. */
function dedupeDates_(sheet, cfg) {
  var L = layout_(sheet, cfg.month.year), lastRow = sheet.getLastRow(), n = lastRow - DATA_START + 1;
  if (n < 1) return 0;
  var by = {}, killed = 0;
  L.dates.forEach(function (dc) { (by[dc.iso] = by[dc.iso] || []).push(dc.col); });
  Object.keys(by).forEach(function (iso) {
    var cols = by[iso];
    if (cols.length < 2) return;
    var vals = cols.map(function (c) { return sheet.getRange(DATA_START, c, n, 1).getValues(); });
    var keep = 0, best = -1;
    vals.forEach(function (v, i) {
      var m = 0; v.forEach(function (r) { if (isMark_(r[0])) m++; });
      if (m > best) { best = m; keep = i; }
    });
    var merged = vals[keep].map(function (r, i) {
      var on = false;
      vals.forEach(function (v) { if (isMark_(v[i][0])) on = true; });
      return [on ? MARK : ''];
    });
    sheet.getRange(DATA_START, cols[keep], n, 1).setValues(merged);
    cols.slice().sort(function (a, b) { return b - a; }).forEach(function (c) {
      if (c === cols[keep]) return;
      sheet.deleteColumn(c); killed++;
    });
  });
  return killed;
}

function branchSheet_(name) {
  var sh = SpreadsheetApp.getActive().getSheetByName(name);
  if (!sh) throw new Error('В таблице нет листа «' + name + '» (он указан на листе «Настройки»)');
  if (txt_(sh.getRange(2, 1).getValue()) !== FIELDS.name) throw new Error('Лист «' + name + '»: в ячейке A2 должно быть «Имя»');
  return sh;
}

/** Где что лежит: столбцы ищутся по заголовкам строки 2, даты — по значению-дате. */
function layout_(sheet, year) {
  var lastCol = Math.max(sheet.getLastColumn(), 2);
  var head = sheet.getRange(2, 1, 1, lastCol).getValues()[0];
  var byTitle = {};
  Object.keys(FIELDS).forEach(function (k) { byTitle[FIELDS[k].toLowerCase()] = k; });
  var L = { col: {}, dates: [], lastCol: lastCol, year: year };
  head.forEach(function (v, i) {
    var c = i + 1, t = txt_(v);
    if (!t) return;
    var key = byTitle[t.toLowerCase()];
    if (key) { if (!L.col[key]) L.col[key] = c; return; }
    var d = asDate_(v, year);
    if (d) {
      if (!isDate_(v)) L.needFormat = true;          // дата лежит числом/текстом — format_ вернёт ей вид даты
      var iso = iso_(d);
      L.dates.push({ col: c, iso: iso, label: iso.slice(8, 10) + '.' + iso.slice(5, 7), dow: DOW_RU[dowIso_(iso)] });
    }
  });
  L.dates.sort(function (a, b) { return a.iso < b.iso ? -1 : 1; });
  return L;
}

/** Дописывает в конец недостающие служебные столбцы. */
function ensureFields_(sheet, L, year) {
  var missing = HEAD_TAIL.filter(function (k) { return !L.col[k]; });
  if (!missing.length) return L;
  var start = L.lastCol + 1, need = start + missing.length - 1;
  if (sheet.getMaxColumns() < need) sheet.insertColumnsAfter(sheet.getMaxColumns(), need - sheet.getMaxColumns());
  sheet.getRange(2, start, 1, missing.length).setValues([missing.map(function (k) { return FIELDS[k]; })]);
  return layout_(sheet, year || L.year || nowMonth_().year);
}

// ==================== ПЕРЕСЧЁТ ====================

function recalc_(sheet, from, to) {
  var cfg = config_(true);
  var todayIso = todayIso_();
  if (!cfg) return;
  var L = layout_(sheet, cfg.month.year);
  if (!L.col.name || !L.col.visits || !L.col.remainder) return;
  var lastRow = sheet.getLastRow();
  from = Math.max(from || DATA_START, DATA_START);
  to = Math.min(to || lastRow, lastRow);
  if (to < from) return;
  var n = to - from + 1;
  var vals = sheet.getRange(from, 1, n, L.lastCol).getValues();
  var out = { visits: [], remainder: [], payType: [], balance: [], price: [], id: [] };
  var changed = { visits: false, remainder: false, payType: false, balance: false, price: false, id: false };
  var cal = [];

  vals.forEach(function (row) {
    var get = function (k) { return L.col[k] ? row[L.col[k] - 1] : ''; };
    var named = !!txt_(get('name'));
    var type = get('payType'), bal = get('balance'), price = get('price'), id = get('id');
    var vis = '', rem = '';
    if (named) {
      if (!txt_(type)) { type = 'АБОНЕМЕНТ'; changed.payType = true; }
      if (bal === '' || bal === null) { bal = 0; changed.balance = true; }
      if (price === '' || price === null) { price = txt_(type) === 'РАЗОВОЕ' ? cfg.single : cfg.abon; changed.price = true; }
      if (!txt_(id)) { id = Utilities.getUuid(); changed.id = true; }
      vis = 0;
      L.dates.forEach(function (dc) { if (isMark_(row[dc.col - 1])) vis++; });
      rem = num_(bal) - vis * num_(price);
    }
    L.dates.forEach(function (dc, di) {                       // календарь: только галочка или пусто
      var v = row[dc.col - 1];
      var keep = isMark_(v) ? (dc.iso > todayIso ? '' : MARK) : (isJunk_(v) ? '' : v);   // будущие дни не отмечаем
      if (!cal[di]) cal[di] = { vals: [], changed: false };
      if (keep !== v) cal[di].changed = true;
      cal[di].vals.push([keep]);
    });
    if (get('visits') !== vis) changed.visits = true;
    if (get('remainder') !== rem) changed.remainder = true;
    out.visits.push([vis]); out.remainder.push([rem]); out.payType.push([type]);
    out.balance.push([bal]); out.price.push([price]); out.id.push([id]);
  });

  var hasF = L.col.visits && sheet.getRange(from, L.col.visits, n, 1).getFormulas().some(function (r) { return r[0]; });
  if (hasF) { changed.visits = true; changed.remainder = true; }
  ['visits', 'remainder', 'payType', 'balance', 'price', 'id'].forEach(function (k) {
    if (changed[k] && L.col[k]) sheet.getRange(from, L.col[k], n, 1).setValues(out[k]);
  });
  L.dates.forEach(function (dc, di) {
    if (cal[di] && cal[di].changed) sheet.getRange(from, dc.col, n, 1).setValues(cal[di].vals);
  });
}

function format_(sheet, branch, cfg) {
  var L = ensureFields_(sheet, layout_(sheet, cfg.month.year), cfg.month.year);
  var lastRow = Math.max(sheet.getLastRow(), DATA_START), n = lastRow - DATA_START + 1;
  var lastCol = Math.max(sheet.getLastColumn(), L.lastCol);

  sheet.getRange(1, 1, 1, 2).setNumberFormat('@').setValues([[branch, cfg.month.label]]);   // текстом, не датой
  Object.keys(FIELDS).forEach(function (k) { if (L.col[k]) sheet.getRange(2, L.col[k]).setValue(FIELDS[k]); });
  sheet.getRange(1, 1, 2, lastCol).setBackground('#1f232b').setFontColor('#f5f2ea').setFontWeight('bold');

  var tick = SpreadsheetApp.newDataValidation().requireCheckbox(MARK, '').build();
  L.dates.forEach(function (dc) {
    sheet.getRange(1, dc.col).setValue(dc.dow);
    sheet.getRange(2, dc.col).setNumberFormat('dd.mm');
    sheet.getRange(1, dc.col, lastRow, 1).setHorizontalAlignment('center');
    sheet.setColumnWidth(dc.col, 48);
    if (n > 0) {
      var cb = sheet.getRange(DATA_START, dc.col, n, 1);
      cb.setValues(cb.getValues().map(function (r) { return [isMark_(r[0]) ? MARK : (isJunk_(r[0]) ? '' : r[0])]; }));
      cb.setDataValidation(tick);
      cb.setFontColor('#188038').setFontWeight('bold');
    }
  });

  ['phone1', 'phone2'].forEach(function (k) {                   // телефоны — текстовый столбец, иначе «+7…» станет формулой
    if (!L.col[k] || n <= 0) return;
    var rg = sheet.getRange(DATA_START, L.col[k], n, 1);
    rg.setNumberFormat('@');
    var vals = rg.getValues(), changed = false;
    var out = vals.map(function (rw) { var p = phone_(rw[0]); if (p !== txt_(rw[0])) changed = true; return [p]; });
    if (changed) rg.setValues(out);
  });

  sheet.setFrozenRows(2);
  sheet.setFrozenColumns(Math.min(2, lastCol));
  sheet.setColumnWidth(1, 200);
  if (L.col.balance) sheet.setColumnWidth(L.col.balance, 90);
  if (L.col.group) sheet.setColumnWidth(L.col.group, 130);
  if (L.col.id) sheet.hideColumns(L.col.id);
}

// ==================== САМОПОЧИНКА СТРУКТУРЫ ====================

/** Похоже ли, что подписи строки 2 съехали относительно данных. */
function needsFix_(sheet, b, cfg) {
  var L = layout_(sheet, cfg.month.year), lastRow = sheet.getLastRow(), n = lastRow - DATA_START + 1;
  if (!L.col.name) return true;
  var need = ['balance', 'visits', 'remainder', 'group', 'payType', 'price', 'id'];
  for (var i = 0; i < need.length; i++) if (!L.col[need[i]]) return true;
  if (!L.dates.length && b && b.days.length) return true;
  if (n > 0) {                                        // «Группа» с числами = подписи съехали
    var g = sheet.getRange(DATA_START, L.col.group, n, 1).getValues(), num = 0, tot = 0;
    g.forEach(function (r) { if (txt_(r[0])) { tot++; if (typeof r[0] === 'number') num++; } });
    if (tot && num / tot > 0.5) return true;
    var t = sheet.getRange(DATA_START, L.col.payType, n, 1).getValues(), bad = 0, tt = 0;
    t.forEach(function (r) { var s = txt_(r[0]); if (s) { tt++; if (!/^(АБОНЕМЕНТ|РАЗОВОЕ)$/i.test(s)) bad++; } });
    if (tt && bad / tt > 0.5) return true;
  }
  return false;
}

/**
 * Определяет назначение столбцов ПО СОДЕРЖИМОМУ и переписывает подписи строки 2.
 * Нужен, когда подписи и данные разъехались: скрипт чинит лист сам, без ручной правки.
 */
function autoFix_(sheet, b, cfg) {
  var lastRow = sheet.getLastRow(), n = lastRow - DATA_START + 1, w = Math.max(sheet.getLastColumn(), 2);
  if (n < 1) return 0;
  var head = sheet.getRange(2, 1, 1, w).getValues()[0];
  var body = sheet.getRange(DATA_START, 1, n, w).getValues();
  var named = [];                                      // строки с именем в столбце A
  body.forEach(function (r, i) { if (txt_(r[0])) named.push(i); });
  if (!named.length) return 0;

  var P = [];                                          // профиль каждого столбца
  for (var c = 1; c <= w; c++) {
    var p = { col: c, mark: 0, num: 0, text: 0, phone: 0, type: 0, uuid: 0, filled: 0, vals: [] };
    named.forEach(function (i) {
      var v = body[i][c - 1], s = txt_(v);
      p.vals.push(v);
      if (!s) return;
      p.filled++;
      if (isMark_(v)) { p.mark++; return; }
      if (typeof v === 'number') { p.num++; return; }
      if (/^(АБОНЕМЕНТ|РАЗОВОЕ)$/i.test(s)) { p.type++; return; }
      if (/^\+?[\d][\d\s()\-]{5,}$/.test(s)) { p.phone++; return; }
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(s)) { p.uuid++; return; }
      p.text++;
    });
    P.push(p);
  }
  var taken = {}, col = { name: 1 };
  taken[1] = true;
  var maj = function (p, k) { return p.filled > 0 && p[k] / p.filled >= 0.6; };
  var pick = function (key, test) {
    for (var i = 0; i < P.length; i++) {
      var p = P[i];
      if (taken[p.col] || !p.filled) continue;
      if (test(p)) { col[key] = p.col; taken[p.col] = true; return p; }
    }
    return null;
  };

  // календарь: столбцы с галочками или с датой в подписи
  var dateCols = [];
  P.forEach(function (p) {
    var isDateHead = !!asDate_(head[p.col - 1], cfg.month.year);
    if (p.col > 1 && (maj(p, 'mark') || (isDateHead && p.num === 0 && p.text === 0))) { dateCols.push(p.col); taken[p.col] = true; }
  });

  pick('id', function (p) { return maj(p, 'uuid'); });
  pick('payType', function (p) { return maj(p, 'type'); });
  pick('phone1', function (p) { return maj(p, 'phone'); });
  pick('phone2', function (p) { return maj(p, 'phone'); });
  pick('group', function (p) { return maj(p, 'text'); });

  // числовые: «Посещений» совпадает с числом галочек в строке
  var marks = named.map(function (i) {
    var k = 0; dateCols.forEach(function (c2) { if (isMark_(body[i][c2 - 1])) k++; }); return k;
  });
  pick('visits', function (p) {
    if (!maj(p, 'num')) return false;
    var hit = 0; p.vals.forEach(function (v, i) { if (num_(v) === marks[i]) hit++; });
    return hit / p.vals.length >= 0.8;
  });
  pick('price', function (p) {
    if (!maj(p, 'num')) return false;
    var hit = 0; p.vals.forEach(function (v) { if (num_(v) === cfg.single || num_(v) === cfg.abon) hit++; });
    return hit / p.vals.length >= 0.6;
  });
  // баланс и остаток: остаток = баланс − посещения × цена
  var nums = P.filter(function (p) { return !taken[p.col] && maj(p, 'num'); });
  var best = null;
  nums.forEach(function (a) {
    nums.forEach(function (bb) {
      if (a.col === bb.col) return;
      var hit = 0, price = col.price ? null : cfg.abon;
      a.vals.forEach(function (v, i) {
        var pr = col.price ? num_(body[named[i]][col.price - 1]) : price;
        if (Math.abs(num_(bb.vals[i]) - (num_(v) - marks[i] * pr)) < 1) hit++;
      });
      var r = hit / a.vals.length;
      if (r >= 0.7 && (!best || r > best.r)) best = { bal: a.col, rem: bb.col, r: r };
    });
  });
  if (best) { col.balance = best.bal; col.remainder = best.rem; taken[best.bal] = true; taken[best.rem] = true; }
  else {
    pick('balance', function (p) { return maj(p, 'num'); });
    pick('remainder', function (p) { return maj(p, 'num'); });
  }

  // подписи строки 2
  var changed = 0;
  Object.keys(col).forEach(function (k) {
    if (txt_(head[col[k] - 1]) === FIELDS[k]) return;
    sheet.getRange(2, col[k]).setValue(FIELDS[k]); changed++;
  });
  // даты календаря: свои остаются, пустым раздаём расписание по порядку
  if (dateCols.length && b) {
    var want = monthDates_(cfg, b.days), used = {};
    dateCols.forEach(function (c2) { var d = asDate_(head[c2 - 1], cfg.month.year); if (d) used[iso_(d)] = true; });
    var free = want.filter(function (d) { return !used[d.iso]; });
    dateCols.forEach(function (c2) {
      if (asDate_(head[c2 - 1], cfg.month.year)) return;
      var d = free.shift();
      if (!d) return;
      sheet.getRange(1, c2).setValue(DOW_RU[d.dow]);
      sheet.getRange(2, c2).setNumberFormat('dd.mm').setValue(d.date);
      changed++;
    });
  }
  return changed;
}

/** Рабочие листы — первыми, служебные следом, архивы в конец и скрыты. */
function arrangeSheets_(cfg) {
  var ss = SpreadsheetApp.getActive(), pos = 0, arch = [];
  var put = function (sh) { if (!sh) return; pos++; ss.setActiveSheet(sh); ss.moveActiveSheet(pos); };
  cfg.branches.forEach(function (b) { put(ss.getSheetByName(b.name)); });
  put(ss.getSheetByName(LEAD_SHEET));
  put(ss.getSheetByName(SET_SHEET));
  put(ss.getSheetByName(LOG_SHEET));
  ss.getSheets().forEach(function (sh) {
    var p = sh.getName().split(' — ');
    if (p.length !== 2) return;
    var ok = false;
    cfg.branches.forEach(function (b) { if (b.name === p[0]) ok = true; });
    if (ok) arch.push(sh);
  });
  arch.forEach(function (sh) { pos++; ss.setActiveSheet(sh); ss.moveActiveSheet(pos); try { sh.hideSheet(); } catch (e) {} });
  if (cfg.branches.length) ss.setActiveSheet(ss.getSheetByName(cfg.branches[0].name));
  return arch.length;
}

function menuShowArchives_() {
  var ss = SpreadsheetApp.getActive(), cfg = config_(), n = 0, hidden = 0;
  ss.getSheets().forEach(function (sh) {
    var p = sh.getName().split(' — ');
    if (p.length !== 2) return;
    var ok = false;
    cfg.branches.forEach(function (b) { if (b.name === p[0]) ok = true; });
    if (!ok) return;
    n++; if (sh.isSheetHidden()) hidden++;
  });
  if (!n) { ss.toast('Архивных вкладок нет'); return; }
  var show = hidden > 0;
  ss.getSheets().forEach(function (sh) {
    var p = sh.getName().split(' — ');
    if (p.length !== 2) return;
    var ok = false;
    cfg.branches.forEach(function (b) { if (b.name === p[0]) ok = true; });
    if (!ok) return;
    try { if (show) sh.showSheet(); else sh.hideSheet(); } catch (e) {}
  });
  ss.toast(show ? 'Архивы показаны (' + n + ')' : 'Архивы скрыты (' + n + ')');
}

// ==================== АВТОМАТИКА ====================

/** Ставит ежемесячный триггер: 1-го числа сам открывает новый месяц. */
function ensureAutoMonth_() {
  try {
    var props = PropertiesService.getDocumentProperties(), tzOk = props.getProperty('auto_tz') === tz_();
    var list = ScriptApp.getProjectTriggers().filter(function (t) { return t.getHandlerFunction() === 'onMonthStart'; });
    if (list.length === 1 && tzOk) return true;
    // Старый триггер жил по часам скрипта; пересоздаём его по часам таблицы (и убираем дубли).
    ScriptApp.newTrigger('onMonthStart').timeBased().onMonthDay(1).atHour(4).inTimezone(tz_()).create();   // сначала новый,
    list.forEach(function (t) { try { ScriptApp.deleteTrigger(t); } catch (e3) {} });                      // потом старые
    props.setProperty('auto_tz', tz_());
    try { var c = CacheService.getDocumentCache(); if (c) c.put('automonth', '1', 21600); } catch (e2) {}
    return true;
  } catch (e) { return false; }
}

/** Включена ли автосмена месяца. Опрос триггеров медленный — держим ответ в кэше на 6 часов. */
function autoMonthOn_() {
  try {
    var c = CacheService.getDocumentCache(), v = c && c.get('automonth');
    if (v) return v === '1';
    var on = false;
    ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'onMonthStart') on = true; });
    if (c) c.put('automonth', on ? '1' : '0', 21600);
    return on;
  } catch (e) { return false; }
}

/** Запускается сам 1-го числа: догоняет календарь до текущего месяца. */
function onMonthStart(e) {
  if (!e || !e.triggerUid || !ScriptApp.getProjectTriggers().some(function(t){
    return t.getHandlerFunction()==='onMonthStart' && String(t.getUniqueId())===String(e.triggerUid);
  })) return;
  return withLock_(advanceMonth_);
}
function advanceMonth_() {
  // Без защиты от «двойного нажатия»: если таблица отстала на 2 месяца, догоняем оба подряд
  // (раньше второй шаг падал с ошибкой «Новый месяц уже создан минуту назад»).
  for (var i = 0; i < 3; i++) {
    cfgDrop_();
    var cfg = config_(), now = nowMonth_();
    if (!monthTransition_() && cfg.month.year * 12 + cfg.month.monthIdx >= now.year * 12 + now.monthIdx) break;
    nextMonth_();
    SpreadsheetApp.flush();
  }
}

/** Отстаём ли от календаря (рабочий месяц старше текущего). Месяц — по часам таблицы. */
function monthBehind_(cfg) {
  var now = nowMonth_();
  return cfg.month.year * 12 + cfg.month.monthIdx < now.year * 12 + now.monthIdx;
}

/** Обнуляет баланс у всех (месяц с чистого листа). Отметки и остальное не трогает. */
function zeroBalances_() {
  cfgDrop_();
  return withLock_(function () {
    var cfg = config_(), changed = 0;
    cfg.branches.forEach(function (b) {
      var sh = branchSheet_(b.name), L = layout_(sh, cfg.month.year), lastRow = sh.getLastRow();
      if (lastRow < DATA_START || !L.col.balance || !L.col.name) return;
      var n = lastRow - DATA_START + 1;
      var names = sh.getRange(DATA_START, L.col.name, n, 1).getValues();
      var bal = sh.getRange(DATA_START, L.col.balance, n, 1).getValues();
      sh.getRange(DATA_START, L.col.balance, n, 1).setValues(bal.map(function (r, i) {
        if (!txt_(names[i][0])) return r;
        if (num_(r[0]) !== 0) changed++;
        return [0];
      }));
      recalc_(sh);
    });
    return { zeroed: changed };
  });
}

function menuZeroBalances_() {
  var ui = SpreadsheetApp.getUi();
  if (ui.alert('Обнулить балансы', 'У всех детей баланс станет 0 — месяц начнётся с чистого листа. Отметки, группы и телефоны останутся. Продолжить?', ui.ButtonSet.YES_NO) !== ui.Button.YES) return;
  var r = zeroBalances_();
  SpreadsheetApp.getActive().toast(r.zeroed ? 'Обнулено балансов: ' + r.zeroed : 'Все балансы уже нулевые');
}

/** Меняет дни тренировок филиала (из приложения) и сразу пересобирает календарь. */
function setBranchDays_(branch, days, force) {
  return withLock_(function () {
    var ss = SpreadsheetApp.getActive(), sh = ss.getSheetByName(SET_SHEET);
    if (!sh) throw new Error('Нет листа «Настройки»');
    if (monthTransition_()) throw new Error('Сейчас идёт смена месяца — подождите минуту и повторите');
    branchSheet_(branch);                                            // такого филиала нет — ничего не пишем
    var key = ('Филиал: ' + branch).toLowerCase(), rows = sh.getRange(1, 1, Math.max(sh.getLastRow(), 1), 2).getValues(), row = 0;
    rows.forEach(function (r, i) { if (txt_(r[0]).toLowerCase() === key) row = i + 1; });
    var list = (days || []).filter(function (d) { return DOW_RU.indexOf(d) >= 0; });
    if (!list.length) throw new Error('Выберите хотя бы один день');
    var val = list.join(', ');
    if (row) sh.getRange(row, 2).setValue(val);
    else sh.appendRow(['Филиал: ' + branch, val]);
    cfgDrop_();
    var cfg = config_(), b = null;
    cfg.branches.forEach(function (x) { if (x.name === branch) b = x; });
    var bs = branchSheet_(branch);
    syncDates_(bs, branch, cfg, force ? 'all' : true);
    dedupeDates_(bs, cfg);
    format_(bs, branch, cfg);
    recalc_(bs);
    try {
      var cache = CacheService.getDocumentCache();
      if (cache) { cache.put('schedule_sig', scheduleSignature_(cfg), 21600); cache.put('maint', '1', 120); }
    } catch (e) {}
    return getAppData_();
  });
}

/** Названия месяцев, которые лежат в архивных вкладках. */
function archiveLabels_() {
  var ss = SpreadsheetApp.getActive(), cfg = config_(), out = [], seen = {};
  ss.getSheets().forEach(function (sh) {
    var n = sh.getName(), p = n.split(' — ');
    if (p.length !== 2) return;
    var ok = false;
    cfg.branches.forEach(function (b) { if (b.name === p[0]) ok = true; });
    if (ok && !seen[p[1]]) { seen[p[1]] = 1; out.push(p[1]); }
  });
  return out;
}

/** Делает архивный месяц снова рабочим (если «Новый месяц» нажали лишний раз). */
function restoreMonth_(label, dropLater) {
  return withLock_(function () {
    if (monthTransition_()) throw new Error('Не закончена смена месяца — сначала нажмите «Новый месяц» ещё раз, чтобы она завершилась');
    var ss = SpreadsheetApp.getActive(), cfg = config_();
    cfg.branches.forEach(function (b) {                               // сначала проверяем, что архивы есть у всех
      if (!ss.getSheetByName(b.name + ' — ' + label)) throw new Error('В таблице нет вкладки «' + b.name + ' — ' + label + '»');
    });
    cfg.branches.forEach(function (b) {
      var arch = ss.getSheetByName(b.name + ' — ' + label);
      var sh = branchSheet_(b.name);
      var rows = Math.max(arch.getLastRow(), 2), cols = Math.max(arch.getLastColumn(), 2);
      var vals = arch.getRange(1, 1, rows, cols).getValues();
      sh.getRange(1, 1, sh.getMaxRows(), sh.getMaxColumns()).clearDataValidations();
      sh.clear();
      sh.showColumns(1, sh.getMaxColumns());                         // clear() не раскрывает скрытые столбцы
      if (sh.getMaxColumns() < cols) sh.insertColumnsAfter(sh.getMaxColumns(), cols - sh.getMaxColumns());
      if (sh.getMaxRows() < rows) sh.insertRowsAfter(sh.getMaxRows(), rows - sh.getMaxRows());
      sh.getRange(1, 2).setNumberFormat('@');
      vals[1].forEach(function (h, i) {                               // телефоны — текстом, даты — датами
        var t = txt_(h);
        if (t === FIELDS.phone1 || t === FIELDS.phone2) sh.getRange(DATA_START, i + 1, Math.max(rows - DATA_START + 1, 1), 1).setNumberFormat('@');
        else if (isDate_(h)) sh.getRange(2, i + 1).setNumberFormat('dd.mm');
      });
      sh.getRange(1, 1, rows, cols).setValues(vals);
      ss.deleteSheet(arch);
    });
    setMonth_(label);
    var c2 = config_(), later = month_(label);
    c2.branches.forEach(function (b) {
      var sh = branchSheet_(b.name);
      dedupeDates_(sh, c2); syncDates_(sh, b.name, c2); dedupeDates_(sh, c2);
      format_(sh, b.name, c2); recalc_(sh);
    });
    if (dropLater) {
      ss.getSheets().forEach(function (sh) {
        var p = sh.getName().split(' — ');
        if (p.length !== 2) return;
        var own = false;
        c2.branches.forEach(function (b) { if (b.name === p[0]) own = true; });
        if (!own) return;                                           // чужие вкладки не трогаем
        var mw = String(p[1]).trim().split(/\s+/);
        if (MONTHS_RU.map(function (x) { return x.toLowerCase(); }).indexOf(String(mw[0]).toLowerCase()) < 0 || isNaN(parseInt(mw[1], 10))) return;
        var m = month_(p[1]);
        if (!m || !later) return;
        if (m.year * 12 + m.monthIdx > later.year * 12 + later.monthIdx) ss.deleteSheet(sh);
      });
    }
    return { month: label };
  });
}

function menuRestoreMonth_() {
  var ui = SpreadsheetApp.getUi(), list = archiveLabels_();
  if (!list.length) { SpreadsheetApp.getActive().toast('Архивных вкладок нет'); return; }
  var res = ui.prompt('Вернуть месяц из архива',
    'В архиве есть: ' + list.join(', ') + '\n\nНапишите месяц, который должен снова стать рабочим (например «Октябрь 2026»):', ui.ButtonSet.OK_CANCEL);
  if (res.getSelectedButton() !== ui.Button.OK) return;
  var label = txt_(res.getResponseText());
  if (!label) return;
  var drop = ui.alert('Лишние архивы', 'Удалить архивные вкладки месяцев ПОСЛЕ «' + label + '»? (обычно это пустышки от лишних нажатий)', ui.ButtonSet.YES_NO) === ui.Button.YES;
  restoreMonth_(label, drop);
  SpreadsheetApp.getActive().toast('Рабочий месяц снова: ' + label);
}

/** Удаляет архивные вкладки без единой отметки и без денег — следы лишних нажатий. */
function menuCleanArchives_() {
  var ss = SpreadsheetApp.getActive(), cfg = config_(), killed = [];
  ss.getSheets().forEach(function (sh) {
    var p = sh.getName().split(' — ');
    if (p.length !== 2 || p[1] === cfg.month.label) return;
    var ok = false;
    cfg.branches.forEach(function (b) { if (b.name === p[0]) ok = true; });
    if (!ok) return;
    var L = layout_(sh, cfg.month.year), lastRow = sh.getLastRow(), n = lastRow - DATA_START + 1;
    if (n < 1) return;
    var marks = 0, money = 0;
    L.dates.forEach(function (dc) {
      sh.getRange(DATA_START, dc.col, n, 1).getValues().forEach(function (r) { if (isMark_(r[0])) marks++; });
    });
    if (L.col.balance) sh.getRange(DATA_START, L.col.balance, n, 1).getValues().forEach(function (r) { money += Math.abs(num_(r[0])); });
    if (!marks && !money) { killed.push(sh.getName()); ss.deleteSheet(sh); }
  });
  SpreadsheetApp.getActive().toast(killed.length ? 'Удалено пустых архивов: ' + killed.length : 'Пустых архивов нет');
}

/** Меню/приложение: проверить и починить листы филиалов. */
function repairSheets_() {
  cfgDrop_();
  var cfg = config_(), out = [];
  ensureAutoMonth_(); arrangeSheets_(cfg);
  cfg.branches.forEach(function (b) {
    var sh = branchSheet_(b.name), fixed = autoFix_(sh, b, cfg);
    fixed += dedupeDates_(sh, cfg);
    syncDates_(sh, b.name, cfg);
    reorder_(sh, b.name, cfg);                 // собрать столбцы в порядок и убрать пустые остатки
    out.push({ branch: b.name, fixed: fixed });
  });
  return out;
}

function menuRepair_() {
  var res = repairSheets_(), n = 0;
  res.forEach(function (r) { n += r.fixed; });
  SpreadsheetApp.getActive().toast(n ? 'Подписи столбцов восстановлены, исправлено: ' + n : 'Структура в порядке — чинить нечего');
}

/**
 * Даты тренировок месяца по дням недели из «Настроек».
 * Возвращает [{ iso: '2026-11-02', dow: 1, date: <значение для ячейки> }] по порядку.
 * Считается без часовых поясов, поэтому день недели всегда совпадает с датой.
 */
function monthDates_(cfg, days, month) {
  var m = month || cfg.month, out = [];
  var last = new Date(Date.UTC(m.year, m.monthIdx + 1, 0)).getUTCDate();
  for (var d = 1; d <= last; d++) {
    var iso = isoYMD_(m.year, m.monthIdx, d), dow = dowIso_(iso);
    if (days.indexOf(dow) >= 0) out.push({ iso: iso, dow: dow, date: cellDate_(iso) });
  }
  return out;
}

/** Совпадает ли видимый календарь листа с расписанием. Возвращает текст проблемы или ''. */
function calendarIssue_(sheet, b, cfg) {
  var want = {}, have = {}, missing = [], extra = [];
  monthDates_(cfg, b.days).forEach(function (d) { want[d.iso] = 1; });
  layout_(sheet, cfg.month.year).dates.forEach(function (dc) {
    if (sheet.isColumnHiddenByUser(dc.col)) return;                 // скрытые — история, не ошибка
    if (have[dc.iso]) extra.push(dc.label + ' (дубль)');
    have[dc.iso] = 1;
    if (!want[dc.iso]) extra.push(dc.label);
  });
  Object.keys(want).sort().forEach(function (iso) { if (!have[iso]) missing.push(iso.slice(8, 10) + '.' + iso.slice(5, 7)); });
  if (!missing.length && !extra.length) return '';
  return b.name + ': ' + (missing.length ? 'нет ' + missing.join(', ') : '') + (missing.length && extra.length ? '; ' : '') + (extra.length ? 'лишние ' + extra.join(', ') : '');
}

/**
 * Приводит видимый календарь к расписанию из «Настроек».
 * Пустые столбцы старых дней удаляются. Столбцы с уже поставленными отметками
 * скрываются, а не удаляются: посещения остаются в расчёте баланса и могут быть
 * восстановлены, если этот день снова добавят в расписание. Активные даты всегда видимы.
 * drop === 'all' оставляет старое поведение с удалением отметок только после явного подтверждения.
 */
function syncDates_(sheet, branch, cfg, drop) {
  var b = null;
  cfg.branches.forEach(function (x) { if (x.name === branch) b = x; });
  if (!b || !b.days.length) return 0;
  var want = {}, changed = 0, lastRow = sheet.getLastRow(), n = lastRow - DATA_START + 1;
  monthDates_(cfg, b.days).forEach(function (d) { want[d.iso] = d; });

  if (drop) {
    layout_(sheet, cfg.month.year).dates.slice().sort(function (a, c) { return c.col - a.col; }).forEach(function (dc) {
      if (want[dc.iso]) return;
      var used = n > 0 && sheet.getRange(DATA_START, dc.col, n, 1).getValues().some(function (r) { return isMark_(r[0]); });
      if (used && drop !== 'all') {
        if (!sheet.isColumnHiddenByUser(dc.col)) {
          sheet.hideColumns(dc.col);
          changed++;
        }
        return;
      }
      sheet.deleteColumn(dc.col);
      changed++;
    });
  }

  // Недостающие дни добавляем строго по дате; уже существующие активные даты раскрываем.
  Object.keys(want).sort().forEach(function (iso) {
    var L2 = layout_(sheet, cfg.month.year), found = null, before = 0, after = 0;
    L2.dates.forEach(function (dc) {
      if (dc.iso === iso) found = dc;
      else if (dc.iso < iso) after = dc.col;
      else if (!before) before = dc.col;
    });
    if (found) {
      if (sheet.isColumnHiddenByUser(found.col)) {
        sheet.showColumns(found.col);
        changed++;
      }
      return;
    }
    var col;
    if (before) { sheet.insertColumnBefore(before); col = before; }
    else { var anchor = after || L2.col.balance || 1; sheet.insertColumnAfter(anchor); col = anchor + 1; }
    var d = want[iso];
    sheet.getRange(1, col).setValue(DOW_RU[d.dow]);
    // Сначала формат даты, потом значение: иначе столбец мог унаследовать числовой формат соседа.
    sheet.getRange(2, col).setNumberFormat('dd.mm').setValue(d.date);
    if (lastRow >= DATA_START) sheet.getRange(DATA_START, col, lastRow - DATA_START + 1, 1).clearContent();
    try { if (sheet.isColumnHiddenByUser(col)) sheet.showColumns(col); } catch (eh) {}   // рядом скрытый — не прячем новый
    changed++;
  });
  return changed;
}

/** Целевой порядок: Имя · Баланс · календарь · Посещений · Остаток · Группа · телефоны · тип · цена · ID */
function reorder_(sheet, branch, cfg) {
  var L = ensureFields_(sheet, layout_(sheet, cfg.month.year), cfg.month.year);
  var lastRow = Math.max(sheet.getLastRow(), DATA_START);
  var vals = sheet.getRange(1, 1, lastRow, Math.max(sheet.getLastColumn(), L.lastCol)).getValues();
  var order = HEAD_FIRST.map(function (k) { return { kind: 'field', key: k }; })
    .concat(L.dates.map(function (d) { return { kind: 'date', dc: d }; }))
    .concat(HEAD_TAIL.map(function (k) { return { kind: 'field', key: k }; }));
  // Свои столбцы (например «Комментарий») не выбрасываем: если в них что-то есть — ставим в конец.
  var known = {};
  order.forEach(function (o) { var c = o.kind === 'date' ? o.dc.col : L.col[o.key]; if (c) known[c] = 1; });
  for (var xc = 1; xc <= vals[0].length; xc++) {
    if (known[xc]) continue;
    var filled = false;
    for (var xr = 1; xr < lastRow && !filled; xr++) if (txt_(vals[xr][xc - 1]) !== '') filled = true;
    if (filled) order.push({ kind: 'extra', col: xc });
  }

  var rows = [];
  for (var r = 0; r < lastRow; r++) {
    var line = [];
    order.forEach(function (o) {
      var c = o.kind === 'date' ? o.dc.col : (o.kind === 'extra' ? o.col : L.col[o.key]);
      var v = c ? vals[r][c - 1] : '';
      if (o.kind === 'extra') { line.push(v); return; }
      if (r === 0) v = o.kind === 'date' ? o.dc.dow : (o.key === 'name' ? branch : (o.key === 'balance' ? cfg.month.label : ''));
      if (r === 1) v = o.kind === 'date' ? cellDate_(o.dc.iso) : FIELDS[o.key];
      line.push(v);
    });
    rows.push(line);
  }

  sheet.getRange(1, 1, sheet.getMaxRows(), sheet.getMaxColumns()).clearDataValidations();
  sheet.clear();
  // clear() не раскрывает скрытые столбцы: без этого после перестановки скрытой могла
  // оказаться активная дата или «Группа». Нужное скроют заново syncDates_ и format_.
  sheet.showColumns(1, sheet.getMaxColumns());
  if (sheet.getMaxColumns() < order.length) sheet.insertColumnsAfter(sheet.getMaxColumns(), order.length - sheet.getMaxColumns());
  sheet.getRange(1, 2).setNumberFormat('@');                       // «Ноябрь 2026» — текстом
  order.forEach(function (o, i) {                                  // телефоны — текстом, иначе «+7…» станет формулой
    if (o.kind === 'field' && (o.key === 'phone1' || o.key === 'phone2')) sheet.getRange(DATA_START, i + 1, Math.max(lastRow - DATA_START + 1, 1), 1).setNumberFormat('@');
  });
  if (sheet.getMaxColumns() < order.length) sheet.insertColumnsAfter(sheet.getMaxColumns(), order.length - sheet.getMaxColumns());
  sheet.getRange(1, 1, rows.length, order.length).setValues(rows);
  if (sheet.getMaxColumns() > order.length) sheet.deleteColumns(order.length + 1, sheet.getMaxColumns() - order.length);
  // После перестановки столбцов снова скрываем исторические даты вне расписания.
  syncDates_(sheet, branch, cfg, true);
  format_(sheet, branch, cfg);
  recalc_(sheet);
}

// ==================== ЧТЕНИЕ ====================

/**
 * @param {boolean} light true — фоновое обновление из приложения: только читаем,
 *        без пересчёта и проверок структуры (так ответ приходит заметно быстрее).
 *        Тяжёлое обслуживание всё равно выполняется не чаще раза в 2 минуты.
 */
function getAppData_(light, prevSig) {
  var ss = SpreadsheetApp.getActive(), cfg = config_();
  var cache = null, heavy = true, scheduleChanged = false;
  var scheduleSig = scheduleSignature_(cfg);
  try {
    cache = CacheService.getDocumentCache();
    if (cache) {
      scheduleChanged = cache.get('schedule_sig') !== scheduleSig;
      if (cache.get('maint') && !scheduleChanged) heavy = false;
      if (heavy || scheduleChanged) cache.put('maint', '1', 120);
    }
  } catch (e) {}
  var res = {
    configured: true, today: todayIso_(), // дата по часовому поясу самой таблицы — источник истины для приложения
    ssName: ss.getName(), ssUrl: ss.getUrl(),
    monthLabel: cfg.month.label, month: { monthIdx: cfg.month.monthIdx, year: cfg.month.year },
    config: { branches: cfg.branches.map(function (b) { return b.name; }), singlePrice: cfg.single, abonPrice: cfg.abon, carry: cfg.carry },
    autoMonth: autoMonthOn_(), monthBehind: monthBehind_(cfg),
    days: (function () { var o = {}; cfg.branches.forEach(function (b) { o[b.name] = b.days.map(function (d) { return DOW_RU[d]; }); }); return o; })(),
    places: (function () { var o = {}; cfg.branches.forEach(function (b) { o[b.name] = { addr: b.addr || '', time: b.time || '' }; }); return o; })(),
    branches: {}
  };
  // Изменение дней/месяца обходит двухминутный лимит фонового обслуживания.
  var busy = monthTransition_();                                       // идёт смена месяца — только читаем
  if (busy) res.transition = true;
  var lock = insideLock_ ? null : LockService.getScriptLock();
  var locked = (heavy || scheduleChanged) && !busy && (!lock || lock.tryLock(8000));
  try {
    cfg.branches.forEach(function (b) {
      try {
        var sh = branchSheet_(b.name);
        if (locked && (heavy || scheduleChanged)) {
          if (needsFix_(sh, b, cfg)) autoFix_(sh, b, cfg);        // подписи столбцов
          if (syncDates_(sh, b.name, cfg, true) || layout_(sh, cfg.month.year).needFormat) format_(sh, b.name, cfg);   // видимый календарь строго по расписанию
          if (!light) recalc_(sh);                                // пересчёт — только при явном открытии
        }
        res.branches[b.name] = readBranch_(sh, cfg);
      } catch (err) { res.branches[b.name] = { error: err.message, kids: [], dates: [] }; }
    });
  } finally {
    if (locked && lock) lock.releaseLock();
    if (locked && cache && scheduleChanged) { try { cache.put('schedule_sig', scheduleSig, 21600); } catch (e) {} }
  }
  if (ROLE === 'coach') res = coachView_(res);
  else {
    try { res.leads = getLeads_(); } catch (e) { res.leads = []; }
    res.tasks = tasksState_();
    res.coachKey = cfg.coachKey || '';
  }
  res.scope = scope_(cfg);
  var sig = '';                                        // подпись ответа: если ничего не изменилось, не гоняем данные
  try {
    sig = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, JSON.stringify(res))).slice(0, 16);
    if (prevSig && prevSig === sig) return { unchanged: true, sig: sig, today: todayIso_() };
  } catch (e) {}
  res.sig = sig;
  return res;
}

function readBranch_(sheet, cfg) {
  var L = layout_(sheet, cfg.month.year);
  var branchCfg = null;
  cfg.branches.forEach(function (b) { if (b.name === sheet.getName()) branchCfg = b; });
  var active = {};
  if (branchCfg) monthDates_(cfg, branchCfg.days).forEach(function (d) { active[d.iso] = true; });
  // Приложению отдаём только выбранные в настройках дни. Старые отмеченные даты остаются
  // в скрытых столбцах таблицы и продолжают учитываться в visits/remainder.
  var seenIso = {};
  var activeDates = L.dates.filter(function (d) { if (!active[d.iso] || seenIso[d.iso]) return false; seenIso[d.iso] = 1; return true; });
  var tIso = todayIso_();                            // пропуски считаем только по прошедшим тренировкам
  var out = { dates: activeDates.map(function (d) { return { iso: d.iso, label: d.label, dow: d.dow }; }), kids: [] };
  var prev = prevHistory_(sheet.getName(), cfg);              // прошлый месяц из архива
  var cur = {};                                                // сколько детей пришло на каждое занятие
  out.sessions = prev.sessions.slice();
  var lastRow = sheet.getLastRow();
  if (lastRow < DATA_START) return out;
  var rowsAll = sheet.getRange(DATA_START, 1, lastRow - DATA_START + 1, L.lastCol).getValues();
  rowsAll.forEach(function (row) {
    if (!txt_(L.col.name ? row[L.col.name - 1] : '')) return;
    activeDates.forEach(function (d) { if (d.iso <= tIso && isMark_(row[d.col - 1])) cur[d.iso] = (cur[d.iso] || 0) + 1; });
  });
  activeDates.forEach(function (d) { if (cur[d.iso]) out.sessions.push({ iso: d.iso, n: cur[d.iso] }); });
  rowsAll.forEach(function (row) {
    var get = function (k) { return L.col[k] ? row[L.col[k] - 1] : ''; };
    var name = txt_(get('name'));
    if (!name) return;
    var att = {};
    L.dates.forEach(function (dc) { if (isMark_(row[dc.col - 1])) att[dc.iso] = true; });
    // Пропуски подряд: прошлый месяц (если ребёнок там был в списке) + прошедшие занятия этого.
    var kidId = String(get('id')), hist = prev.byId[kidId];
    var past = (hist ? prev.sessions.map(function (x) { return x.iso; }) : [])
      .concat(activeDates.filter(function (d) { return d.iso <= tIso; }).map(function (d) { return d.iso; }));
    var seenHist = {};
    (hist || []).forEach(function (iso) { seenHist[iso] = 1; });
    var miss = 0, last = '';
    for (var pi = past.length - 1; pi >= 0; pi--) {
      if (att[past[pi]] || seenHist[past[pi]]) { last = past[pi]; break; }
      if (past[pi] < tIso || cur[past[pi]]) miss++;            // сегодняшнее занятие, где ещё никого не отметили, не считаем
    }
    out.kids.push({
      id: String(get('id')), name: name, group: txt_(get('group')) || 'Без группы',
      phone1: phone_(get('phone1')), phone2: phone_(get('phone2')), payType: txt_(get('payType')),
      balance: num_(get('balance')), price: num_(get('price')),
      remainder: num_(get('remainder')), visits: num_(get('visits')), attendance: att,
      missed: miss, lastVisit: last, hist: hist || []
    });
  });
  return out;
}

function rowById_(sheet, L, id) {
  var lastRow = sheet.getLastRow();
  if (L.col.id && lastRow >= DATA_START) {
    var ids = sheet.getRange(DATA_START, L.col.id, lastRow - DATA_START + 1, 1).getValues();
    for (var i = 0; i < ids.length; i++) if (String(ids[i][0]) === String(id)) return DATA_START + i;
  }
  throw new Error('Ребёнок не найден — обновите данные');
}

function kidResult_(sheet, L, r) {
  var row = sheet.getRange(r, 1, 1, L.lastCol).getValues()[0];
  var get = function (k) { return L.col[k] ? row[L.col[k] - 1] : 0; };
  return { balance: num_(get('balance')), price: num_(get('price')), remainder: num_(get('remainder')), visits: num_(get('visits')) };
}

function setCells_(sheet, L, r, obj) {
  Object.keys(obj).forEach(function (k) {
    if (!L.col[k]) return;
    var rg = sheet.getRange(r, L.col[k]);
    if (k === 'phone1' || k === 'phone2') setPhone_(rg, obj[k]);      // телефон — только текстом
    else rg.setValue(obj[k]);
  });
}

// ==================== ДЕЙСТВИЯ ====================

function setAttendance_(branch, id, dateIso, value) {
  return withLock_(function () {
    var cfg = config_(), sh = branchSheet_(branch), L = layout_(sh, cfg.month.year);
    var r = rowById_(sh, L, id);
    var dc = L.dates.filter(function (d) { return d.iso === dateIso; })[0];
    if (!dc) throw new Error('В таблице нет столбца с датой ' + dateIso);
    if (value && dateIso > todayIso_()) throw new Error('Эта тренировка ещё не прошла — отметить можно в день занятия');
    if (ROLE === 'coach' && dateIso < addDaysIso_(todayIso_(), -COACH_BACK_DAYS)) throw new Error('Тренер может отмечать только сегодня и вчера');
    sh.getRange(r, dc.col).setValue(value ? MARK : '');
    recalc_(sh, r, r);
    if (ROLE === 'coach') return { visits: kidResult_(sh, L, r).visits };   // тренеру — без денег
    return kidResult_(sh, L, r);
  });
}

function groupEndRow_(sheet, L, group, skipRow) {
  var lastRow = sheet.getLastRow();
  if (lastRow < DATA_START || !L.col.group) return Math.max(lastRow + 1, DATA_START);
  var n = lastRow - DATA_START + 1;
  var names = sheet.getRange(DATA_START, L.col.name, n, 1).getValues();
  var groups = sheet.getRange(DATA_START, L.col.group, n, 1).getValues();
  var match = 0, filled = DATA_START - 1;
  for (var i = 0; i < n; i++) {
    var r = DATA_START + i;
    if (r === skipRow || !txt_(names[i][0])) continue;
    filled = r;
    if ((txt_(groups[i][0]) || 'Без группы') === group) match = r;
  }
  return (match || filled) + 1;
}

function paymentLogSheet_() {
  var ss = SpreadsheetApp.getActive(), log = ss.getSheetByName(LOG_SHEET);
  if (!log) {
    log = ss.insertSheet(LOG_SHEET);
    log.appendRow(['Дата', 'Месяц', 'Филиал', 'Группа', 'Имя', 'Тип', 'Сумма', 'ID ребёнка']);
    log.getRange(1, 1, 1, 8).setFontWeight('bold').setBackground('#1f232b').setFontColor('#f5f2ea');
    log.setFrozenRows(1);
  }
  return log;
}
function appendPaymentLog_(cfg, branch, group, name, type, amount, id) {
  paymentLogSheet_().appendRow([new Date(), cfg.month.label, branch, txt_(group), txt_(name), type, amount, id]);
}
function addChildRow_(branch, name, group, phone1, phone2, payType, initialCount) {
  var cfg = config_(), sh = branchSheet_(branch), L = ensureFields_(sh, layout_(sh, cfg.month.year));
  var r = groupEndRow_(sh, L, group), single = payType === 'single';
  var count = Math.max(0, Math.min(100, Math.round(num_(initialCount)) || 0));
  var price = single ? cfg.single : cfg.abon;
  var amount = count ? (single ? cfg.single : cfg.abon * count) : 0;
  var id = Utilities.getUuid();
  if (r <= sh.getLastRow()) sh.insertRowBefore(r);
  setCells_(sh, L, r, {
    name: name, group: group, phone1: phone1 || '', phone2: phone2 || '',
    payType: single ? 'РАЗОВОЕ' : 'АБОНЕМЕНТ', balance: amount, price: price,
    visits: 0, remainder: amount, id: id
  });
  var tick = SpreadsheetApp.newDataValidation().requireCheckbox(MARK, '').build();
  L.dates.forEach(function (dc) { sh.getRange(r, dc.col).setValue('').setDataValidation(tick).setFontColor('#188038').setFontWeight('bold'); });
  if (amount) appendPaymentLog_(cfg, branch, group, name, single ? 'Разовое' : 'Абонемент × ' + count, amount, id);
  return readBranch_(sh, cfg);
}
function addChild_(branch, name, group, phone1, phone2, payType, initialCount) {
  return withLock_(function () {
    return addChildRow_(branch, name, group, phone1, phone2, payType, initialCount);
  });
}

function updateChild_(branch, id, f) {
  return withLock_(function () {
    var cfg = config_(), sh = branchSheet_(branch), L = layout_(sh, cfg.month.year);
    var r = rowById_(sh, L, id);
    var oldGroup = L.col.group ? (txt_(sh.getRange(r, L.col.group).getValue()) || 'Без группы') : '';
    var patch = {};
    if (f.expectedBalance === undefined || num_(sh.getRange(r,L.col.balance).getValue()) !== Number(f.expectedBalance))
      throw new Error('Баланс изменился. Обновите карточку.');
    if (f.name) patch.name = f.name;
    if (f.group) patch.group = f.group;
    if (f.phone1 !== undefined) patch.phone1 = f.phone1;
    if (f.phone2 !== undefined) patch.phone2 = f.phone2;
    if (f.payType) patch.payType = f.payType;
    if (f.balance !== undefined && f.balance !== '') patch.balance = num_(f.balance);
    if (f.price !== undefined && f.price !== '') patch.price = num_(f.price);
    setCells_(sh, L, r, patch);
    recalc_(sh, r, r);
    if (f.group && f.group !== oldGroup) {
      var dest = groupEndRow_(sh, L, f.group, r);
      if (dest !== r && dest !== r + 1) sh.moveRows(sh.getRange(r, 1, 1, sh.getMaxColumns()), dest);
    }
    return readBranch_(sh, cfg);
  });
}

function addPayment_(branch, id, type, count) {
  if (['single','abon'].indexOf(type)<0 || !Number.isSafeInteger(count) || count<1 || (type==='single' && count!==1))
    throw new Error('Проверьте количество занятий');
  return withLock_(function () {
    var cfg = config_(), ss = SpreadsheetApp.getActive(), sh = branchSheet_(branch), L = layout_(sh, cfg.month.year);
    var r = rowById_(sh, L, id);
    var single = type === 'single', n = Math.max(1, Math.round(num_(count)) || 1);
    var price = single ? cfg.single : cfg.abon, amount = single ? cfg.single : cfg.abon * n;
    var row = sh.getRange(r, 1, 1, L.lastCol).getValues()[0];
    var get = function (k) { return L.col[k] ? row[L.col[k] - 1] : ''; };
    setCells_(sh, L, r, { payType: single ? 'РАЗОВОЕ' : 'АБОНЕМЕНТ', balance: num_(get('balance')) + amount, price: price });
    recalc_(sh, r, r);
    appendPaymentLog_(cfg, branch, get('group'), get('name'), single ? 'Разовое' : 'Абонемент × ' + n, amount, id);
    return kidResult_(sh, L, r);
  });
}

// ==================== ЗАПИСАЛИСЬ (новички до зачисления) ====================

function leadSheet_() {
  var ss = SpreadsheetApp.getActive(), sh = ss.getSheetByName(LEAD_SHEET);
  if (!sh) {
    sh = ss.insertSheet(LEAD_SHEET);
    sh.getRange(1, 1, 1, LEAD_HEAD.length).setValues([LEAD_HEAD])
      .setFontWeight('bold').setBackground('#1f232b').setFontColor('#f5f2ea');
    sh.setFrozenRows(1);
    sh.setColumnWidth(1, 110); sh.setColumnWidth(3, 180); sh.setColumnWidth(4, 140); sh.setColumnWidth(8, 220);
    sh.getRange(2, 4, sh.getMaxRows() - 1, 1).setNumberFormat('@');    // столбец телефона — текст
    sh.hideColumns(9);
  } else if (sh.getLastColumn() < LEAD_HEAD.length) {                 // старый лист — дописываем новые столбцы
    sh.getRange(1, 1, 1, LEAD_HEAD.length).setValues([LEAD_HEAD])
      .setFontWeight('bold').setBackground('#1f232b').setFontColor('#f5f2ea');
  }
  return sh;
}

function leadRows_() {
  var sh = leadSheet_();
  if (sh.getLastRow() < 2) return { sheet: sh, rows: [] };
  return { sheet: sh, rows: sh.getRange(2, 1, sh.getLastRow() - 1, LEAD_HEAD.length).getValues() };
}

function leadObj_(r, rowIndex) {
  return {
    created: isDate_(r[0]) ? Utilities.formatDate(r[0], tz_(), 'dd.MM.yyyy') : txt_(r[0]),
    branch: txt_(r[1]), name: txt_(r[2]), phone: phone_(r[3]),
    trial: isDate_(r[4]) ? iso_(r[4]) : '', trialLabel: isDate_(r[4]) ? Utilities.formatDate(r[4], tz_(), 'dd.MM') : txt_(r[4]),
    status: txt_(r[5]) || LEAD_NEW, group: txt_(r[6]), note: txt_(r[7]), id: String(r[8]),
    age: txt_(r[9]), parent: txt_(r[10]), source: txt_(r[11]), row: rowIndex
  };
}

function getLeads_() {
  var d = leadRows_(), out = [];
  d.rows.forEach(function (r, i) { if (txt_(r[2])) out.push(leadObj_(r, i + 2)); });
  return out.reverse();
}

function addLead_(branch, name, phone, trialIso, note, extra) {
  return withLock_(function () {
    var sh = leadSheet_(), id = Utilities.getUuid(), x = extra || {};
    var trial = trialIso ? noon_(+trialIso.slice(0, 4), +trialIso.slice(5, 7) - 1, +trialIso.slice(8, 10)) : '';
    sh.appendRow([new Date(), branch, name, '', trial, LEAD_NEW, '', note || '', id,
      txt_(x.age), txt_(x.parent), txt_(x.source) || 'приложение']);
    var r = sh.getLastRow();
    setPhone_(sh.getRange(r, 4), phone);                              // телефон текстом: «+7…» иначе станет формулой
    sh.getRange(r, 1).setNumberFormat('dd.mm.yyyy');
    if (trial) sh.getRange(r, 5).setNumberFormat('dd.mm.yyyy');
    return getLeads_();
  });
}

/** Заявка с публичной формы. Вызывается из страницы записи (google.script.run). */
function submitLead(p) {
  return withLock_(function(){return publicLead_(p);});
}
function publicLead_(p) {
  p = p || {};
  ['name','note','age','parent','source','phone'].forEach(function(field){
    if (/^=/.test(txt_(p[field]))) throw new Error('Проверьте поля заявки');
  });
  var name = txt_(p.name).slice(0, 80);
  var phone = txt_(p.phone).slice(0, 30);
  if (!name) throw new Error('Укажите имя ребёнка');
  if (phone.replace(/\D/g, '').length < 10) throw new Error('Укажите телефон для связи');
  var cfg = config_(), branch = txt_(p.branch);
  var okBranch = false;
  cfg.branches.forEach(function (b) { if (b.name === branch) okBranch = true; });
  if (!okBranch) branch = cfg.branches.length ? cfg.branches[0].name : '';
  var trial = /^\d{4}-\d{2}-\d{2}$/.test(txt_(p.trial)) ? txt_(p.trial) : '';
  addLead_(branch, name, phone, trial, txt_(p.note).slice(0, 300), {
    age: txt_(p.age).slice(0, 20), parent: txt_(p.parent).slice(0, 80), source: txt_(p.source).slice(0, 60) || 'форма'
  });
  return { ok: true, branch: branch, trial: trial };
}

/** Данные для публичной формы: филиалы и ближайшие тренировки. */
function formData_() {
  var cfg = config_(), t = todayIso_(), out = { month: cfg.month.label, trialPrice: cfg.single || 650, branches: [] };
  cfg.branches.forEach(function (b) {
    var dates = [], seen = {};
    try {
      var L = layout_(branchSheet_(b.name), cfg.month.year);     // реальные даты календаря текущего месяца
      var active = {};
      monthDates_(cfg, b.days).forEach(function (d) { active[d.iso] = true; });
      // Не показываем клиенту старые скрытые даты, которые остались ради истории посещений.
      L.dates.forEach(function (d) {
        if (active[d.iso] && d.iso >= t && !seen[d.iso]) {
          seen[d.iso] = 1;
          dates.push({ iso: d.iso, label: d.label, dow: d.dow });
        }
      });
    } catch (e) {}
    for (var i = 0; i <= 60 && dates.length < 6; i++) {          // добираем вперёд по расписанию — и через границу месяца
      var iso = addDaysIso_(t, i), dw = dowIso_(iso);
      if (b.days.indexOf(dw) < 0 || seen[iso]) continue;
      seen[iso] = 1;
      dates.push({ iso: iso, label: iso.slice(8, 10) + '.' + iso.slice(5, 7), dow: DOW_RU[dw] });
    }
    dates.sort(function (x, y) { return x.iso < y.iso ? -1 : (x.iso > y.iso ? 1 : 0); });
    out.branches.push({ name: b.name, dates: dates.slice(0, 6), addr: b.addr || '', time: b.time || '' });
  });
  return out;
}

function leadRowById_(id) {
  var d = leadRows_(), row = 0;
  d.rows.forEach(function (r, i) { if (String(r[8]) === String(id)) row = i + 2; });
  if (!row) throw new Error('Запись не найдена');
  return { sheet: d.sheet, row: row, values: d.rows[row - 2] };
}

function updateLead_(id, f) {
  return withLock_(function () {
    var t = leadRowById_(id), map = { branch: 2, name: 3, phone: 4, status: 6, group: 7, note: 8 };
    Object.keys(map).forEach(function (k) {
      if (f[k] === undefined) return;
      var rg = t.sheet.getRange(t.row, map[k]);
      if (k === 'phone') setPhone_(rg, f[k]); else rg.setValue(f[k]);
    });
    if (f.trial !== undefined) {
      var v = f.trial ? noon_(+f.trial.slice(0, 4), +f.trial.slice(5, 7) - 1, +f.trial.slice(8, 10)) : '';
      t.sheet.getRange(t.row, 5).setValue(v).setNumberFormat('dd.mm.yyyy');
    }
    return getLeads_();
  });
}

function deleteLead_(id) {
  return withLock_(function () {
    var t = leadRowById_(id);
    t.sheet.deleteRow(t.row);
    return getLeads_();
  });
}

/** Записался → ученик: строка появляется в листе филиала, статус становится «Занимается». */
function convertLead_(id, group, payType, initialCount) {
  return withLock_(function () {
    var t = leadRowById_(id), v = t.values;
    var branch = txt_(v[1]), name = txt_(v[2]), phone = txt_(v[3]);
    if (txt_(v[5]) === LEAD_DONE) throw new Error('Этот ребёнок уже зачислен');
    // Создание ученика и первый платёж выполняются под одной блокировкой.
    var res = addChildRow_(branch, name, group, phone, '', payType || 'abon', initialCount);
    t.sheet.getRange(t.row, 6).setValue(LEAD_DONE);
    t.sheet.getRange(t.row, 7).setValue(group);
    return { branch: branch, data: res, leads: getLeads_() };
  });
}

/** Меняет ребёнка местами с соседом по группе — порядок строк в таблице меняется тоже. */
function moveChild_(branch, id, dir) {
  return withLock_(function () {
    var cfg = config_(), sh = branchSheet_(branch), L = layout_(sh, cfg.month.year);
    var r = rowById_(sh, L, id), lastRow = sh.getLastRow();
    var w = Math.max(sh.getLastColumn(), L.lastCol), step = dir < 0 ? -1 : 1;
    var groupOf = function (row) { return L.col.group ? txt_(sh.getRange(row, L.col.group).getValue()) : ''; };
    var nameOf = function (row) { return txt_(sh.getRange(row, L.col.name).getValue()); };
    var g = groupOf(r), t = r + step, target = 0;
    while (t >= DATA_START && t <= lastRow) {
      if (nameOf(t) && groupOf(t) === g) { target = t; break; }
      t += step;
    }
    if (!target) return readBranch_(sh, cfg);
    var a = sh.getRange(r, 1, 1, w), b = sh.getRange(target, 1, 1, w);
    var av = a.getValues(), bv = b.getValues();
    a.setValues(bv); b.setValues(av);
    return readBranch_(sh, cfg);
  });
}

/** Удалить конкретную строку журнала и отменить её сумму в балансе ребёнка. */
function deletePayment_(rowNum, childId, amount, branch) {
  return withLock_(function () {
    var ss = SpreadsheetApp.getActive(), log = ss.getSheetByName(LOG_SHEET);
    var rn = Math.round(num_(rowNum)), expected = num_(amount), id = String(childId || ''), br = txt_(branch);
    if (!log || rn < 2 || rn > log.getLastRow() || !id || !br || expected <= 0) throw new Error('Оплата уже недоступна. Обновите список.');
    var w = log.getLastColumn(), o = w >= 8 ? 1 : 0;
    var entry = log.getRange(rn, 1, 1, w).getValues()[0];
    if (String(entry[6 + o]) !== id || txt_(entry[1 + o]) !== br || Math.abs(num_(entry[5 + o]) - expected) > 0.001) {
      throw new Error('Запись оплаты изменилась. Обновите список и попробуйте ещё раз.');
    }
    var cfg = config_(), sh = branchSheet_(br), L = layout_(sh, cfg.month.year), childRow = rowById_(sh, L, id);
    var current = sh.getRange(childRow, L.col.balance).getValue();
    setCells_(sh, L, childRow, { balance: num_(current) - expected });
    recalc_(sh, childRow, childRow);
    log.deleteRow(rn);
    return { deleted: true, balance: num_(current) - expected };
  });
}

function balanceAdjustmentsSheet_() {
  var ss = SpreadsheetApp.getActive(), sh = ss.getSheetByName(BALANCE_LOG_SHEET);
  var headers = ['Дата', 'Месяц', 'Филиал', 'Группа', 'Имя', 'ID ребёнка', 'Изменение', 'Причина', 'Баланс до', 'Баланс после', 'ID операции', 'Статус'];
  if (!sh) {
    sh = ss.insertSheet(BALANCE_LOG_SHEET);
    sh.getRange(1, 1, 1, headers.length).setValues([headers])
      .setFontWeight('bold').setBackground('#1f232b').setFontColor('#f5f2ea');
    sh.setFrozenRows(1);
    sh.setColumnWidth(8, 260);
  }
  return sh;
}
/** Корректировка баланса — отдельная операция, не маскируется под оплату. */
function adjustBalance_(branch, id, delta, reason, operationId) {
  return withLock_(function () {
    var amount = num_(delta), note = txt_(reason).slice(0, 200), opId = txt_(operationId);
    if (!amount || Math.abs(amount) > 10000000) throw new Error('Укажите корректную ненулевую сумму корректировки');
    if (!note) throw new Error('Укажите причину корректировки');
    if (!/^[A-Za-z0-9_-]{8,120}$/.test(opId)) throw new Error('Не удалось подтвердить ID корректировки. Повторите операцию.');
    var cfg = config_(), sh = branchSheet_(branch), L = layout_(sh, cfg.month.year), row = rowById_(sh, L, id);
    var values = sh.getRange(row, 1, 1, L.lastCol).getValues()[0];
    var get = function (k) { return L.col[k] ? values[L.col[k] - 1] : ''; };
    var before = num_(get('balance')), after = before + amount, log = balanceAdjustmentsSheet_(), last = log.getLastRow(), opRow = 0;
    if (last >= 2) {
      var ids = log.getRange(2, 11, last - 1, 1).getValues();
      for (var i = 0; i < ids.length; i++) if (String(ids[i][0]) === opId) { opRow = i + 2; break; }
    }
    if (opRow) {
      var saved = log.getRange(opRow, 1, 1, 12).getValues()[0];
      if (String(saved[5]) !== String(id) || txt_(saved[2]) !== txt_(branch) ||
          Math.abs(num_(saved[6]) - amount) > 0.001 || txt_(saved[7]) !== note) {
        throw new Error('ID корректировки уже использован для другой операции.');
      }
      if (txt_(saved[11]) === 'готово') return kidResult_(sh, L, row);
      var savedBefore = num_(saved[8]), savedAfter = num_(saved[9]), current = num_(get('balance'));
      if (current === savedBefore) setCells_(sh, L, row, { balance: savedAfter });
      else if (current !== savedAfter) throw new Error('Баланс изменился после незавершённой корректировки. Проверьте журнал операций.');
      recalc_(sh, row, row);
      log.getRange(opRow, 12).setValue('готово');
      return kidResult_(sh, L, row);
    }
    // Сначала фиксируем намерение с уникальным ID. Повтор запроса сможет безопасно завершить операцию.
    log.appendRow([new Date(), cfg.month.label, branch, txt_(get('group')), txt_(get('name')), String(id), amount, note, before, after, opId, 'ожидает']);
    opRow = log.getLastRow();
    setCells_(sh, L, row, { balance: after });
    recalc_(sh, row, row);
    log.getRange(opRow, 12).setValue('готово');
    return kidResult_(sh, L, row);
  });
}
function getPaymentLog_(limit, childId) {
  var ss = SpreadsheetApp.getActive(), month = config_().month.label, out = [];
  var log = ss.getSheetByName(LOG_SHEET);
  if (log && log.getLastRow() >= 2) {
    var w = log.getLastColumn(), hasMonth = w >= 8, o = hasMonth ? 1 : 0;
    log.getRange(2, 1, log.getLastRow() - 1, w).getValues().forEach(function (r, i) {
      if (hasMonth && txt_(r[1]) !== month) return;
      var id = String(r[6 + o]);
      if (childId && id !== String(childId)) return;
      var date = r[0], ts = isDate_(date) ? date.getTime() : 0;
      out.push({
        row: i + 2, kind: 'payment', childId: id,
        date: isDate_(date) ? Utilities.formatDate(date, tz_(), 'dd.MM.yyyy') : String(date),
        branch: r[1 + o], name: r[3 + o], type: r[4 + o], amount: num_(r[5 + o]), sortAt: ts
      });
    });
  }
  var adj = ss.getSheetByName(BALANCE_LOG_SHEET);
  if (adj && adj.getLastRow() >= 2) {
    adj.getRange(2, 1, adj.getLastRow() - 1, Math.max(adj.getLastColumn(), 12)).getValues().forEach(function (r, i) {
      if (txt_(r[1]) !== month) return;
      var id = String(r[5]);
      if (childId && id !== String(childId)) return;
      var date = r[0], ts = isDate_(date) ? date.getTime() : 0;
      out.push({
        row: i + 2, kind: 'adjustment', childId: id,
        date: isDate_(date) ? Utilities.formatDate(date, tz_(), 'dd.MM.yyyy') : String(date),
        branch: r[2], name: r[4], type: 'Корректировка баланса', amount: num_(r[6]),
        reason: txt_(r[7]), canDelete: false, sortAt: ts
      });
    });
  }
  out.sort(function (a, b) { return (b.sortAt || 0) - (a.sortAt || 0) || b.row - a.row; });
  out.forEach(function (x) { delete x.sortAt; });
  return out.slice(0, limit || 100);
}


// ==================== ИСТОРИЯ, ЗАДАЧИ, ТРЕНЕР ====================

/**
 * Посещения прошлого месяца из архивной вкладки «<Филиал> — <Месяц>».
 * byId: { id: [даты с отметкой] } — есть только у тех, кто был в списке прошлого месяца;
 * sessions: [{ iso, n }] — занятия, на которые кто-то пришёл.
 */
function prevHistory_(branch, cfg) {
  var out = { byId: {}, sessions: [] };
  try {
    var m = cfg.month, pIdx = (m.monthIdx + 11) % 12, pYear = m.monthIdx === 0 ? m.year - 1 : m.year;
    var arch = SpreadsheetApp.getActive().getSheetByName(branch + ' — ' + MONTHS_RU[pIdx] + ' ' + pYear);
    if (!arch) return out;
    var L = layout_(arch, pYear), lastRow = arch.getLastRow();
    if (!L.col.id || lastRow < DATA_START) return out;
    var rows = arch.getRange(DATA_START, 1, lastRow - DATA_START + 1, L.lastCol).getValues(), cnt = {};
    rows.forEach(function (row) {
      var id = txt_(row[L.col.id - 1]);
      if (!id || (L.col.name && !txt_(row[L.col.name - 1]))) return;
      var list = out.byId[id] = out.byId[id] || [];
      L.dates.forEach(function (dc) {
        if (!isMark_(row[dc.col - 1])) return;
        if (list.indexOf(dc.iso) < 0) list.push(dc.iso);
        cnt[dc.iso] = (cnt[dc.iso] || 0) + 1;
      });
    });
    Object.keys(cnt).sort().forEach(function (iso) { out.sessions.push({ iso: iso, n: cnt[iso] }); });
  } catch (e) {}
  return out;
}

/** Что уже сделано по задачам: { call: {id: дата}, shirt: {'Филиал|Группа': дата}, ads: дата }. */
function tasksState_() {
  try {
    var raw = PropertiesService.getDocumentProperties().getProperty('tasks');
    var t = raw ? JSON.parse(raw) : {};
    t.call = t.call || {}; t.shirt = t.shirt || {}; t.ads = t.ads || '';
    return t;
  } catch (e) { return { call: {}, shirt: {}, ads: '' }; }
}

/** Отметить задачу сделанной (undo — вернуть). type: call | shirt | ads. */
function taskDone_(type, key, undo) {
  return withLock_(function () {
    var t = tasksState_(), d = todayIso_();
    if (type === 'ads') t.ads = undo ? '' : d;
    else if (type === 'call' || type === 'shirt') {
      if (!key) throw new Error('Не указано, что отметить');
      if (undo) delete t[type][key]; else t[type][key] = d;
    } else throw new Error('Неизвестная задача');
    // старые отметки о звонках (больше 90 дней) больше не нужны
    Object.keys(t.call).forEach(function (k) { if (t.call[k] < addDaysIso_(d, -90)) delete t.call[k]; });
    PropertiesService.getDocumentProperties().setProperty('tasks', JSON.stringify(t));
    return t;
  });
}

/** Данные для тренера: только имена, группы и отметки. Без денег, телефонов, заявок и ссылок. */
function coachView_(res) {
  var out = {
    configured: true, role: 'coach', today: res.today || todayIso_(), ssName: res.ssName, monthLabel: res.monthLabel, month: res.month,
    config: { branches: res.config.branches }, days: res.days, places: res.places, monthBehind: false, branches: {}
  };
  Object.keys(res.branches).forEach(function (n) {
    var b = res.branches[n];
    if (b.error) { out.branches[n] = { error: b.error, kids: [], dates: [] }; return; }
    out.branches[n] = {
      dates: b.dates,
      kids: b.kids.map(function (k) {
        return { id: k.id, name: k.name, group: k.group, attendance: k.attendance, visits: k.visits, missed: k.missed, lastVisit: k.lastVisit };
      })
    };
  });
  return out;
}

// ==================== НОВЫЙ МЕСЯЦ ====================
//
// Смена месяца идёт в три шага, и после каждого шага состояние записывается
// (свойства документа, ключ nm_state). Если Google оборвёт выполнение на середине,
// повторное «Новый месяц» продолжит с того же места, а не начнёт заново:
//   1) архивируются ВСЕ филиалы — рабочие листы пока не трогаем;
//   2) в каждом филиале: баланс (перенос/обнуление) и столбцы дат нового месяца;
//   3) в «Настройках» меняется месяц, календарь проверяется и при необходимости чинится.
// Пока смена не закончена, фоновое обслуживание календаря не запускается.

var NM_KEY = 'nm_state';

/** Незавершённая смена месяца или null. */
function monthTransition_() {
  try {
    var raw = PropertiesService.getDocumentProperties().getProperty(NM_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (e) { return null; }
}
function saveTransition_(st) { PropertiesService.getDocumentProperties().setProperty(NM_KEY, JSON.stringify(st)); }
function clearTransition_() { try { PropertiesService.getDocumentProperties().deleteProperty(NM_KEY); } catch (e) {} }

/** Кнопка «Новый месяц» (приложение и меню). Защищена от двойного нажатия. */
function createNextMonthCopy_() {
  cfgDrop_();
  var c = null;
  try { c = CacheService.getDocumentCache(); } catch (e) {}
  if (c && c.get('newmonth') && !monthTransition_()) {
    throw new Error('Новый месяц уже создан минуту назад. Обновите данные и проверьте таблицу — если месяц не тот, верните его через меню «БРЕЙКИДС72 → Вернуть месяц из архива».');
  }
  if (c) { try { c.put('newmonth', '1', 90); } catch (e) {} }
  try {
    return nextMonth_();
  } catch (err) {
    try { if (c) c.remove('newmonth'); } catch (e2) {}            // после сбоя можно сразу нажать ещё раз
    throw err;
  }
}

function nextMonth_() {
  return withLock_(function () {
    cfgDrop_();
    var ss = SpreadsheetApp.getActive(), cfg = config_(), cur = cfg.month;
    var st = monthTransition_();
    if (st && st.to === cur.label) { clearTransition_(); st = null; return finishMonth_(cur.label); }   // месяц уже переключён, осталась только проверка
    if (st && st.from !== cur.label) { clearTransition_(); st = null; }                                  // чужое состояние — не наше
    if (!st) {
      var nIdx = (cur.monthIdx + 1) % 12, nYear = cur.monthIdx === 11 ? cur.year + 1 : cur.year;
      st = { from: cur.label, to: MONTHS_RU[nIdx] + ' ' + nYear, archived: {}, done: {}, t: new Date().getTime() };
      saveTransition_(st);
    }
    var next = month_(st.to);

    // 1. Архив. Существующий архив с тем же именем НЕ удаляется (раньше удалялся — и отметки пропадали).
    cfg.branches.forEach(function (b) {
      if (st.archived[b.name]) return;
      var sh = branchSheet_(b.name);
      recalc_(sh);
      SpreadsheetApp.flush();
      var L = layout_(sh, cur.year);
      var archName = b.name + ' — ' + cur.label, old = ss.getSheetByName(archName);
      if (old) old.setName(archName + ' (ранее ' + Utilities.formatDate(new Date(), tz_(), 'dd.MM HH:mm:ss') + ')');
      var arch = sh.copyTo(ss).setName(archName);
      arch.getRange(1, 1, arch.getMaxRows(), arch.getMaxColumns()).clearDataValidations();
      L.dates.forEach(function (dc) {                                   // в архиве: ✓ вместо TRUE/FALSE
        var ar = arch.getRange(DATA_START, dc.col, Math.max(arch.getLastRow() - DATA_START + 1, 1), 1);
        ar.setValues(ar.getValues().map(function (x) { return [isMark_(x[0]) ? MARK : '']; }));
        ar.setHorizontalAlignment('center').setFontColor('#188038').setFontWeight('bold');
      });
      ss.setActiveSheet(arch);
      ss.moveActiveSheet(ss.getNumSheets());
      SpreadsheetApp.flush();
      st.archived[b.name] = archName;
      saveTransition_(st);
    });

    // 2. Рабочие листы. Каждый шаг повторяем безопасно: перенос баланса берёт «Остаток»,
    //    а столбцы дат удаляются и вставляются заново целиком.
    cfg.branches.forEach(function (b) {
      if (st.done[b.name]) return;
      var sh = branchSheet_(b.name), L = layout_(sh, cur.year);

      var lastRow = sh.getLastRow();
      if (lastRow >= DATA_START && L.col.balance && L.col.remainder && L.col.name) {
        var n = lastRow - DATA_START + 1;
        var names = sh.getRange(DATA_START, L.col.name, n, 1).getValues();
        var rem = sh.getRange(DATA_START, L.col.remainder, n, 1).getValues();
        var bal = sh.getRange(DATA_START, L.col.balance, n, 1).getValues();
        sh.getRange(DATA_START, L.col.balance, n, 1).setValues(bal.map(function (row, i) {
          if (!txt_(names[i][0])) return row;
          return [cfg.carry ? num_(rem[i][0]) : 0];        // «сгорает» → начинаем месяц с нуля
        }));
      }

      // убрать все столбцы дат (и видимые, и скрытые — они уже в архиве), справа налево
      L.dates.slice().sort(function (a, c) { return c.col - a.col; }).forEach(function (dc) { sh.deleteColumn(dc.col); });

      // вставить даты нового месяца сразу после «Баланс»
      var L2 = layout_(sh, next.year), after = L2.col.balance || 1;
      var dates = monthDates_(cfg, b.days, next);
      if (dates.length) {
        sh.insertColumnsAfter(after, dates.length);
        try { sh.showColumns(after + 1, dates.length); } catch (eh) {}
        // Формат — ДО значений: новые столбцы наследуют формат «Баланса», и дата становилась числом.
        sh.getRange(1, after + 1, 1, dates.length).setNumberFormat('@');
        sh.getRange(2, after + 1, 1, dates.length).setNumberFormat('dd.mm');
        sh.getRange(1, after + 1, 2, dates.length).setValues([
          dates.map(function (d) { return DOW_RU[d.dow]; }),
          dates.map(function (d) { return d.date; })
        ]);
        if (lastRow >= DATA_START) sh.getRange(DATA_START, after + 1, lastRow - DATA_START + 1, dates.length).clearContent();
      }
      SpreadsheetApp.flush();
      st.done[b.name] = 1;
      saveTransition_(st);
    });

    // 3. Переключить месяц
    setMonth_(next.label);
    clearTransition_();
    return finishMonth_(next.label);
  });
}

/** После смены месяца: порядок вкладок, календарь строго по расписанию, пересчёт, самопроверка. */
function finishMonth_(label) {
  var ss = SpreadsheetApp.getActive();
  cfgDrop_();
  var ncfg = config_(), problems = [];
  arrangeSheets_(ncfg);
  ncfg.branches.forEach(function (b) {
    var sh = branchSheet_(b.name);
    dedupeDates_(sh, ncfg);
    syncDates_(sh, b.name, ncfg, true);
    format_(sh, b.name, ncfg);
    recalc_(sh);
    var issue = calendarIssue_(sh, b, ncfg);
    if (issue) problems.push(issue);
  });
  try {
    var cache = CacheService.getDocumentCache();
    if (cache) { cache.put('schedule_sig', scheduleSignature_(ncfg), 21600); cache.put('maint', '1', 120); }
  } catch (e) {}
  if (ncfg.branches.length) ss.setActiveSheet(ss.getSheetByName(ncfg.branches[0].name));
  return { newName: label, url: ss.getUrl(), problems: problems };
}

/** Проверка: выберите checkSetup → «Выполнить» → «Журнал выполнения». */
function checkSetup_() {
  var cfg = config_();
  Logger.log('Версия скрипта: ' + VERSION);
  Logger.log('Часовой пояс таблицы: ' + tz_() + ' · скрипта: ' + Session.getScriptTimeZone() + ' · сегодня ' + todayIso_() +
    (tz_() !== Session.getScriptTimeZone() ? ' (пояса разные — это нормально, даты считаются по поясу таблицы)' : ''));
  Logger.log('Автосмена месяца: ' + (ensureAutoMonth_() ? 'включена (1-го числа в 4:00)' : 'не удалось включить — запустите ещё раз и разрешите доступ'));
  arrangeSheets_(cfg);
  var d = getAppData_();
  Logger.log('Таблица: ' + d.ssName);
  Logger.log('Месяц: ' + d.monthLabel + ' · разовое ' + d.config.singlePrice + ' ₽ · абонемент ' + d.config.abonPrice + ' ₽/занятие');
  Object.keys(d.branches).forEach(function (b) {
    var x = d.branches[b];
    Logger.log(b + ': ' + (x.error || ('детей ' + x.kids.length + ', дат ' + x.dates.length + ' — ' + x.dates.map(function (q) { return q.dow + ' ' + q.label; }).join(', '))));
  });
  cfg.branches.forEach(function (b) {
    try { var iss = calendarIssue_(branchSheet_(b.name), b, cfg); Logger.log(iss ? 'Календарь НЕ совпадает: ' + iss : b.name + ': календарь совпадает с расписанием'); } catch (e) {}
  });
}
"use strict";

const translations = {
  ...siteTranslations,
  live: ["Бесконечный стрим с LoFi-музыкой для работы и учебы ↗", "24/7 LoFi music stream for work and study ↗"],
  episodes: ["Выпуски", "Bulletins"],
  play: ["Смотреть выпуск", "Play bulletin"],
  fresh: ["Доступен свежий выпуск", "New bulletin available"],
  watch: ["Смотреть →", "Watch →"],
  selected: ["В плеере", "Selected"],
  latest: ["Новый", "New"],
  loading: ["Загрузка выпусков…", "Loading bulletins…"],
  empty: ["Пока нет выпусков.", "No bulletins yet."],
  offline: ["Не удалось обновить ленту.", "Could not refresh the feed."],
  retry: ["Повторить", "Retry"],
  more: ["Ещё выпуски", "More bulletins"],
  local: ["Местное время", "Local time"],
};

const api = "https://api.xinit.ru/neurostream/";
const editions = [];
const scrollArea = document.querySelector(".scroll");
const more = document.querySelector(".more");
const statusLine = document.querySelector("#feed-status");
let next = null;
let busy = false;
let failed = false;
let retryOlder = false;
let loaded = false;
let refreshTimer;

const screenArea = document.querySelector(".screen");
const play = document.querySelector(".play");
const notice = document.querySelector(".notice");
const list = document.querySelector("#list");
const zone = document.querySelector("#zone");
let selected;
let languageIndex;
let day;
let clock;
let offset;

function label(key) {
  return translations[key][languageIndex];
}

function setTime(element, date, withDate = false) {
  element.dateTime = date.toISOString();
  element.textContent = withDate ? day.format(date) + " · " + clock.format(date) : clock.format(date);
  element.title = offset.format(date);
}

function updateSelection() {
  if (!selected) return;
  setTime(document.querySelector(".meta time"), selected.date, true);
  document.querySelector(".meta a").href = "https://youtu.be/" + selected.id;
  const latest = editions[0];
  notice.hidden = selected === latest;
  setTime(notice.querySelector("time"), latest.date);
  for (const row of list.querySelectorAll(".row")) {
    const current = row.dataset.id === selected.id;
    const fresh = !current && row.dataset.id === latest.id;
    if (current) row.setAttribute("aria-current", "true");
    else row.removeAttribute("aria-current");
    row.classList.toggle("fresh", fresh);
    row.querySelector("small").textContent = current ? "▶ " + label("selected") : fresh ? label("latest") : "";
  }
}

function startVideo() {
  const frame = document.createElement("iframe");
  frame.src = "https://www.youtube-nocookie.com/embed/" + selected.id + "?autoplay=1&rel=0";
  frame.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
  frame.referrerPolicy = "strict-origin-when-cross-origin";
  frame.title = "Neuro News · " + day.format(selected.date) + " · " + clock.format(selected.date);
  screenArea.replaceChildren(frame);
}

function selectEdition(edition) {
  if (selected === edition && !play.isConnected) return;
  selected = edition;
  updateSelection();
  startVideo();
  if (screenArea.getBoundingClientRect().top < 0) screenArea.scrollIntoView({ block: "center" });
}

function renderList() {
  const top = scrollArea.getBoundingClientRect().top;
  const anchor = scrollArea.scrollTop > 0 && [...list.children].find(row =>
    row.dataset.id && row.getBoundingClientRect().bottom > top);
  const position = anchor && anchor.getBoundingClientRect().top;
  const focused = document.activeElement?.dataset.id;
  const fragment = document.createDocumentFragment();
  let previousDay;
  for (const edition of editions) {
    const date = day.format(edition.date);
    if (date !== previousDay) {
      const heading = document.createElement("div");
      heading.className = "date";
      heading.textContent = date;
      fragment.append(heading);
      previousDay = date;
    }
    const row = document.createElement("button");
    row.type = "button";
    row.className = "row";
    row.dataset.id = edition.id;
    const time = document.createElement("time");
    setTime(time, edition.date);
    row.append(time, document.createElement("small"));
    row.addEventListener("click", () => selectEdition(edition));
    fragment.append(row);
  }
  list.replaceChildren(fragment);
  updateSelection();
  if (anchor) {
    const row = list.querySelector('[data-id="' + anchor.dataset.id + '"]');
    if (row) scrollArea.scrollTop += row.getBoundingClientRect().top - position;
  }
  if (focused) list.querySelector('[data-id="' + focused + '"]')?.focus({ preventScroll: true });
}

play.addEventListener("click", startVideo);

notice.addEventListener("click", () => selectEdition(editions[0]));
initSiteLanguage(document.querySelector("#interface-language"), language => {
  languageIndex = language === "ru" ? 0 : 1;
  localizePage(translations, language);
  const locale = language === "ru" ? "ru-RU" : "en-GB";
  day = new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", year: "numeric" });
  clock = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  offset = new Intl.DateTimeFormat(locale, { timeStyle: "long" });
  zone.textContent = label("local");
  zone.title = clock.resolvedOptions().timeZone;
  renderList();
  renderStatus();
});

function renderStatus() {
  const state = failed ? "offline" : busy && !editions.length ? "loading" : loaded && !editions.length ? "empty" : "";
  statusLine.textContent = state ? label(state) : "";
  more.hidden = !failed && !next;
  more.disabled = busy;
  more.textContent = label(failed ? "retry" : busy ? "loading" : "more");
}

async function readPage(cursor) {
  const response = await fetch(api + (cursor ? cursor + ".json" : ""), {
    credentials: "omit", redirect: "error", signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw new Error("Feed request failed");
  const page = await response.json();
  if (!Array.isArray(page.items) || page.items.length > 48 ||
      !(page.next === null || (typeof page.next === "string" && /^[a-f0-9]{32}$/.test(page.next))) ||
      (cursor && page.next === cursor)) throw new Error("Invalid page");
  for (const item of page.items) {
    if (!Array.isArray(item) || item.length !== 2 || !Number.isSafeInteger(item[0]) ||
        item[0] <= 0 || item[0] > 9999999999 || typeof item[1] !== "string" ||
        !/^[A-Za-z0-9_-]{11}$/.test(item[1])) throw new Error("Invalid bulletin");
  }
  return page;
}

async function loadFeed(older = false) {
  if (busy || (older && !next)) return;
  busy = true;
  failed = false;
  renderStatus();
  try {
    let page = await readPage(older ? next : null);
    const known = new Set(editions.map(item => item.id));
    const incoming = [];
    const visited = new Set();
    // После долгого сна вкладки между первой страницей и открытым выпуском может быть несколько страниц.
    while (true) {
      const overlaps = page.items.some(([, id]) => known.has(id));
      for (const [slot, id] of page.items) {
        if (known.has(id)) continue;
        known.add(id);
        incoming.push({ id, date: new Date(slot * 1000) });
      }
      if (older || editions.length === 0 || overlaps || !page.next) break;
      if (visited.has(page.next)) throw new Error("Circular cursor");
      visited.add(page.next);
      page = await readPage(page.next);
    }
    if (older || editions.length === 0) next = page.next;
    loaded = true;
    if (incoming.length) {
      editions.push(...incoming);
      editions.sort((a, b) => b.date - a.date || b.id.localeCompare(a.id));
      selected ??= editions[0];
      play.disabled = false;
      renderList();
    }
  } catch {
    failed = true;
    retryOlder = older;
  } finally {
    busy = false;
    renderStatus();
    clearTimeout(refreshTimer);
    if (!document.hidden) refreshTimer = setTimeout(() => loadFeed(), 60000);
  }
}

more.addEventListener("click", () => loadFeed(failed ? retryOlder : true));
const observer = new IntersectionObserver(entries => {
  if (entries[0].isIntersecting && !failed) loadFeed(true);
}, { root: scrollArea, rootMargin: "0px 0px 160px" });
observer.observe(more);
document.addEventListener("visibilitychange", () => {
  clearTimeout(refreshTimer);
  if (!document.hidden) loadFeed();
});
loadFeed();

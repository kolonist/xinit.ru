import { XPaint } from "./v1/xpaint.mjs";

const translations = {
  ...siteTranslations,
  intro: ["Измените JSON и откройте схему в новой вкладке. Всё работает в браузере без установки программ.",
    "Edit the JSON and open the diagram in a new tab. Everything runs in your browser without installing software."],
  scene: ["Описание схемы", "Scene JSON"],
  generate: ["Создать ссылку", "Create link"],
  open: ["Открыть схему ↗", "Open diagram ↗"],
  agent: ["Для агентов", "For agents"],
  commands: ["Команды", "Commands"],
  live: ["В редакторе откройте JSON через меню файлов или перетащите его на холст. В консоли редактора можно изменить текущую схему по ID. Весь пакет отменяется одним действием.",
    "Open JSON from the editor’s file menu or drop it on the canvas. In the editor console, edit objects by ID. Undo reverts the entire batch."],
  guide: ["Передайте агенту ссылку на инструкцию. Она описывает создание, изменение и экспорт схем.",
    "Give your agent the guide URL for instructions on creating, editing and exporting diagrams."],
  types: ["Фигуры", "Shapes"],
  example: ["Пример JSON", "JSON example"],
  sdk: ["Пример для консоли на этой странице. Для Node.js 24+ скачайте оба файла в одну папку и используйте путь ./xpaint.mjs.",
    "Run this example in the browser console here. For Node.js 24+, download both files into one folder and import ./xpaint.mjs."],
  invalid: ["Проверьте JSON, типы фигур и ссылки на объекты.", "Check JSON syntax, object types and references."],
  large: ["Схема слишком велика для ссылки. Скачайте файл.", "Too large for a link. Download the file instead."],
  ready: ["Ссылка содержит всю схему. Её можно скопировать из меню ссылки.",
    "The link contains the full diagram. Copy it from the link’s context menu."],
};

const input = document.querySelector("#scene");
const openLink = document.querySelector("#open");
const file = document.querySelector("#file");
const status = document.querySelector('[role="status"]');
let revision = 0;
let message;
function report(key) {
  message = key;
  status.textContent = key ? translations[key][document.documentElement.lang === "ru" ? 0 : 1] : "";
}
initSiteLanguage(document.querySelector("select"), language => {
  localizePage(translations, language);
  report(message);
});
function reset() {
  revision++;
  if (!file.hidden) URL.revokeObjectURL(file.href);
  file.hidden = openLink.hidden = true;
  report();
}
input.addEventListener("input", reset);
document.querySelector("#generate").addEventListener("click", async () => {
  reset();
  const current = revision;
  try {
    const board = XPaint.fromJSON(input.value);
    const url = await board.share();
    if (revision !== current) return;
    if (url) {
      openLink.href = url;
      openLink.hidden = false;
    }
    file.href = URL.createObjectURL(board.exportProject());
    file.hidden = false;
    report(url ? "ready" : "large");
  } catch {
    if (revision === current) report("invalid");
  }
});
const example = await fetch("./examples/architecture.json").then(response => response.text());
if (!revision) input.value = example;

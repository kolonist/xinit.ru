import { XPaint } from "./v1/xpaint.mjs";

const translations = {
  ...siteTranslations,
  intro: ["Измените JSON и откройте схему в новой вкладке. Всё работает в браузере без установки программ.",
    "Edit the JSON and open the diagram in a new tab. Everything runs in your browser without installing software."],
  scene: ["Описание схемы", "Scene JSON"],
  generate: ["Создать ссылку", "Create link"],
  open: ["Открыть схему ↗", "Open diagram ↗"],
  agent: ["Для агентов", "For agents"],
  skill: ["Навык x-paint для Codex и Claude Code создаёт, читает и редактирует схемы. Агент показывает PNG и даёт ссылку на схему. Для больших схем он прикладывает файл .xpaint и ссылки на отдельные части.",
    "The x-paint skill for Codex and Claude Code creates, reads and edits diagrams. The agent shows a PNG and shares an editable link. For large diagrams it provides a .xpaint file and links to individual sections."],
  downloadSkill: ["↓ Скачать SKILL.md", "↓ Download SKILL.md"],
  install: ["Установка навыка", "Install the skill"],
  setup: ["Выберите команду для своего агента (macOS или Linux) или сохраните SKILL.md вручную по указанному пути. Для рендера агенту нужен доступ к браузеру. Открыть готовую схему можно без установки программ.",
    "Run the command for your agent on macOS or Linux, or save SKILL.md manually at the indicated path. The agent needs browser access to render previews. You can open the finished diagram in your browser without installing anything."],
  trySkill: ["В новом чате попросите агента нарисовать два сервера, подключённых к PostgreSQL и Redis. Затем попросите переименовать Redis и показать обновлённую схему.",
    "In a new chat, ask the agent to draw two servers connected to PostgreSQL and Redis. Then ask it to rename Redis and show the updated diagram."],
  commands: ["Команды", "Commands"],
  live: ["В редакторе откройте JSON через меню файлов или перетащите его на холст. В консоли редактора можно изменить текущую схему по ID. Весь пакет отменяется одним действием.",
    "Open JSON from the editor’s file menu or drop it on the canvas. In the editor console, edit objects by ID. Undo reverts the entire batch."],
  template: ["Шаблон", "Template"],
  basic: ["Два блока", "Two blocks"],
  network: ["Сеть", "Network"],
  flowchart: ["Блок-схема", "Flowchart"],
  pipeline: ["Конвейер", "Pipeline"],
  arrange: ["Автоматическая раскладка", "Automatic layout"],
  layout: ["Задайте узлы и связи без координат. Шаблон сети размещает блоки по слоям. Для изменения существующей схемы вызовите layout в редакторе и проверьте предупреждения.",
    "Provide nodes and edges without coordinates. The network template arranges nodes in layers. To rearrange an existing diagram, call layout in the editor and check the warnings."],
  replace: ["Заменить введённый JSON шаблоном?", "Replace your JSON with the template?"],
  unavailable: ["Не удалось загрузить шаблон.", "Could not load template."],
  EMPTY_SHAPE: ["Пустая фигура", "Empty shape"],
  TEXT_OVERFLOW: ["Подпись придётся уменьшить", "Label may need scaling"],
  OBJECT_OVERLAP: ["Объекты перекрываются", "Overlapping objects"],
  EDGE_CROSSES_NODE: ["Линия пересекает блок", "Line crosses a node"],
  EDGE_CROSSING: ["Линии пересекаются", "Lines cross"],
  CHECK_LIMIT: ["Проверена только часть схемы", "Only part of the diagram was checked"],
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
const template = document.querySelector("#template");
const list = document.querySelector("#warnings");
let warnings = [];
let revision = 0;
let message;
function report(key) {
  message = key;
  const language = document.documentElement.lang === "ru" ? 0 : 1;
  status.textContent = key ? translations[key][language] : "";
  list.replaceChildren(...warnings.map(({ code, ...details }) => {
    const row = document.createElement("li");
    row.textContent = [translations[code][language], ...Object.values(details).flat()].join(" · ");
    return row;
  }));
}
initSiteLanguage(document.querySelector("select"), language => {
  localizePage(translations, language);
  report(message);
});
function reset() {
  revision++;
  warnings = [];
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
    warnings = board.validate().warnings;
    file.href = URL.createObjectURL(board.exportProject());
    file.hidden = false;
    report(url ? "ready" : "large");
  } catch {
    if (revision === current) report("invalid");
  }
});
let currentExample = "";
let lastTemplate = template.value;
async function loadExample() {
  if (input.value !== currentExample && !confirm(translations.replace[document.documentElement.lang === "ru" ? 0 : 1])) {
    template.value = lastTemplate;
    return;
  }
  reset();
  const current = revision;
  try {
    const response = await fetch("./examples/" + template.value + ".json");
    if (!response.ok) throw new Error();
    const example = await response.text();
    if (revision !== current) return;
    input.value = currentExample = example;
    lastTemplate = template.value;
  } catch {
    if (revision === current) report("unavailable");
  }
}
template.addEventListener("change", loadExample);
loadExample();

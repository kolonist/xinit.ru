"use strict";

const pageTitle = Array.from(document.querySelectorAll("h1 span"), heading => heading.textContent + " · xinit.ru");
initSiteLanguage(document.querySelector("#interface-language"), language => {
  localizePage({ ...siteTranslations, pageTitle }, language);
});

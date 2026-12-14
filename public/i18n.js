'use strict';

/*
 * Small bilingual helper: German is the default, English is optional.
 * Static text lives in the HTML as data-de / data-en attributes.
 * JavaScript text calls wt.t('Deutsch', 'English').
 */
(function () {
  const KEY = 'wish-tunes-lang';
  const listeners = new Set();

  function lang() {
    try {
      return localStorage.getItem(KEY) === 'en' ? 'en' : 'de';
    } catch {
      return 'de';
    }
  }

  function t(de, en) {
    return lang() === 'en' ? en : de;
  }

  function apply(root) {
    const scope = root || document;
    const code = lang();
    document.documentElement.lang = code;

    for (const node of scope.querySelectorAll('[data-de]')) {
      const value = node.getAttribute(`data-${code}`);
      if (value !== null) node.textContent = value;
    }

    for (const node of scope.querySelectorAll('[data-de-ph]')) {
      const value = node.getAttribute(`data-${code}-ph`);
      if (value !== null) node.placeholder = value;
    }

    for (const node of scope.querySelectorAll('[data-de-aria]')) {
      const value = node.getAttribute(`data-${code}-aria`);
      if (value !== null) node.setAttribute('aria-label', value);
    }

    const button = scope.querySelector('#lang-switch');
    if (button) {
      button.textContent = code === 'en' ? 'DE' : 'EN';
      button.title = code === 'en' ? 'Auf Deutsch umschalten' : 'Switch to English';
      button.setAttribute('aria-label', button.title);
    }
  }

  function set(next) {
    try {
      localStorage.setItem(KEY, next === 'en' ? 'en' : 'de');
    } catch {
      /* private mode: keep the default */
    }
    apply();
    for (const fn of listeners) fn(lang());
  }

  function toggle() {
    set(lang() === 'en' ? 'de' : 'en');
  }

  function onChange(fn) {
    listeners.add(fn);
  }

  document.addEventListener('DOMContentLoaded', () => {
    // ?lang=en or ?lang=de also switches, so a link can carry the language.
    const fromUrl = new URLSearchParams(window.location.search).get('lang');
    if (fromUrl === 'en' || fromUrl === 'de') set(fromUrl);
    else apply();
    const button = document.querySelector('#lang-switch');
    if (button) button.addEventListener('click', toggle);
  });

  window.wt = { lang, t, apply, set, toggle, onChange };
})();

'use strict';

(() => {
  const select = document.getElementById('languageSwitcher');
  const status = document.getElementById('language-status');
  try {
    window.internationalLanguage.apply(select);
  } catch (error) {
    console.warn('[international] Could not load language preference.', error);
    status.textContent = 'Your saved language could not be loaded in this browser.';
  }
  select.addEventListener('change', () => {
    try {
      window.internationalLanguage.save(select.value);
      status.textContent = 'Language preference saved in this browser.';
    } catch (error) {
      console.warn('[international] Could not save language preference.', error);
      status.textContent = 'Your language preference could not be saved in this browser.';
    }
  });
})();

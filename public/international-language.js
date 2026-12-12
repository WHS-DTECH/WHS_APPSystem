'use strict';

window.internationalLanguage = {
  apply(select) {
    const saved = localStorage.getItem('userLanguage');
    if (saved && [...select.options].some(option => option.value === saved)) select.value = saved;
  },
  save(value) {
    localStorage.setItem('userLanguage', value);
  }
};

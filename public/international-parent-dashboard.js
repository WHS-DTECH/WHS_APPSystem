'use strict';

(() => {
  document.getElementById('parent-dashboard-home').addEventListener('click', () => {
    for (const [panelId, backId] of [
      ['parent-settings', 'parent-close-settings'],
      ['audience-content', 'parent-content-back'],
      ['parent-report-view', 'parent-reports-back'],
      ['parent-student-view', 'parent-students-back']
    ]) {
      const panel = document.getElementById(panelId);
      if (panel && !panel.hidden) {
        document.getElementById(backId).click();
        return;
      }
    }
  });
})();

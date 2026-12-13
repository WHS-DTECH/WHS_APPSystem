'use strict';

(() => {
  const load = document.getElementById('load-account-reviews');
  const status = document.getElementById('account-review-status');
  const list = document.getElementById('account-review-list');
  const labels = {
    pending: 'Awaiting review',
    'current-student': 'Current student',
    'former-student': 'Former student',
    'parent-caregiver': 'Parent or caregiver',
    other: 'Other',
    'needs-review': 'Needs further review'
  };
  const shown = (value) => typeof value === 'string' && value ? value : '(not recorded)';
  let loading = false;
  let saving = false;

  async function loadQueue() {
    if (loading) return;
    loading = true;
    load.disabled = true;
    list.replaceChildren();
    status.textContent = 'Loading account reviews...';
    try {
      const response = await fetch('/international-school/account-review-queue', {
        credentials: 'same-origin', cache: 'no-store'
      });
      if (!response.ok) throw new Error('Account reviews are unavailable. Check your access and try again.');
      const result = await response.json();
      if (!Array.isArray(result?.accounts)) throw new Error('The review queue response is invalid.');
      for (const item of result.accounts) {
        if (!item || typeof item.uid !== 'string' || !Object.hasOwn(labels, item.decision) ||
            typeof item.revision !== 'string' || !/^[0-9a-f]{64}$/.test(item.revision) ||
            (item.account !== null && (!item.account || item.account.uid !== item.uid)) ||
            (item.historical !== null && (!item.historical || item.historical.uid !== item.uid))) {
          throw new Error('The review queue response is invalid.');
        }
        const article = document.createElement('article');
        const heading = document.createElement('h2');
        heading.textContent = shown(item.historical?.name);
        const details = document.createElement('p');
        details.textContent = `Firebase email: ${shown(item.account?.email)}; ` +
          `Firebase account: ${item.accountLookupSkipped ? 'not checked (school or unclassified record)' : item.account ? (item.account.disabled ? 'disabled' : 'enabled') : 'not found'}; ` +
          `historical email: ${shown(item.historical?.email)}; Firebase UID: ${item.uid}.`;
        const current = document.createElement('p');
        current.textContent = `Firebase account review: ${labels[item.decision]}. Historical role: ${shown(item.historical?.role)}.`;
        const form = document.createElement('form');
        const label = document.createElement('label');
        label.textContent = 'Decision ';
        const select = document.createElement('select');
        select.required = true;
        const placeholder = document.createElement('option');
        placeholder.value = '';
        placeholder.textContent = 'Choose a decision';
        select.append(placeholder);
        for (const [value, text] of Object.entries(labels)) {
          if (value === 'pending') continue;
          const option = document.createElement('option');
          option.value = value;
          option.textContent = text;
          select.append(option);
        }
        const save = document.createElement('button');
        save.className = 'button button-primary';
        save.type = 'submit';
        save.textContent = 'Save decision';
        label.append(select);
        form.append(label, save);
        form.addEventListener('submit', async (event) => {
          event.preventDefault();
          if (saving || loading || !Object.hasOwn(labels, select.value) || select.value === 'pending' ||
              !window.confirm(`Save the decision "${labels[select.value]}"? This will not change the account.`)) return;
          saving = true;
          save.disabled = select.disabled = load.disabled = true;
          status.textContent = 'Saving review...';
          try {
            const response = await fetch('/international-school/account-review-decision', {
              method: 'POST', credentials: 'same-origin', cache: 'no-store',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ uid: item.uid, decision: select.value, revision: item.revision, confirmed: true })
            });
            if (response.status === 409) throw new Error('The review changed. Reload the queue before saving again.');
            if (!response.ok) throw new Error('The decision could not be saved. Reload the queue before retrying.');
            await loadQueue();
          } catch (error) {
            status.textContent = error.message || 'The decision could not be saved.';
          } finally {
            saving = false;
            load.disabled = false;
          }
        });
        article.append(heading, details, current);
        if (item.kamarProfile && typeof item.kamarProfile.id === 'string') {
          const kamar = document.createElement('p');
          const profile = document.createElement('a');
          profile.href = '/international-school/profile-view?id=' + encodeURIComponent(item.kamarProfile.id);
          profile.textContent = shown(item.kamarProfile.name);
          kamar.textContent = 'Confirmed current KAMAR student: ';
          kamar.append(profile);
          article.append(kamar);
        }
        article.append(form);
        list.append(article);
      }
      status.textContent = result.accounts.length ? 'Select a decision for each account when ready.' : 'No accounts are queued for review.';
    } catch (error) {
      list.replaceChildren();
      status.textContent = error.message || 'Account reviews are unavailable.';
    } finally {
      loading = false;
      load.disabled = false;
    }
  }
  load.addEventListener('click', loadQueue);
  loadQueue();
})();

(() => {
  'use strict';
  const api = document.body.dataset.libraryApi + 'unit-index';
  const spreadsheet = '1vN6Z-dmAuIJeLSOaikIHuysiV4eczGwcEQHFITqrVwY';
  const scope = 'https://www.googleapis.com/auth/spreadsheets.readonly';
  const node = id => document.getElementById('unit-index-' + id);
  const rowsNode = node('rows'), status = node('status'), admin = node('admin'), sync = node('sync');
  const syncStatus = node('sync-status'), preview = node('preview'), apply = node('apply');
  const automaticStatus = node('automatic-status'), automaticConnect = node('automatic-connect');
  const automaticDisconnect = node('automatic-disconnect');
  const search = node('search'), years = node('years'), pathway = node('pathway');
  const list = node('list'), overview = node('overview'), overviewTitle = node('overview-title');
  const overviewStatus = node('overview-status'), overviewUnits = node('overview-units'), overviewContent = node('overview-content');
  const topicPage = node('topic'), topicBack = node('topic-back'), topicTitle = node('topic-title'), topicContent = node('topic-content');
  const topicKind = node('topic-kind'), topicParent = node('topic-parent');
  const unitPage = node('unit'), unitBack = node('unit-back'), unitTitle = node('unit-title'), unitContent = node('unit-content');
  let items = [], overviews = [], unitDetails = [], topicUnitPlans = null, automatic, automaticConfigured = false, isAdmin = false, tokenClient, pending;
  const sheetName = name => name === 'DMI' ? 'Design, Make, and Innovate' : name;
  const splitPathways = value => value.split(';').map(part => part.trim());
  const yearGroups = [
    ['junior', 'Junior School', [7, 8]], ['7', 'Year 7', [7]], ['8', 'Year 8', [8]],
    ['middle', 'Middle School', [9, 10]], ['9', 'Year 9', [9]], ['10', 'Year 10', [10]],
    ['senior', 'Senior School', [11, 12, 13]], ['11', 'Year 11', [11]],
    ['12', 'Year 12', [12]], ['13', 'Year 13', [13]]
  ];
  const message = (target, text, error = false) => {
    target.textContent = text;
    target.setAttribute('role', error ? 'alert' : 'status');
  };
  function element(tag, text) {
    const result = document.createElement(tag);
    result.textContent = text;
    return result;
  }
  function pathwayLink(name) {
    const link = element('a', name);
    link.href = '#pathway=' + encodeURIComponent(sheetName(name));
    return link;
  }
  function topicHref(name, fromPathway) {
    return '#topic=' + encodeURIComponent(name) +
      (fromPathway ? '&pathway=' + encodeURIComponent(fromPathway) : '');
  }
  function subtopicHref(topic, name, fromPathway) {
    return topicHref(topic, fromPathway) + '&subtopic=' + encodeURIComponent(name);
  }
  function unitLink(item, fromPathway, fromTopic, fromSubtopic) {
    const link = element('a', item.unit);
    link.href = '#unit=' + encodeURIComponent(item.id) +
      (fromTopic ? '&topic=' + encodeURIComponent(fromTopic) : '') +
      (fromPathway ? '&pathway=' + encodeURIComponent(fromPathway) : '') +
      (fromSubtopic ? '&subtopic=' + encodeURIComponent(fromSubtopic) : '');
    return link;
  }
  function plansFor(topic, subtopic = '') {
    const snapshot = topicUnitPlans?.find(entry => entry.topic === topic);
    return (snapshot?.plans || []).filter(plan => plan.subtopic === subtopic);
  }
  function planLink(plan, fromPathway) {
    const link = element('a', plan.years);
    link.href = '#plan=' + encodeURIComponent(plan.id) + '&topic=' + encodeURIComponent(plan.topic) +
      (fromPathway ? '&pathway=' + encodeURIComponent(fromPathway) : '');
    link.setAttribute('aria-label', 'Open ' + plan.topic + (plan.subtopic ? ' — ' + plan.subtopic : '') + ', years ' + plan.years);
    return link;
  }
  function sourceLink(item) {
    let url;
    try { url = new URL(item.url); } catch { url = null; }
    if (url && url.protocol === 'https:' && !url.username && !url.password) {
      const link = element('a', item.title);
      link.href = url.href;
      return link;
    }
    const text = element('span', item.title);
    if (item.url) text.append(element('span', ' (Link unavailable)'));
    return text;
  }
  function options(select, values, label) {
    const old = select.value;
    select.replaceChildren(element('option', label));
    select.firstChild.value = '';
    [...new Set(values)].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).forEach(value => {
      const option = element('option', value);
      option.value = value;
      select.append(option);
    });
    select.value = values.includes(old) ? old : '';
  }
  function yearOptions(values) {
    const old = years.value;
    years.replaceChildren(element('option', 'All years'));
    years.firstChild.value = '';
    for (const [value, label] of yearGroups) {
      const option = element('option', label);
      option.value = value;
      years.append(option);
    }
    [...new Set(values)].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).forEach(value => {
      const option = element('option', value);
      option.value = 'source:' + value;
      years.append(option);
    });
    years.value = yearGroups.some(group => group[0] === old) || values.some(value => 'source:' + value === old) ? old : '';
  }
  function matchesYears(source, selected) {
    if (!selected) return true;
    if (selected.startsWith('source:')) return source === selected.slice(7);
    const group = yearGroups.find(entry => entry[0] === selected);
    const match = source.trim().match(/^(?:years?\s*)?(\d{1,2})(?:\s*[-–—]\s*(?:years?\s*)?(\d{1,2}))?$/i);
    if (!group || !match) return false;
    const first = Number(match[1]), last = Number(match[2] || match[1]);
    return first <= last && group[2].some(year => year >= first && year <= last);
  }
  function headingYears(source) {
    const match = source.trim().match(/^(?:years?\s*)?(\d{1,2})(?:\s*[-–—]\s*(?:years?\s*)?(\d{1,2}))?$/i);
    if (!match) return source;
    if (!match[2] || match[1] === match[2]) return 'Year ' + match[1];
    return 'Years ' + match[1] + (Number(match[2]) === Number(match[1]) + 1 ? ' & ' : '–') + match[2];
  }
  function topicTable(items, fromPathway) {
    const topics = new Map();
    for (const item of items) {
      if (!topics.has(item.unit)) topics.set(item.unit, []);
      topics.get(item.unit).push(item);
    }
    const table = document.createElement('table');
    const head = document.createElement('thead'), headerRow = document.createElement('tr');
    for (const label of ['Topic', 'Year Group Unit Plans']) {
      const header = element('th', label);
      header.setAttribute('scope', 'col');
      headerRow.append(header);
    }
    head.append(headerRow);
    const body = document.createElement('tbody');
    function yearsFor(topic, subtopic = '') {
      const yearsCell = document.createElement('td');
      yearsCell.className = 'unit-index-topic-years';
      const snapshot = topicUnitPlans?.find(entry => entry.topic === topic);
      if (!subtopic && (!snapshot || snapshot.error)) {
        yearsCell.append(element('span', snapshot?.error || 'Unit Plans have not yet synced.'));
      }
      for (const plan of plansFor(topic, subtopic).filter(plan => matchesYears(plan.years, years.value))) {
        const group = document.createElement('span');
        if (plan.issue) group.append(element('span', (plan.years || plan.id || 'Unit Plan') + ' (Unit Plan unavailable)'));
        else group.append(planLink(plan, fromPathway));
        yearsCell.append(group);
      }
      return yearsCell;
    }
    for (const [topic, entries] of topics) {
      const row = document.createElement('tr'), topicCell = document.createElement('td');
      const link = element('a', topic);
      link.href = topicHref(topic, fromPathway);
      topicCell.append(link);
      const yearsCell = yearsFor(topic);
      row.append(topicCell, yearsCell);
      body.append(row);
      const subtopics = new Map();
      for (const item of entries.filter(item => item.subtopic)) {
        const query = search.value.trim().toLocaleLowerCase();
        if (![topic, item.subtopic, item.years, item.pathway, ...plansFor(topic, item.subtopic)
          .flatMap(plan => [plan.title, plan.years])].some(value => value.toLocaleLowerCase().includes(query))) continue;
        if (!subtopics.has(item.subtopic)) subtopics.set(item.subtopic, []);
        subtopics.get(item.subtopic).push(item);
      }
      for (const plan of (topicUnitPlans?.find(entry => entry.topic === topic)?.plans || [])) {
        const query = search.value.trim().toLocaleLowerCase();
        if (plan.subtopic && !subtopics.has(plan.subtopic) &&
            [topic, plan.subtopic, plan.title, plan.years, fromPathway || ''].some(value => value.toLocaleLowerCase().includes(query))) {
          subtopics.set(plan.subtopic, []);
        }
      }
      for (const [name] of subtopics) {
        const subRow = document.createElement('tr');
        subRow.className = 'unit-index-subtopic';
        const nameCell = document.createElement('td');
        const nameLink = element('a', name);
        nameLink.href = subtopicHref(topic, name, fromPathway);
        nameCell.append(nameLink);
        nameCell.setAttribute('aria-label', 'Sub-topic: ' + name);
        subRow.append(nameCell, yearsFor(topic, name));
        body.append(subRow);
      }
    }
    table.append(head, body);
    return table;
  }
  function render() {
    const query = search.value.trim().toLocaleLowerCase();
    const visible = items.filter(item => !item.missing &&
      (matchesYears(item.years, years.value) || (topicUnitPlans?.find(entry => entry.topic === item.unit)?.plans || [])
        .some(plan => matchesYears(plan.years, years.value))) &&
      [item.years, item.unit, item.subtopic, item.pathway, ...splitPathways(item.pathway).map(sheetName),
        ...(topicUnitPlans?.find(entry => entry.topic === item.unit)?.plans || []).flatMap(plan => [plan.title, plan.years, plan.subtopic || ''])]
        .some(value => value.toLocaleLowerCase().includes(query)));
    rowsNode.replaceChildren();
    const groups = new Map();
    for (const item of visible) {
      for (const name of new Set(splitPathways(item.pathway).map(sheetName))) {
        if (pathway.value && name !== pathway.value) continue;
        if (!groups.has(name)) groups.set(name, []);
        groups.get(name).push(item);
      }
    }
    for (const [path, entries] of [...groups].sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))) {
      const section = document.createElement('section');
      section.className = 'unit-index-group';
      const heading = document.createElement('h3');
      heading.append(pathwayLink(path));
      section.append(heading, topicTable(entries));
      rowsNode.append(section);
    }
    if (!groups.size) {
      rowsNode.append(element('p', items.some(item => !item.missing) ? 'No topics match these filters.' : 'No topics synced yet.'));
    }
    if (!query && !years.value && !pathway.value) {
      const active = items.filter(item => !item.missing);
      const unassigned = resourceRecords(active, 'unassignedResources');
      if (unassigned.records.length) {
        rowsNode.append(renderResources(active, 'unassignedResources', 'Resources awaiting topic assignment', true));
      }
    }
  }
  function display(result) {
    overviews = result.overviews;
    unitDetails = result.details || [];
    items = result.items;
    topicUnitPlans = result.topicUnitPlans;
    automatic = result.automatic;
    if (typeof result.isAdmin === 'boolean') isAdmin = result.isAdmin;
    if (typeof result.automaticConfigured === 'boolean') automaticConfigured = result.automaticConfigured;
    const active = items.filter(item => !item.missing);
    const activeTopics = new Set(active.map(item => item.unit));
    yearOptions([...active.map(item => item.years), ...(topicUnitPlans || [])
      .filter(entry => activeTopics.has(entry.topic)).flatMap(entry => entry.plans.map(plan => plan.years).filter(Boolean))]);
    options(pathway, active.flatMap(item => splitPathways(item.pathway).map(sheetName)), 'All pathways');
    render();
    message(status, result.syncedAt ? 'Last synced: ' + new Date(result.syncedAt).toLocaleString('en-NZ', { timeZone: 'Pacific/Auckland' }) : 'No spreadsheet sync has been applied yet.');
    if (isAdmin) {
      automaticConnect.hidden = !automaticConfigured;
      automaticDisconnect.hidden = !result.automatic;
      automaticConnect.textContent = result.automatic ? 'Reconnect automatic spreadsheet sync' : 'Connect automatic spreadsheet sync';
      message(automaticStatus, !automaticConfigured ? 'Automatic sync requires configuration.' :
        !result.automatic ? 'Automatic sync is not connected.' :
          result.automatic.lastError ? result.automatic.lastError :
            result.automatic.lastSuccess ? 'Automatic sync checks the spreadsheet every five minutes.' :
              'Automatic sync is connected and awaiting its first successful update.', Boolean(result.automatic?.lastError));
    }
    renderOverview();
  }
  function savedFor(item) {
    const saved = unitDetails.find(entry => entry.id === item.id);
    const details = saved?.details;
    return details && details.unit === item.unit && details.years === item.years &&
      details.pathway === item.pathway && details.subtopic === item.subtopic ? saved : null;
  }
  function renderOverview() {
    const params = new URLSearchParams(window.location.hash.slice(1));
    const id = params.get('unit'), plan = params.get('plan'), topic = params.get('topic'), name = params.get('pathway'), subtopic = params.get('subtopic');
    list.hidden = !!(id || plan || topic || name);
    overview.hidden = !!(id || plan || topic) || !name;
    topicPage.hidden = !!(id || plan) || !topic;
    unitPage.hidden = !(id || plan);
    if (plan) {
      renderPlan(plan, topic, name);
      return;
    }
    if (id) {
      renderUnit(id, name, topic, subtopic);
      return;
    }
    if (topic) {
      if (subtopic) renderSubtopic(topic, subtopic, name);
      else renderTopic(topic, name);
      return;
    }
    if (!name) return;
    overviewTitle.textContent = name;
    overviewUnits.replaceChildren(element('h3', 'Topics'));
    const matching = items.filter(item => !item.missing && splitPathways(item.pathway).some(part => sheetName(part) === name));
    if (matching.length) {
      overviewUnits.append(element('p', 'Select a topic for an overview or a year group for its details.'));
      overviewUnits.append(topicTable(matching, name));
    } else overviewUnits.append(element('p', 'No topics are listed for this pathway.'));
    overviewContent.replaceChildren();
    const data = overviews.find(item => item.name === name);
    if (!data) {
      message(overviewStatus, 'No overview has been synced for this pathway. Ask a Global administrator to sync the spreadsheet.', true);
      return;
    }
    message(overviewStatus, 'From the ' + name + ' spreadsheet sheet. Last synced: ' +
      new Date(data.syncedAt).toLocaleString('en-NZ', { timeZone: 'Pacific/Auckland' }) + '.');
    data.rows.forEach((row, index) => {
      const section = document.createElement('section');
      section.className = 'unit-index-overview-section';
      section.append(element('h3', row[0] || data.headings[0] + ' — row ' + (index + 2)));
      const details = document.createElement('dl');
      details.className = 'unit-index-overview-grid';
      for (let i = 1; i < data.headings.length; i++) {
        if (!row[i]) continue;
        const group = document.createElement('div');
        group.append(element('dt', data.headings[i]), element('dd', row[i]));
        details.append(group);
      }
      section.append(details);
      overviewContent.append(section);
    });
  }
  function renderTopic(topic, fromPathway) {
    const matching = items.filter(item => !item.missing && item.unit === topic);
    const validBack = fromPathway && matching.some(item =>
      splitPathways(item.pathway).some(part => sheetName(part) === fromPathway));
    topicBack.href = validBack ? '#pathway=' + encodeURIComponent(fromPathway) : '#unit-library';
    topicBack.textContent = validBack ? '← Back to ' + fromPathway : '← Back to Unit Library';
    topicKind.textContent = 'Topic';
    topicParent.hidden = true;
    topicParent.textContent = '';
    topicTitle.textContent = matching.length ? topic : 'Topic not found';
    topicContent.replaceChildren();
    if (!matching.length) {
      topicContent.append(element('p', 'This topic is not available in the Unit Library.'));
      return;
    }
    const navigation = document.createElement('section');
    navigation.className = 'topic-plan-navigation';
    navigation.append(element('h3', 'Year Group Unit Plans'));
    const table = document.createElement('table');
    const head = document.createElement('thead'), headerRow = document.createElement('tr');
    const snapshot = topicUnitPlans?.find(entry => entry.topic === topic);
    const showSubtopics = matching.some(item => item.subtopic) || (snapshot?.plans || []).some(plan => plan.subtopic);
    navigation.append(element('p', showSubtopics ?
      'Select a year group to open its Unit Plan or a sub-topic to explore its overview.' :
      'Select a year group to open its Unit Plan.'));
    for (const label of (showSubtopics ? ['Sub-topic', 'Year group', 'Pathway'] : ['Year group', 'Pathway'])) {
      const header = element('th', label);
      header.setAttribute('scope', 'col');
      headerRow.append(header);
    }
    head.append(headerRow);
    const body = document.createElement('tbody');
    if (!snapshot || snapshot.error) navigation.append(element('p', snapshot?.error || 'Unit Plans have not yet synced.'));
    const groups = new Map();
    for (const plan of (snapshot?.plans || []).filter(plan => plan.subtopic !== null)) {
      const name = plan.subtopic || '';
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(plan);
    }
    if (showSubtopics) {
      for (const name of new Set(matching.map(item => item.subtopic).filter(Boolean))) {
        if (!groups.has(name)) groups.set(name, []);
      }
    }
    for (const [name, plans] of groups) {
      const row = document.createElement('tr');
      if (showSubtopics) {
        const subtopicCell = document.createElement('td');
        subtopicCell.setAttribute('data-label', 'Sub-topic');
        if (name) {
          const subtopicLink = element('a', name);
          subtopicLink.href = subtopicHref(topic, name, validBack ? fromPathway : null);
          subtopicCell.append(subtopicLink);
        } else subtopicCell.append(element('span', 'Not specified'));
        row.append(subtopicCell);
      }
      const yearCell = document.createElement('td');
      yearCell.setAttribute('data-label', 'Year group');
      if (plans.length) {
        const yearLinks = document.createElement('div');
        yearLinks.className = 'unit-index-topic-years';
        for (const plan of plans) {
          const group = document.createElement('span');
          if (plan.issue) group.append(element('span', (plan.years || plan.id) + ' (Unit Plan unavailable)'));
          else group.append(planLink(plan, validBack ? fromPathway : null));
          yearLinks.append(group);
        }
        yearCell.append(yearLinks);
      }
      const pathwayCell = document.createElement('td');
      pathwayCell.className = 'unit-index-pathways';
      pathwayCell.setAttribute('data-label', 'Pathway');
      const pathwayItems = plans.length ? matching : matching.filter(item => item.subtopic === name);
      [...new Set(pathwayItems.flatMap(item => splitPathways(item.pathway)))]
        .forEach(part => pathwayCell.append(pathwayLink(part)));
      row.append(yearCell);
      row.append(pathwayCell);
      body.append(row);
    }
    table.append(head, body);
    const tableWrap = document.createElement('div');
    tableWrap.className = 'topic-plan-table-wrap';
    tableWrap.append(table);
    navigation.append(tableWrap);
    if (snapshot && !snapshot.error && !snapshot.plans.length) {
      navigation.append(element('p', 'No Unit Plans are recorded for this topic.'));
    }
    for (const plan of (snapshot?.plans || []).filter(plan => plan.issue)) {
      navigation.append(element('p', (plan.title || plan.id || 'Unit Plan') + ': ' + plan.issue));
    }
    topicContent.append(navigation);
    if (showSubtopics) {
      topicContent.append(renderTopicGuide(matching, 'topicGuide', 'Topic Overview'));
      topicContent.append(renderResources(matching, 'topicResources', 'Topic resources'));
      const assigned = new Set(matching.flatMap(item => {
        const saved = savedFor(item);
        return (saved?.details.unitPlans || []).filter(row => unitPlanMatchesSubtopic(row, item))
          .map(row => JSON.stringify(row));
      }));
      renderTopicUnits(matching, topicContent, {
        filterRecord: row => !assigned.has(JSON.stringify(row)),
        heading: 'Unit plans awaiting assignment',
        explanation: 'These Unit Index records cannot be matched to one sub-topic and year record.',
        hideEmpty: true
      });
    } else {
      topicContent.append(renderTopicGuide(matching, 'topicGuide', 'Topic Overview'));
      topicContent.append(renderResources(matching, 'topicResources', 'Topic resources'));
      renderTopicUnits(matching, topicContent);
    }
    topicContent.append(renderGapBox(matching, true));
    renderLegacyInformation(matching.filter(item => !item.subtopic), topicContent);
  }
  function renderSubtopic(topic, name, fromPathway) {
    const matching = items.filter(item => !item.missing && item.unit === topic && item.subtopic === name);
    const plans = plansFor(topic, name);
    const validBack = fromPathway && items.some(item => !item.missing && item.unit === topic &&
      splitPathways(item.pathway).some(part => sheetName(part) === fromPathway));
    topicBack.href = topicHref(topic, validBack ? fromPathway : null);
    topicBack.textContent = '← Back to ' + topic;
    topicKind.textContent = 'Sub-topic';
    topicParent.textContent = 'Part of ' + topic;
    topicParent.hidden = false;
    topicTitle.textContent = matching.length || plans.length ? name : 'Sub-topic not found';
    topicContent.replaceChildren();
    if (!matching.length && !plans.length) {
      topicContent.append(element('p', 'This sub-topic is not available in the Unit Library.'));
      return;
    }
    const years = document.createElement('section');
    years.className = 'topic-unit-library topic-year-links';
    years.append(element('h3', 'Year Group Unit Plans'));
    const snapshot = topicUnitPlans?.find(entry => entry.topic === topic);
    if (!snapshot || snapshot.error) years.append(element('p', snapshot?.error || 'Unit Plans have not yet synced.'));
    else if (!plans.length) years.append(element('p', 'No Unit Plans are recorded for this sub-topic.'));
    for (const plan of plans) {
      const paragraph = document.createElement('p');
      if (plan.issue) paragraph.append(element('span', (plan.years || plan.id) + ': ' + plan.issue));
      else paragraph.append(planLink(plan, validBack ? fromPathway : null));
      years.append(paragraph);
    }
    topicContent.append(years);
    if (matching.length) {
      topicContent.append(renderTopicGuide(matching, 'subtopicGuide', 'Sub-topic Overview'),
        renderResources(matching, 'subtopicResources', 'Sub-topic resources'));
      topicContent.append(renderGapBox(matching, true));
      renderLegacyInformation(matching, topicContent);
    } else topicContent.append(element('p', 'No Curriculum Map details are recorded for this sub-topic.'));
  }
  function resourceRecords(matching, field) {
    const saved = matching.map(savedFor);
    const records = saved.flatMap(entry => entry && Array.isArray(entry.details[field]) ? entry.details[field] : []);
    return { records: [...new Map(records.map(row => [JSON.stringify(row), row])).values()],
      incomplete: saved.some(entry => !entry || !Array.isArray(entry.details[field])) };
  }
  function renderResources(matching, field, title, showSourceTopic = false) {
    const section = document.createElement('section');
    section.className = 'unit-index-overview-section topic-resources';
    section.append(element('h3', title));
    const { records, incomplete } = resourceRecords(matching, field);
    if (incomplete) section.append(element('p', 'Some resource details have not been synced yet.'));
    if (!records.length && !incomplete) {
      section.append(element('p', 'No resources are recorded for this topic or sub-topic.'));
      return section;
    }
    if (!records.length) return section;
    section.append(element('p', showSourceTopic ?
      'These spreadsheet records could not be matched unambiguously to an active topic or sub-topic.' :
      'Resources are associated with the topic or sub-topic, not a particular year. Recorded evidence does not establish readiness.'));
    const list = document.createElement('ul');
    for (const record of records) {
      const entry = document.createElement('li');
      entry.append(sourceLink({ title: record.title, url: record.url }));
      if (!record.url) entry.append(element('span', ' (Link not provided)'));
      if (showSourceTopic) entry.append(element('p', 'Recorded topic: ' + record.topic +
        (record.subtopic ? ' · ' + record.subtopic : '')));
      for (const line of [record.type && 'Resource type: ' + record.type, record.description,
        record.status && 'Audit evidence: ' + record.status, record.action && 'Audit action: ' + record.action,
        record.registerStatus && 'Register evidence: ' + record.registerStatus,
        record.registerAction && 'Register action: ' + record.registerAction]) {
        if (line) entry.append(element('p', line));
      }
      list.append(entry);
    }
    section.append(list);
    return section;
  }
  function renderTopicGuide(matching, field, title) {
    const section = document.createElement('section');
    section.className = 'topic-guide';
    section.append(element('h3', title));
    const saved = matching.map(savedFor);
    if (saved.some(entry => !entry || !Object.hasOwn(entry.details, field))) {
      section.append(element('p', title + ' details have not been synced yet.'));
      return section;
    }
    const plans = [...new Map(saved.map(entry => [JSON.stringify(entry.details[field]), entry.details[field]])).values()];
    if (plans.length !== 1) {
      section.append(element('p', title + ' details do not agree across year records. Check the spreadsheet sync.'));
      return section;
    }
    const plan = plans[0];
    if (!plan) {
      section.append(element('p', field === 'subtopicGuide' ? 'No Sub-topic Overview is registered for this sub-topic.' :
        'No topic spreadsheet is linked in the Topic Index.'));
      return section;
    }
    return renderGuideContent(section, plan);
  }
  function renderGuideContent(section, plan) {
    section.append(sourceLink({ title: 'Open topic spreadsheet', url: plan.url }));
    if (plan.error) {
      section.append(element('p', plan.error));
      return section;
    }
    if (plan.status) section.append(element('p', 'Spreadsheet status: ' + plan.status + '.'));
    if (plan.planned) {
      section.append(element('p', 'This overview is planned; no worksheet is available yet.'));
      return section;
    }
    if (!automaticConfigured || !automatic || automatic.lastError || !automatic.lastSuccess) {
      section.append(element('p', 'Automatic sync is unavailable or has not succeeded; this information may be out of date.'));
    }
    const content = document.createElement('div');
    content.className = 'topic-guide-sections';
    for (const field of plan.sections) {
      const card = document.createElement('section');
      card.className = 'topic-guide-section';
      card.append(element('h4', field.title), element('p', field.content));
      if (field.guidance) card.append(element('p', 'Guidance: ' + field.guidance));
      content.append(card);
    }
    section.append(content);
    return section;
  }
  function unitPlanMatchesSubtopic(row, item) {
    if (!item.subtopic || row.unit.title.trim().toLocaleLowerCase() !== item.subtopic.trim().toLocaleLowerCase()) return false;
    return items.filter(other => !other.missing && other.unit === item.unit &&
      other.subtopic.trim().toLocaleLowerCase() === item.subtopic.trim().toLocaleLowerCase()).length === 1;
  }
  function renderTopicUnits(matching, target, {
    filterRecord = () => true, heading = 'Units, lessons and activities', hideEmpty = false, explanation = '',
    emptyMessage = 'No units are listed in the Unit Index for this topic.'
  } = {}) {
    const section = document.createElement('section');
    section.className = 'topic-unit-library';
    section.append(element('h3', heading));
    const current = matching.filter(item => !item.missing);
    const saved = current.map(savedFor).filter(Boolean);
    if (!saved.some(entry => Array.isArray(entry.details.unitPlans))) {
      section.append(element('p', 'Unit Index details have not been synced yet.'));
      target.append(section);
      return;
    }
    const records = [...new Map(saved.flatMap(entry => entry.details.unitPlans || [])
      .filter(filterRecord).map(row => [JSON.stringify(row), row])).values()];
    const incomplete = saved.length !== current.length || saved.some(entry => !Array.isArray(entry.details.unitPlans));
    if (!records.length) {
      if (hideEmpty && !incomplete) return;
      section.append(element('p', incomplete ? 'Some topic records have not yet received Unit Index details.' :
        emptyMessage));
      target.append(section);
      return;
    }
    section.append(element('p', 'Lessons and links are from the spreadsheet. Linked lessons and earlier audit information have not been verified here.'));
    if (explanation) section.append(element('p', explanation));
    if (incomplete) {
      section.append(element('p', 'Some topic records have not yet received Unit Index details.'));
    }
    if (!automaticConfigured || !automatic || automatic.lastError || !automatic.lastSuccess) {
      section.append(element('p', 'Automatic sync is unavailable or has not succeeded; this information may be out of date.'));
    }
    const units = new Map();
    for (const record of records) {
      const key = JSON.stringify([record.pathway, record.unit]);
      if (!units.has(key)) units.set(key, { key, pathway: record.pathway, unit: record.unit, lessons: new Map() });
      const unit = units.get(key);
      const lessonKey = JSON.stringify(record.lesson);
      if (!unit.lessons.has(lessonKey)) unit.lessons.set(lessonKey, { lesson: record.lesson, activities: [] });
      unit.lessons.get(lessonKey).activities.push(record);
    }
    const lessonName = title => title.trim().replace(/^(?:lesson\s*)?\d+\s*[.):\-]\s*/i, '').toLocaleLowerCase();
    for (const unit of units.values()) {
      const card = document.createElement('article');
      card.className = 'topic-unit-card';
      card.append(element('p', unit.pathway), element('h4', 'Unit plan'), sourceLink(unit.unit));
      if (!unit.unit.url) card.append(element('span', ' · Link not provided'));
      const recorded = [...unit.lessons.values()];
      const recordedNames = new Set(recorded.filter(item => item.lesson.title).map(item => lessonName(item.lesson.title)));
      const placeholders = new Map();
      for (const entry of saved) {
        const hub = entry.details.hub || [];
        const matchingPlans = (entry.details.unitPlans || []).filter(row =>
          JSON.stringify([row.pathway, row.unit]) === unit.key);
        const sameNamePlans = [...units.values()].filter(other => other.pathway === unit.pathway &&
          other.unit.title.trim().toLocaleLowerCase() === unit.unit.title.trim().toLocaleLowerCase());
        const matchingUnits = hub.filter(row => (row.type || '').toLocaleLowerCase() === 'unit' &&
          row.title.trim().toLocaleLowerCase() === unit.unit.title.trim().toLocaleLowerCase());
        if (!matchingPlans.length || sameNamePlans.length !== 1 || matchingUnits.length !== 1) continue;
        for (const row of hub) {
          if ((row.type || '').toLocaleLowerCase() !== 'lesson' ||
              !['catalogue card only', 'planning card in source'].includes((row.status || '').toLocaleLowerCase()) ||
              !row.title || recordedNames.has(lessonName(row.title))) continue;
          placeholders.set(lessonName(row.title), row);
        }
      }
      const renderLesson = ({ lesson, activities }) => {
        const lessonCard = document.createElement('section');
        lessonCard.className = 'topic-unit-lesson';
        const heading = document.createElement('h5');
        heading.append(lesson.title ? sourceLink(lesson) : element('span', 'Lesson not specified'));
        lessonCard.append(heading);
        if (lesson.title && !lesson.url) lessonCard.append(element('p', 'Lesson link not provided.'));
        const list = document.createElement('ul');
        for (const record of activities) {
          if (!record.activity.title && !record.evidence) continue;
          const entry = document.createElement('li');
          if (record.activity.title) {
            entry.append(sourceLink(record.activity));
            if (!record.activity.url) entry.append(element('span', ' · Link not provided'));
          }
          if (record.evidence) entry.append(element('p', record.evidence));
          list.append(entry);
        }
        if (list.firstChild) lessonCard.append(element('strong', 'Activities'), list);
        return lessonCard;
      };
      const linked = recorded.filter(item => item.lesson.url || !item.lesson.title);
      if (linked.length) {
        card.append(element('h5', 'Linked lessons'));
        const lessons = document.createElement('div');
        lessons.className = 'topic-unit-lessons';
        for (const item of linked) lessons.append(renderLesson(item));
        card.append(lessons);
      }
      const unlinked = recorded.filter(item => item.lesson.title && !item.lesson.url);
      if (unlinked.length || placeholders.size) {
        const notLive = document.createElement('section');
        notLive.className = 'topic-unit-not-live';
        notLive.append(element('h5', 'Not Live Lessons'),
          element('p', 'Lessons without a link or marked as planning or catalogue-only in the earlier HUB audit. Readiness is not verified and audit information may be out of date.'));
        const lessons = document.createElement('div');
        lessons.className = 'topic-unit-lessons';
        const pending = [
          ...unlinked.map(item => ({ item, sequence: item.lesson.title.match(/^(?:lesson\s*)?(\d+)\s*[.):\-]/i)?.[1] })),
          ...[...placeholders.values()].map(row => ({ row, sequence: row.sequence }))
        ];
        pending.sort((a, b) => (Number(a.sequence) || Infinity) - (Number(b.sequence) || Infinity));
        for (const { item, row } of pending) {
          if (item) {
            lessons.append(renderLesson(item));
          } else {
            const placeholder = document.createElement('section');
            placeholder.className = 'topic-unit-lesson';
            placeholder.append(element('h5', row.sequence ? `${row.sequence}. ${row.title}` : row.title),
              element('p', row.status));
            if (row.notes) placeholder.append(element('p', row.notes));
            lessons.append(placeholder);
          }
        }
        notLive.append(lessons);
        card.append(notLive);
      }
      section.append(card);
    }
    target.append(section);
  }
  function renderGapBox(matching, includeSyncWarning = false) {
    const gapBox = document.createElement('section');
    gapBox.className = 'unit-content-gaps';
    gapBox.append(element('h3', 'Topic Content Gaps'));
    const gapList = document.createElement('div');
    gapList.className = 'unit-content-gap-list';
    const notices = [];
    if (includeSyncWarning && (!automaticConfigured || !automatic || automatic.lastError || !automatic.lastSuccess)) {
      notices.push('Automatic sync is unavailable or has not succeeded; this information may be out of date.');
    }
    for (const item of matching) {
      const saved = savedFor(item);
      const label = [item.subtopic, item.years].filter(Boolean).join(' · ');
      if (!saved) {
        notices.push(label + ': topic details have not been synced for this version.');
        continue;
      }
      const record = saved.details;
      if (!record.gaps.length) {
        notices.push(label + ': Topic Index gap reference: ' + (record.summary.gapReference || 'not provided') + '.');
      }
      record.gaps.forEach(gap => {
        const entry = document.createElement('article');
        entry.className = 'unit-content-gap';
        const header = document.createElement('div');
        header.className = 'unit-content-gap-header';
        header.append(element('h4', gap.unit || item.unit));
        if (gap.status) {
          const status = element('span', gap.status);
          status.className = 'unit-content-gap-status';
          header.append(status);
        }
        entry.append(header);
        const context = [item.subtopic, gap.year && 'Year ' + gap.year, gap.type].filter(Boolean).join(' · ');
        if (context) {
          const meta = element('p', context);
          meta.className = 'unit-content-gap-meta';
          entry.append(meta);
        }
        if (gap.action) {
          const action = document.createElement('div');
          action.className = 'unit-content-gap-action';
          action.append(element('strong', 'Development action'), element('p', gap.action));
          entry.append(action);
        }
        if (gap.resources) {
          const resources = document.createElement('div');
          resources.className = 'unit-content-gap-resources';
          resources.append(element('strong', 'Existing resources'));
          const list = document.createElement('ul');
          gap.resources.split(';').map(value => value.trim()).filter(Boolean)
            .forEach(value => list.append(element('li', value)));
          resources.append(list);
          entry.append(resources);
        }
        if (gap.statement || gap.source || gap.page) {
          const curriculum = document.createElement('details');
          curriculum.className = 'unit-content-gap-curriculum';
          curriculum.append(element('summary', 'Curriculum statement and source'));
          if (gap.statement) curriculum.append(element('p', gap.statement));
          if (gap.source || gap.page) curriculum.append(element('p', [gap.source, gap.page && 'Page ' + gap.page].filter(Boolean).join(' · ')));
          entry.append(curriculum);
        }
        gapList.append(entry);
      });
    }
    if (gapList.firstChild) gapBox.append(gapList);
    notices.forEach(notice => gapBox.append(element('p', notice)));
    return gapBox;
  }
  function renderUnit(id, fromPathway, fromTopic, fromSubtopic) {
    const item = items.find(entry => entry.id === id);
    const validBack = item && fromPathway && splitPathways(item.pathway).some(part => sheetName(part) === fromPathway);
    const validTopic = item && item.unit === fromTopic;
    const topicPathway = validTopic && fromPathway && items.some(entry => entry.unit === fromTopic &&
      splitPathways(entry.pathway).some(part => sheetName(part) === fromPathway));
    const validSubtopic = validTopic && item.subtopic && fromSubtopic === item.subtopic;
    unitBack.href = validSubtopic ? subtopicHref(fromTopic, fromSubtopic, topicPathway ? fromPathway : null) :
      validTopic ? topicHref(fromTopic, topicPathway ? fromPathway : null) :
      validBack ? '#pathway=' + encodeURIComponent(fromPathway) : '#unit-library';
    unitBack.textContent = validSubtopic ? '← Back to ' + fromSubtopic :
      validTopic ? '← Back to ' + fromTopic :
      validBack ? '← Back to ' + fromPathway : '← Back to Unit Library';
    unitContent.replaceChildren();
    if (!item || item.removalConfirmed) {
      unitTitle.textContent = 'Topic not found';
      unitContent.append(element('p', 'This topic is not available in the Unit Library.'));
      return;
    }
    unitTitle.textContent = item.subtopic ? item.subtopic + ' - ' + headingYears(item.years) : item.unit;
    if (item.missing) {
      const warning = element('p', 'Not in the latest spreadsheet sync — review.');
      warning.className = 'unit-index-missing';
      unitContent.append(warning);
    }
    const details = document.createElement('dl');
    details.className = 'course-details';
    const yearRow = document.createElement('div');
    yearRow.append(element('dt', 'Years'), element('dd', item.years));
    if (item.subtopic) {
      const subtopicRow = document.createElement('div');
      subtopicRow.append(element('dt', 'Sub-topic'), element('dd', item.subtopic));
      details.append(subtopicRow);
    }
    const pathwayRow = document.createElement('div');
    const pathwayValue = document.createElement('dd');
    pathwayValue.className = 'unit-index-pathways';
    splitPathways(item.pathway).forEach(part => pathwayValue.append(pathwayLink(part)));
    pathwayRow.append(element('dt', 'Pathway'), pathwayValue);
    details.append(yearRow, pathwayRow);
    unitContent.append(details);
    renderRecordContents(item, unitContent, true, true);
  }
  function renderRecordContents(item, target, showPlan, showGaps) {
    const saved = savedFor(item);
    if (!saved) {
      target.append(element('p', 'Topic details have not been synced for this version. Wait for automatic sync or ask an administrator to check it.'));
      return;
    }
    const record = saved.details;
    const syncText = 'Topic details last synced: ' +
      new Date(saved.syncedAt).toLocaleString('en-NZ', { timeZone: 'Pacific/Auckland' }) + '.';
    const warning = !automaticConfigured || !automatic ? ' Automatic sync is not connected; this information may be out of date.' :
      automatic.lastError ? ' Automatic sync failed; this information may be out of date.' :
        !automatic.lastSuccess ? ' Automatic sync has not yet succeeded; this information may be out of date.' : '';
    target.append(element('p', syncText + warning));
    if (showPlan && record.spreadsheetUnitPlan && !item.missing) {
      target.append(renderTopicGuide([item], 'spreadsheetUnitPlan', 'Unit Plan'));
    }
    if (item.subtopic && !item.missing) {
      renderTopicUnits([item], target, {
        filterRecord: row => unitPlanMatchesSubtopic(row, item),
        hideEmpty: Boolean(record.spreadsheetUnitPlan && !record.spreadsheetUnitPlan.error),
        explanation: 'Matched by sub-topic and unit plan name; the Unit Index does not specify a year group.',
        emptyMessage: 'No unit plan can be matched unambiguously to this sub-topic and year record.'
      });
    }
    if (showGaps) target.append(renderGapBox([item]));
    const summary = document.createElement('section');
    summary.className = 'unit-index-overview-section';
    summary.append(element('h3', 'Topic details'));
    for (const [label, value] of [['Role in 2027', record.summary.role], ['Topic plan status', record.summary.plan],
      ['Resource evidence', record.summary.resources], ['HUB status', record.summary.hub], ['Next action', record.summary.nextAction]]) {
      if (value) summary.append(element('p', label + ': ' + value));
    }
    target.append(summary);
    function evidenceSection(title, records, format) {
      const section = document.createElement('section');
      section.className = 'unit-index-overview-section';
      section.append(element('h3', title));
      if (!records.length) section.append(element('p', 'No matching records were found in this spreadsheet sheet.'));
      else {
        const ul = document.createElement('ul');
        for (const record of records) {
          const li = document.createElement('li');
          const name = element('strong', record.title || 'Untitled');
          let url;
          try { url = new URL(record.url); } catch { url = null; }
          if (url && url.protocol === 'https:' && !url.username && !url.password) {
            const link = document.createElement('a');
            link.href = url.href;
            link.append(name);
            li.append(link);
          } else li.append(name);
          for (const line of format(record)) if (line) li.append(element('p', line));
          ul.append(li);
        }
        section.append(ul);
      }
      target.append(section);
    }
    evidenceSection('HUB Topics & Lessons and HUB Kit Activities', record.hub, entry => [
      [entry.type, entry.sequence && 'Sequence ' + entry.sequence, entry.status].filter(Boolean).join(' · '), entry.notes
    ]);
    const resourceField = item.subtopic ? 'subtopicResources' : 'topicResources';
    if (Array.isArray(record[resourceField])) {
      target.append(renderResources([item], resourceField, 'Resources'));
    } else {
      evidenceSection('Drive Content Audit', record.drive, entry => [
        entry.description, entry.status && 'Evidence status: ' + entry.status, entry.action && 'Action: ' + entry.action
      ]);
    }
    evidenceSection('Operational HUB Audit', record.audit, entry => [
      entry.description, entry.limitations && 'Limitations: ' + entry.limitations
    ]);
  }
  function renderLegacyInformation(matching, target) {
    const unmatched = matching.filter(item => {
      const id = savedFor(item)?.details.spreadsheetUnitPlan?.documentId;
      return !id || !plansFor(item.unit, item.subtopic).some(plan => plan.id === id && !plan.issue);
    });
    for (const item of unmatched) {
      const section = document.createElement('section');
      section.className = 'unit-index-overview-section';
      section.append(element('h3', 'Additional information — ' + headingYears(item.years)));
      renderRecordContents(item, section, false, false);
      target.append(section);
    }
  }
  function renderPlan(id, topic, fromPathway) {
    const snapshot = topicUnitPlans?.find(entry => entry.topic === topic);
    const matches = (snapshot?.plans || []).filter(plan => plan.id === id);
    const plan = matches.length === 1 && !matches[0].issue ? matches[0] : null;
    const topicItems = items.filter(item => !item.missing && item.unit === topic);
    const validPathway = fromPathway && topicItems.some(item =>
      splitPathways(item.pathway).some(part => sheetName(part) === fromPathway));
    unitBack.href = plan?.subtopic ? subtopicHref(topic, plan.subtopic, validPathway ? fromPathway : null) :
      topicItems.length ? topicHref(topic, validPathway ? fromPathway : null) : '#unit-library';
    unitBack.textContent = plan?.subtopic ? '← Back to ' + plan.subtopic :
      topicItems.length ? '← Back to ' + topic : '← Back to Unit Library';
    unitContent.replaceChildren();
    if (!plan || !topicItems.length) {
      unitTitle.textContent = 'Unit Plan unavailable';
      unitContent.append(element('p', snapshot?.error || 'This Unit Plan is missing, ambiguous or could not be synced.'));
      return;
    }
    unitTitle.textContent = plan.title + ' - ' + headingYears(plan.years);
    const section = document.createElement('section');
    section.className = 'topic-guide';
    section.append(element('h3', 'Unit Plan'));
    unitContent.append(renderGuideContent(section, plan));
    const matching = topicItems.filter(item => savedFor(item)?.details.spreadsheetUnitPlan?.documentId === id);
    if (matching.length === 1) renderRecordContents(matching[0], unitContent, false, true);
    else if (matching.length > 1) unitContent.append(element('p', 'Curriculum Map details are ambiguous and have not been assigned to this Unit Plan.'));
  }
  function navigateOverview() {
    if (window.location.hash.startsWith('#pathway=') || window.location.hash.startsWith('#topic=') || window.location.hash.startsWith('#unit=') ||
        window.location.hash.startsWith('#plan=') ||
        window.location.hash === '#unit-library') {
      document.getElementById('library-tab-units').click();
    }
    renderOverview();
  }
  window.addEventListener('hashchange', navigateOverview);
  async function request(url, options) {
    const response = await fetch(url, options);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Unit Library request failed.');
    return data;
  }
  function parseSheet(valueRanges) {
    const values = valueRanges?.[0]?.values;
    const expected = ['Topic ID', 'Years', 'Topics', 'Sub-topic', 'Pathway'];
    if (!Array.isArray(values) || !Array.isArray(values[0])) {
      throw new Error('The Topic Index columns have changed. Check the spreadsheet headers before syncing.');
    }
    const columns = expected.map(name => values[0].flatMap((value, i) =>
      String(value).trim().toLowerCase() === name.toLowerCase() ? [i] : []));
    if (columns.some(matches => matches.length !== 1)) {
      throw new Error('The Topic Index columns have changed. Check the spreadsheet headers before syncing.');
    }
    if (values.length > 1001) throw new Error('The Topic Index exceeds 1000 rows. Nothing was changed.');
    const rows = [];
    for (let i = 1; i < values.length; i++) {
      const row = values[i] || [];
      const [id, years, unit, subtopic, pathway] = columns.map(column => String(row[column[0]] || ''));
      if ([id, years, unit, subtopic, pathway].some(value => value.trim())) {
        rows.push({ id, years, unit, subtopic, pathway });
      }
    }
    return rows;
  }
  function parseOverviews(valueRanges, names) {
    if (!Array.isArray(valueRanges) || valueRanges.length !== names.length) {
      throw new Error('Some pathway sheets could not be read. Nothing was changed.');
    }
    return names.map((name, index) => {
      const values = valueRanges[index]?.values;
      if (!Array.isArray(values) || values.length < 2 || values.length > 1001 ||
          !Array.isArray(values[0]) || values[0].length < 2 || values[0].length > 20 ||
          values[0].some(value => !String(value).trim())) {
        throw new Error('The ' + name + ' pathway sheet is empty or has invalid headings or dimensions. Nothing was changed.');
      }
      const headings = values[0].map(value => String(value));
      const rows = values.slice(1).filter(row => row.some(value => String(value).trim())).map(row => {
        if (row.length > headings.length) throw new Error('The ' + name + ' pathway sheet has data without a heading. Nothing was changed.');
        return headings.map((_, i) => String(row[i] ?? ''));
      });
      if (!rows.length) throw new Error('The ' + name + ' pathway sheet is empty. Nothing was changed.');
      return { name, headings, rows };
    });
  }
  function showPreview(result, data) {
    pending = { ...data, revision: result.revision };
    preview.replaceChildren(element('h3', 'Review spreadsheet changes'));
    for (const [label, list] of [['New', result.added], ['Changed', result.changed], ['Missing from spreadsheet (hidden after sync; kept for review)', result.missing]]) {
      preview.append(element('h4', label + ' (' + list.length + ')'));
      const ul = document.createElement('ul');
      for (const entry of list) {
        const describe = item => `${item.years} — ${item.unit}${item.subtopic ? ' — ' + item.subtopic : ''} — ${item.pathway}`;
        ul.append(element('li', entry.after ? describe(entry.before) + ' → ' + describe(entry.after) : describe(entry)));
      }
      preview.append(ul);
    }
    preview.append(element('p', result.unchanged + ' unchanged. Missing topics are hidden from the library and can return if restored in the spreadsheet.'));
    preview.append(element('h4', 'New or changed pathway overviews (' + result.changedOverviews.length + ')'));
    const overviewList = document.createElement('ul');
    result.changedOverviews.forEach(name => overviewList.append(element('li', name)));
    preview.append(overviewList);
    preview.hidden = false;
    apply.hidden = false;
  }
  async function receivedToken(result) {
    if (result.error || !result.access_token) {
      message(syncStatus, 'Google permission was denied or expired. Nothing was changed.', true);
      sync.disabled = false;
      return;
    }
    try {
      message(syncStatus, 'Reading the Topic Index...');
      const ranges = new URLSearchParams();
      ranges.append('ranges', "'Topic Index'");
      const response = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${spreadsheet}/values:batchGet?${ranges}`, {
        headers: { Authorization: 'Bearer ' + result.access_token }
      });
      if (!response.ok) throw new Error('Google could not read the spreadsheet (HTTP ' + response.status + '). Check access and the Sheets API.');
      const rows = parseSheet((await response.json()).valueRanges);
      const names = [...new Set(rows.flatMap(row => splitPathways(row.pathway).map(sheetName)))];
      if (!names.length || names.length > 50 || names.some(name => !name)) {
        throw new Error('The Topic Index contains an invalid pathway list. Nothing was changed.');
      }
      const overviewRanges = new URLSearchParams();
      names.forEach(name => overviewRanges.append('ranges', "'" + name.replace(/'/g, "''") + "'"));
      message(syncStatus, 'Reading pathway sheets...');
      const overviewResponse = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${spreadsheet}/values:batchGet?${overviewRanges}`, {
        headers: { Authorization: 'Bearer ' + result.access_token }
      });
      if (!overviewResponse.ok) throw new Error('Google could not read every pathway sheet (HTTP ' + overviewResponse.status + '). Check sheet names and access. Nothing was changed.');
      const data = { rows, overviews: parseOverviews((await overviewResponse.json()).valueRanges, names) };
      const resultPreview = await request(api + '/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
      showPreview(resultPreview, data);
      message(syncStatus, 'Check the changes before applying them.');
    } catch (error) {
      message(syncStatus, error.message, true);
    } finally { sync.disabled = false; }
  }
  sync.addEventListener('click', () => {
    pending = null;
    preview.hidden = true;
    apply.hidden = true;
    sync.disabled = true;
    message(syncStatus, 'Allow Google access to read the spreadsheet.');
    try { tokenClient.requestAccessToken(); }
    catch {
      sync.disabled = false;
      message(syncStatus, 'Google sign-in could not open. Allow pop-ups and retry.', true);
    }
  });
  apply.addEventListener('click', async () => {
    if (!pending) return;
    apply.disabled = true;
    sync.disabled = true;
    try {
      const result = await request(api + '/apply', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(pending) });
      pending = null;
      preview.hidden = true;
      apply.hidden = true;
      display(result);
      message(syncStatus, 'Spreadsheet changes applied.');
    } catch (error) { message(syncStatus, error.message, true); }
    finally { apply.disabled = false; sync.disabled = false; }
  });
  automaticDisconnect.addEventListener('click', async () => {
    automaticDisconnect.disabled = true;
    try {
      await request(api + '/automatic/disconnect', { method: 'POST' });
      display({ ...(await request(api)), isAdmin });
      message(syncStatus, 'Automatic sync disconnected. The last saved details remain available.');
    } catch (error) { message(syncStatus, error.message, true); }
    finally { automaticDisconnect.disabled = false; }
  });
  [search, years, pathway].forEach(input => input.addEventListener('input', render));
  request(api).then(result => {
    display(result);
    navigateOverview();
    if (!result.isAdmin) return;
    admin.hidden = false;
    if (!result.googleClientId) {
      message(syncStatus, 'Google sync is not configured. Ask an administrator to configure the existing Google OAuth client.', true);
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.onload = () => {
      if (!globalThis.google?.accounts?.oauth2) {
        message(syncStatus, 'Google sign-in is unavailable. Retry loading the page.', true);
        return;
      }
      tokenClient = globalThis.google.accounts.oauth2.initTokenClient({
        client_id: result.googleClientId, scope, callback: receivedToken,
        error_callback: () => { sync.disabled = false; message(syncStatus, 'Google sign-in was closed or blocked. Nothing was changed.', true); }
      });
      sync.disabled = false;
      message(syncStatus, 'Only Global administrators can sync this list.');
    };
    script.onerror = () => message(syncStatus, 'Google sign-in could not load. Check browser restrictions and retry.', true);
    document.head.append(script);
  }).catch(error => message(status, error.message, true));
})();

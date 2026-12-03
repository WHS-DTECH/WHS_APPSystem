// Fetch and display the staff_upload table
function setDefaultUploadDateToday() {
  const uploadDateInput = document.getElementById('uploadDate');
  if (!uploadDateInput) return;
  const now = new Date();
  const yyyy = String(now.getFullYear());
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  uploadDateInput.value = `${yyyy}-${mm}-${dd}`;
}

async function fetchAndRenderStaffUploadTable() {
  const container = document.getElementById('departmentTableContainer');
  try {
    const response = await fetch('/api/staff_upload/all');
    const result = await response.json();
    if (!response.ok || !Array.isArray(result.staff)) throw new Error('Failed to load staff upload data.');
    try {
      const departmentResponse = await fetch('/api/staff_upload/departments');
      const departments = await departmentResponse.json();
      if (!departmentResponse.ok || !Array.isArray(departments.assignments)) {
        throw new Error('Staff department assignments are unavailable.');
      }
      renderStaffUploadTable(result.staff, departments.assignments);
    } catch (error) {
      renderStaffUploadTable(result.staff, null);
      container.insertAdjacentHTML('afterbegin', '<div class="error">Staff department assignments are unavailable. Retry or contact an administrator.</div>');
    }
  } catch (error) {
    if (container) container.innerHTML = '<div class="error">Failed to load staff upload data.</div>';
  }
}

function ensureUploadProgressUi() {
  let wrap = document.getElementById('uploadProgressWrap');
  if (wrap) return wrap;

  const uploadResult = document.getElementById('uploadResult');
  if (!uploadResult || !uploadResult.parentNode) return null;

  wrap = document.createElement('div');
  wrap.id = 'uploadProgressWrap';
  wrap.style.marginTop = '0.75rem';
  wrap.style.display = 'none';

  const label = document.createElement('div');
  label.id = 'uploadProgressLabel';
  label.style.fontSize = '0.9rem';
  label.style.marginBottom = '0.25rem';
  label.textContent = 'Preparing upload...';

  const progress = document.createElement('progress');
  progress.id = 'uploadProgressBar';
  progress.max = 100;
  progress.value = 0;
  progress.style.width = '100%';
  progress.style.height = '16px';

  wrap.appendChild(label);
  wrap.appendChild(progress);
  uploadResult.parentNode.insertBefore(wrap, uploadResult.nextSibling);
  return wrap;
}

function setUploadProgress(stepLabel, pct) {
  const wrap = ensureUploadProgressUi();
  if (!wrap) return;
  const label = document.getElementById('uploadProgressLabel');
  const bar = document.getElementById('uploadProgressBar');
  wrap.style.display = 'block';
  if (label) label.textContent = `${stepLabel} ${Math.max(0, Math.min(100, Math.round(pct)))}%`;
  if (bar) bar.value = Math.max(0, Math.min(100, pct));
}

function hideUploadProgress() {
  const wrap = document.getElementById('uploadProgressWrap');
  if (wrap) wrap.style.display = 'none';
}

function uploadStaffWithProgress(payload, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/staff_upload');
    xhr.setRequestHeader('Content-Type', 'application/json');

    xhr.upload.onprogress = (evt) => {
      if (evt.lengthComputable && onProgress) {
        const pct = (evt.loaded / evt.total) * 100;
        onProgress(pct);
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(JSON.parse(xhr.responseText));
        } catch (err) {
          reject(new Error('Invalid JSON response from server'));
        }
      } else {
        let errMsg = `Upload failed with status ${xhr.status}`;
        try {
          const parsed = JSON.parse(xhr.responseText);
          if (parsed && parsed.error) errMsg = parsed.error;
        } catch (_) {}
        reject(new Error(errMsg));
      }
    };

    xhr.onerror = () => reject(new Error('Network error during upload'));
    xhr.send(JSON.stringify(payload));
  });
}

function escHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function normalizeHeader(value) {
  return String(value || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

function csvHasAnyAlias(headers, aliases) {
  const normalizedHeaders = (headers || []).map(normalizeHeader);
  return aliases.some(alias => normalizedHeaders.includes(normalizeHeader(alias)));
}

function validateRequiredCsvHeaders(headers) {
  const required = [
    { label: 'Code', aliases: ['code', 'staff_code', 'staff code'] },
    { label: 'Last Name', aliases: ['last_name', 'last name', 'surname', 'family_name'] },
    { label: 'First Name', aliases: ['first_name', 'first name', 'given_name', 'forename'] },
    { label: 'Title', aliases: ['title'] },
    { label: 'Email (School)', aliases: ['email_school', 'email school', 'email', 'school_email', 'email_address', 'email address'] }
  ];

  const missing = required
    .filter(field => !csvHasAnyAlias(headers, field.aliases))
    .map(field => field.label);

  return {
    ok: missing.length === 0,
    missing
  };
}

function looksLikeHeaderlessStaffRow(row) {
  if (!Array.isArray(row) || row.length < 4) return false;
  const code = String(row[0] || '').trim();
  const lastName = String(row[1] || '').trim();
  const firstName = String(row[2] || '').trim();
  const title = String(row[3] || '').trim();

  if (!code || !lastName || !firstName) return false;
  if (/code|last|first|title|email/i.test(`${code} ${lastName} ${firstName} ${title}`)) return false;
  if (code.length > 10) return false;
  return true;
}

function prepareStaffCsv(rows) {
  const firstRow = Array.isArray(rows) && rows.length > 0 ? rows[0] : [];
  const hasHeaderRow = !looksLikeHeaderlessStaffRow(firstRow);

  if (hasHeaderRow) {
    const headers = firstRow;
    const data = rows.slice(1).filter(rowArr => rowArr.length >= 4 && rowArr.join() !== headers.join());
    return { headers, data, inferredHeaders: false };
  }

  const headers = ['Code', 'Last Name', 'First Name', 'Title', 'Email (School)'];
  const data = rows.filter(rowArr => Array.isArray(rowArr) && rowArr.length >= 4);
  return { headers, data, inferredHeaders: true };
}

function renderStaffUploadTable(rows, assignments) {
  const container = document.getElementById('departmentTableContainer');
  if (!container) return;
  const departmentsById = new Map((assignments || []).map(item => [String(item.id), item]));
  let html = '<h2>Staff Upload Table</h2>';
  html += '<table class="staff-table"><thead><tr><th>ID</th><th>Code</th><th>Last Name</th><th>First Name</th><th>Title</th><th>Email (School)</th><th>Primary department</th><th>Departments</th><th>Status</th><th>UploadYear</th><th>UploadTerm</th><th>UploadDate</th></tr></thead><tbody>';
  rows.forEach(row => {
    const assignment = departmentsById.get(String(row.id));
    const label = !assignments ? 'Unavailable' : !assignment || assignment.status === 'review' ? 'Needs review' :
      assignment.status === 'unassigned' ? 'Not assigned' : '';
    html += `<tr><td>${escHtml(row.id)}</td><td>${escHtml(row.code)}</td><td>${escHtml(row.last_name)}</td><td>${escHtml(row.first_name)}</td><td>${escHtml(row.title)}</td><td>${escHtml(row.email_school)}</td><td>${escHtml(label || assignment.department || 'Not set')}</td><td>${escHtml(label || assignment.departments_comma || 'Not set')}</td><td>${escHtml(row.status || 'Current')}</td><td>${escHtml(row.upload_year)}</td><td>${escHtml(row.upload_term)}</td><td>${escHtml(row.upload_date)}</td></tr>`;
  });
  html += '</tbody></table>';
  container.innerHTML = html;
}

function parseDepartmentCsv(text) {
  const parsed = Papa.parse(text, { skipEmptyLines: 'greedy' });
  if (parsed.errors.length) throw new Error('The CSV could not be parsed. Check the file and try again.');
  const rows = parsed.data;
  if (rows.length < 2) throw new Error('The CSV has no staff rows.');
  const headers = rows[0].map(normalizeHeader);
  const index = aliases => {
    for (const alias of aliases) {
      const found = headers.indexOf(alias);
      if (found !== -1) return found;
    }
    return -1;
  };
  const columns = {
    code: index(['code', 'staffcode']),
    last_name: index(['lastname', 'surname', 'familyname']),
    first_name: index(['firstname', 'givenname', 'forename']),
    title: index(['title']),
    departments: index(['departmentscomma', 'departments', 'department'])
  };
  if (['code', 'last_name', 'first_name', 'departments'].some(field => columns[field] < 0)) {
    throw new Error('The CSV needs column headings for Code, Last Name, First Name and Departments (Comma).');
  }
  return rows.slice(1).map(row => Object.fromEntries(Object.entries(columns).map(([field, position]) =>
    [field, position < 0 ? '' : String(row[position] || '').trim()])));
}

document.getElementById('departmentUploadForm').addEventListener('submit', async event => {
  event.preventDefault();
  const button = document.getElementById('departmentUploadBtn');
  const output = document.getElementById('departmentUploadResult');
  const file = document.getElementById('departmentCsvFile').files[0];
  if (!file) return;
  button.disabled = true;
  output.textContent = 'Reading staff departments...';
  let submitted = false;
  try {
    const staff = parseDepartmentCsv(await file.text());
    submitted = true;
    const response = await fetch('/api/staff_upload/departments', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ staff })
    });
    const result = await response.json();
    if (!response.ok || !result.success) {
      submitted = false;
      throw new Error(result.error || 'Department import failed.');
    }
    output.replaceChildren();
    const summary = document.createElement('p');
    summary.textContent = `Departments updated: ${result.updated}; added: ${result.inserted}; skipped: ${result.skipped.length}. Staff status was not changed.`;
    output.append(summary);
    if (result.skipped.length) {
      const list = document.createElement('ul');
      for (const item of result.skipped) {
        const entry = document.createElement('li');
        entry.textContent = `${item.name}: ${item.reason}`;
        list.append(entry);
      }
      output.append(list);
    }
    await fetchAndRenderStaffUploadTable();
  } catch (error) {
    output.textContent = submitted
      ? 'Could not confirm the import result. Refresh the staff list and check assignments before retrying.'
      : 'Department import failed: ' + error.message;
  } finally {
    button.disabled = false;
  }
});

// Call on page load
window.addEventListener('DOMContentLoaded', () => {
  setDefaultUploadDateToday();
  fetchAndRenderStaffUploadTable();
});
// Staff CSV Upload & Preview
document.getElementById('uploadForm').addEventListener('submit', function(e) {
  e.preventDefault();
  const fileInput = document.getElementById('csvFile');
  const file = fileInput.files[0];
  if (!file) return;
  const submitBtn = document.getElementById('uploadSubmitBtn');
  if (submitBtn) submitBtn.disabled = true;
  const uploadResult = document.getElementById('uploadResult');
  if (uploadResult) uploadResult.textContent = '';
  const uploadYear = Number(document.getElementById('uploadYear') && document.getElementById('uploadYear').value);
  const uploadTerm = String((document.getElementById('uploadTerm') && document.getElementById('uploadTerm').value) || '').trim();
  const uploadDate = String((document.getElementById('uploadDate') && document.getElementById('uploadDate').value) || '').trim();

  if (!Number.isInteger(uploadYear) || uploadYear < 2000 || uploadYear > 2100) {
    document.getElementById('uploadResult').textContent = 'Please enter a valid Upload Year.';
    if (submitBtn) submitBtn.disabled = false;
    return;
  }
  if (!uploadTerm) {
    document.getElementById('uploadResult').textContent = 'Please select Upload Term.';
    if (submitBtn) submitBtn.disabled = false;
    return;
  }
  if (!uploadDate) {
    document.getElementById('uploadResult').textContent = 'Please select Upload Date.';
    if (submitBtn) submitBtn.disabled = false;
    return;
  }

  setUploadProgress('Reading file...', 0);

  const reader = new FileReader();
  reader.onprogress = function(evt) {
    if (!evt.lengthComputable) return;
    setUploadProgress('Reading file...', (evt.loaded / evt.total) * 40);
  };

  reader.onload = function(evt) {
    const text = evt.target.result;
    if (typeof Papa === 'undefined') {
      document.getElementById('uploadResult').textContent = 'Import failed: the CSV reader did not load. Refresh the page and try again.';
      hideUploadProgress();
      return;
    }
    // Use PapaParse for robust CSV parsing
    const parsed = Papa.parse(text, { skipEmptyLines: true });
    const rows = parsed.data;
    if (!rows || rows.length < 2) {
      document.getElementById('uploadResult').textContent = 'CSV file is empty or invalid.';
      hideUploadProgress();
      return;
    }
    const prepared = prepareStaffCsv(rows);
    const headers = prepared.headers;
    if (!prepared.inferredHeaders) {
      const headerValidation = validateRequiredCsvHeaders(headers);
      if (!headerValidation.ok) {
        document.getElementById('uploadResult').textContent =
          'CSV is missing required fields: ' + headerValidation.missing.join(', ') +
          '. Please export again from Kamar with Default Fields and Column Headings enabled.';
        hideUploadProgress();
        if (submitBtn) submitBtn.disabled = false;
        return;
      }
    }

    const data = prepared.data;
    if (data.length === 0) {
      document.getElementById('uploadResult').textContent =
        'CSV file is empty or invalid.';
      hideUploadProgress();
      if (submitBtn) submitBtn.disabled = false;
      return;
    }

    setUploadProgress(`Uploading ${data.length} rows...`, 45);

    uploadStaffWithProgress(
      { headers, staff: data, uploadYear, uploadTerm, uploadDate },
      (pct) => setUploadProgress(`Uploading ${data.length} rows...`, 45 + (pct * 0.5))
    )
    .then(result => {
      setUploadProgress('Finalizing...', 100);
      if (result.success && data.length > 0) {
        fetchAndRenderStaffUploadTable();
        document.getElementById('uploadResult').textContent =
          'Sync complete. Processed: ' + (result.processed || 0) +
          ', Inserted: ' + (result.inserted || 0) +
          ', Updated: ' + (result.updated || 0) +
          ', Marked Not Current: ' + (result.marked_not_current || 0) +
          ', Skipped (no email): ' + (result.skipped_no_email || 0) +
          ', Duplicate emails in upload: ' + (result.duplicate_emails_in_upload || 0) +
          `, UploadYear: ${escHtml(result.upload_year)}, UploadTerm: ${escHtml(result.upload_term)}, UploadDate: ${escHtml(result.upload_date)}`;
      } else if (data.length === 0) {
        document.getElementById('uploadResult').textContent = 'No valid staff data found in CSV.';
      } else {
        document.getElementById('uploadResult').textContent = 'Import failed: ' + (result.error || 'Unknown error');
      }
      setTimeout(hideUploadProgress, 800);
    })
    .catch(err => {
      document.getElementById('uploadResult').textContent = 'Import failed: ' + err;
      hideUploadProgress();
    })
    .finally(() => {
      if (submitBtn) submitBtn.disabled = false;
    });
  };

  reader.onerror = function() {
    document.getElementById('uploadResult').textContent = 'Import failed: could not read file.';
    hideUploadProgress();
    if (submitBtn) submitBtn.disabled = false;
  };

  reader.readAsText(file);
});



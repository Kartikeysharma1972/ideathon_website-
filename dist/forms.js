// Shared form submission for team and mentor registration, plus the mentor form on the home page.
(() => {
  'use strict';
  const endpoint = () => (window.IDEATHON_FORMS_ENDPOINT || '').trim();

  // ---- spam bots ----
  // Every form gets a hidden "trap" field that people never see, so only a bot fills it in; and a form sent within
  // MIN_FILL_MS of the page opening was filled by a bot. The server checks both again (backend: spamReason).
  const openedAt = Date.now();
  const MIN_FILL_MS = 5000;
  const TRAP = 'site_link';
  document.querySelectorAll('form').forEach(form => {
    const box = document.createElement('div');
    box.setAttribute('aria-hidden', 'true');
    box.style.cssText = 'position:absolute;left:-10000px;top:auto;width:1px;height:1px;overflow:hidden';
    box.innerHTML = `<label>Leave this empty <input type="text" name="${TRAP}" tabindex="-1" autocomplete="off"></label>`;
    form.appendChild(box);
  });
  const trapValue = () => [...document.querySelectorAll(`input[name="${TRAP}"]`)].map(i => i.value.trim()).join('');
  // a person who really is that quick (autofill) is asked to press Submit again, which by then goes through
  const TOO_FAST = 'Please take a moment to check your details, then press Submit again.';

  async function submit(type, data) {
    const trap = trapValue();
    const fillMs = Date.now() - openedAt;
    if (trap) {
      // looks like it went through, so the bot doesn't try again; nothing is sent
      console.info('[Ideathon forms] blocked: hidden field filled');
      await new Promise(r => setTimeout(r, 700));
      return { ok: true, preview: !endpoint(), id: localId(type) };
    }
    if (fillMs < MIN_FILL_MS) {
      console.info(`[Ideathon forms] blocked: sent ${fillMs} ms after the page opened`);
      throw Object.assign(new Error(TOO_FAST), { shown: true });
    }
    const payload = { type, submittedAt: new Date().toISOString(), page: location.href, ...data, _hp: trap, _t: fillMs };
    if (!endpoint()) {
      console.info('[Ideathon forms] preview mode, not sent:', payload);
      await new Promise(r => setTimeout(r, 700));
      return { ok: true, preview: true, id: localId(type) };
    }
    // text/plain keeps this a "simple" request, which Google Apps Script accepts without a CORS preflight
    const res = await fetch(endpoint(), { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(payload) });
    if (!res.ok) throw new Error(`Server replied ${res.status}`);
    const out = await res.json().catch(() => ({}));
    if (out.ok === false) {
      const error = new Error(out.error || 'Submission failed');
      // the server turned away an email that is already registered
      if (out.duplicate) { error.duplicate = true; error.emails = out.emails || []; }
      // a message meant for the person (such as a mobile number the server turned down), shown as it is
      if (out.shown) error.shown = true;
      throw error;
    }
    return { ok: true, preview: false, id: out.id || localId(type) };
  }
  // which of these student emails are already registered; [] when unknown (offline or preview), since the server checks again on submit
  async function registeredEmails(emails) {
    if (!endpoint() || !emails.length) return [];
    try {
      const res = await fetch(`${endpoint()}?emails=${encodeURIComponent(emails.join(','))}`);
      const out = await res.json();
      return out.ok && Array.isArray(out.registered) ? out.registered : [];
    } catch {
      return [];
    }
  }
  function indianMobile(v) {
    const d = String(v || '').replace(/\D/g, '').replace(/^(91|0)(?=\d{10}$)/, '');
    return /^[6-9]\d{9}$/.test(d) && !/^(\d)\1{9}$/.test(d);
  }
  function localId(type) {
    const n = Math.floor(1000 + Math.random() * 9000);
    return `${{ mentor: 'MEN', organization: 'ORG' }[type] || 'IDT'}26-${n}`;
  }
  // an organization's name and city, for students who open its link (register.html?org=ORG26-0001)
  async function lookupOrganization(id) {
    if (!endpoint()) return null;
    const res = await fetch(`${endpoint()}?org=${encodeURIComponent(id)}`);
    const out = await res.json().catch(() => ({}));
    return out.ok ? out.org : null;
  }
  window.IdeathonForms = { submit, lookupOrganization, registeredEmails, isPreview: () => !endpoint() };

  // ---- mentor form (home page) ----
  const form = document.getElementById('mentor-form');
  if (!form) return;
  const status = form.querySelector('.mf-status');
  const button = form.querySelector('button[type="submit"]');
  const MAX_FILE = 5 * 1024 * 1024;
  const fileInput = form.querySelector('input[name="profile"]');
  const upload = fileInput.closest('.mf-upload');
  const dropText = upload.querySelector('.mf-drop-text');
  const dropDefault = dropText.innerHTML;
  const fileError = () => {
    const file = fileInput.files[0];
    if (!file) return '';
    if (file.size > MAX_FILE) return 'That file is over 5 MB. Please pick a smaller one.';
    if (!/\.(pdf|docx?|jpe?g|png)$/i.test(file.name)) return 'Please upload a PDF, Word file or image.';
    return '';
  };
  fileInput.addEventListener('change', () => {
    const file = fileInput.files[0];
    upload.classList.toggle('has-file', !!file);
    upload.classList.toggle('is-invalid', !!fileError());
    dropText.innerHTML = file ? `<b>${file.name.replace(/[&<>"]/g, '')}</b> · ${file.size < 1048576 ? Math.max(1, Math.round(file.size / 1024)) + ' KB' : (file.size / 1048576).toFixed(1) + ' MB'} · tap to change` : dropDefault;
    status.textContent = fileError();
  });
  // the file travels inside the JSON as base64; the Apps Script saves it to Google Drive
  const readFile = file => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ name: file.name, type: file.type || 'application/octet-stream', data: String(reader.result).split(',')[1] });
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    status.textContent = '';
    form.classList.add('was-validated');
    const areas = [...form.querySelectorAll('input[name="areas"]:checked')].map(i => i.value);
    const areaBox = form.querySelector('.mf-areas');
    areaBox.classList.toggle('is-invalid', areas.length === 0);
    const badFile = fileError();
    if (!form.checkValidity() || areas.length === 0 || badFile) {
      status.textContent = areas.length === 0 ? 'Pick at least one area you can help with.' : badFile || 'Please fill in the highlighted fields.';
      (form.querySelector(':invalid') || (badFile ? upload : areaBox)).scrollIntoView({ block: 'center', behavior: 'smooth' });
      return;
    }
    // an Indian mobile number: 10 digits starting with 6–9 (a +91 or 0 in front is fine)
    if (!indianMobile(form.phone.value)) {
      status.textContent = 'Please enter a valid 10-digit Indian mobile number (starting with 6, 7, 8 or 9).';
      form.phone.focus();
      return;
    }
    const f = new FormData(form);
    button.disabled = true;
    button.dataset.label = button.dataset.label || button.innerHTML;
    button.textContent = 'Sending…';
    try {
      const result = await submit('mentor', {
        name: f.get('name').trim(), email: f.get('email').trim(), phone: f.get('phone').trim(),
        program: f.get('program').trim(), areas, note: (f.get('note') || '').trim(),
        profile: fileInput.files[0] ? await readFile(fileInput.files[0]) : null
      });
      form.closest('.mentor-reg').classList.add('is-done');
      form.hidden = true;
      const done = document.getElementById('mentor-done');
      done.hidden = false;
      done.querySelector('[data-mentor-name]').textContent = f.get('name').trim().split(/\s+/)[0];
      done.querySelector('[data-preview-note]').hidden = !result.preview;
      done.focus();
    } catch (error) {
      status.textContent = error.shown ? error.message : 'Could not send right now. Please check your connection and try again.';
      console.error(error);
    } finally {
      button.disabled = false;
      button.innerHTML = button.dataset.label;
    }
  });
})();

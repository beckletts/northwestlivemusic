/* Progressive enhancements. Every page works without this script. */
(function () {
  'use strict';

  // Mobile nav toggle
  const toggle = document.querySelector('.nav-toggle');
  const nav = document.getElementById('site-nav');
  if (toggle && nav) {
    toggle.addEventListener('click', () => {
      const open = nav.classList.toggle('open');
      toggle.setAttribute('aria-expanded', String(open));
    });
  }

  // Close the user menu when clicking elsewhere
  document.addEventListener('click', (e) => {
    document.querySelectorAll('details.user-menu[open]').forEach((d) => {
      if (!d.contains(e.target)) d.removeAttribute('open');
    });
  });

  // Confirm destructive actions
  document.querySelectorAll('form[data-confirm]').forEach((form) => {
    form.addEventListener('submit', (e) => {
      if (!window.confirm(form.dataset.confirm)) e.preventDefault();
    });
  });

  // Account page: only show venue capacity for venues
  const typeSelect = document.getElementById('account_type');
  const capField = document.querySelector('[data-show-for="venue"]');
  if (typeSelect && capField) {
    const sync = () => { capField.hidden = typeSelect.value !== 'venue'; };
    typeSelect.addEventListener('change', sync);
    sync();
  }

  // Town dropdowns: picking "Other" opens a box to type the town in.
  document.querySelectorAll('select[data-town-other]').forEach((select) => {
    const input = document.getElementById(select.dataset.townOther);
    const wrap = input && input.closest('.town-other');
    if (!wrap) return;
    const sync = (focus) => {
      const open = select.value === 'Other';
      wrap.hidden = !open;
      input.required = open;
      if (open && focus) input.focus();
    };
    select.addEventListener('change', () => sync(true));
    sync(false);
  });

  // Live chat on /messages/:id — send without reload and poll for replies.
  const chat = document.querySelector('[data-chat]');
  if (!chat) return;
  const log = chat.querySelector('.chat-log');
  const form = chat.querySelector('.chat-form');
  const input = form.querySelector('textarea');
  const csrf = form.querySelector('input[name=_csrf]').value;
  const otherId = chat.dataset.other;
  let lastId = 0;
  log.querySelectorAll('[data-id]').forEach((li) => { lastId = Math.max(lastId, Number(li.dataset.id)); });

  const scrollDown = () => { log.scrollTop = log.scrollHeight; };
  scrollDown();
  if (input.value) {
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }

  function addMessage(m) {
    if (m.id <= lastId) return;
    lastId = m.id;
    const empty = log.querySelector('.chat-empty');
    if (empty) empty.remove();
    const li = document.createElement('li');
    li.className = `bubble ${m.mine ? 'mine' : 'theirs'}`;
    li.dataset.id = m.id;
    const text = document.createElement('span');
    text.className = 'bubble-text';
    text.textContent = m.body;
    const time = document.createElement('time');
    time.className = 'bubble-time';
    time.textContent = 'just now';
    li.append(text, time);
    log.append(li);
    scrollDown();
  }

  let polling = false;
  async function poll() {
    if (polling) return;
    polling = true;
    try {
      const res = await fetch(`/messages/${otherId}/poll?after=${lastId}`, { headers: { Accept: 'application/json' } });
      if (res.ok) {
        const data = await res.json();
        data.messages.forEach(addMessage);
      }
    } catch (_) { /* offline — try again next tick */ }
    polling = false;
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = input.value.trim();
    if (!body) return;
    const btn = form.querySelector('button');
    btn.disabled = true;
    try {
      const res = await fetch(form.action, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-CSRF-Token': csrf },
        body: JSON.stringify({ body }),
      });
      if (!res.ok) throw new Error('send failed');
      input.value = '';
      await poll();
    } catch (_) {
      form.submit(); // fall back to a normal form post
    } finally {
      btn.disabled = false;
      input.focus();
    }
  });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      form.requestSubmit();
    }
  });

  setInterval(() => { if (!document.hidden) poll(); }, 4000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
}());

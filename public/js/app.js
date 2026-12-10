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

  // Photo pickers: preview, cap the count, and shrink photos in the browser before upload.
  // Re-drawing on a canvas also drops the hidden location data phones add to photos.
  const MAX_SIDE = 1600;
  const canResize = typeof DataTransfer !== 'undefined' && !!document.createElement('canvas').toBlob;

  function shrink(file) {
    return new Promise((resolve) => {
      if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return resolve(file);
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
        const w = Math.round(img.naturalWidth * scale);
        const h = Math.round(img.naturalHeight * scale);
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        // PNGs may be logos with transparency: keep them PNG unless they are big.
        const keepPng = file.type === 'image/png' && file.size < 1.5e6 && scale === 1;
        if (!keepPng) { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); }
        ctx.drawImage(img, 0, 0, w, h);
        const type = keepPng ? 'image/png' : 'image/jpeg';
        canvas.toBlob((blob) => {
          if (!blob || (blob.size >= file.size && scale === 1 && type === file.type)) return resolve(file);
          const name = file.name.replace(/\.[^.]+$/, '') + (type === 'image/png' ? '.png' : '.jpg');
          resolve(new File([blob], name, { type, lastModified: Date.now() }));
        }, type, 0.85);
      };
      img.onerror = () => { URL.revokeObjectURL(url); resolve(file); };
      img.src = url;
    });
  }

  document.querySelectorAll('[data-photo-field]').forEach((box) => {
    const input = box.querySelector('input[type=file]');
    const preview = box.querySelector('.photo-preview');
    const max = Number(box.dataset.max) || 1;
    const removes = [...box.querySelectorAll('.photo-remove input')];
    removes.forEach((cb) => cb.addEventListener('change', () => cb.closest('.photo-tile').classList.toggle('is-removed', cb.checked)));
    const room = () => max === 1 ? 1 : max - (Number(box.dataset.existing) - removes.filter((cb) => cb.checked).length);

    input.addEventListener('change', async () => {
      preview.replaceChildren();
      let files = [...input.files];
      const limit = room();
      let note = '';
      if (files.length > limit) {
        files = files.slice(0, Math.max(0, limit));
        note = limit > 0 ? `Only ${limit} more photo${limit === 1 ? '' : 's'} fit, so the rest were left out.` : 'You already have the most photos allowed. Remove one first.';
      }
      if (canResize) {
        box.classList.add('is-busy');
        files = await Promise.all(files.map(shrink));
        const dt = new DataTransfer();
        files.forEach((f) => dt.items.add(f));
        input.files = dt.files;
        box.classList.remove('is-busy');
      }
      files.forEach((f) => {
        const li = document.createElement('li');
        li.className = 'photo-tile';
        const img = document.createElement('img');
        img.alt = '';
        img.src = URL.createObjectURL(f);
        const cap = document.createElement('span');
        cap.className = 'photo-note';
        cap.textContent = `New · ${Math.max(1, Math.round(f.size / 1024))} KB`;
        li.append(img, cap);
        preview.append(li);
      });
      if (note) {
        const li = document.createElement('li');
        li.className = 'photo-note';
        li.textContent = note;
        preview.append(li);
      }
    });
  });

  // Gear listing gallery: clicking a thumbnail shows it as the main photo.
  const gallery = document.querySelector('[data-gallery]');
  const mainImg = document.querySelector('[data-gallery-main] img');
  if (gallery && mainImg) {
    gallery.addEventListener('click', (e) => {
      const link = e.target.closest('a');
      if (!link) return;
      e.preventDefault();
      mainImg.src = link.href;
      gallery.querySelectorAll('a').forEach((a) => a.setAttribute('aria-current', String(a === link)));
    });
  }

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

// Music players: load the provider's player only when someone presses play.
(function () {
  const allowed = /^https:\/\/(open\.spotify\.com|www\.youtube-nocookie\.com|w\.soundcloud\.com|player-widget\.mixcloud\.com|embed\.music\.apple\.com)\//;
  document.querySelectorAll('.music-card[data-embed]').forEach((card) => {
    const btn = card.querySelector('.music-play');
    if (!btn || !allowed.test(card.dataset.embed)) return;
    btn.hidden = false;
    btn.addEventListener('click', () => {
      const frame = document.createElement('iframe');
      frame.src = card.dataset.embed;
      frame.title = card.dataset.title || 'Music player';
      frame.allow = 'autoplay; encrypted-media; fullscreen; picture-in-picture; clipboard-write';
      frame.setAttribute('allowfullscreen', '');
      frame.referrerPolicy = 'strict-origin-when-cross-origin';
      if (card.dataset.ratio) frame.style.aspectRatio = card.dataset.ratio;
      else frame.height = card.dataset.height || 166;
      card.replaceChildren(frame);
      card.classList.add('is-playing');
    });
  });
}());

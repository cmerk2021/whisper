// Whisper dashboard: progressive enhancement only. Every page, link and form works without JavaScript.
// No inline scripts or styles are allowed by the CSP, so dynamic styling goes through the CSSOM here.
(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const html = document.documentElement;
  const store = {
    get: (k) => {
      try { return localStorage.getItem(k); } catch { return null; }
    },
    set: (k, v) => {
      try { localStorage.setItem(k, v); } catch { /* ignore */ }
    },
  };

  const SVG = (paths, size = 20) =>
    `<svg class="icon" aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
  const ICONS = {
    alert: SVG('<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>'),
    info: SVG('<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>'),
    ok: SVG('<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>', 16),
    err: SVG('<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/>', 16),
    x: SVG('<path d="M18 6 6 18"/><path d="m6 6 12 12"/>', 14),
  };

  // ------------------------------------------------------------------ theme

  const media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)') : null;
  function applyTheme(pref) {
    const light = pref === 'light' || (pref === 'system' && media && media.matches);
    html.setAttribute('data-theme', light ? 'light' : 'dark');
    html.setAttribute('data-theme-pref', pref);
    $$('[data-theme-set]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.themeSet === pref)));
  }
  media && media.addEventListener && media.addEventListener('change', () => applyTheme(store.get('whisper-theme') || 'dark'));

  // ---------------------------------------------------------------- toasts

  function toast(message, type = 'success') {
    const box = $('#toasts');
    if (!box) return;
    const t = document.createElement('div');
    t.className = `toast toast-${type}`;
    t.setAttribute('role', type === 'danger' ? 'alert' : 'status');
    t.innerHTML = `<span class="toast-icon">${type === 'danger' ? ICONS.err : ICONS.ok}</span><p class="toast-message"></p><button type="button" class="toast-close" data-dismiss aria-label="Dismiss">${ICONS.x}</button>`;
    $('.toast-message', t).textContent = message;
    box.appendChild(t);
    armToast(t);
  }
  function armToast(t) {
    if (t.dataset.armed) return;
    t.dataset.armed = '1';
    const ms = t.classList.contains('toast-danger') ? 10000 : 5000;
    let timer = setTimeout(() => dismissToast(t), ms);
    t.addEventListener('mouseenter', () => clearTimeout(timer));
    t.addEventListener('mouseleave', () => (timer = setTimeout(() => dismissToast(t), 2500)));
  }
  function dismissToast(t) {
    if (!t.isConnected) return;
    t.classList.add('is-leaving');
    setTimeout(() => t.remove(), 200);
  }

  // --------------------------------------------------------------- confirm

  /** A styled replacement for window.confirm. Text is set with textContent (it may contain user data). */
  function confirmDialog(o) {
    return new Promise((resolve) => {
      if (typeof HTMLDialogElement !== 'function') return resolve(window.confirm(`${o.title}\n\n${o.body}`));
      const dlg = document.createElement('dialog');
      dlg.className = 'confirm';
      dlg.setAttribute('aria-labelledby', 'confirm-title');
      dlg.innerHTML = `<form method="dialog" class="modal">
        <div class="modal-icon ${o.tone === 'danger' ? 'modal-icon-danger' : ''}">${o.tone === 'danger' ? ICONS.alert : ICONS.info}</div>
        <h2 class="modal-title" id="confirm-title"></h2>
        <p class="modal-body"></p>
        <label class="checkbox confirm-ack" hidden><input type="checkbox"><span></span></label>
        <div class="modal-actions">
          <button type="submit" value="cancel" class="btn btn-secondary">Cancel</button>
          <button type="submit" value="ok" class="btn ${o.tone === 'danger' ? 'btn-danger' : 'btn-primary'}" data-ok></button>
        </div></form>`;
      $('.modal-title', dlg).textContent = o.title || 'Are you sure?';
      $('.modal-body', dlg).textContent = o.body || '';
      const ok = $('[data-ok]', dlg);
      ok.textContent = o.label || 'Confirm';
      if (o.ack) {
        const ack = $('.confirm-ack', dlg);
        ack.hidden = false;
        $('span', ack).textContent = o.ack;
        ok.disabled = true;
        $('input', ack).addEventListener('change', (e) => (ok.disabled = !e.target.checked));
      }
      document.body.appendChild(dlg);
      dlg.addEventListener('close', () => {
        resolve(dlg.returnValue === 'ok');
        dlg.remove();
      });
      dlg.addEventListener('click', (e) => e.target === dlg && dlg.close('cancel'));
      dlg.showModal();
      (o.tone === 'danger' ? $('.btn-secondary', dlg) : ok).focus();
    });
  }

  // ------------------------------------------------------------ validation

  function fieldContainer(el) {
    return el.closest('.setting-control, .field, .reveal-form, .inline-fields, .toolbar, .search-field') || el.parentElement;
  }
  function clearFieldError(el) {
    el.removeAttribute('aria-invalid');
    const c = fieldContainer(el);
    const err = c && $(':scope > .field-error[data-client]', c);
    if (err) err.remove();
  }
  function showFieldError(el) {
    clearFieldError(el);
    el.setAttribute('aria-invalid', 'true');
    const c = fieldContainer(el);
    if (!c) return;
    const p = document.createElement('p');
    p.className = 'field-error';
    p.dataset.client = '1';
    p.setAttribute('role', 'alert');
    p.innerHTML = ICONS.err.replace('width="16" height="16"', 'width="14" height="14"');
    p.append(document.createTextNode(el.validationMessage));
    c.appendChild(p);
  }
  function validate(form) {
    const fields = $$('input, select, textarea', form);
    fields.forEach((el) => $('.field-error[data-client]', fieldContainer(el) || form) && clearFieldError(el));
    const invalid = fields.filter((el) => el.willValidate && !el.checkValidity());
    invalid.forEach(showFieldError);
    if (invalid.length) invalid[0].focus();
    return invalid.length === 0;
  }

  // ------------------------------------------------------------ dirty state

  const serialize = (form) => new URLSearchParams(new FormData(form)).toString();
  function trackDirty(form) {
    if (form.dataset.guardReady) return;
    form.dataset.guardReady = '1';
    const startedDirty = form.hasAttribute('data-dirty');
    form.dataset.snapshot = startedDirty ? '\u0000' : serialize(form);
    const update = () => {
      const dirty = startedDirty || serialize(form) !== form.dataset.snapshot;
      form.toggleAttribute('data-dirty', dirty);
      $$(`[data-dirty-note="${form.id}"]`).forEach((n) => (n.hidden = !dirty));
    };
    form.addEventListener('input', update);
    form.addEventListener('change', update);
    form.addEventListener('reset', () => setTimeout(() => {
      $$('[aria-invalid]', form).forEach(clearFieldError);
      syncPreview(form);
      update();
    }));
    const reset = $('[data-reset]', form);
    if (reset && startedDirty) reset.addEventListener('click', (e) => { e.preventDefault(); form.removeAttribute('data-dirty'); location.reload(); });
    update();
  }
  const anyDirty = () => $$('form[data-guard][data-dirty]').length > 0;
  window.addEventListener('beforeunload', (e) => {
    if (anyDirty() && !window.__whisperSubmitting) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  // ---------------------------------------------------------- page updates

  const parse = (text) => new DOMParser().parseFromString(text, 'text/html');

  function takeToasts(doc) {
    $$('#toasts .toast', doc).forEach((t) => {
      const box = $('#toasts');
      if (!box) return;
      const node = document.importNode(t, true);
      box.appendChild(node);
      armToast(node);
    });
  }

  /** Swap the page regions from a fetched document. Returns false if the document isn't a dashboard page. */
  function swapPage(doc) {
    const main = $('#main', doc);
    if (!main || !$('#main')) return false;
    removeDrawer(false);
    $('#main').replaceWith(document.importNode(main, true));
    for (const sel of ['#nav', '.breadcrumbs', '.bot-status']) {
      const next = $(sel, doc);
      const cur = $(sel);
      if (next && cur) cur.replaceWith(document.importNode(next, true));
    }
    document.title = doc.title;
    takeToasts(doc);
    enhance(document);
    const err = $('#main [aria-invalid="true"], #main .callout-danger[role="alert"]');
    if (err) {
      err.scrollIntoView({ block: 'center', behavior: 'smooth' });
      if (err.matches('input, select, textarea')) err.focus({ preventScroll: true });
    }
    return true;
  }

  async function submitAjax(form, submitter) {
    const body = new URLSearchParams(submitter ? new FormData(form, submitter) : new FormData(form));
    if (submitter) submitter.setAttribute('aria-busy', 'true');
    form.setAttribute('aria-busy', 'true');
    try {
      const res = await fetch(form.action, { method: 'POST', body, credentials: 'same-origin', headers: { Accept: 'text/html' } });
      const type = res.headers.get('content-type') || '';
      const text = await res.text();
      if (!type.includes('text/html')) {
        toast(text.trim().slice(0, 300) || `Request failed (${res.status}).`, 'danger');
        return;
      }
      const doc = parse(text);
      if (!swapPage(doc)) {
        // Not a dashboard page (e.g. logged out): let the browser handle it.
        window.__whisperSubmitting = true;
        location.assign(res.redirected ? res.url : location.href);
        return;
      }
      if (res.redirected && res.url !== location.href) history.pushState({ page: true }, '', res.url);
    } catch {
      toast('Could not reach the server. Check your connection and try again.', 'danger');
    } finally {
      if (submitter && submitter.isConnected) submitter.removeAttribute('aria-busy');
      form.removeAttribute('aria-busy');
    }
  }

  document.addEventListener(
    'submit',
    async (e) => {
      const form = e.target;
      if (!(form instanceof HTMLFormElement) || form.method === 'dialog') return;
      const submitter = e.submitter || null;
      if (form.getAttribute('aria-busy') === 'true') return e.preventDefault();
      if (!validate(form)) return e.preventDefault();
      const post = form.method.toLowerCase() === 'post';
      if (form.dataset.confirm && !form.dataset.confirmed) {
        e.preventDefault();
        const ok = await confirmDialog({
          title: form.dataset.confirmTitle,
          body: form.dataset.confirm,
          label: form.dataset.confirmLabel,
          tone: form.dataset.confirmTone || 'danger',
          ack: form.dataset.confirmAck,
        });
        if (!ok) return;
        form.dataset.confirmed = '1';
        if (post && !form.hasAttribute('data-no-ajax')) {
          await submitAjax(form, submitter);
          delete form.dataset.confirmed;
        } else {
          window.__whisperSubmitting = true;
          form.requestSubmit ? form.requestSubmit(submitter) : form.submit();
        }
        return;
      }
      delete form.dataset.confirmed;
      if (post && !form.hasAttribute('data-no-ajax')) {
        e.preventDefault();
        await submitAjax(form, submitter);
        return;
      }
      window.__whisperSubmitting = true;
    },
  );

  // ----------------------------------------------------------------- drawer

  let drawerOpener = null;
  let ignoreNextPop = false;

  function syncOverlay() {
    document.body.classList.toggle('has-overlay', !!$('.drawer-layer, .modal-layer'));
  }

  function removeDrawer(restoreFocus = true) {
    $$('.drawer-layer').forEach((d) => d.remove());
    syncOverlay();
    if (restoreFocus && drawerOpener && drawerOpener.isConnected) drawerOpener.focus();
  }

  function skeletonDrawer() {
    const layer = document.createElement('div');
    layer.className = 'drawer-layer';
    layer.id = 'drawer';
    layer.innerHTML = `<div class="drawer-backdrop" data-drawer-close></div><aside class="drawer is-loading" aria-busy="true" aria-label="Loading"><header class="drawer-header"><div class="drawer-heading"><span class="skeleton skeleton-line skeleton-w40"></span></div></header><div class="drawer-body"><span class="skeleton skeleton-block"></span><span class="skeleton skeleton-line skeleton-w80"></span><span class="skeleton skeleton-line skeleton-w60"></span><span class="skeleton skeleton-line skeleton-w80"></span><span class="skeleton skeleton-line skeleton-w40"></span></div></aside>`;
    return layer;
  }

  async function openDrawer(href, push = true) {
    drawerOpener = document.activeElement;
    removeDrawer(false);
    const root = $('#drawer-root') || document.body;
    const sk = skeletonDrawer();
    root.appendChild(sk);
    syncOverlay();
    if (push) {
      history.replaceState({ ...(history.state || {}), page: true }, '');
      history.pushState({ drawer: true }, '', href);
    }
    try {
      const res = await fetch(href, { credentials: 'same-origin', headers: { Accept: 'text/html' } });
      const doc = parse(await res.text());
      const drawer = $('#drawer', doc);
      takeToasts(doc);
      if (!drawer) throw new Error('no drawer');
      if (!sk.isConnected) return; // closed while loading
      const node = document.importNode(drawer, true);
      sk.replaceWith(node);
      enhance(node);
      $('.drawer', node).focus();
    } catch {
      location.assign(href);
    }
  }

  function closeDrawer() {
    const layer = $('.drawer-layer');
    if (!layer) return;
    const closeHref = layer.dataset.closeHref;
    removeDrawer();
    if (history.state && history.state.drawer) {
      ignoreNextPop = true;
      history.back();
    }
    else if (closeHref) history.replaceState({ page: true }, '', closeHref);
  }

  window.addEventListener('popstate', async (e) => {
    if (ignoreNextPop) {
      ignoreNextPop = false;
      return;
    }
    const drawerOpen = !!$('.drawer-layer');
    if (drawerOpen && !(e.state && e.state.drawer)) return removeDrawer();
    if (e.state && e.state.drawer) return openDrawer(location.href, false);
    // Some other in-app history entry: reload the main region.
    try {
      const res = await fetch(location.href, { credentials: 'same-origin', headers: { Accept: 'text/html' } });
      if (!swapPage(parse(await res.text()))) location.reload();
    } catch {
      location.reload();
    }
  });

  // ------------------------------------------------------------------ clicks

  const plainClick = (e) => e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;

  document.addEventListener('click', (e) => {
    const t = e.target instanceof Element ? e.target : null;
    if (!t) return;

    const themeBtn = t.closest('[data-theme-set]');
    if (themeBtn) {
      store.set('whisper-theme', themeBtn.dataset.themeSet);
      applyTheme(themeBtn.dataset.themeSet);
      return;
    }
    if (t.closest('[data-sidebar-open]')) {
      html.classList.add('sidebar-open');
      $('#sidebar .nav-item.is-active, #sidebar .nav-item')?.focus();
      return;
    }
    if (t.closest('[data-sidebar-close]')) return html.classList.remove('sidebar-open');
    if (t.closest('[data-sidebar-collapse]')) {
      const c = html.classList.toggle('sidebar-collapsed');
      store.set('whisper-sidebar', c ? 'collapsed' : 'expanded');
      $$('details.dropdown[open]').forEach((d) => d.removeAttribute('open'));
      return;
    }
    const dismiss = t.closest('[data-dismiss]');
    if (dismiss) return dismissToast(dismiss.closest('.toast'));
    const dismissLayer = t.closest('[data-dismiss-layer]');
    if (dismissLayer && plainClick(e)) {
      e.preventDefault();
      dismissLayer.closest('.modal-layer')?.remove();
      syncOverlay();
      $('.drawer')?.focus();
      return;
    }
    const copy = t.closest('[data-copy]');
    if (copy) {
      navigator.clipboard?.writeText(copy.dataset.copy).then(
        () => toast('Copied to clipboard.'),
        () => toast('Could not copy.', 'danger'),
      );
      return;
    }
    const close = t.closest('[data-drawer-close]');
    if (close && plainClick(e)) {
      e.preventDefault();
      return closeDrawer();
    }
    const drawerLink = t.closest('a[data-drawer]');
    if (drawerLink && plainClick(e)) {
      e.preventDefault();
      return openDrawer(drawerLink.href);
    }
    const row = t.closest('tr[data-href]');
    if (row && plainClick(e) && !t.closest('a, button, input, select, textarea, label, form')) {
      const sel = window.getSelection && String(window.getSelection());
      if (sel) return; // the user is selecting text
      return openDrawer(new URL(row.dataset.href, location.href).href);
    }
    // Close open dropdowns when clicking outside them.
    $$('details.dropdown[open]').forEach((d) => !d.contains(t) && d.removeAttribute('open'));
  });

  // Only one dropdown open at a time.
  document.addEventListener(
    'toggle',
    (e) => {
      const d = e.target;
      if (d instanceof HTMLDetailsElement && d.classList.contains('dropdown') && d.open) {
        $$('details.dropdown[open]').forEach((o) => o !== d && o.removeAttribute('open'));
      }
    },
    true,
  );

  // -------------------------------------------------------------- keyboard

  const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

  document.addEventListener('keydown', (e) => {
    const typing = e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable]');
    if (e.key === 'Escape') {
      if ($('dialog[open]')) return; // native dialog handles it
      const modal = $('.modal-layer');
      if (modal) {
        modal.remove();
        syncOverlay();
        return;
      }
      const open = $('details.dropdown[open]');
      if (open) {
        open.removeAttribute('open');
        $('summary', open)?.focus();
        return;
      }
      if ($('.drawer-layer')) return closeDrawer();
      if (html.classList.contains('sidebar-open')) return html.classList.remove('sidebar-open');
    }
    if (e.key === 'Tab') {
      const layer = $('.modal-layer .modal') || $('.drawer-layer .drawer');
      if (layer) {
        const f = $$(FOCUSABLE, layer).filter((el) => el.offsetParent !== null);
        if (!f.length) return;
        const first = f[0];
        const last = f[f.length - 1];
        if (!layer.contains(document.activeElement)) {
          e.preventDefault();
          first.focus();
        } else if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    }
    if (e.key === '/' && !typing && !e.metaKey && !e.ctrlKey) {
      const target = $('[data-hotkey="/"]');
      if (target) {
        e.preventDefault();
        target.focus();
        target.select?.();
      }
    }
  });

  // ------------------------------------------------------------ formatting

  const rtf = typeof Intl !== 'undefined' && Intl.RelativeTimeFormat ? new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' }) : null;
  function relative(date) {
    const diff = (date.getTime() - Date.now()) / 1000;
    const abs = Math.abs(diff);
    if (!rtf) return null;
    if (abs < 45) return 'just now';
    const units = [
      ['minute', 60, 3600],
      ['hour', 3600, 86400],
      ['day', 86400, 86400 * 7],
      ['week', 86400 * 7, 86400 * 30],
    ];
    for (const [unit, size, limit] of units) if (abs < limit) return rtf.format(Math.round(diff / size), unit);
    return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  }
  function updateTimes(root = document) {
    $$('time[data-relative]', root).forEach((t) => {
      const d = new Date(t.getAttribute('datetime'));
      if (isNaN(d.getTime())) return;
      const r = relative(d);
      if (r) t.textContent = r;
    });
  }
  setInterval(() => updateTimes(), 60_000);

  function formatDuration(s) {
    if (!Number.isInteger(s) || s < 0) return '';
    if (s === 0) return 'No cooldown';
    const parts = [];
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    if (h) parts.push(`${h} hour${h === 1 ? '' : 's'}`);
    if (m) parts.push(`${m} minute${m === 1 ? '' : 's'}`);
    if (sec) parts.push(`${sec} second${sec === 1 ? '' : 's'}`);
    return `= ${parts.join(' ')}`;
  }

  // --------------------------------------------------------- embed preview

  function syncPreview(form) {
    const preview = $('[data-embed-preview]');
    if (!preview || !form || !$('[data-preview-source]', form)) return;
    const title = $('[data-preview-source="title"]', form);
    const color = $('[data-preview-source="color"]', form);
    const footer = $('[data-preview-source="footer"]', form);
    const n = preview.dataset.number || '1';
    if (title) $('[data-preview="title"]', preview).textContent = (title.value || 'Anonymous Confession #{number}').replaceAll('{number}', n).slice(0, 256);
    if (footer) {
      const f = $('[data-preview="footer"]', preview);
      f.textContent = footer.value;
      f.classList.toggle('is-empty', !footer.value.trim());
    }
    if (color) {
      $('.embed-bar', preview).style.background = color.value;
      const text = $('[data-color-text]', form);
      if (text && document.activeElement !== text) text.value = color.value.toUpperCase();
    }
  }

  // ----------------------------------------------------------------- enhance

  function enhance(root) {
    applyTheme(store.get('whisper-theme') || html.getAttribute('data-theme-pref') || 'dark');

    // Colors and widths from data attributes (inline styles are blocked by the CSP).
    $$('[data-color]', root).forEach((el) => {
      const c = el.getAttribute('data-color');
      if (/^#[0-9a-f]{6}$/i.test(c) && c !== '#000000') el.style.background = c;
    });
    $$('[data-progress]', root).forEach((el) => {
      const p = Math.max(0, Math.min(100, Number(el.dataset.progress) || 0));
      requestAnimationFrame(() => (el.style.width = `${p}%`));
    });

    // We render validation errors inline ourselves.
    [...(root.matches?.('form') ? [root] : []), ...$$('form', root)].forEach((f) => (f.noValidate = true));
    $$('input, select, textarea', root).forEach((el) => {
      if (el.dataset.vReady) return;
      el.dataset.vReady = '1';
      el.addEventListener('input', () => el.getAttribute('aria-invalid') === 'true' && el.checkValidity() && clearFieldError(el));
      el.addEventListener('change', () => el.getAttribute('aria-invalid') === 'true' && el.checkValidity() && clearFieldError(el));
    });

    $$('form[data-guard]', root).forEach(trackDirty);

    // Filter forms: apply select changes immediately.
    $$('form[data-autosubmit] select', root).forEach((s) => {
      if (s.dataset.auto) return;
      s.dataset.auto = '1';
      s.addEventListener('change', () => s.form.requestSubmit ? s.form.requestSubmit() : s.form.submit());
    });

    // Client-side list filtering.
    $$('[data-filter]', root).forEach((input) => {
      if (input.dataset.fReady) return;
      input.dataset.fReady = '1';
      const run = () => {
        const target = $(input.dataset.filter);
        if (!target) return;
        const q = input.value.trim().toLowerCase();
        let shown = 0;
        $$(input.dataset.filterItems, target).forEach((item) => {
          const text = (item.dataset.filterText || item.textContent || '').toLowerCase();
          const match = !q || text.includes(q);
          item.hidden = !match;
          if (match) shown++;
        });
        const empty = target.closest('.table-card, .card')?.querySelector('.filter-empty');
        if (empty) empty.hidden = shown > 0;
      };
      input.addEventListener('input', run);
    });

    // Embed preview and color text sync.
    $$('[data-preview-source]', root).forEach((el) => {
      if (el.dataset.pReady) return;
      el.dataset.pReady = '1';
      el.addEventListener('input', () => syncPreview(el.form));
    });
    $$('[data-color-text]', root).forEach((text) => {
      if (text.dataset.cReady) return;
      text.dataset.cReady = '1';
      text.addEventListener('input', () => {
        const v = text.value.trim();
        const swatch = $('[data-preview-source="color"]', text.form) || text.parentElement.querySelector('input[type="color"]');
        if (/^#[0-9a-f]{6}$/i.test(v) && swatch) {
          swatch.value = v.toLowerCase();
          swatch.dispatchEvent(new Event('input', { bubbles: true }));
        }
      });
    });

    // Human-readable cooldown.
    $$('[data-duration-source]', root).forEach((el) => {
      const label = el.closest('.setting-control')?.querySelector('[data-duration-label]');
      if (!label || el.dataset.dReady) return;
      el.dataset.dReady = '1';
      const run = () => (label.textContent = formatDuration(Number(el.value)));
      el.addEventListener('input', run);
      run();
    });

    $$('.toast', root).forEach(armToast);
    updateTimes(root);
    syncOverlay();
  }

  enhance(document);
  // A drawer or modal rendered by the server (direct link, reveal result) gets focus.
  ($('.modal-layer .modal') || $('.drawer-layer .drawer'))?.focus();
})();

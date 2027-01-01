// Progressive enhancement only; every page works without JavaScript.
document.addEventListener('submit', (e) => {
  const form = e.target;
  if (form instanceof HTMLFormElement && form.dataset.confirm && !window.confirm(form.dataset.confirm)) {
    e.preventDefault();
  }
});

document.addEventListener('click', (e) => {
  const btn = e.target instanceof Element ? e.target.closest('[data-toggle]') : null;
  if (btn) document.getElementById(btn.getAttribute('data-toggle'))?.classList.toggle('open');
});

document.addEventListener('DOMContentLoaded', () => {
  // Role color dots (set via CSSOM so the CSP can forbid inline styles).
  for (const dot of document.querySelectorAll('.dot[data-color]')) {
    const c = dot.getAttribute('data-color');
    if (/^#[0-9a-f]{6}$/i.test(c) && c !== '#000000') dot.style.background = c;
  }
  // Close the reveal dialog with Escape.
  const dlg = document.getElementById('reveal-dialog');
  if (dlg) document.addEventListener('keydown', (e) => e.key === 'Escape' && dlg.querySelector('a')?.click());
});

// Runs before first paint (not deferred) so the saved theme and sidebar state apply without a flash.
(function () {
  var d = document.documentElement;
  d.classList.add('js');
  var pref = 'dark';
  try {
    pref = localStorage.getItem('whisper-theme') || 'dark';
    if (localStorage.getItem('whisper-sidebar') === 'collapsed') d.classList.add('sidebar-collapsed');
  } catch (e) {
    /* storage unavailable */
  }
  var light = pref === 'light' || (pref === 'system' && window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches);
  d.setAttribute('data-theme', light ? 'light' : 'dark');
  d.setAttribute('data-theme-pref', pref);
})();

(function () {
  'use strict';

  function $(id) { return document.getElementById(id); }

  function formatTimestamp(iso) {
    if (!iso) return '—';
    var d = new Date(iso);
    return isNaN(d.getTime()) ? iso : d.toLocaleString();
  }

  // ── Build metadata (injected by the Docker build) ──
  fetch('build.json')
    .then(function (r) { return r.json(); })
    .then(function (info) {
      if (!info) return;

      $('bi-image').textContent = info.image || '—';
      $('bi-build').textContent = info.build || '—';

      // Show a short commit hash; full hash available on hover
      var commit = info.commit || '—';
      var commitEl = $('bi-commit');
      commitEl.textContent = commit.length > 10 ? commit.slice(0, 7) : commit;
      if (commit.length > 10) commitEl.title = commit;

      $('bi-branch').textContent = (info.branch || '—').replace(/^origin\//, '');
      $('bi-built').textContent = formatTimestamp(info.builtAt);

      $('page-title').textContent = 'WebApp — build ' + (info.build || '?');
    })
    .catch(function () {
      ['bi-image', 'bi-build', 'bi-commit', 'bi-branch', 'bi-built'].forEach(function (id) {
        $(id).textContent = '—';
      });
    });

  // ── Live clock (time large, date below) ──
  var timeEl = $('clock-time');
  var dateEl = $('clock-date');
  function tick() {
    var now = new Date();
    timeEl.textContent = now.toLocaleTimeString();
    dateEl.textContent = now.toLocaleDateString(undefined, {
      weekday: 'long', year: 'numeric', month: 'long', day: 'numeric'
    });
  }
  tick();
  setInterval(tick, 1000);

  // ── Click counter ──
  var clicks = 0;
  $('click-me').addEventListener('click', function () {
    clicks++;
    $('click-count').textContent = 'Clicks: ' + clicks;
  });
})();

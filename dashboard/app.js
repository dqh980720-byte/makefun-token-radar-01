// Token Radar dashboard: renders window.RADAR (board + live set) and
// window.FARM (farm steps per slug) with no network calls at all.
//
// Views, driven by the URL so a screenshot can open each one directly:
//   index.html                  the pre-token board, top first
//   index.html?cat=Dexs        the board filtered to one category
//   index.html?q=stak           the board searched
//   index.html?view=live        the already-trading set, by market cap
//   index.html?view=detail&slug=<slug>  one protocol's detail + farm plan
// Clicking a row opens its detail; the sort control re-orders the board.

(function () {
  'use strict';
  var D = window.RADAR;
  var FARM = window.FARM || {};
  if (!D) { document.body.innerHTML = '<p class="empty">No radar data loaded.</p>'; return; }

  var params = new URLSearchParams(location.search);
  var $ = function (id) { return document.getElementById(id); };
  var rowsEl = $('rows'), detailEl = $('detail'), countEl = $('count');

  function money(n) {
    if (n === null || n === undefined) return '—';
    if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return '$' + (n / 1e3).toFixed(0) + 'K';
    return '$' + Math.round(n);
  }
  function pct(v) {
    if (v === null || v === undefined) return '<span>—</span>';
    var c = v >= 0 ? 'up' : 'down';
    return '<span class="' + c + '">' + (v >= 0 ? '+' : '') + v.toFixed(1) + '%</span>';
  }
  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  // Header stats.
  $('stats').innerHTML =
    '<span class="chip">Snapshot <b>' + esc(D.as_of) + '</b></span>' +
    '<span class="chip">Watchlist <b>' + D.watchlist_size + '</b></span>' +
    '<span class="chip">Board <b>' + D.board_size + ' rows</b></span>' +
    '<span class="chip">Early finds <b>' + D.early_size + '</b></span>' +
    '<span class="chip">Live tokens <b>' + D.live_size + '</b></span>';
  $('model-ver').textContent = D.model_version;
  $('asof').textContent = D.as_of;
  $('method-text').textContent =
    'Implied value = TVL × category multiple × growth × maturity × chain breadth. ' +
    'The category multiple is the median market-cap-to-TVL ratio of the protocols in the same ' +
    'category whose token already trades (global median ' + D.global_multiple.toFixed(2) + '× where a ' +
    'category has too few trading protocols to measure); growth is the 7-day TVL change, clamped to ' +
    '-50%…+150% and weighted 0.6; maturity rises with the days since listing, 0.70 to 1.00 over three ' +
    'years; chain breadth adds 3% per extra chain, up to 12%. The same formula scores every row — ' +
    'no protocol name is ever special-cased. The watchlist is the floor: every protocol on it is ' +
    'ranked, plus the strongest pre-token protocols below the floor, by TVL.';

  // Category filter options, most common first.
  var cats = {};
  D.rows.forEach(function (r) { if (r.category) cats[r.category] = (cats[r.category] || 0) + 1; });
  Object.keys(cats).sort(function (a, b) { return cats[b] - cats[a]; }).forEach(function (c) {
    var o = document.createElement('option');
    o.value = c; o.textContent = c + ' (' + cats[c] + ')';
    $('cat').appendChild(o);
  });

  var view = params.get('view') || 'board';
  var state = {
    q: params.get('q') || '',
    cat: params.get('cat') || '',
    sort: params.get('sort') || 'value',
    tab: view === 'live' ? 'live' : 'board',
    slug: params.get('slug') || null,
  };
  $('q').value = state.q;
  $('cat').value = state.cat;
  $('sort').value = state.sort;

  function sortRows(list, key) {
    var copy = list.slice();
    if (key === 'tvl') copy.sort(function (a, b) { return b.tvl_usd - a.tvl_usd; });
    else if (key === 'growth') copy.sort(function (a, b) { return (b.change_7d || 0) - (a.change_7d || 0); });
    else if (key === 'age') copy.sort(function (a, b) { return (b.age_days || 0) - (a.age_days || 0); });
    else copy.sort(function (a, b) { return a.rank - b.rank; });
    return copy;
  }

  function renderBoard() {
    var list = D.rows;
    if (state.q) {
      var q = state.q.toLowerCase();
      list = list.filter(function (r) {
        return r.name.toLowerCase().indexOf(q) >= 0 || r.slug.indexOf(q) >= 0 || (r.category || '').toLowerCase().indexOf(q) >= 0;
      });
    }
    if (state.cat) list = list.filter(function (r) { return r.category === state.cat; });
    list = sortRows(list, state.sort);
    if (list.length === 0) {
      rowsEl.innerHTML = '<tr><td colspan="8" class="empty">Nothing matches — clear the search or the category filter.</td></tr>';
    } else {
      rowsEl.innerHTML = list.map(function (r) {
        return '<tr data-slug="' + esc(r.slug) + '">' +
          '<td class="num rank">' + r.rank + '</td>' +
          '<td><div class="name">' + esc(r.name) + '</div><div class="slug">' + esc(r.slug) + '</div></td>' +
          '<td>' + esc(r.category || '—') + '</td>' +
          '<td>' + esc(r.chains.slice(0, 3).join(', ')) + (r.chains.length > 3 ? ' +' + (r.chains.length - 3) : '') + '</td>' +
          '<td class="num">' + money(r.tvl_usd) + '</td>' +
          '<td class="num">' + pct(r.change_7d) + '</td>' +
          '<td class="num value">' + money(r.implied_value_usd) + '</td>' +
          '<td class="num">' + r.category_multiple.toFixed(2) + '×</td></tr>';
      }).join('');
    }
    countEl.textContent = 'Showing ' + list.length + ' of ' + D.board_size + ' ranked protocols · ' +
      D.watchlist_size + ' watchlist + ' + D.early_size + ' early finds · click a row for its farm plan';
    Array.prototype.forEach.call(rowsEl.querySelectorAll('tr[data-slug]'), function (tr) {
      tr.addEventListener('click', function () { showDetail(tr.getAttribute('data-slug')); });
    });
  }

  function renderLive() {
    rowsEl.innerHTML = D.live.map(function (r, i) {
      return '<tr data-slug="' + esc(r.slug) + '">' +
        '<td class="num rank">' + (i + 1) + '</td>' +
        '<td><div class="name">' + esc(r.name) + '</div><div class="slug">' + esc(r.slug) + '</div></td>' +
        '<td>' + esc(r.category || '—') + '</td>' +
        '<td>' + esc(r.chains.slice(0, 3).join(', ')) + (r.chains.length > 3 ? ' +' + (r.chains.length - 3) : '') + '</td>' +
        '<td class="num">' + money(r.tvl_usd) + '</td>' +
        '<td class="num">' + pct(r.change_7d) + '</td>' +
        '<td class="num value">' + money(r.mcap_usd) + '</td>' +
        '<td class="num">—</td></tr>';
    }).join('');
    countEl.textContent = 'The ' + D.live_size + ' largest protocols whose token already trades, at the market’s own value — shown apart, never ranked against the pre-token board.';
  }

  function showDetail(slug) {
    var r = null;
    D.rows.forEach(function (x) { if (x.slug === slug) r = x; });
    if (!r) { detailEl.hidden = true; return; }
    var steps = FARM[slug] || [];
    var ageTxt = r.age_days === null ? 'unknown listing date' : r.age_days + ' days since listing';
    detailEl.innerHTML =
      '<button class="back" id="back">← Back to the board</button>' +
      '<h2>#' + r.rank + ' · ' + esc(r.name) + '</h2>' +
      '<p class="sub">' + esc(r.slug) + ' · ' + esc(r.category || 'Uncategorised') + ' · ' + esc(r.chains.join(', ')) +
      ' · records no token · ' + ageTxt + '</p>' +
      '<div class="grid">' +
      '<div class="cell"><div class="k">Implied value</div><div class="v">' + money(r.implied_value_usd) + '</div></div>' +
      '<div class="cell"><div class="k">TVL</div><div class="v">' + money(r.tvl_usd) + '</div></div>' +
      '<div class="cell"><div class="k">7-day change</div><div class="v">' + (r.change_7d === null ? '—' : (r.change_7d >= 0 ? '+' : '') + r.change_7d.toFixed(1) + '%') + '</div></div>' +
      '<div class="cell"><div class="k">Category ×</div><div class="v">' + r.category_multiple.toFixed(2) + '×</div></div>' +
      '</div>' +
      '<div class="bars">' +
      '<div class="bar-row"><span class="lbl">Growth multiplier</span><div class="bar"><i style="width:' + Math.round(Math.min(Math.max(r.growth_multiplier, 0), 2) / 2 * 100) + '%"></i></div><span>' + r.growth_multiplier.toFixed(2) + '×</span></div>' +
      '<div class="bar-row"><span class="lbl">Maturity multiplier</span><div class="bar"><i style="width:' + Math.round(r.maturity_multiplier * 100) + '%"></i></div><span>' + r.maturity_multiplier.toFixed(2) + '×</span></div>' +
      '</div>' +
      '<h3>How to farm it</h3><ol>' + steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ol>';
    detailEl.hidden = false;
    $('back').addEventListener('click', function () { detailEl.hidden = true; state.slug = null; });
    detailEl.scrollIntoView();
    Array.prototype.forEach.call(rowsEl.querySelectorAll('tr'), function (tr) {
      tr.classList.toggle('selected', tr.getAttribute('data-slug') === slug);
    });
  }

  function render() {
    $('tab-board').classList.toggle('active', state.tab === 'board');
    $('tab-live').classList.toggle('active', state.tab === 'live');
    if (state.tab === 'live') renderLive(); else renderBoard();
    if (state.slug) showDetail(state.slug);
  }

  $('q').addEventListener('input', function () { state.q = $('q').value; renderBoard(); });
  $('cat').addEventListener('change', function () { state.cat = $('cat').value; renderBoard(); });
  $('sort').addEventListener('change', function () { state.sort = $('sort').value; renderBoard(); });
  $('tab-board').addEventListener('click', function () { state.tab = 'board'; render(); });
  $('tab-live').addEventListener('click', function () { state.tab = 'live'; render(); });

  render();
})();

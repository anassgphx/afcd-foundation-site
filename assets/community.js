// AFCD Community pages: search and topics, posting with a first name or with an account (the team chooses: data-account), votes and reports.
// Talks to AFCD Studio (/community/v1). All wording is in the page (data-cm-words), so French and Arabic show their own.
(function () {
  'use strict';
  var root = document.querySelector('[data-cm]'); if (!root) return;
  var $ = function (s, r) { return (r || root).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || root).querySelectorAll(s)); };
  var KEY = 'afcd-community', needed = 'account' in root.dataset, discussion = root.dataset.discussion || '', lang = (document.documentElement.lang || 'en').slice(0, 2);
  var meta = document.querySelector('meta[name="afcd-forms"]'), base = '';
  try { if (meta && meta.content) base = new URL(meta.content).origin + '/community/v1'; } catch (e) { base = ''; }
  var word = function (k) { var w = $('[data-cm-words] [data-w="' + k + '"]'); return w ? w.textContent : ''; };
  var token = null; try { token = localStorage.getItem(KEY); } catch (e) { /* private browsing: remembered for this page only */ }
  var keep = function (t) { token = t; try { if (t) localStorage.setItem(KEY, t); else localStorage.removeItem(KEY); } catch (e) { /* same */ } };

  // ---- search, topics, dates
  var fold = function (s) { return s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f\u064b-\u065f]/g, '').replace(/\u2019/g, "'"); };
  var tools = $('[data-cm-tools]');
  if (tools) {
    var items = $$('[data-cm-item]'), box = $('input', tools), chips = $$('button', tools), none = $('[data-cm-none] p'), topic = '';
    var texts = items.map(function (li) { return fold(li.textContent); });
    var apply = function () {
      var words = fold(box.value).split(/\s+/).filter(Boolean), n = 0;
      items.forEach(function (li, i) { var on = (!topic || li.dataset.topic === topic) && words.every(function (w) { return texts[i].indexOf(w) >= 0; }); li.hidden = !on; if (on) n++; });
      none.hidden = n > 0;
    };
    box.addEventListener('input', apply);
    chips.forEach(function (b) { b.addEventListener('click', function () { topic = b.dataset.t; chips.forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); }); apply(); }); });
    tools.hidden = false;
  }
  var dates = function (r) { $$('time', r).forEach(function (t) { try { t.textContent = new Date(t.dateTime).toLocaleDateString(lang === 'ar' ? 'ar-MA' : lang === 'fr' ? 'fr-FR' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' }); } catch (e) { /* keeps the plain date */ } }); };
  dates(root);

  // ---- while someone types a title: discussions here that look alike (compared in the browser, nothing is sent)
  var like = $('[data-cm-like]'), titleBox = $('#cm-title');
  if (like && titleBox) (function () {
    var SMALL = ' the and for are can you your how what when where who why with about from this that have has does did will there would could les des une est sont que qui quoi dans pour avec sur comment quand pourquoi est-ce vous votre vos mon mes peut puis ' + 'من في على عن هل كيف متى أين ما ماذا لماذا هذا هذه التي الذي أن إلى مع ';
    var parts = function (s) { return fold(s).split(/[^0-9a-z\u0600-\u06ff-]+/).map(function (w) { return w.replace(/^ال(?=.{3})/, ''); }).filter(function (w, i, all) { return w.length > 2 && fold(SMALL).indexOf(' ' + w + ' ') < 0 && all.indexOf(w) === i; }); };
    // the same word in another form: they start alike (volunteer, volunteering)
    var same = function (a, b) { if (a === b) return true; var n = Math.min(a.length, b.length); return n > 3 && a.slice(0, Math.max(4, n - 2)) === b.slice(0, Math.max(4, n - 2)); };
    var all = $$('[data-cm-item]').map(function (li) { var a = $('h3 a', li), cut = $('.cm-cut', li); return { a: a, title: parts(a.textContent), body: parts(cut ? cut.textContent : '') }; }), shown = '';
    titleBox.addEventListener('input', function () {
      var typed = parts(titleBox.value), found = typed.length < 2 ? [] : all.map(function (x) {
        var score = 0, hits = 0; typed.forEach(function (w) { var t = x.title.some(function (y) { return same(w, y); }); if (t || x.body.some(function (y) { return same(w, y); })) { hits++; score += t ? 2 : 1; } });
        return { a: x.a, score: hits >= Math.max(2, Math.ceil(typed.length / 3)) && score > 2 ? score : 0 };
      }).filter(function (x) { return x.score; }).sort(function (x, y) { return y.score - x.score; }).slice(0, 3);
      var now = found.map(function (x) { return x.a.href; }).join(' '); if (now === shown) return; shown = now;
      var ul = $('ul', like); ul.textContent = ''; like.hidden = !found.length;
      found.forEach(function (x) { var li = document.createElement('li'), a = document.createElement('a'); a.href = x.a.href; a.target = '_blank'; a.rel = 'noopener'; a.dir = 'auto'; a.textContent = x.a.textContent; li.appendChild(a); ul.appendChild(li); });   // a new tab: what they typed stays here
    });
    if ($('#cm-new')) $('#cm-new').addEventListener('reset', function () { like.hidden = true; shown = ''; });
  })();

  // ---- sharing a discussion
  var sharing = $('[data-cm-share]');
  if (sharing) (function () {
    var link = document.querySelector('link[rel="canonical"]'), url = (link && link.href) || location.href.split('#')[0], title = $('h1').textContent.trim(), said = $('.cm-copied', sharing);
    $('[data-s="whatsapp"]', sharing).href = 'https://wa.me/?text=' + encodeURIComponent(title + '\n' + url);
    $('[data-s="facebook"]', sharing).href = 'https://www.facebook.com/sharer/sharer.php?u=' + encodeURIComponent(url);
    $('[data-s="copy"]', sharing).addEventListener('click', function () {
      var ok = function () { said.textContent = word('copied'); setTimeout(function () { said.textContent = ''; }, 4000); };
      var byHand = function () { var t = document.createElement('textarea'); t.value = url; t.style.position = 'fixed'; t.style.opacity = '0'; root.appendChild(t); t.select(); try { if (document.execCommand('copy')) ok(); else said.textContent = url; } catch (e) { said.textContent = url; } t.remove(); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(ok, byHand); else byHand();
    });
    sharing.hidden = false;
  })();

  // ---- requests
  function api(method, path, body) {
    var h = {}; if (body) h['Content-Type'] = 'application/json'; if (token) h.Authorization = 'Bearer ' + token;
    return fetch(base + path, { method: method, headers: h, credentials: 'omit', body: body ? JSON.stringify(body) : undefined }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) { if (r.ok) return d; var e = new Error('refused'); e.status = r.status; e.paths = (d.details || []).map(function (x) { return x.path; }); throw e; });
    });
  }
  var sayIn = function (form, k, bad) { var p = $('[data-cm-say]', form); p.classList.toggle('is-bad', !!bad); p.textContent = k ? word(k) : ''; if (k && p.hasAttribute('tabindex')) p.focus(); };
  var mark = function (form, k, bad, w) { var e = $('#cm-e-' + k, form), f = form.elements[k]; if (!e || !f) return bad; e.textContent = bad ? word(w || k) : ''; if (bad) f.setAttribute('aria-invalid', 'true'); else f.removeAttribute('aria-invalid'); return bad; };
  var busy = function (form, on) { var b = $('button[type="submit"]', form); if (on) b.setAttribute('aria-busy', 'true'); else b.removeAttribute('aria-busy'); };
  var isBusy = function (form) { return $('button[type="submit"]', form).getAttribute('aria-busy') === 'true'; };
  $$('form').forEach(function (f) { var clear = function (e) { if (e.target.name) mark(f, e.target.name, false); }; f.addEventListener('input', clear); f.addEventListener('change', clear); });
  var first = function (form, bad) { var b = bad.filter(Boolean); if (b.length) form.elements[b[0]].focus(); return b.length > 0; };

  // ---- dialogs (the browser's own, so they are always on top)
  $$('dialog').forEach(function (d) { d.addEventListener('click', function (e) { if (e.target === d) d.close(); }); $$('[data-cm-close]', d).forEach(function (b) { b.addEventListener('click', function () { d.close(); }); }); });
  // ---- what this browser did before: name, votes, own and waiting posts
  var accountBox = $('[data-cm-me]'), form = $('#cm-new') || $('#cm-reply'), known = '', account = false, votes = {}, own = {};
  function sign(name, has) {
    known = name; account = has;
    $$('[data-cm-if]').forEach(function (x) { x.hidden = (x.dataset.cmIf === 'account') !== has; });
    $('[data-cm-name]').textContent = name; accountBox.hidden = !name;
    if (!form || !form.elements.name) return;
    if (name && !form.elements.name.value) form.elements.name.value = name;
    $('[data-cm-consent]', form).hidden = !!name;
  }
  function paint() {
    $$('[data-cm-vote]').forEach(function (b) { b.setAttribute('aria-pressed', String(!!votes[b.dataset.cmVote])); });
    $$('[data-cm-post]').forEach(function (p) {
      var acts = $('.cm-acts', p), id = p.dataset.cmPost, had = $('[data-cm-del]', p);
      if (own[id] && acts && !had) acts.appendChild(delButton(id)); else if (!own[id] && had) had.remove();
    });
  }
  function delButton(id) { var b = document.createElement('button'); b.type = 'button'; b.className = 'cm-link is-bad'; b.dataset.cmDel = id; b.textContent = word('del'); return b; }
  function me() {
    if (!token || !base) { sign('', false); votes = {}; own = {}; waiting([]); paint(); return Promise.resolve(); }
    return api('GET', '/me' + (discussion ? '?discussion=' + discussion : '')).then(function (r) {
      sign(r.name, r.account); $('[data-cm-notify]').checked = r.notify;
      votes = {}; r.votes.forEach(function (i) { votes[i] = true; }); own = {}; r.own.concat(r.waiting.map(function (p) { return p.id; })).forEach(function (i) { own[i] = true; }); waiting(r.waiting); paint();
    }, function (x) { if (x.status === 401) { keep(null); return me(); } });
  }
  function waiting(list) {
    var ul = $('[data-cm-waiting]'); if (!ul) return; ul.textContent = ''; ul.hidden = !list.length;
    list.forEach(function (p) {
      var li = document.createElement('li'); li.className = 'cm-post'; li.dataset.cmPost = p.id;
      var w = document.createElement('p'); w.className = 'cm-wait'; w.textContent = word('check'); li.appendChild(w);
      if (p.title) { var h = document.createElement('h3'); h.dir = 'auto'; h.textContent = p.title; li.appendChild(h); }
      var b = document.createElement('p'); b.className = 'cm-words'; b.dir = 'auto'; b.style.whiteSpace = 'pre-wrap'; b.textContent = p.body; li.appendChild(b); li.appendChild(delButton(p.id)); ul.appendChild(li);
    });
  }
  var leaveBox = $('#cm-leave'), leaveForm = $('[data-cm-leaving]');
  $$('[data-cm-leave]').forEach(function (b) { b.addEventListener('click', function () { sayIn(leaveForm, ''); leaveBox.showModal(); }); });
  $('[data-cm-out]').addEventListener('click', function () { api('POST', '/signout', {}).catch(function () {}).then(function () { keep(null); me(); }); });
  $('[data-cm-notify]').addEventListener('change', function (e) { var on = e.target.checked; api('PUT', '/me', { notify: on }).catch(function () { e.target.checked = !on; }); });
  leaveForm.addEventListener('submit', function (e) { e.preventDefault(); if (isBusy(leaveForm)) return; busy(leaveForm, true); api('DELETE', '/me').then(function () { keep(null); if (form && form.elements.name) form.elements.name.value = ''; leaveBox.close(); me(); fresh(); }, function () { sayIn(leaveForm, 'fail', true); }).then(function () { busy(leaveForm, false); }); });

  // ---- replies as they are now
  function fresh() {
    if (!discussion || !base) return Promise.resolve();
    return api('GET', '/discussions/' + discussion + '?lang=' + lang).then(function (d) {
      var ul = $('[data-cm-replies]'); ul.innerHTML = d.html;   // made and escaped by Studio, like the page itself
      dates(ul); $('[data-cm-count]').textContent = d.count; $('[data-cm-noreply]').hidden = d.count > 0;
      var v = $('.cm-first [data-cm-vote] b'); if (v) v.textContent = d.votes; paint();
    }, function () { /* the replies in the page stay */ });
  }

  // ---- joining, where an account is needed: name and email, then the code
  var joinBox = $('#cm-join'), next = null, asked = null;
  function join(then) {
    var f = $('[data-cm-join]'); next = then; f.hidden = false; $('[data-cm-code]').hidden = true; sayIn(f, '');
    if (known && !f.elements.name.value) f.elements.name.value = known; joinBox.showModal(); f.elements.name.focus();
  }
  if (joinBox) (function () {
    var joinForm = $('[data-cm-join]'), codeForm = $('[data-cm-code]');
    joinBox.addEventListener('close', function () { next = null; });
    joinForm.addEventListener('submit', function (e) {
      e.preventDefault(); if (isBusy(joinForm)) return; sayIn(joinForm, '');
      var F = joinForm.elements, name = F.name.value.trim(), email = F.email.value.trim();
      if (first(joinForm, [mark(joinForm, 'name', name.length < 2) && 'name', mark(joinForm, 'email', !/^[^\s@<>"',;]+@[^\s@<>"',;]+\.[a-z]{2,}$/i.test(email)) && 'email', mark(joinForm, 'consent', !F.consent.checked) && 'consent'])) return;
      if (!base) { sayIn(joinForm, 'off', true); return; }
      busy(joinForm, true);
      api('POST', '/code', { name: name, email: email, consent: true, website: F.website.value }).then(function (r) {
        asked = r.id; $('[data-cm-to]', codeForm).textContent = email; joinForm.hidden = true; codeForm.hidden = false; codeForm.elements.code.value = ''; mark(codeForm, 'code', false); sayIn(codeForm, ''); codeForm.elements.code.focus();
      }, function (x) {
        if (x.status === 422 && x.paths.indexOf('name') >= 0) { mark(joinForm, 'name', true, 'nameteam'); F.name.focus(); }
        else if (x.status === 422 && x.paths.indexOf('email') >= 0) { mark(joinForm, 'email', true); F.email.focus(); }
        else sayIn(joinForm, x.status === 429 ? 'many' : x.status === 503 ? 'nomail' : x.status === 409 ? 'reload' : 'fail', true);
      }).then(function () { busy(joinForm, false); });
    });
    $('[data-cm-back]').addEventListener('click', function () { codeForm.hidden = true; joinForm.hidden = false; joinForm.elements.email.focus(); });
    codeForm.addEventListener('submit', function (e) {
      e.preventDefault(); if (isBusy(codeForm)) return; sayIn(codeForm, '');
      var code = codeForm.elements.code.value.replace(/\D/g, '');
      if (first(codeForm, [mark(codeForm, 'code', code.length !== 6) && 'code'])) return;
      busy(codeForm, true);
      api('POST', '/verify', { id: asked, code: code }).then(function (r) { keep(r.token); var go = next; joinBox.close(); return me().then(function () { if (go) go(); }); },
        function (x) { if (x.status === 422) { mark(codeForm, 'code', true); codeForm.elements.code.focus(); } else sayIn(codeForm, 'fail', true); })
        .then(function () { busy(codeForm, false); });
    });
  })();

  // ---- posting
  function posting(form, path, read, check) {
    if (!form) return;
    var F = form.elements;
    function send() {
      var d = read(F), name = known; d.website = F.website.value;
      if (!needed && !account) { name = d.name = F.name.value.trim(); d.consent = true; }
      busy(form, true); sayIn(form, '');
      api('POST', path, d).then(function (r) { if (r.token) keep(r.token); form.reset(); if (F.name) F.name.value = name; sayIn(form, 'waiting'); me(); }, function (x) {
        if (x.status === 401 && joinBox) { join(send); return; }
        if (x.status === 422 && F.name && x.paths.indexOf('name') >= 0) { mark(form, 'name', true, 'nameteam'); F.name.focus(); return; }
        sayIn(form, x.status === 401 || x.status === 422 ? 'reload' : x.status === 429 ? 'many' : x.status === 503 ? 'paused' : x.status === 404 ? 'gone' : x.status === 409 ? 'same' : 'fail', true);
      }).then(function () { busy(form, false); });
    }
    form.addEventListener('submit', function (e) {
      e.preventDefault(); if (isBusy(form)) return; sayIn(form, '');
      var guest = !needed && !account;
      if (first(form, check(form).concat(guest ? [mark(form, 'name', F.name.value.trim().length < 2) && 'name', mark(form, 'consent', !known && !F.consent.checked) && 'consent'] : []))) return;
      if (!base) { sayIn(form, 'off', true); return; }
      if (needed && !token) join(send); else send();
    });
  }
  var size = function (f) { return f.value.replace(/\s+/g, ' ').trim().length; };
  posting($('#cm-new'), '/discussions', function (F) { return { kind: F.kind.value, topic: F.topic.value, title: F.title.value, body: F.body.value }; },
    function (f) { return [mark(f, 'title', size(f.elements.title) < 12) && 'title', mark(f, 'body', size(f.elements.body) < 10) && 'body']; });
  posting($('#cm-reply'), '/discussions/' + discussion + '/replies', function (F) { return { body: F.body.value }; },
    function (f) { return [mark(f, 'body', size(f.elements.body) < 2, 'reply') && 'body']; });

  // ---- votes, reports, deleting one's own post
  var reportBox = $('#cm-report'), reportForm = $('[data-cm-reporting]'), reporting = '';
  var note = function (near, k) { var old = $('.cm-flash'); if (old) old.remove(); var p = document.createElement('p'); p.className = 'cm-e cm-flash'; p.setAttribute('role', 'status'); near.appendChild(p); p.textContent = word(k); };
  function vote(id) {
    if (!base) return;
    if (needed && !token) { join(function () { vote(id); }); return; }
    api('POST', '/posts/' + id + '/vote', { on: !votes[id] }).then(function (r) { if (r.token) keep(r.token); votes[id] = r.on; var b = $('[data-cm-vote="' + id + '"] b'); if (b) b.textContent = r.count; paint(); }, function (x) {
      if (x.status === 401 && joinBox) { join(function () { vote(id); }); return; }
      var p = $('[data-cm-post="' + id + '"]'); if (p) note(p, x.status === 401 ? 'reload' : x.status === 409 ? 'own' : x.status === 503 ? 'paused' : x.status === 429 ? 'many' : 'fail');
    });
  }
  root.addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b || !root.contains(b)) return;
    if (b.dataset.cmVote) vote(b.dataset.cmVote);
    else if (b.dataset.cmReport) { reporting = b.dataset.cmReport; reportForm.reset(); sayIn(reportForm, ''); $('button[type="submit"]', reportForm).hidden = false; reportBox.showModal(); }
    else if (b.dataset.cmDel) {
      if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = word('sure'); setTimeout(function () { b.dataset.sure = ''; b.textContent = word('del'); }, 5000); return; }
      var id = b.dataset.cmDel, post = b.closest('[data-cm-post]');
      api('DELETE', '/posts/' + id).then(function () { if (id === discussion) location.href = $('.cm-back').href; else { me(); fresh(); } }, function (x) { note(post, x.status === 409 ? 'answered' : 'fail'); });
    }
  });
  reportForm.addEventListener('submit', function (e) {
    e.preventDefault(); if (isBusy(reportForm)) return; if (!base) { sayIn(reportForm, 'off', true); return; }
    var F = reportForm.elements; busy(reportForm, true);
    api('POST', '/posts/' + reporting + '/report', { reason: F.reason.value, note: F.note.value, website: F.website.value }).then(function () { sayIn(reportForm, 'reported'); $('button[type="submit"]', reportForm).hidden = true; },
      function (x) { sayIn(reportForm, x.status === 429 ? 'many' : x.status === 404 ? 'gone' : 'fail', true); }).then(function () { busy(reportForm, false); });
  });

  fresh(); me();
})();

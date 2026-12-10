/* CE & Tee — shared behaviour for every public page.
   Each block only runs if its section is on the page.
   Scroll-linked motion is a pure function of scroll position, so it rewinds
   exactly when you scroll back. The footer "Motion" switch turns it down. */

/* ---------- forms: one helper for every form on the site → window.CE.form ----------
   handle(form, { rules, label, submit, done })  wires a form's submit:
     ignores repeat submits while busy, validates on submit only (never while typing),
     disables the submit button + sets aria-busy, swaps its label, restores on failure.
     submit(form) may return CE.form.STAY to stay disabled (e.g. navigating away);
     a thrown Error's message goes in the form's .form-err (or err.html, already escaped).
   busy(form, on, label) / button(btn, fn, label)  the same busy state, by hand.
   validate(form, rules) → [[input, msg]…]  rules = { fieldName: rule | [rules] },
     a rule is (value, input, form) => '' or an error message. r.required(msg), r.email(), r.password().
   setError / clearError / clearErrors / error(form, msg) / enhance(form) / focusFirst(form). */
(() => {
  const CE = (window.CE = window.CE || {});
  const STAY = Object.freeze({ stay: true });
  const busyForms = new Set(), busyBtns = new Set();
  const textEl = (b) => b.firstElementChild || b;
  const live = (el) => !el.disabled && el.type !== 'hidden' && !el.closest('[hidden]');
  const TEXTY = /^(text|email|password|search|tel|url|number|date|month|week|time|datetime-local)$/;
  const fields = (form) => [...form.elements].filter((el) => (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && TEXTY.test(el.type))) && live(el));

  function setBtn(b, on, label) {
    if (!b) return;
    const t = textEl(b);
    if (on) {
      if (b.dataset.ceLabel === undefined) b.dataset.ceLabel = t.textContent;
      if (label !== false) t.textContent = label || 'One moment…';
      b.disabled = true; b.setAttribute('aria-busy', 'true'); busyBtns.add(b);
    } else {
      if (b.dataset.ceLabel !== undefined) { t.textContent = b.dataset.ceLabel; delete b.dataset.ceLabel; }
      b.disabled = false; b.removeAttribute('aria-busy'); busyBtns.delete(b);
    }
  }
  const submitBtn = (form) => form.querySelector('[type=submit]');
  const isBusy = (form) => form.getAttribute('aria-busy') === 'true';
  function busy(form, on, label) {
    if (on) {
      if (isBusy(form)) return false;
      form.setAttribute('aria-busy', 'true'); busyForms.add(form);
    } else { form.removeAttribute('aria-busy'); busyForms.delete(form); }
    setBtn(submitBtn(form), on, label);
    return true;
  }
  // a button that starts async work: disabled + aria-busy until fn settles (errors are re-thrown)
  async function button(b, fn, label) {
    if (b.getAttribute('aria-busy') === 'true') return undefined;
    setBtn(b, true, label);
    let keep = false;
    try { const out = await fn(b); keep = out === STAY; return out; }
    finally { if (!keep) setBtn(b, false); }
  }
  // coming back with the browser's Back button (bfcache) after a redirect: nothing should still be stuck
  addEventListener('pageshow', (e) => {
    if (!e.persisted) return;
    [...busyForms].forEach((f) => busy(f, false));
    [...busyBtns].forEach((b) => setBtn(b, false));
  });

  /* errors */
  let uid = 0;
  function clearError(input) {
    const f = input.closest('.field');
    if (f) f.classList.remove('is-invalid');
    input.removeAttribute('aria-invalid');
    const id = input.dataset.ceErr;
    if (!id) return;
    const s = document.getElementById(id); if (s) s.remove();
    const rest = (input.getAttribute('aria-describedby') || '').split(/\s+/).filter((x) => x && x !== id).join(' ');
    if (rest) input.setAttribute('aria-describedby', rest); else input.removeAttribute('aria-describedby');
    delete input.dataset.ceErr;
  }
  function setError(input, msg) {
    clearError(input);
    const f = input.closest('.field');
    if (f) f.classList.add('is-invalid');
    input.setAttribute('aria-invalid', 'true');
    const s = document.createElement('small');
    s.className = 'field-err'; s.id = 'ce-err-' + (++uid); s.textContent = msg;
    input.after(s);
    input.dataset.ceErr = s.id;
    input.setAttribute('aria-describedby', ((input.getAttribute('aria-describedby') || '') + ' ' + s.id).trim());
  }
  const errEl = (form) => form.querySelector('.form-err') || form.querySelector('[role=alert]');
  function error(form, msg, html) {
    const el = errEl(form); if (!el) return;
    if (html) el.innerHTML = html; else el.textContent = msg || '';
    form._ceSummary = false;
  }
  function clearErrors(form) {
    form.querySelectorAll('[aria-invalid="true"]').forEach(clearError);
    error(form, '');
  }

  /* validation */
  const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;   // the server's own check
  const r = {
    required: (msg) => (v) => (String(v).trim() ? '' : msg || 'This is required.'),
    email: (msg) => (v) => { const e = String(v).trim(); return !e || (EMAIL.test(e) && e.length <= 200) ? '' : msg || 'Enter a full email address, like name@example.com.'; },
    password: () => (v) => (!v ? '' : v.length < 10 ? `Use at least 10 characters (that's ${v.length}).` : v.length > 200 ? 'That password is too long.' : ''),
  };
  const firstMsg = (rule, input, form) => { for (const fn of [].concat(rule)) { const m = fn(input.value, input, form); if (m) return m; } return ''; };
  function validate(form, rules) {
    form._ceRules = rules;
    const bad = [];
    for (const name of Object.keys(rules)) {
      const input = form.elements[name];
      if (!input || !input.tagName || !live(input)) continue;
      const msg = firstMsg(rules[name], input, form);
      if (msg) { setError(input, msg); bad.push([input, msg]); } else clearError(input);
    }
    bad.sort((a, b) => (a[0].compareDocumentPosition(b[0]) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    if (bad.length) bad[0][0].focus();
    return bad;
  }
  function focusFirst(form) {
    const list = fields(form);
    const el = list.find((i) => !i.value) || list[0];
    if (el) el.focus();
    return el;
  }
  const submitNow = (form) => { if (form.requestSubmit) form.requestSubmit(); else { const b = submitBtn(form); if (b) b.click(); } };

  // keyboard + "clear a fixed field" behaviour; safe to call more than once
  function enhance(form) {
    if (form._ceEnhanced) return; form._ceEnhanced = true;
    form.addEventListener('input', (e) => {
      const el = e.target, rules = form._ceRules;
      if (el.getAttribute('aria-invalid') !== 'true') return;   // only ever removes errors; new ones wait for the next submit
      if (rules && rules[el.name] && firstMsg(rules[el.name], el, form)) return;
      clearError(el);
      if (form._ceSummary && !form.querySelector('[aria-invalid="true"]')) error(form, '');
    });
    form.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.isComposing || e.defaultPrevented) return;
      const el = e.target;
      if (el.tagName === 'TEXTAREA') {   // Ctrl/Cmd+Enter sends from a text area; plain Enter is a new line
        if (e.ctrlKey || e.metaKey) { e.preventDefault(); if (!isBusy(form)) submitNow(form); }
        return;
      }
      if (el.tagName !== 'INPUT' || !TEXTY.test(el.type)) return;
      const list = fields(form);
      // nothing typed anywhere yet: just go to the first empty required field
      if (list.every((i) => !i.value.trim())) {
        e.preventDefault();
        (list.find((i) => i.required) || list[0]).focus();
        return;
      }
      // a "next" key moves on while a later required field is still empty
      if (el.getAttribute('enterkeyhint') === 'next') {
        const after = list.slice(list.indexOf(el) + 1).find((i) => i.required && !i.value);
        if (after) { e.preventDefault(); after.focus(); }
      }
    });
  }

  function handle(form, opts = {}) {
    enhance(form);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (isBusy(form)) return;
      error(form, '');
      const rules = typeof opts.rules === 'function' ? opts.rules(form) : opts.rules;
      if (rules) {
        const bad = validate(form, rules);
        if (bad.length) {
          if (bad.length > 1) { error(form, `Please fix the ${bad.length} marked fields.`); form._ceSummary = true; }
          return;
        }
      }
      busy(form, true, opts.label);
      let out;
      try { out = await opts.submit(form); }
      catch (ex) { busy(form, false); error(form, (ex && ex.message) || 'Something went wrong. Please try again.', ex && ex.html); return; }
      if (out === STAY) return;
      busy(form, false);
      if (opts.done) opts.done(form, out);
    });
  }

  CE.form = { STAY, handle, busy, isBusy, button, validate, setError, clearError, clearErrors, error, enhance, focusFirst, rules: r };
})();

(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
  const lerp = (a, b, k) => a + (b - a) * k;
  const smooth = (a, b, v) => { const x = clamp((v - a) / (b - a)); return x * x * (3 - 2 * x); };
  // the system "reduce motion" setting counts as calm too, unless someone switched motion back on in the footer
  let motionPref = null; try { motionPref = localStorage.getItem('ce-motion'); } catch (e) {}
  if (motionPref !== 'full' && window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) document.documentElement.classList.add('calm');
  const calm = document.documentElement.classList.contains('calm');
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = (n) => { const v = Number(n || 0); return '$' + v.toLocaleString('en-US', { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 }); };
  const isHome = document.body.dataset.page === 'home';
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const dates = (a, b) => {
    const [y1, m1, d1] = a.split('-').map(Number), [y2, m2, d2] = b.split('-').map(Number);
    return y1 === y2 && m1 === m2 ? `${MONTHS[m1 - 1]} ${d1}–${d2}, ${y1}` : `${MONTHS[m1 - 1]} ${d1} – ${MONTHS[m2 - 1]} ${d2}, ${y2}`;
  };
  const longDate = (s) => { const [y, m, d] = String(s || '').split('-').map(Number); return y && m && d ? `${MONTHS[m - 1]} ${d}, ${y}` : ''; };

  /* ---------- skeletons: placeholder rows the same size as the real ones while lists load ----------
     They reuse the real row/card classes, so they take the real row's size at every width. */
  const sk = (w, h, dark) => `<i class="sk${dark ? ' sk-dark' : ''}" style="--w:${w};--h:${h}"></i>`;
  const times = (n, fn) => Array.from({ length: n }, (_, i) => fn(i)).join('');
  const SKEL = {
    up: () => times(4, () => `<div class="up sk-item" aria-hidden="true">
      <span class="up-date">${sk('56px', '2.3rem')}${sk('44px', '13px')}</span>
      <span class="up-club">${sk('80%', '2.2rem')}${sk('50%', '14px')}</span>
      <span class="up-course">${sk('90%', '1.2rem')}${sk('40%', '14px')}</span>
      <span class="up-ce">${sk('36px', '2.1rem')}${sk('44px', '13px')}</span>
      <span class="up-sk-spots">${sk('110px', '33px')}</span><span></span></div>`),
    tcard: () => times(2, (i) => `<article class="tcard sk-item" style="--i:${i}" aria-hidden="true"><div class="tcard-in">
      <div class="tcard-photo">${sk('70%', '4.5rem', 1)}${sk('40%', '13px', 1)}${sk('85%', '15px', 1)}</div>
      <div class="ticket">${sk('96px', '29px')}${sk('70%', '1.5rem')}${sk('60%', '2.6rem')}${sk('100%', '38px')}${sk('100%', '38px')}
        <div class="ticket-buy">${sk('45%', '3rem')}${sk('100%', '7px')}${sk('100%', '52px')}</div></div></div></article>`),
    inst: () => times(2, () => `<article class="inst sk-item" aria-hidden="true"><div class="inst-photo"></div>
      <div class="inst-body">${sk('96px', '29px')}${sk('60%', '4rem')}${sk('40%', '1.2rem')}${sk('100%', '1em')}${sk('100%', '1em')}${sk('70%', '1em')}</div></article>`),
    pro: () => times(2, () => `<article class="pro sk-item" aria-hidden="true">${sk('104px', '29px', 1)}${sk('60%', '5rem', 1)}${sk('90%', '1.2rem', 1)}${sk('70%', '1.2rem', 1)}
      <div class="sk-end">${sk('220px', '50px', 1)}</div></article>`),
  };
  const loading = (el, kind) => { if (!el) return; el.setAttribute('aria-busy', 'true'); el.innerHTML = `<span class="sr-only">Loading</span>${SKEL[kind]()}`; };
  const fill = (el, html) => { el.innerHTML = html; el.removeAttribute('aria-busy'); };

  /* ---------- footer ---------- */
  const yearEl = $('#year');
  if (yearEl) yearEl.textContent = new Date().getFullYear();
  const toggle = $('#motionToggle');
  if (toggle) {
    toggle.textContent = calm ? 'Motion: reduced' : 'Motion: on';
    toggle.setAttribute('aria-pressed', String(calm));
    toggle.addEventListener('click', () => {
      try { localStorage.setItem('ce-motion', calm ? 'full' : 'calm'); } catch (e) {}
      location.reload();
    });
  }

  /* ---------- nav, phone menu, signed-in state ---------- */
  const nav = $('#nav'), menuBtn = $('#navMenu');
  const setMenu = (open) => {
    nav.classList.toggle('open', open);
    menuBtn.setAttribute('aria-expanded', String(open));
    menuBtn.querySelector('b').textContent = open ? 'Close menu' : 'Menu';
    document.body.classList.toggle('menu-open', open);
  };
  if (menuBtn) {
    menuBtn.addEventListener('click', () => setMenu(!nav.classList.contains('open')));
    $$('.nav-links a').forEach((a) => a.addEventListener('click', () => setMenu(false)));
    addEventListener('keydown', (e) => { if (e.key === 'Escape' && nav.classList.contains('open')) { setMenu(false); menuBtn.focus(); } });
  }
  let me = null, isStatic = false;
  // On a static host (GitHub Pages) there is no /api: accounts and booking are switched off.
  const meReady = fetch('/api/auth/me').then((r) => { if (!r.ok) throw new Error('no api'); return r.json(); })
    .then((d) => { me = d.user; return me; })
    .catch(() => {
      isStatic = true;
      document.documentElement.classList.add('static-host');
      return null;
    });
  // signed-in state in the nav. The phone menu ends with the account link, then "Sign out" (signed in)
  // or just "Sign in" (signed out). account.js calls CE.navUser(user) after signing in without a reload.
  function navUser(u) {
    const links = $('#navLinks');
    if (!links) return;
    $$('[data-nav-extra]', links).forEach((el) => el.remove());
    const add = (el) => { el.dataset.navExtra = ''; links.append(el); return el; };
    if (u && u.admin) { const a = document.createElement('a'); a.href = '/admin'; a.textContent = 'Admin'; add(a); }
    if (!isStatic) {
      const a = document.createElement('a');
      a.href = '/account'; a.className = 'menu-only'; a.textContent = u ? 'My account' : 'Sign in';
      if (location.pathname === '/account') a.setAttribute('aria-current', 'page');
      add(a);
    }
    if (u && !isStatic) {
      const b = add(document.createElement('button'));
      b.type = 'button'; b.className = 'menu-only nav-out'; b.innerHTML = '<span>Sign out</span>';
      b.addEventListener('click', () => {
        window.CE.form.button(b, async () => {
          const r = await fetch('/api/auth/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
          if (!r.ok) throw new Error('fail');
          location.href = '/';
          return window.CE.form.STAY;   // leaving the page: stay disabled
        }, 'Signing out…').catch(() => { b.firstElementChild.textContent = 'Sign out failed. Try again'; });
      });
    }
    const acct = $('#navAcct');
    if (!acct) return;
    acct.textContent = u ? u.name.split(' ')[0] : 'Sign in';
    acct.classList.toggle('in', !!u);
  }
  window.CE.navUser = navUser;
  meReady.then(navUser);

  /* ---------- statement: words light up as you read ---------- */
  const statement = $('#statement');
  let beats = [], beatsOn = -1;
  if (statement) {
    (function split(node) {
      for (const child of [...node.childNodes]) {
        if (child.nodeType === 3) {
          const frag = document.createDocumentFragment();
          child.textContent.split(/(\s+)/).forEach((part) => {
            if (!part.trim()) { if (part) frag.append(' '); return; }
            const s = document.createElement('span'); s.className = 'w'; s.textContent = part; frag.append(s);
          });
          child.replaceWith(frag);
        } else if (child.nodeType === 1 && !child.classList.contains('pill')) split(child);
      }
    })(statement);
    beats = $$('.w, .pill', statement);
  }

  /* ---------- the day (sun crosses the page, day turns to night) ---------- */
  const day = $('#day');
  let poseDay = null, nightNow = false;
  if (day) {
    const stick = $('#dayStick'), sun = $('.orb-sun'), moon = $('.orb-moon');
    const clockTime = $('#clockTime'), clockAmpm = $('#clockAmpm');
    const stops = $$('.stop'), rail = $$('#rail li'), photos = $$('#dayPhotos figure');
    const TIMES = [390, 450, 735, 810, 1110, 1140, 1320];   // minutes after midnight for each stop, then lights out
    const SUNRISE = 345, SUNSET = 1185, MOONRISE = 1110;
    const SKY = [[390, [250, 250, 250]], [900, [244, 244, 244]], [1075, [222, 222, 222]], [1130, [150, 150, 150]], [1172, [52, 60, 76]], [1215, [14, 22, 38]], [1320, [14, 22, 38]]];
    const skyAt = (t) => {
      let i = 0; while (i < SKY.length - 2 && t > SKY[i + 1][0]) i++;
      const [t0, a] = SKY[i], [t1, b] = SKY[i + 1], k = clamp((t - t0) / (t1 - t0));
      return `rgb(${a.map((v, j) => Math.round(lerp(v, b[j], k))).join(',')})`;
    };
    const last = {};
    const set = (key, el, val) => { if (last[key] !== val) { last[key] = val; el.textContent = val; } };
    poseDay = (p) => {
      const f = p * 6, seg = Math.min(5, Math.floor(f)), t = lerp(TIMES[seg], TIMES[seg + 1], f - seg);
      const st = stick.style, dark = t > 1150;
      st.setProperty('--p', p.toFixed(4));
      st.setProperty('--night', smooth(1090, 1200, t).toFixed(3));
      st.setProperty('--bg', skyAt(t));
      if (last.dark !== dark) {
        last.dark = dark; nightNow = dark;
        st.setProperty('--fg', dark ? '#fafafa' : '#0b1f3a');
        st.setProperty('--sub', dark ? '#cacaca' : '#5a5a5a');
        st.setProperty('--hot', dark ? '#ffffff' : '#a8321c');
      }
      const arc = (fr) => [geo.cx - geo.rx * Math.cos(Math.PI * fr), geo.baseY - geo.ry * Math.sin(Math.PI * fr)];
      const [sx, sy] = arc((t - SUNRISE) / (SUNSET - SUNRISE)), [mx, my] = arc((t - MOONRISE) / 720);
      sun.style.transform = `translate3d(${sx.toFixed(1)}px,${sy.toFixed(1)}px,0)`;
      moon.style.transform = `translate3d(${mx.toFixed(1)}px,${my.toFixed(1)}px,0)`;
      const m = Math.round(t / 5) * 5, h24 = Math.floor(m / 60);
      set('time', clockTime, `${((h24 + 11) % 12) + 1}:${String(m % 60).padStart(2, '0')}`);
      set('ampm', clockAmpm, h24 < 12 ? 'AM' : 'PM');
      const shown = Math.min(5, Math.floor(f + 0.17));
      if (last.seg !== shown) {
        last.seg = shown;
        stops.forEach((s, i) => { s.classList.toggle('on', i === shown); s.classList.toggle('gone', i < shown); });
        rail.forEach((li, i) => li.classList.toggle('on', i === shown));
      }
      photos.forEach((fig, i) => {
        const r = i === 0 ? 1 : smooth(i - 0.34, i, f);
        const key = 'ph' + i, val = r.toFixed(3) + (f - i).toFixed(2);
        if (last[key] === val) return; last[key] = val;
        fig.style.clipPath = r >= 1 ? 'none' : `inset(${((1 - r) * 100).toFixed(2)}% 0 0 0 round 22px)`;
        fig.style.visibility = r <= 0 ? 'hidden' : 'visible';
        if (!calm) fig.firstElementChild.style.transform = `scale(${(1.04 + 0.2 * (1 - r) + 0.07 * clamp(f - i, 0, 1.4)).toFixed(4)})`;
      });
    };
    $$('#rail button').forEach((b) => b.addEventListener('click', () => {
      scrollTo({ top: geo.dayTop + ((+b.dataset.stop + 0.45) / 6) * geo.dayLen, behavior: calm ? 'instant' : 'smooth' });
    }));
  }

  /* ---------- geometry ---------- */
  const hero = $('#hero'), intro = $('#intro');
  // the faint contour map behind every page (styled and animated in CSS)
  if (!$('.contours')) { const c = document.createElement('div'); c.className = 'contours'; c.setAttribute('aria-hidden', 'true'); document.body.prepend(c); }
  const hills = $$('.horizon .hill');   // home: course ridges before the night-time closer
  const attrs = (el, a) => { for (const k in a) el.setAttribute(k, typeof a[k] === 'number' ? a[k].toFixed(1) : a[k]); };
  const marquees = $$('.marquee-row').map((row) => ({ el: row.firstElementChild, dir: +row.dataset.dir, half: 1 }));
  const strips = $$('.strip-row').map((el) => ({ el, dir: +el.dataset.dir }));
  const stripSec = $('.strip'), closer = $('.closer'), closerBg = $('.closer-bg');
  const darkZones = ['.ce', '.strip', '.closer', '.foot', '.next-band.dark'].map((s) => $(s)).filter(Boolean);
  let cards = [], geo = null, dirty = true, lastY = -1;

  function measure() {
    geo = { vh: innerHeight, vw: innerWidth };
    marquees.forEach((m) => { m.half = m.el.scrollWidth / 2; });
    if (day) {
      const stick = $('#dayStick'), sky = $('.sky');
      const sr = stick.getBoundingClientRect(), kr = sky.getBoundingClientRect();
      Object.assign(geo, {
        dayTop: day.getBoundingClientRect().top + scrollY, dayLen: Math.max(1, day.offsetHeight - innerHeight),
        cx: stick.clientWidth / 2, rx: stick.clientWidth * 0.47, baseY: kr.bottom - sr.top, ry: kr.height * (285 / 300),
      });
    }
    // a card taller than the window sticks higher up, so its reserve button is never covered
    cards.forEach((c, i) => { c.top = Math.min(76 + i * 14, innerHeight - c.el.offsetHeight - 16); c.el.style.top = innerWidth > 800 ? c.top + 'px' : ''; });
  }

  /* ---------- one loop for everything that follows the scroll ---------- */
  let t0 = performance.now();
  function frame(now) {
    const y = window.pageYOffset;
    if (!geo) measure();
    const { vh, vw } = geo, secs = calm ? 0 : (now - t0) / 1000;

    for (const m of marquees) {
      const x = ((y * 0.45 + secs * 46) % m.half + m.half) % m.half;
      m.el.style.transform = `translate3d(${(m.dir < 0 ? -x : x - m.half).toFixed(1)}px,0,0)`;
    }

    if (y !== lastY || dirty) {
      lastY = y; dirty = false;
      if (hills.length) {   // the course layers settle into place as the horizon scrolls up into view
        const r = hills[0].parentNode.getBoundingClientRect();
        if (r.bottom > -50 && r.top < vh + 50) {
          const p = calm ? 1 : clamp((vh - r.top) / (vh * 0.9));
          hills.forEach((h, i) => { h.style.transform = `translate3d(0,${((1 - p) * [46, 26, 10][i]).toFixed(1)}px,0)`; });
        }
      }
      if (statement) {
        const r = statement.getBoundingClientRect();
        const k = Math.round(clamp((vh * 0.86 - r.top) / (r.height + vh * 0.3)) * beats.length);
        if (k !== beatsOn) { beatsOn = k; beats.forEach((b, i) => b.classList.toggle(b.classList.contains('pill') ? 'in' : 'on', i < k)); }
      }

      let overDay = false;
      if (day) {
        if (y > geo.dayTop - vh && y < geo.dayTop + geo.dayLen + vh) poseDay(clamp((y - geo.dayTop) / geo.dayLen));
        const db = day.getBoundingClientRect();
        overDay = db.top < 66 && db.bottom > 30;   // the nav sits on the day section: follow its sky
      }
      nav.classList.toggle('solid', !isHome || y > 30);
      nav.classList.toggle('pine', isHome && y < vh * 0.97);
      nav.classList.toggle('dark', overDay ? nightNow : darkZones.some((z) => { const b = z.getBoundingClientRect(); return b.top < 66 && b.bottom > 30; }));

      if (stripSec) {
        const sb = stripSec.getBoundingClientRect();
        if (sb.bottom > 0 && sb.top < vh) {
          const sp = clamp((vh - sb.top) / (vh + sb.height));
          for (const s of strips) s.el.style.transform = `translate3d(${(s.dir * sp * vw * 0.4).toFixed(1)}px,0,0)`;
        }
      }
      if (!calm && vw > 800) {
        cards.forEach((c, i) => {
          const b = c.el.getBoundingClientRect();
          if (b.bottom < -200 || b.top > vh + 200) return;
          const next = cards[i + 1];
          const s = next ? clamp(1 - (next.el.getBoundingClientRect().top - c.top) / (b.height * 0.9)) : 0;
          c.inner.style.setProperty('--s', s.toFixed(3));
          c.img.style.transform = `translate3d(0,${clamp((b.top + b.height / 2 - vh / 2) * -0.05, -40, 40).toFixed(1)}px,0)`;
        });
      }
      if (closer && !calm) {
        const cb = closer.getBoundingClientRect();
        if (cb.bottom > 0 && cb.top < vh) closerBg.style.transform = `translate3d(0,${(cb.top * -0.12).toFixed(1)}px,0)`;
      }
    }
    if (!document.hidden) requestAnimationFrame(frame);
  }
  const kick = () => { geo = null; dirty = true; };
  addEventListener('resize', kick);
  if (window.ResizeObserver) new ResizeObserver(kick).observe(document.body);   // content swaps (sign-in, trip lists) move things too
  addEventListener('load', kick);
  if (document.fonts) document.fonts.ready.then(kick);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { t0 = performance.now(); requestAnimationFrame(frame); } });
  measure();
  if (poseDay) poseDay(0);
  requestAnimationFrame(frame);

  /* ---------- reveals and counters ---------- */
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      e.target.classList.add('in');
      io.unobserve(e.target);
      // scoreboard numbers: plain counts and ranges ("2", "6–8") tick up when they come into view
      const nums = [...(e.target.matches(SCORE) ? [e.target] : []), ...$$(SCORE, e.target)];
      nums.forEach(countUp);
      const bar = $('.meter i', e.target);
      if (bar) bar.style.width = bar.dataset.w + '%';
    }
  }, { threshold: 0.15 });
  const SCORE = '.pro-stats dt, .up-ce b, .stat-n';
  // section headings rise into place from behind a mask (the hero and page titles have their own load-in)
  // (the mask goes on an inner wrapper: a fully clipped element never registers as on screen)
  $$('.h2').forEach((h) => {
    if (h.querySelector('.load-up')) return;
    const inner = document.createElement('span'); inner.className = 'rv-head-in';
    inner.append(...h.childNodes); h.append(inner); h.classList.add('rv', 'rv-head');
  });
  const watch = (root = document) => $$('.rv, .clipin, .closer', root).forEach((el) => io.observe(el));
  watch();
  function countUp(el) {
    const text = el.textContent.trim(), m = text.match(/^(\d+)(?:\s*([–-])\s*(\d+))?$/);
    if (calm || !m || el.dataset.counted) return;
    el.dataset.counted = '1';
    const a = +m[1], b = m[3] ? +m[3] : null, start = performance.now();
    (function step(now) {
      const k = 1 - Math.pow(1 - clamp((now - start) / 1100), 4);
      el.textContent = b === null ? String(Math.round(a * k)) : `${Math.round(a * k)}–${Math.round(b * k)}`;
      if (k < 1) requestAnimationFrame(step); else el.textContent = text;
    })(start);
  }

  /* ---------- trips data (home list, course catalog, trip cards) ---------- */
  const upList = $('#upList'), catalog = $('#catalog'), list = $('#tripList'), instList = $('#instList');
  let trips = [], payments = 'demo';
  // invite-only trips: their link carries ?invite=KEY. Remember it for this visit so sign-in round trips keep it.
  const INVITE = (() => { try { const k = new URLSearchParams(location.search).get('invite'); if (k) sessionStorage.setItem('ce-invite', k); return k || sessionStorage.getItem('ce-invite') || ''; } catch (e) { return ''; } })();
  const inviteQ = INVITE ? `?invite=${encodeURIComponent(INVITE)}` : '';
  const slugify = (s) => String(s || '').toLowerCase().replace(/^dr\.?\s+/, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const initials = (n) => ((n || '').replace(/\b(Golf|Club|The)\b/g, '').match(/[A-Z]/g) || ['C']).slice(0, 2).join('');

  /* ---------- professions (industries) ----------
     /industries.json lists them; every trip and instructor has an `industry` id (older ones are dentistry).
     ?for=<id> on the Trips and Instructors pages shows just that profession. */
  const FOR = (new URLSearchParams(location.search).get('for') || document.body.dataset.for || '').toLowerCase();   // profession pages set data-for on <body>
  const industryOf = (x) => x.industry || 'dentistry';
  const industriesReady = fetch('/industries.json').then((r) => r.json()).catch(() => [{ id: 'dentistry', name: 'Dentistry', people: 'Dentists', status: 'open' }]);
  const proGrid = $('#proGrid'), proFilter = $('#proFilter');
  const nameOf = (inds, id) => (inds.find((i) => i.id === id) || { name: id.charAt(0).toUpperCase() + id.slice(1) }).name;
  // line icons for professions (industries.json "icon"), drawn in currentColor so they take the text colour.
  // tooth: Tabler Icons "dental" (MIT)
  const ICONS = {
    tooth: '<path d="M12 5.5c-1.07-.59-2.58-1.5-4-1.5-2.1 0-4 1.25-4 5 0 4.9 1.06 8.41 2.67 10.54.57.76 1.97.52 2.57-.24.4-.5.82-1.44 1.26-2.8.29-.77.89-1.5 1.5-1.5.6 0 1.21.74 1.5 1.5.44 1.36.86 2.3 1.26 2.8.6.76 2 .99 2.57.24C18.94 17.41 20 13.9 20 9c0-3.74-1.91-5-4-5-1.42 0-2.92.91-4 1.5z"/><path d="M12 5.5l3 1.5"/>',
  };
  const iconOf = (inds, id) => {
    const k = (inds.find((i) => i.id === id) || {}).icon;
    return ICONS[k] ? `<svg class="ind-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[k]}</svg>` : '';
  };
  // small profession tag (tooth icon + "Dentistry"); the icon is decoration, the name is what's read out
  const indTag = (inds, id) => `<span class="ind-tag">${iconOf(inds, id)}${esc(nameOf(inds, id))}</span>`;
  const peopleReady = fetch('/instructors.json').then((r) => r.json()).catch(() => []);
  const personOf = (people, name) => people.find((p) => slugify(p.name) === slugify(name));

  function renderFilter(inds) {
    if (!proFilter) return;
    // a filter with one real choice is noise: show it only once a second profession opens
    if (inds.filter((i) => i.status === 'open').length < 2) { proFilter.hidden = true; return; }
    proFilter.hidden = false;
    const chip = (href, label, on) => `<a class="pro-chip" href="${href}"${on ? ' aria-current="true"' : ''}>${esc(label)}</a>`;
    proFilter.innerHTML = `<span class="pro-filter-l">Profession</span>${chip(location.pathname, 'All', !FOR)}${inds.map((i) => chip(`${location.pathname}?for=${encodeURIComponent(i.id)}`, i.name, FOR === i.id)).join('')}<span class="pro-chip soon" aria-disabled="true">More coming soon</span>`;
  }

  function renderPros(inds, upcoming) {
    if (!proGrid) return;
    const md = (s) => { const [, m, d] = s.split('-').map(Number); return `${MONTHS[m - 1]} ${d}`; };
    const cards = inds.map((ind) => {
      const mine = upcoming.filter((t) => industryOf(t) === ind.id);
      const hrs = mine.map((t) => +t.credits).filter((n) => n > 0);
      const lo = Math.min(...hrs), hi = Math.max(...hrs);
      const open = ind.status === 'open' && mine.length;
      return `
      <article class="pro rv">
        <p class="pro-tag">${open ? 'Booking now' : 'Coming soon'}</p>
        <h3>${esc(ind.name)}</h3>
        ${ind.blurb ? `<p class="pro-blurb">${esc(ind.blurb)}</p>` : ''}
        ${mine.length ? `<dl class="pro-stats">
          <div><dt>${mine.length}</dt><dd>${mine.length === 1 ? 'trip' : 'trips'} scheduled</dd></div>
          <div><dt>${esc(md(mine[0].startDate))}</dt><dd>next trip</dd></div>
          ${hrs.length ? `<div><dt>${lo === hi ? lo : `${lo}–${hi}`}</dt><dd>CE hours per trip</dd></div>` : ''}
        </dl>` : ''}
        <div class="pro-links">
          <a class="btn btn-sun" href="${esc(ind.page || `/trips?for=${encodeURIComponent(ind.id)}`)}"><span>${esc(ind.people || ind.name)}: see trips</span></a>
          <a class="pro-link" href="/instructors?for=${encodeURIComponent(ind.id)}">Meet the instructors →</a>
        </div>
      </article>`;
    });
    cards.push(`
      <article class="pro soon rv">
        <p class="pro-tag">Coming soon</p>
        <h3>More professions</h3>
        <p class="pro-blurb">Trips for other licensed professions are in the works. Each one will get its own courses and instructors, listed here as it opens.</p>
      </article>`);
    proGrid.classList.toggle('many', cards.length > 2);
    fill(proGrid, cards.join(''));
    watch(proGrid);
  }

  const upHtml = (t, inds = [], people = []) => {
    const who = t.instructor && personOf(people, t.instructor);
    const out = t.status === 'soldout', few = !out && t.spotsLeft <= 5;
    const [, m1, d1] = t.startDate.split('-').map(Number), [, m2, d2] = t.endDate.split('-').map(Number);
    return `
    <a class="up rv" href="/trips#trip-${esc(t.id)}" data-img="${esc(t.image)}">
      <span class="up-date"><b>${MONTHS[m1 - 1]}</b><i>${m1 === m2 ? `${d1}–${d2}` : `${d1} – ${MONTHS[m2 - 1]} ${d2}`}</i></span>
      <span class="up-club">${indTag(inds, industryOf(t))}<b>${esc(t.club || t.name)}</b><small>${esc(t.location)} · ${money(t.price)}</small></span>
      <span class="up-course">${esc(t.courseTitle)}${t.instructor ? `<small>Taught by ${esc(t.instructor)}${who && who.credentials ? `, ${esc(who.credentials)}` : ''}</small>` : ''}</span>
      <span class="up-ce"><b>${esc(t.credits)}</b>CE hrs</span>
      <span class="up-spots ${out ? 'out' : few ? 'few' : ''}">${out ? 'Sold out' : few ? `Only ${t.spotsLeft} left` : `${t.spotsLeft} spots left`}</span>
      <span class="up-go" aria-hidden="true">→</span>
    </a>`;
  };
  const courseHtml = (t) => `
    <article class="course">
      <p class="course-code">${esc(t.courseCode || 'CE')}</p>
      <p class="course-hrs"><b>${esc(t.credits)}</b>CE hours</p>
      <h3>${esc(t.courseTitle)}</h3>
      <p class="course-fac">${esc(t.instructor)}${t.courseFormat ? ` · ${esc(t.courseFormat)}` : ''}</p>
      ${t.courseSummary ? `<p class="course-sum">${esc(t.courseSummary)}</p>` : ''}
      ${t.objectives ? `<p class="course-obj">Objectives</p><ul>${t.objectives.split(/\n+/).filter(Boolean).map((l) => `<li>${esc(l)}</li>`).join('')}</ul>` : ''}
      ${t.courseTopics ? `<ul>${t.courseTopics.split(/\n+/).filter(Boolean).map((l) => `<li>${esc(l)}</li>`).join('')}</ul>` : ''}
      <p class="course-prov">${t.provider ? `Provider: ${esc(t.provider)}` : 'Provider and approval: to be announced'}</p>
      <p class="course-foot"><span>${esc(t.club || t.location)}<br>${esc(dates(t.startDate, t.endDate))}</span><a href="/trips#trip-${esc(t.id)}">See the trip →</a></p>
    </article>`;
  // Instructors page: people come from /instructors.json, their courses from the trips they teach
  function renderInstructors(upcoming) {
    Promise.all([fetch('/instructors.json').then((r) => r.json()), industriesReady]).then(([all, inds]) => {
      const people = all.filter((p) => !FOR || industryOf(p) === FOR);
      if (!people.length) { fill(instList, `<p class="empty">${FOR ? 'Instructors for this profession will be posted here.' : 'Instructors for the next season will be posted here.'}</p>`); return; }
      const card = (p) => {
        const teaching = upcoming.filter((t) => slugify(t.instructor) === slugify(p.name));
        const ini = (p.name.replace(/^dr\.?\s+/i, '').match(/\b[A-Z]/g) || ['?']).slice(0, 2).join('');
        return `
        <article class="inst rv" id="${slugify(p.name)}">
          <div class="inst-photo">${p.photo ? `<img src="${esc(p.photo)}" alt="${esc(p.name)}" loading="lazy">` : `<span aria-hidden="true">${esc(ini)}</span>`}</div>
          <div class="inst-body">
            ${p.specialties ? `<p class="kicker">${esc(p.specialties)}</p>` : ''}
            <h2>${esc(p.name)}${p.credentials ? `<small>${esc(p.credentials)}</small>` : ''}</h2>
            ${p.title ? `<p class="inst-title">${esc(p.title)}</p>` : ''}
            ${p.bio ? p.bio.split(/\n+/).filter(Boolean).map((para) => `<p class="inst-bio">${esc(para)}</p>`).join('') : '<p class="inst-bio inst-soon">Full bio coming soon.</p>'}
            ${p.cv && p.cv.length ? `<details class="inst-cv"><summary>Curriculum vitae</summary>${p.cv.map((s) => `
              <h3>${esc(s.heading)}</h3><ul>${(s.items || []).map((it) => `<li>${esc(it)}</li>`).join('')}</ul>`).join('')}
              ${p.cvFile ? `<a class="inst-cv-file" href="${esc(p.cvFile)}" download>Download CV (Word)</a>` : ''}</details>` : ''}
            ${teaching.length ? `<div class="inst-teach"><h3>Teaching</h3><ul>${teaching.map((t) => `
              <li><a href="/trips#trip-${esc(t.id)}"><b>${esc(t.courseTitle)}</b><span>${esc(t.club || t.name)} · ${esc(dates(t.startDate, t.endDate))} · ${esc(t.credits)} CE hours</span></a></li>`).join('')}</ul></div>` : ''}
          </div>
        </article>`;
      };
      // one block per profession, in the order of industries.json (then any profession it doesn't list yet)
      const ids = [...new Set([...inds.map((i) => i.id), ...people.map(industryOf)])].filter((id) => people.some((p) => industryOf(p) === id));
      const groups = ids.map((id) => {
        const ind = inds.find((i) => i.id === id) || {};
        return `
        <section class="inst-group" aria-labelledby="ig-${esc(id)}">
          <div class="inst-group-head">
            <h2 id="ig-${esc(id)}">${iconOf(inds, id)}${esc(nameOf(inds, id))}</h2>
            <a href="${esc(ind.page || `/trips?for=${encodeURIComponent(id)}`)}">${esc(ind.people || nameOf(inds, id))}: see trips →</a>
          </div>
          ${people.filter((p) => industryOf(p) === id).map(card).join('')}
        </section>`;
      });
      if (!FOR) groups.push(`
        <section class="inst-group">
          <div class="inst-group-head"><h2>More professions</h2></div>
          <p class="inst-group-soon">Trips for other licensed professions are in the works. Their instructors will be listed here as each one opens.</p>
        </section>`);
      fill(instList, groups.join(''));
      watch(instList);
      kick();
      const target = location.hash && document.getElementById(location.hash.slice(1));
      if (target) scrollTo({ top: target.getBoundingClientRect().top + scrollY - 100, behavior: 'instant' });
    }).catch(() => { fill(instList, '<p class="empty">The instructor list could not be loaded. Please refresh.</p>'); });
  }

  const stamp = (t, i) => `
    <div class="stamp" aria-hidden="true"><svg viewBox="0 0 200 200">
      <defs><path id="ring-${i}" d="M100,100 m-78,0 a78,78 0 1,1 156,0 a78,78 0 1,1 -156,0"/></defs>
      <g class="stamp-spin"><text><textPath href="#ring-${i}" textLength="478" lengthAdjust="spacing">${esc(`${t.club || t.name} ✦ ${t.location} ✦ `.toUpperCase())}</textPath></text></g>
      <text class="stamp-init" x="100" y="122">${esc(initials(t.club || t.name))}</text>
    </svg></div>`;
  const tripHtml = (t, i, total, inds = []) => {
    const out = t.status === 'soldout', few = !out && t.spotsLeft <= 5;
    const pct = t.capacity ? Math.round((t.booked / t.capacity) * 100) : 0;
    const facts = [['Design', t.architect], ['Par', t.par || ''], ['Yards', t.yards ? Number(t.yards).toLocaleString('en-US') : ''], ['Style', t.style]].filter((f) => f[1]);
    return `
    <article class="tcard" id="trip-${esc(t.id)}" style="--i:${i}">
      <div class="tcard-in">
        <div class="tcard-photo">
          ${t.image ? `<img src="${esc(t.image)}" alt="The course at ${esc(t.club || t.location)}" loading="lazy">` : ''}
          <span class="tcard-no"><b>${String(i + 1).padStart(2, '0')}</b> / ${String(total).padStart(2, '0')}</span>
          ${t.logo ? `<img class="tcard-logo" src="${esc(t.logo)}" alt="${esc(t.club || t.name)} logo">` : stamp(t, i)}
          <h2 class="tcard-club">${esc(t.club || t.name)}</h2>
          <p class="tcard-loc">${esc(t.location)}${t.tagline && !t.blurb ? ` <span class="pencil">${esc(t.tagline)}</span>` : ''}</p>
          ${t.blurb ? `<p class="tcard-blurb">${esc(t.blurb)}</p>` : ''}
          ${facts.length ? `<dl class="holecard">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>` : ''}
        </div>
        <div class="ticket">
          <a class="ticket-ind" href="/trips?for=${encodeURIComponent(industryOf(t))}">${iconOf(inds, industryOf(t))}${esc(nameOf(inds, industryOf(t)))}</a>
          <p class="ticket-dates">${esc(dates(t.startDate, t.endDate))}</p>
          <dl class="ticket-rows">
            <div><dt>Course</dt><dd>${esc(t.courseTitle)}<small>${t.instructor ? `<a href="/instructors#${slugify(t.instructor)}">${esc(t.instructor)}</a>` : ''}</small></dd></div>
            <div><dt>Credits</dt><dd>${esc(t.credits)} CE hours${t.courseFormat ? `<small>${esc(t.courseFormat)}</small>` : ''}</dd></div>
            <div><dt>Provider</dt><dd>${t.provider ? esc(t.provider) : 'To be announced'}<small>${t.approval ? esc(t.approval) : '<a href="/ce#credit">How approval works</a>'}</small></dd></div>
            ${t.golf ? `<div><dt>Golf</dt><dd>${esc(t.golf)}</dd></div>` : ''}
            ${t.lodging ? `<div><dt>Stay</dt><dd>${esc(t.lodging)}</dd></div>` : ''}
          </dl>
          ${t.itinerary || t.travel ? `
          <details class="ticket-days">
            <summary>Day by day &amp; travel</summary>
            ${t.itinerary ? `<ol>${t.itinerary.split(/\n+/).filter(Boolean).map((line) => {
              const k = line.indexOf(':');
              return k > 0 ? `<li><b>${esc(line.slice(0, k))}</b>${esc(line.slice(k + 1).trim())}</li>` : `<li>${esc(line)}</li>`;
            }).join('')}</ol>` : ''}
            ${t.travel ? `<p class="ticket-travel"><b>Getting there</b>${esc(t.travel)}</p>` : ''}
          </details>` : ''}
          <div class="ticket-buy">
            <div class="ticket-price"><b>${money(t.price)}</b><span>per person: stay, golf, food, drinks and CE<br>Not included: ${esc(t.notIncluded || 'travel')}</span></div>
            ${t.deposit > 0 && t.deposit < t.price ? `<p class="ticket-dep">${money(t.deposit)} today holds your spot. ${money(t.price - t.deposit)} is due${t.balanceDueDate ? ` by ${esc(longDate(t.balanceDueDate))}` : ' before the trip'}.</p>` : ''}
            <div class="meter"><i data-w="${pct}"></i></div>
            <p class="meter-l"><span class="${few || out ? 'few' : ''}">${out ? 'Full' : `${t.spotsLeft} of ${esc(t.capacity)} spots open`}</span></p>
            <button class="btn btn-flag btn-wide" type="button" data-reserve="${esc(t.id)}" ${out ? 'disabled' : ''}><span>${out ? 'Sold out' : t.deposit > 0 ? 'Reserve with deposit' : 'Reserve a spot'}</span></button>
            <p class="ticket-terms">${t.cancellation ? `<b>Cancellation:</b> ${esc(t.cancellation)}` : '<b>Cancellation:</b> refund minus a $250 fee more than 45 days out; no refund within 45 days unless your spot is filled. <a href="/cancellation">Full policy</a>'}</p>
            ${out ? `<form class="waitlist waitlist-sm" data-waitlist data-trip="${esc(t.id)}" novalidate><label for="wl-${esc(t.id)}">Email me if a spot opens</label><div class="waitlist-row"><input id="wl-${esc(t.id)}" name="email" type="email" autocomplete="email" enterkeyhint="send" placeholder="you@practice.com" required><button class="btn btn-ink" type="submit"><span>Notify me</span></button></div><p class="waitlist-msg form-err" role="status"></p></form>` : ''}
          </div>
        </div>
      </div>
    </article>`;
  };

  if (upList || catalog || list || instList || proGrid) {
    loading(upList, 'up'); loading(list, 'tcard'); loading(instList, 'inst'); loading(proGrid, 'pro');
    const visibleTrips = (all) => all.filter((t) => t.status === 'published' || t.status === 'soldout').map((t) => {
      const spotsLeft = Math.max(0, (t.capacity || 0) - (t.booked || 0));
      return { ...t, spotsLeft, status: t.status === 'soldout' || spotsLeft === 0 ? 'soldout' : 'published' };
    }).sort((a, b) => a.startDate.localeCompare(b.startDate));
    fetch('/api/trips' + inviteQ).then((r) => { if (!r.ok) throw new Error('no api'); return r.json(); })
      .catch(() => fetch('/trips.json').then((r) => r.json()).then((all) => ({ trips: visibleTrips(all), payments: 'static' })))
      .then((data) => {
      trips = data.trips || []; payments = data.payments;
      const today = new Date().toISOString().slice(0, 10);
      const upcoming = trips.filter((t) => t.endDate >= today);
      if (upList) {
        const mine = FOR ? upcoming.filter((t) => industryOf(t) === FOR) : upcoming;
        Promise.all([industriesReady, peopleReady]).then(([inds, people]) => {
          fill(upList, mine.length ? mine.slice(0, 6).map((t) => upHtml(t, inds, people)).join('') : '<p class="empty">New dates are being set. Check back soon.</p>');
          watch(upList); kick();
        });
      }
      // home hero: the next trip's facts in one line, so the first screen says where, when, how many hours and what it costs
      const heroNext = $('#heroNext'), next = upcoming.find((t) => t.status !== 'soldout') || upcoming[0];
      if (heroNext && next) {
        const taken = next.capacity ? Math.round(((next.capacity - next.spotsLeft) / next.capacity) * 100) : 0;
        heroNext.href = `/trips#trip-${next.id}`;
        heroNext.innerHTML = `
          <span class="hn-photo">${next.image ? `<img src="${esc(next.image)}" alt="" width="320" height="200" decoding="async">` : ''}${next.logo ? `<img class="hn-logo" src="${esc(next.logo)}" alt="">` : ''}<span class="hn-tag">Next trip</span></span>
          <span class="hn-body">
            <b class="hn-club">${esc(next.club || next.name)}</b>
            <span class="hn-meta">${esc(dates(next.startDate, next.endDate))} · ${esc(next.location)}</span>
            <span class="hn-row"><span><b>${esc(next.credits)}</b> CE hours</span><span><b>${money(next.price)}</b><small class="hn-pp"> per person</small></span></span>
            <span class="hn-meter" aria-hidden="true"><i style="width:${Math.max(3, taken)}%"></i></span>
            <span class="hn-spots">${next.status === 'soldout' ? 'Sold out' : `${next.spotsLeft} of ${next.capacity} spots open`}<span class="hn-go" aria-hidden="true">→</span></span>
          </span>`;
        heroNext.setAttribute('aria-label', `Next trip: ${next.club || next.name}, ${dates(next.startDate, next.endDate)}, ${next.credits} CE hours, ${money(next.price)}, ${next.spotsLeft} spots open`);
        heroNext.hidden = false;
      }
      if (catalog) catalog.innerHTML = upcoming.filter((t) => t.courseTitle).map(courseHtml).join('') || '<p class="ce-fine">Courses for the next season will be posted here.</p>';
      industriesReady.then((inds) => { renderFilter(inds); renderPros(inds, upcoming); kick(); });
      if (list) industriesReady.then((inds) => {   // cards wait for the industry names their tags show
        const shown = FOR ? upcoming.filter((t) => industryOf(t) === FOR) : upcoming;
        fill(list, shown.length ? shown.map((t, i) => tripHtml(t, i, shown.length, inds)).join('') : `<p class="empty">${FOR ? 'No trips for this profession yet. Check back soon.' : 'New dates are being set. Check back soon.'}</p>`);
        cards = $$('.tcard', list).map((el) => ({ el, inner: $('.tcard-in', el), img: $('.tcard-photo img:not(.tcard-logo)', el) || el }));
        cards.forEach((c) => io.observe(c.el));
        wireWaitlists(list);
        kick();
        // arriving from a link like /trips#trip-xyz: jump there once the cards exist
        const target = location.hash && document.getElementById(location.hash.slice(1));
        if (target && target.classList.contains('tcard')) { measure(); scrollTo({ top: target.getBoundingClientRect().top + scrollY - 90, behavior: 'instant' }); }
      });
      if (instList) renderInstructors(upcoming);
      kick();
    }).catch(() => {
      const msg = '<p class="empty">The schedule could not be loaded. Please refresh.</p>';
      if (upList) fill(upList, msg);
      if (list) fill(list, msg);
      if (instList) fill(instList, '<p class="empty">The instructor list could not be loaded. Please refresh.</p>');
      if (proGrid) industriesReady.then((inds) => renderPros(inds, []));
    });
  }

  /* ---------- "email me" forms: new dates, new professions, or a spot opening on a full trip ---------- */
  // licensed fields that require continuing education: fills every <select data-professions>, with "Other" last.
  // data-professions="new" leaves out the professions already booking (for "Looking for your profession?")
  const PROFESSIONS = ['Dentistry', 'Dental hygiene', 'Medicine (physicians)', 'Physician assistants', 'Nursing', 'Pharmacy', 'Physical therapy',
    'Occupational therapy', 'Optometry', 'Chiropractic', 'Veterinary medicine', 'Psychology and counseling', 'Social work', 'Law',
    'Accounting (CPA)', 'Financial planning', 'Insurance', 'Real estate', 'Engineering', 'Architecture'];
  industriesReady.then((inds) => {
    const open = inds.filter((i) => i.status === 'open').map((i) => i.name);
    $$('select[data-professions]').forEach((sel) => {
      const list = sel.dataset.professions === 'new' ? PROFESSIONS.filter((p) => !open.includes(p)) : PROFESSIONS;
      sel.insertAdjacentHTML('beforeend', list.map((p) => `<option>${esc(p)}</option>`).join('') + '<option value="Other">Other</option>');
      // "Other" asks which one
      const other = sel.form && $('[data-other]', sel.form);
      if (other) sel.addEventListener('change', () => { other.hidden = sel.value !== 'Other'; if (!other.hidden) $('input', other).focus(); });
    });
  });
  const professionOf = (form) => (form.profession ? (form.profession.value === 'Other' ? form.otherProfession.value.trim() || 'Other' : form.profession.value) : '');

  // instructor application (/instructors#teach)
  const applyForm = $('#applyForm');
  if (applyForm) {
    const R = window.CE.form.rules;
    window.CE.form.handle(applyForm, {
      rules: {
        name: R.required('Enter your name.'), email: [R.required('Enter your email.'), R.email()],
        profession: R.required('Choose your profession.'), bio: R.required('Add a short bio.'), courseTitle: R.required('Name the course you\'d teach.'),
      },
      label: 'Sending…',
      submit: async () => {
        const body = Object.fromEntries(new FormData(applyForm));
        body.profession = professionOf(applyForm); delete body.otherProfession;
        const r = await fetch('/api/instructor-apply', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error || 'That didn\'t send. Please try again, or email support@ce-tee.com.');
      },
      done: () => { applyForm.hidden = true; const done = $('#applyDone'); done.hidden = false; done.focus(); },
    });
  }

  function wireWaitlists(root = document) {
    $$('form[data-waitlist]', root).forEach((form) => {
      if (form._wl) return; form._wl = true;
      const msg = $('.waitlist-msg', form);
      if (msg) msg.classList.add('form-err');
      window.CE.form.handle(form, {
        rules: { email: [window.CE.form.rules.required('Enter your email.'), window.CE.form.rules.email()] },
        label: 'Saving…',
        submit: async () => {
          const r = await fetch('/api/waitlist', { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: form.email.value.trim(), profession: professionOf(form) || form.dataset.for || FOR || '', tripId: form.dataset.trip || '' }) });
          const d = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error(d.error || 'That didn\'t save. Please try again.');
        },
        done: () => {
          // "Saved" on the button itself, then the form rests
          const b = $('[type=submit]', form);
          b.disabled = true; b.firstElementChild.textContent = 'Saved';
          form.email.readOnly = true;
          if (msg) { msg.classList.remove('form-err'); msg.textContent = 'You\'re on the list. One email when it opens, nothing else.'; }
        },
      });
    });
  }
  wireWaitlists();

  // home list: the club photo follows the cursor
  const float = $('#upFloat');
  if (upList && float && matchMedia('(hover: hover)').matches && !calm) {
    const img = float.firstElementChild;
    upList.addEventListener('pointermove', (e) => {
      const row = e.target.closest('.up');
      if (!row || !row.dataset.img) { float.classList.remove('on'); return; }
      if (img.getAttribute('src') !== row.dataset.img) img.src = row.dataset.img;
      float.classList.add('on');
      float.style.setProperty('--x', e.clientX + 'px');
      float.style.setProperty('--y', e.clientY + 'px');
      float.style.setProperty('--r', (((e.clientX / innerWidth) - 0.5) * 12).toFixed(1) + 'deg');
    });
    upList.addEventListener('pointerleave', () => float.classList.remove('on'));
  }

  // course catalog: drag sideways with a mouse (touch and trackpads scroll natively)
  if (catalog) {
    let drag = null;
    catalog.addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse') drag = { x: e.clientX, left: catalog.scrollLeft, moved: false }; });
    addEventListener('pointermove', (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.x;
      if (Math.abs(dx) > 4) { drag.moved = true; catalog.classList.add('drag'); }
      catalog.scrollLeft = drag.left - dx;
    });
    addEventListener('pointerup', () => { if (drag) { catalog.dataset.moved = drag.moved ? '1' : ''; drag = null; setTimeout(() => catalog.classList.remove('drag'), 0); } });
    catalog.addEventListener('click', (e) => { if (catalog.dataset.moved) { e.preventDefault(); catalog.dataset.moved = ''; } }, true);
  }

  /* ---------- reserve dialog (trips page) ---------- */
  const dlg = $('#reserve');
  if (dlg && list) {
    const form = $('#reserveForm'), err = $('#reserveError'), gate = $('#reserveGate'), CE = window.CE;
    let current = null, opener = null;
    const planOf = () => (current && current.payInFull && form.plan.value === 'full' ? 'full' : 'deposit');
    // every number in the dialog follows the spot count and the plan at once (no server round trip)
    const total = () => {
      const n = +form.spots.value, dep = current.deposit * n, all = current.price * n, bal = Math.max(0, all - dep);
      const choice = !!current.payInFull, full = planOf() === 'full';
      $('#reservePlan').hidden = !choice;
      $('#planDepositText').textContent = `${money(dep)} now (${money(current.deposit)} per spot), ${money(bal)} due later`;
      $('#planFullText').textContent = `${money(all)} now`;
      const now = choice && full ? all : dep;
      $('#reserveTotal').textContent = money(now);
      const when = current.balanceDueDate ? `due ${longDate(current.balanceDueDate)}` : 'due before the trip';
      $('#reserveBalance').textContent = !choice ? '' : full ? 'Nothing left to pay later.' : `Balance ${money(bal)}, ${when}`;
      $('#reserveSubmit').firstElementChild.textContent = !choice ? `Pay ${money(now)}` : full ? `Pay ${money(now)} in full` : `Pay ${money(now)} deposit`;
    };
    list.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-reserve]');
      if (!b) return;
      current = trips.find((t) => t.id === b.dataset.reserve);
      if (!current) return;
      opener = b;
      const u = await meReady;
      $('#reserveLoc').textContent = `${current.club || current.name} · ${current.location}`;
      $('#reserveTitle').textContent = current.name;
      $('#reserveMeta').textContent = `${dates(current.startDate, current.endDate)} · ${current.credits} CE hours · ${money(current.price)} per person`;
      form.hidden = !u; gate.hidden = !!u;
      $('#gateSoon').hidden = !isStatic;
      document.querySelectorAll('#reserveGate .btn').forEach((x) => { x.hidden = isStatic; });
      if (!u) {
        const next = encodeURIComponent(`/trips${inviteQ}#trip-${current.id}`);
        $('#gateIn').href = `/account?next=${next}`;
        $('#gateUp').href = `/account?mode=signup&next=${next}`;
      } else {
        $('#reserveWho').textContent = `${u.name} · ${u.email}`;
        [...form.spots.options].forEach((o) => { o.disabled = +o.value > current.spotsLeft; });
        form.spots.value = '1';
        form.querySelector('input[name=plan][value=deposit]').checked = true;
        err.textContent = '';
        $('#reserveFine').innerHTML = (payments === 'live'
          ? "You'll pay on Stripe's secure page."
          : 'Preview mode: payments are not connected yet, so no card will be charged.') +
          ' By reserving you agree to our <a href="/cancellation" target="_blank">cancellation &amp; refund policy</a>.';
        total();
      }
      dlg.showModal();
    });
    form.spots.addEventListener('change', total);
    form.spots.addEventListener('input', total);
    form.addEventListener('change', (e) => { if (e.target.name === 'plan') total(); });
    dlg.addEventListener('close', () => { if (opener) opener.focus(); });
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
    // busy state, double-submit guard and error display come from CE.form (top of this file)
    CE.form.handle(form, {
      label: 'One moment…',
      submit: async () => {
        const r = await fetch('/api/checkout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tripId: current.id, spots: +form.spots.value, plan: planOf(), invite: INVITE }) });
        const data = await r.json().catch(() => ({}));
        if (!r.ok || !data.url) {
          const ex = new Error(data.error || 'Something went wrong. Please try again.');
          if (r.status === 403 && data.code === 'verify-email') ex.html = `${esc(ex.message)} <a href="/account">Go to your account</a>`;
          else if (r.status === 401) ex.html = `${esc(ex.message)} <a href="/account?next=${encodeURIComponent(`/trips${inviteQ}#trip-${current.id}`)}">Sign in again</a>`;
          throw ex;
        }
        location.href = data.url;
        return CE.form.STAY;   // leaving for Stripe: stay disabled
      },
    });
  }
})();

/* CE & Tee — account page: sign in, create account, confirm email, reset password, member area. */
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = (n) => { const v = Number(n || 0); return '$' + v.toLocaleString('en-US', { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 }); };
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const longDate = (s) => { const [y, m, d] = String(s || '').slice(0, 10).split('-').map(Number); return y && m && d ? `${MONTHS[m - 1]} ${d}, ${y}` : ''; };
  const KIND = { deposit: 'Deposit', full: 'Paid in full', balance: 'Balance' };
  const dates = (a, b) => {
    if (!a || !b) return '';
    const [y1, m1, d1] = a.split('-').map(Number), [y2, m2, d2] = b.split('-').map(Number);
    return y1 === y2 && m1 === m2 ? `${MONTHS[m1 - 1]} ${d1}–${d2}, ${y1}` : `${MONTHS[m1 - 1]} ${d1} – ${MONTHS[m2 - 1]} ${d2}, ${y2}`;
  };
  const q = new URLSearchParams(location.search);
  // only follow same-site paths after signing in
  const next = (q.get('next') || '').startsWith('/') && !q.get('next').startsWith('//') ? q.get('next') : '';

  async function call(method, url, body) {
    const r = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(data.error || 'Something went wrong. Please try again.'); e.status = r.status; e.code = data.code; throw e; }
    return data;
  }
  // shared form behaviour (busy state, validation on submit, Enter / Ctrl+Enter) lives in app.js → window.CE.form
  const F = window.CE.form, R = F.rules;
  const notice = (el, html, good) => { el.innerHTML = html ? `<div class="notice${good ? ' good' : ''}">${html}</div>` : ''; };
  const clean = () => history.replaceState(null, '', location.pathname + (next ? `?next=${encodeURIComponent(next)}` : ''));
  $('#notice').setAttribute('role', 'status'); $('#memberNotice').setAttribute('role', 'status');
  const desktop = () => matchMedia('(pointer: fine)').matches && innerWidth > 800;

  /* ---------- views ---------- */
  const authView = $('#authView'), memberView = $('#memberView');
  const formIn = $('#formIn'), formUp = $('#formUp'), formForgot = $('#formForgot'), formReset = $('#formReset');
  const panes = { tabs: $('#paneTabs'), forgot: formForgot, reset: formReset };
  // a fresh pane shows no leftover errors from an earlier attempt
  const showPane = (name) => { for (const [k, el] of Object.entries(panes)) el.hidden = k !== name; [formIn, formUp, formForgot, formReset].forEach(F.clearErrors); };
  function setTab(up, focus) {
    $('#tabIn').setAttribute('aria-selected', String(!up));
    $('#tabUp').setAttribute('aria-selected', String(up));
    $('#tabIn').tabIndex = up ? -1 : 0; $('#tabUp').tabIndex = up ? 0 : -1;
    formIn.hidden = up; formUp.hidden = !up;
    F.clearErrors(up ? formUp : formIn);
    $('#authTitle').textContent = up ? 'Join CE & Tee' : 'Welcome back';
    $('#authSub').textContent = up ? 'Create a free account to reserve trips and keep your course records together.' : 'Sign in to see and manage your trips.';
    if (focus) F.focusFirst(up ? formUp : formIn);
  }
  $('#tabIn').addEventListener('click', () => setTab(false, true));
  $('#tabUp').addEventListener('click', () => setTab(true, true));
  // tabs: arrow keys move between Sign in and Create account
  $('#paneTabs .tabs').addEventListener('keydown', (e) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const up = e.key === 'Home' ? false : e.key === 'End' ? true : formUp.hidden;
    setTab(up); (up ? $('#tabUp') : $('#tabIn')).focus();
  });
  $('#toForgot').addEventListener('click', () => { showPane('forgot'); F.focusFirst(formForgot); });
  document.querySelectorAll('[data-back]').forEach((b) => b.addEventListener('click', () => { showPane('tabs'); setTab(false, true); }));
  // whatever email someone typed follows them between Sign in, Create account and Forgot password
  const emails = [formIn.email, formUp.email, formForgot.email];
  emails.forEach((i) => i.addEventListener('input', () => emails.forEach((o) => { if (o !== i) o.value = i.value; })));

  // show / hide password, inside each password field
  document.querySelectorAll('#authView input[type=password], #memberView input[type=password]').forEach((input) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'linkbtn pw-toggle';
    b.setAttribute('aria-pressed', 'false'); b.setAttribute('aria-label', 'Show password');
    b.textContent = 'Show';
    b.addEventListener('click', () => {
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      b.setAttribute('aria-pressed', String(show));   // the name stays "Show password"; pressed = showing
      b.textContent = show ? 'Hide' : 'Show';
    });
    input.form.addEventListener('reset', () => { input.type = 'password'; b.setAttribute('aria-pressed', 'false'); b.textContent = 'Show'; });
    input.after(b);
  });

  const GOOGLE_ERRORS = {
    'google-off': 'Google sign-in isn’t switched on yet. Use your email for now.',
    'google-cancelled': 'Google sign-in was cancelled.',
    'google-state': 'That Google sign-in expired. Please try again.',
    'google-unverified': 'Google hasn’t confirmed that email address, so we can’t use it to sign in.',
    'google-failed': 'Google sign-in didn’t work. Please try again, or use your email.',
  };

  // returns true when it is leaving the page (a ?next= link), so the form can stay disabled
  function signedIn(user, msg) {
    if (next) { location.href = next; return true; }
    authView.hidden = true; memberView.hidden = false;
    $('#hello').textContent = user.name.split(' ')[0];
    $('#adminLink').hidden = !user.admin;
    fillProfile(user); $('#formProfile').email.value = user.email;
    setMode(false);
    $('#emailState').textContent = user.google ? '· via Google' : user.verified ? '· confirmed' : '· not confirmed yet';
    applyPw(!!user.hasPassword);
    if (window.CE.navUser) window.CE.navUser(user);   // nav name + the phone menu's "Sign out"
    if (msg) notice($('#memberNotice'), esc(msg), true);
    else if (!user.verified) {
      // running locally with no email service: point at the local outbox, where the link actually is
      const local = document.documentElement.dataset.devOutbox ? ' <a href="/dev/outbox" target="_blank" rel="noopener">Open the local outbox</a> (email isn’t set up on this computer).' : '';
      notice($('#memberNotice'), `<span>Please confirm your email. We sent a link to <b>${esc(user.email)}</b>.${local}</span><button class="linkbtn" id="resend" type="button">Send it again</button>`);
      const resend = $('#resend');
      resend.addEventListener('click', () => {
        F.button(resend, () => call('POST', '/api/auth/resend'), 'Sending…')
          .then(() => { resend.textContent = 'Sent. Check your inbox.'; resend.disabled = true; })
          .catch((ex) => { resend.textContent = `${ex.message} Try again`; });
      });
    } else notice($('#memberNotice'), '');
    loadTrips();
    return false;
  }
  function signedOut() { memberView.hidden = true; authView.hidden = false; showPane('tabs'); setTab(q.get('mode') === 'signup'); }

  const payDay = (iso) => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }); };
  function resHtml(r) {
    const refunded = r.status === 'refunded', demo = r.status === 'demo' || (!r.status && r.demo);
    const total = r.total ?? 0, paid = r.paid ?? 0, balance = r.balance ?? Math.max(0, total - paid);
    const owes = !refunded && !r.paidInFull && balance > 0;
    const when = r.balanceDueDate ? `due ${longDate(r.balanceDueDate)}` : 'due before the trip';
    const pays = r.payments || [];
    const tag = refunded ? ['refunded', 'Refunded'] : demo ? ['demo', 'Preview, unpaid'] : r.paidInFull ? ['paid', 'Paid in full'] : ['paid', 'Deposit paid'];
    return `
        <div class="res">
          ${r.trip.image ? `<img src="${esc(r.trip.image)}" alt="" width="120" height="90">` : '<span></span>'}
          <div class="res-body">
            <b>${esc(r.trip.club || r.trip.name)}</b>
            <small>${esc(r.trip.name)} · ${esc(dates(r.trip.startDate, r.trip.endDate))}</small>
            <small>${esc(r.trip.courseTitle || '')}${r.trip.credits ? ` · ${esc(r.trip.credits)} CE hours` : ''}</small>
            <small>${esc(r.spots)} spot${r.spots > 1 ? 's' : ''} · Paid ${money(paid)} of ${money(total)}</small>
            ${refunded ? '' : `<p class="res-due">${owes ? `Balance <b>${money(balance)}</b>, ${esc(when)}` : 'Paid in full'}</p>`}
            ${owes ? `<div class="res-act"><button class="btn btn-flag" type="button" data-pay="${esc(r.id)}"><span>Pay balance</span></button><p class="res-err" role="alert"></p></div>` : ''}
            ${refunded || !(r.tripId || r.trip.id) ? '' : `<a class="res-cal" href="/api/trips/${encodeURIComponent(r.tripId || r.trip.id)}/calendar.ics" download>Add to calendar</a>`}
            ${pays.length ? `<details class="res-hist"><summary>Payment history</summary><ul>${pays.map((p) => `
              <li><span>${esc(payDay(p.at))}</span><span>${esc(KIND[p.kind] || 'Payment')}</span><span class="res-amt">${money(p.amount)}${p.refunded ? ` <em>(${money(p.refunded)} refunded)</em>` : ''}</span></li>`).join('')}</ul></details>` : ''}
          </div>
          <span class="tag ${tag[0]}">${tag[1]}</span>
        </div>`;
  }
  async function loadTrips() {
    const list = $('#resList');
    const done = (html) => { list.innerHTML = html; list.removeAttribute('aria-busy'); };
    try {
      const { reservations } = await call('GET', '/api/account/reservations');
      if (!reservations.length) {
        done('<div class="empty-card">No trips yet. When you reserve a spot it will show up here.<br><a class="btn btn-flag" href="/trips"><span>Browse trips</span></a></div>');
        return;
      }
      done(reservations.map(resHtml).join(''));
    } catch (ex) { done(`<p class="form-err">${esc(ex.message)}</p>`); }
  }
  // "Pay balance": a Stripe checkout for what's left (preview mode goes straight to the confirmation page).
  // Never optimistic: the button stays busy until the server answers, and stays disabled while leaving.
  $('#resList').addEventListener('click', (e) => {
    const b = e.target.closest('[data-pay]');
    if (!b) return;
    const err = b.parentNode.querySelector('.res-err');
    err.textContent = '';
    F.button(b, async () => {
      const { url } = await call('POST', `/api/account/reservations/${encodeURIComponent(b.dataset.pay)}/pay`);
      if (!url) throw new Error('Something went wrong. Please try again.');
      location.href = url;
      return F.STAY;
    }, 'One moment…').catch((ex) => { err.textContent = ex.message; });
  });

  /* ---------- forms ---------- */
  // the same rules the server uses: name required, a valid email, passwords of 10–200 characters
  const EMAIL_RULES = [R.required('Enter your email address.'), R.email()];
  const NEW_PW = [R.required('Choose a password of at least 10 characters.'), R.password()];

  F.handle(formIn, {
    rules: { email: EMAIL_RULES, password: R.required('Enter your password.') },
    submit: async (f) => {
      const { user } = await call('POST', '/api/auth/login', { email: f.email.value, password: f.password.value });
      f.reset();
      return signedIn(user) ? F.STAY : undefined;
    },
  });
  F.handle(formUp, {
    rules: { name: R.required('Enter your name.'), email: EMAIL_RULES, password: NEW_PW },
    label: 'Creating your account…',
    submit: async (f) => {
      const { user } = await call('POST', '/api/auth/signup', { name: f.name.value, email: f.email.value, practice: f.practice.value, password: f.password.value });
      f.reset();
      return signedIn(user) ? F.STAY : undefined;
    },
  });
  F.handle(formForgot, {
    rules: { email: EMAIL_RULES },
    label: 'Sending…',
    submit: async (f) => {
      await call('POST', '/api/auth/forgot', { email: f.email.value });
      showPane('tabs'); setTab(false, true);
      notice($('#notice'), 'If that email has an account, a reset link is on its way. It works for one hour.', true);
    },
  });
  F.handle(formReset, {
    rules: { password: NEW_PW },
    label: 'Saving…',
    submit: async (f) => {
      const { user } = await call('POST', '/api/auth/reset', { token: q.get('reset'), password: f.password.value });
      clean();
      return signedIn(user, 'Your password has been changed.') ? F.STAY : undefined;
    },
  });
  const formProfile = $('#formProfile'), formPassword = $('#formPassword');
  const editBtn = $('#profileEdit'), pwReveal = $('#pwReveal');
  const EDITABLE = ['name', 'practice', 'phone'];
  let profile = { name: '', practice: '', phone: '' }, toView = 0, hasPw = true, pwTimer = 0;
  const still = () => document.documentElement.classList.contains('calm') || matchMedia('(prefers-reduced-motion: reduce)').matches;
  const editing = () => formProfile.dataset.mode === 'edit';
  // focus that was on something about to hide (or nowhere) goes to a sensible control instead of the page
  const lostFocus = (box) => { const a = document.activeElement; return !a || a === document.body || box.contains(a); };
  function fillProfile(u) {
    profile = { name: u.name || '', practice: u.practice || '', phone: u.phone || '' };
    EDITABLE.forEach((k) => { formProfile[k].value = profile[k]; });
  }
  // View mode: filled values are plain text (not clickable or focusable) until "Edit"; empty ones stay open so they
  // can be added straight away, and Save/Cancel appear as soon as something is typed into them.
  const ADD = { name: 'Add your name', practice: 'Add your practice', phone: 'Add a phone number' };
  const dirty = () => EDITABLE.some((k) => formProfile[k].value.trim() !== profile[k]);
  function setMode(edit, focus) {
    clearTimeout(toView); toView = 0;
    const moveFocus = focus && (edit || lostFocus(formProfile)) && document.activeElement !== pwReveal;
    unsaved(formProfile);
    formProfile.dataset.mode = edit ? 'edit' : 'view';
    EDITABLE.forEach((k) => {
      const i = formProfile[k], open = edit || !profile[k];
      i.readOnly = !open; i.tabIndex = open ? 0 : -1;
      i.closest('.field').classList.toggle('is-set', !open);
      i.placeholder = open && !edit ? ADD[k] : '';
    });
    editBtn.hidden = edit; $('#profileActs').hidden = !edit; $('#profileCancel').hidden = false;
    if (moveFocus) (edit ? formProfile.name : editBtn).focus();
  }
  // typing into an empty field (without "Edit") brings up Save/Cancel
  formProfile.addEventListener('input', () => { if (!editing() && !F.isBusy(formProfile)) $('#profileActs').hidden = !dirty(); });
  function applyPw(has) {
    hasPw = has;
    $('#pwCurrent').hidden = !has; $('#pwNote').hidden = has;
    formPassword.current.required = has;
    if (!F.isBusy(formPassword)) formPassword.querySelector('[type=submit] span').textContent = has ? 'Change password' : 'Set a password';
    pwReveal.firstElementChild.textContent = has ? 'Reset password' : 'Set a password';
  }
  function openPw() {
    clearTimeout(pwTimer); clearTimeout(formPassword._ceClose);
    formPassword.classList.remove('closing');
    $('#pwOk').textContent = '';
    formPassword.hidden = false;   // grows open from the button (styles.css: .pw-panel, @starting-style)
    pwReveal.setAttribute('aria-expanded', 'true');
    F.focusFirst(formPassword);
  }
  // closing is quicker than opening; under reduced motion / html.calm it just goes
  function closePw(focus) {
    clearTimeout(pwTimer);
    if (formPassword.hidden || formPassword.classList.contains('closing')) return;
    const back = focus || lostFocus(formPassword);
    formPassword.reset(); F.clearErrors(formPassword); unsaved(formPassword);
    pwReveal.setAttribute('aria-expanded', 'false');
    if (back) pwReveal.focus();
    if (still()) { formPassword.hidden = true; $('#pwOk').textContent = ''; return; }
    formPassword.classList.add('closing');
    formPassword._ceClose = setTimeout(() => { formPassword.hidden = true; formPassword.classList.remove('closing'); $('#pwOk').textContent = ''; }, 120);
  }
  // small saves are confirmed on the button itself ("Saved" for about 1.5s), not with a banner
  const saved = (f, text) => {
    const label = f.querySelector('[type=submit] span'), idle = label.textContent;
    label.textContent = text || 'Saved';
    clearTimeout(f._ceSaved);
    f._ceSaved = setTimeout(() => { if (!F.isBusy(f)) label.textContent = idle; f._ceSaved = 0; }, 1500);
    f._ceIdle = idle;
  };
  // back to the real label now (a second save, or the form closing, never leaves it stuck on "Saved")
  const unsaved = (f) => { if (f._ceSaved) { clearTimeout(f._ceSaved); f._ceSaved = 0; f.querySelector('[type=submit] span').textContent = f._ceIdle; } };
  [formProfile, formPassword].forEach((f) => f.addEventListener('submit', () => unsaved(f)));

  // profile: read-only values until "Edit"; email is never editable here (it is the sign-in)
  // in view mode Enter on a value does nothing (registered before F.handle, so it runs first)
  formProfile.addEventListener('submit', (e) => { if (!editing() && !dirty()) { e.preventDefault(); e.stopImmediatePropagation(); } }, true);
  editBtn.addEventListener('click', () => setMode(true, true));
  $('#profileCancel').addEventListener('click', () => { if (F.isBusy(formProfile)) return; fillProfile(profile); F.clearErrors(formProfile); setMode(false, true); });
  formProfile.addEventListener('keydown', (e) => { if (e.key === 'Escape' && (editing() || dirty()) && !F.isBusy(formProfile)) { e.preventDefault(); $('#profileCancel').click(); } });
  F.handle(formProfile, {
    rules: { name: R.required('Your name can’t be empty.') },
    label: 'Saving…',
    submit: async (f) => {
      const { user } = await call('PUT', '/api/account/profile', { name: f.name.value, practice: f.practice.value, phone: f.phone.value });
      fillProfile(user);
      $('#hello').textContent = user.name.split(' ')[0];
      const acct = $('#navAcct'); if (acct) acct.textContent = user.name.split(' ')[0];
    },
    // the values go read-only at once; "Saved" stays on the button a moment, then Save/Cancel give way to Edit
    done: (f) => {
      f.dataset.mode = 'view';
      EDITABLE.forEach((k) => { f[k].readOnly = true; });
      $('#profileCancel').hidden = true;
      saved(f);
      toView = setTimeout(() => setMode(false, true), 1200);
    },
  });

  // password: hidden until "Reset password" (or "Set a password" for Google-only accounts)
  pwReveal.addEventListener('click', () => (formPassword.hidden || formPassword.classList.contains('closing') ? openPw() : !F.isBusy(formPassword) && closePw(true)));
  $('#pwCancel').addEventListener('click', () => { if (!F.isBusy(formPassword)) closePw(true); });
  formPassword.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !F.isBusy(formPassword)) { e.preventDefault(); closePw(true); } });
  F.handle(formPassword, {
    rules: { current: R.required('Enter your current password.'), password: NEW_PW },   // "current" is skipped while hidden (Google accounts)
    label: 'Saving…',
    submit: async (f) => {
      $('#pwOk').textContent = '';
      await call('POST', '/api/account/password', { current: f.current.value, password: f.password.value });
      f.reset();
    },
    // confirmed on the button, with the one extra fact on a reserved line below it (nothing above moves),
    // then the form folds away again
    done: (f) => {
      saved(f);
      $('#pwOk').textContent = hasPw ? 'Password changed. Other devices have been signed out.' : 'Password set. You can sign in with your email too.';
      clearTimeout(pwTimer);
      pwTimer = setTimeout(() => { closePw(); applyPw(true); }, 2600);
    },
  });
  const signOut = $('#signOut');
  signOut.addEventListener('click', () => F.button(signOut, async () => {
    await call('POST', '/api/auth/logout').catch(() => {});
    location.href = '/';
    return F.STAY;   // leaving the page: stay disabled
  }, 'Signing out…'));

  /* ---------- start ---------- */
  (async () => {
    if (q.get('reset')) { authView.hidden = false; showPane('reset'); if (desktop()) F.focusFirst(formReset); return; }
    if (q.get('verify')) {
      try { const { user } = await call('POST', '/api/auth/verify', { token: q.get('verify') }); clean(); signedIn(user, 'Your email is confirmed. Thanks!'); return; }
      catch (ex) { clean(); notice($('#notice'), esc(ex.message) + ' Sign in to send a new one.'); }
    }
    const { user, google, devOutbox } = await call('GET', '/api/auth/me').catch(() => ({ user: null }));
    if (devOutbox) document.documentElement.dataset.devOutbox = '1';
    if (google) { $('#googleBox').hidden = false; if (next) $('#googleBtn').href = '/api/auth/google?next=' + encodeURIComponent(next); }
    if (q.get('error')) { notice($('#notice'), esc(GOOGLE_ERRORS[q.get('error')] || 'Sign-in didn’t work. Please try again.')); clean(); }
    if (user) { if (next) location.href = next; else signedIn(user); }
    else {
      signedOut();
      // desktop only: on a phone, focusing would throw the keyboard up over the page on arrival
      if (desktop() && (!document.activeElement || document.activeElement === document.body)) F.focusFirst(formUp.hidden ? formIn : formUp);
      if (next === '/admin') notice($('#notice'), 'Sign in with your CE &amp; Tee staff account to open the admin pages.');
      else if (next) notice($('#notice'), 'Sign in or create a free account to reserve your spot.');
    }
  })();
})();

/* "Add to calendar" choices for a trip: Google, Outlook.com, Office 365 and a .ics file (Apple Calendar and the rest).
   Used by the booking confirmation page (/reserved) and the page the confirmation email links to (/calendar).
   ceCalendar.links(trip, invite) -> [{ label, href, file }]
   ceCalendar.menu(host, trip, invite) -> fills host with a button that opens the choices */
(() => {
  const origin = location.origin;
  // all-day event: the end date is the day after the last day (that's how every calendar counts all-day events)
  const dayAfter = (s) => new Date(Date.parse(s + 'T00:00:00Z') + 864e5).toISOString().slice(0, 10);
  const q = (o) => Object.entries(o).filter(([, v]) => v).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');

  function links(t, invite) {
    const inv = invite && t.visibility === 'private' ? `?invite=${encodeURIComponent(invite)}` : '';   // only invite-only trips need it
    const page = `${origin}/trips${inv}#trip-${t.id}`;
    const title = `${t.club || t.name} — CE & Tee`;
    const details = [t.courseTitle ? `CE course: ${t.courseTitle}${t.credits ? ` (${t.credits} CE hours)` : ''}` : '', `Trip details: ${page}`].filter(Boolean).join('\n');
    const end = dayAfter(t.endDate);
    const outlook = (host) => `https://${host}/calendar/0/action/compose?` + q({ allday: 'true', subject: title, startdt: t.startDate, enddt: end, location: t.location, body: details, path: '/calendar/action/compose', rru: 'addevent' });
    return [
      { label: 'Google Calendar', href: 'https://calendar.google.com/calendar/render?' + q({ action: 'TEMPLATE', text: title, dates: `${t.startDate.replace(/-/g, '')}/${end.replace(/-/g, '')}`, location: t.location, details }) },
      { label: 'Apple Calendar', href: `${origin}/api/trips/${encodeURIComponent(t.id)}/calendar.ics${inv}`, file: true },
      { label: 'Outlook.com', href: outlook('outlook.live.com') },
      { label: 'Outlook (work or school)', href: outlook('outlook.office.com') },
      { label: 'Other (.ics file)', href: `${origin}/api/trips/${encodeURIComponent(t.id)}/calendar.ics${inv}`, file: true },
    ];
  }

  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const listHtml = (t, invite) => links(t, invite).map((l) =>
    `<a href="${esc(l.href)}"${l.file ? ' download' : ' target="_blank" rel="noopener"'}>${esc(l.label)}</a>`).join('');

  // a button that opens the list under it; Escape or a click elsewhere closes it, and focus goes back to the button
  function menu(host, t, invite) {
    host.innerHTML = `<button class="btn btn-line" type="button" aria-expanded="false" aria-haspopup="true"><span>Add to calendar<svg class="cal-caret" viewBox="0 0 12 8" width="12" height="8" aria-hidden="true"><path d="M1 1.5l5 5 5-5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></span></button><div class="cal-menu" hidden>${listHtml(t, invite)}</div>`;
    const btn = host.querySelector('button'), box = host.querySelector('.cal-menu');
    const set = (open, focusBack) => {
      box.hidden = !open; btn.setAttribute('aria-expanded', String(open));
      // open upward when there isn't room under the button
      if (open) box.classList.toggle('cal-up', btn.getBoundingClientRect().bottom + box.offsetHeight + 16 > innerHeight && btn.getBoundingClientRect().top > box.offsetHeight + 16);
      if (open) box.querySelector('a').focus(); else if (focusBack) btn.focus();
    };
    btn.addEventListener('click', () => set(box.hidden));
    host.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !box.hidden) { e.preventDefault(); set(false, true); } });
    document.addEventListener('click', (e) => { if (!host.contains(e.target) && !box.hidden) set(false); });
    box.addEventListener('click', (e) => { if (e.target.closest('a')) setTimeout(() => set(false), 0); });
    host.hidden = false;
  }

  window.ceCalendar = { links, listHtml, menu };
})();

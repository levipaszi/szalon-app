/* ==========================================================================
   Atelier Szalon – Vendég PWA Alkalmazás Logika (js/guest.js)
   ========================================================================== */

(function () {
  'use strict';

  const GUEST_ID_KEY = 'atelier_guest_id_v1';
  const GUEST_THEME_KEY = 'atelier_guest_theme_v1';

  const state = {
    guestId: localStorage.getItem(GUEST_ID_KEY) || '',
    guest: null,
    appointments: [],
    pricing: window.APP_CONFIG.DEFAULT_PRICING,
    pricingTab: 'current',
    activePriceNoticeKey: '',
    priceNoticeDismissedInSession: false,
    contact: {
      phoneRaw: window.APP_CONFIG.SOS_PHONE_RAW,
      phoneDisplay: window.APP_CONFIG.SOS_PHONE_DISPLAY,
      messengerHandle: ''
    },
    announcement: null,
    chatOpen: true,
    flashSlots: [],
    sosRequests: [],
    sosQuick: '',
    sosDays: new Set(),
    pendingPhotoDataUrl: '',
    wizard: {
      active: false,
      step: 0,
      answers: {
        texture: '',
        thickness: '',
        porosity: '',
        maleExtra: 'none',
        treatment: '',
        scalp: '',
        concerns: []
      },
      generated: null
    }
  };

  // ---------------- SEGÉDFÜGGVÉNYEK ----------------
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  function esc(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
  }

  function formatHuDateFull(iso) {
    const d = new Date(iso);
    return d.toLocaleDateString('hu-HU', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      weekday: 'long'
    });
  }

  function formatHuTimeRange(startIso, endIso) {
    const s = new Date(startIso);
    const e = new Date(endIso);
    const f = (dt) => dt.toLocaleTimeString('hu-HU', { hour: '2-digit', minute: '2-digit' });
    return `${f(s)} – ${f(e)}`;
  }

  function isSameCalendarDay(a, b) {
    return (
      a.getFullYear() === b.getFullYear() &&
      a.getMonth() === b.getMonth() &&
      a.getDate() === b.getDate()
    );
  }

  function formatHuf(amount) {
    return `${Number(amount || 0).toLocaleString('hu-HU')} Ft`;
  }

  // ---------------- TÉMA KEZELÉS ----------------
  function applyTheme(theme) {
    const valid = ['male', 'female-light', 'female-dark'].includes(theme) ? theme : 'male';
    document.documentElement.setAttribute('data-theme', valid);
    localStorage.setItem(GUEST_THEME_KEY, valid);

    const metaColor = $('#metaThemeColor');
    if (metaColor) {
      metaColor.setAttribute(
        'content',
        valid === 'female-light' ? '#FAF6F2' : valid === 'female-dark' ? '#1C1619' : '#0F1012'
      );
    }

    $$('#modalThemeChoices .theme-card').forEach((card) => {
      card.classList.toggle('selected', card.dataset.themeSwitch === valid);
    });
  }

  // ---------------- NAVIGÁCIÓ ----------------
  function switchTab(tabName) {
    $$('.tab-section').forEach((sec) => {
      sec.classList.toggle('active', sec.id === `tab-${tabName}`);
    });
    $$('.nav-item').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tabName);
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
    if (tabName === 'appointments') {
      const thread = $('#guestChatThread');
      if (thread) setTimeout(() => { thread.scrollTop = thread.scrollHeight; }, 60);
      if (state.guest && Number(state.guest.unreadForGuest) > 0 && !document.getElementById('pwaAttentionOverlay')) {
        window.SalonService.markChatRead(state.guestId, 'guest');
      }
    }
  }

  function setupDisclosures() {
    document.addEventListener('click', (e) => {
      const trigger = e.target.closest('[data-disclosure]');
      if (!trigger) return;
      const box = document.getElementById(trigger.dataset.disclosure);
      if (box) box.classList.toggle('open');
    });
  }

  // ---------------- FŐOLDAL RENDERELÉS ----------------
  function getNextAndPastAppointments() {
    const now = new Date();
    const sorted = state.appointments
      .slice()
      .sort((a, b) => new Date(a.startIso) - new Date(b.startIso));

    // A Frizura-állapot % szigorúan a vendég SAJÁT utolsó látogatásából számol!
    const ownPast = sorted.filter(
      (a) => a.guestId === state.guestId && new Date(a.endIso || a.startIso) < now
    );

    // Jövőbeli időpontok (saját + összevont családi tagok), duplikált naptárbejegyzés kiszűrésével
    const rawFuture = sorted.filter((a) => new Date(a.endIso || a.startIso) >= now);
    const seenKeys = new Set();
    const allFuture = [];
    rawFuture.forEach((a) => {
      const dedupKey = `${a.eventId || ''}|${a.startIso}|${(a.title || '').trim()}`;
      if (seenKeys.has(dedupKey)) return;
      seenKeys.add(dedupKey);
      allFuture.push(a);
    });

    const ownFuture = allFuture.filter((a) => a.guestId === state.guestId);
    return {
      lastPast: ownPast.length ? ownPast[ownPast.length - 1] : null,
      nextAppt: ownFuture.length ? ownFuture[0] : (allFuture.length ? allFuture[0] : null),
      allFuture
    };
  }

  function getApptOwnerLabel(appt) {
    if (!state.guest) return '';
    const hasFamily = Array.isArray(state.guest.familyMemberIds) && state.guest.familyMemberIds.length > 1;
    if (!hasFamily) return '';
    if (appt.guestId === state.guestId) return '👤 Saját';
    const names = state.guest.familyMemberNames || {};
    return `👨‍👩‍👧 ${names[appt.guestId] || 'Családtag'}`;
  }

  function renderHairHealth(lastPast) {
    const cycle = (state.guest && state.guest.cycleDays) || 35;
    const circle = $('#healthRingCircle');
    const pctText = $('#healthPercentText');
    const headline = $('#healthHeadline');
    const meta = $('#healthMeta');
    const circumference = 2 * Math.PI * 46; // ~289.03

    let pct = 100;
    let headlineStr = 'Friss frizura';
    let metaStr = 'Még nincs korábbi látogatás rögzítve a naptárban.';

    if (lastPast) {
      const daysSince = Math.max(0, Math.floor((Date.now() - new Date(lastPast.startIso).getTime()) / 86400000));
      pct = Math.max(0, Math.min(100, Math.round(100 - (daysSince / cycle) * 100)));

      if (pct >= 70) headlineStr = 'Csúcsformában a frizurád';
      else if (pct >= 40) headlineStr = 'Szépen tartja a formáját';
      else if (pct >= 15) headlineStr = 'Hamarosan időszerű a frissítés';
      else headlineStr = 'Itt az ideje a következő alkalomnak!';

      const remaining = Math.max(0, cycle - daysSince);
      metaStr = `${daysSince} nap telt el az utolsó alkalom óta (${cycle} napos ciklus, kb. ${remaining} nap múlva ideális a következő).`;
    }

    pctText.textContent = `${pct}%`;
    headline.textContent = headlineStr;
    meta.textContent = metaStr;

    const offset = circumference - (pct / 100) * circumference;
    requestAnimationFrame(() => {
      circle.style.strokeDasharray = `${circumference}`;
      circle.style.strokeDashoffset = `${offset}`;
    });
  }

  // ---------------- SAJÁT TELEFONOS NAPTÁRBA MENTÉS (.ICS & GOOGLE CALENDAR) ----------------
  function toIcsUtc(iso) {
    const d = new Date(iso);
    const pad = (n) => String(n).padStart(2, '0');
    return (
      d.getUTCFullYear() +
      pad(d.getUTCMonth() + 1) +
      pad(d.getUTCDate()) +
      'T' +
      pad(d.getUTCHours()) +
      pad(d.getUTCMinutes()) +
      pad(d.getUTCSeconds()) +
      'Z'
    );
  }

  function escapeIcsText(str) {
    return String(str || '')
      .replace(/\\/g, '\\\\')
      .replace(/\n/g, '\\n')
      .replace(/,/g, '\\,')
      .replace(/;/g, '\\;');
  }

  function downloadIcsForAppointments(appts, filename) {
    if (!appts || !appts.length) return;
    const salon = window.APP_CONFIG.SALON_NAME || 'Forfex VIP';
    const stamp = toIcsUtc(new Date().toISOString());
    const events = appts.map((a) => {
      const uid = `forfex-${String(a.eventId || a.id).replace(/[^a-zA-Z0-9_-]/g, '')}@forfex-vip`;
      const summary = a.title ? `${salon} – ${a.title}` : `${salon} – Fodrászat időpont`;
      const endIso = a.endIso || new Date(new Date(a.startIso).getTime() + (a.durationMin || 60) * 60000).toISOString();
      return [
        'BEGIN:VEVENT',
        `UID:${uid}`,
        `DTSTAMP:${stamp}`,
        `DTSTART:${toIcsUtc(a.startIso)}`,
        `DTEND:${toIcsUtc(endIso)}`,
        `SUMMARY:${escapeIcsText(summary)}`,
        `DESCRIPTION:${escapeIcsText('Forfex VIP fodrászati időpont')}`,
        'BEGIN:VALARM',
        'TRIGGER:-PT24H',
        'ACTION:DISPLAY',
        'DESCRIPTION:Holnap fodrász időpontod van!',
        'END:VALARM',
        'BEGIN:VALARM',
        'TRIGGER:-PT1H',
        'ACTION:DISPLAY',
        'DESCRIPTION:1 óra múlva fodrász időpontod van!',
        'END:VALARM',
        'END:VEVENT'
      ].join('\r\n');
    });

    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Forfex VIP//Szalon PWA//HU',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      ...events,
      'END:VCALENDAR'
    ].join('\r\n');

    // 1. Natív Android APK: közvetlen Samsung Naptár / alapértelmezett naptár app megnyitása!
    const isNative = !!(window.SalonService && window.SalonService.isNativeAndroidApp && window.SalonService.isNativeAndroidApp());
    if (isNative) {
      const first = appts[0];
      const firstSummary = first.title ? `${salon} – ${first.title}` : `${salon} – Fodrászat időpont`;
      const firstStartMs = new Date(first.startIso).getTime();
      const firstEndMs = first.endIso
        ? new Date(first.endIso).getTime()
        : firstStartMs + (first.durationMin || 60) * 60000;

      if (appts.length === 1 && window.ForfexNative && typeof window.ForfexNative.addToCalendar === 'function') {
        const ok = window.ForfexNative.addToCalendar(
          firstSummary,
          'Forfex VIP fodrászati időpont',
          firstStartMs,
          firstEndMs
        );
        if (ok) {
          showToast('📅 Naptár megnyitva – koppints a Mentés gombra!');
          return;
        }
      }

      if (window.ForfexNative && typeof window.ForfexNative.openIcsInCalendar === 'function') {
        const okIcs = window.ForfexNative.openIcsInCalendar(ics, filename || 'forfex-idopontok.ics');
        if (okIcs) {
          showToast('📅 Naptár megnyitva – koppints a Mentés / Importálás gombra!');
          return;
        }
        // Ha a telefonon nincs .ics megnyitó, 1 időpontot natív INSERT-tel nyitunk meg
        if (typeof window.ForfexNative.addToCalendar === 'function') {
          const okSingle = window.ForfexNative.addToCalendar(
            firstSummary,
            'Forfex VIP fodrászati időpont',
            firstStartMs,
            firstEndMs
          );
          if (okSingle) {
            showToast('📅 Naptár megnyitva – koppints a Mentés gombra!');
            return;
          }
        }
      }

      // Régebbi (v1.0.0) natív APK fallback: ne dőljön be néma blob letöltésnek, nyissa meg a Google Naptár külső linket!
      window.location.href = buildGoogleCalendarUrl(first);
      showToast('📅 Naptár megnyitva! (Közvetlen Samsung Naptárhoz frissítsd a Forfex VIP appot!)');
      return;
    }

    // 2. Böngésző / iPhone Safari PWA: standard .ics letöltés
    const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename || 'forfex-idopontok.ics';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    showToast('Naptárfájl letöltve! Koppints rá a saját naptáradba mentéshez.');
  }

  function buildGoogleCalendarUrl(appt) {
    const salon = window.APP_CONFIG.SALON_NAME || 'Forfex VIP';
    const summary = appt.title ? `${salon} – ${appt.title}` : `${salon} – Fodrászat időpont`;
    const endIso = appt.endIso || new Date(new Date(appt.startIso).getTime() + (appt.durationMin || 60) * 60000).toISOString();
    const dates = `${toIcsUtc(appt.startIso)}/${toIcsUtc(endIso)}`;
    return `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent(summary)}&dates=${encodeURIComponent(dates)}&details=${encodeURIComponent('Forfex VIP fodrászati időpont')}`;
  }

  function renderGuestAnnouncement() {
    const box = $('#guestAnnouncementBox');
    if (!box) return;
    const ann = state.announcement;
    if (!ann || !ann.active || !ann.message) {
      box.classList.add('hidden');
      box.innerHTML = '';
      return;
    }
    if (ann.expiresDate) {
      const exp = new Date(`${ann.expiresDate}T23:59:59`);
      if (!Number.isNaN(exp.getTime()) && Date.now() > exp.getTime()) {
        box.classList.add('hidden');
        box.innerHTML = '';
        return;
      }
    }
    const dismissKey = `forfex_ann_dismissed_${ann.id || ann.createdAt || '1'}`;
    if (localStorage.getItem(dismissKey) === '1') {
      box.classList.add('hidden');
      box.innerHTML = '';
      return;
    }

    const isUrgent = ann.level === 'urgent';
    const createdLabel = ann.createdAt
      ? new Date(ann.createdAt).toLocaleString('hu-HU', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
      : '';
    box.classList.remove('hidden');
    box.innerHTML = `
      <div class="card" style="border:2px solid ${isUrgent ? '#EF4444' : 'var(--accent)'};background:${
        isUrgent
          ? 'linear-gradient(145deg, var(--surface), rgba(220, 38, 38, 0.18))'
          : 'linear-gradient(145deg, var(--surface), color-mix(in srgb, var(--accent) 16%, var(--surface)))'
      };box-shadow:0 10px 28px rgba(0,0,0,0.28);">
        <div class="row-between">
          <span class="card-eyebrow" style="${isUrgent ? 'color:#EF4444;' : ''}">
            ${isUrgent ? '🚨 Fontos szalon közlemény' : '📢 Szalon közlemény'}
          </span>
          ${createdLabel ? `<span class="small muted">${esc(createdLabel)}</span>` : ''}
        </div>
        <h2 class="card-title mt-1">${esc(ann.title || 'Fontos tájékoztató')}</h2>
        <p class="mt-1" style="white-space:pre-wrap;line-height:1.55;font-size:0.95rem;">${esc(ann.message)}</p>
        <button class="btn ${isUrgent ? 'btn-danger' : 'btn-secondary'} btn-sm btn-block mt-2" id="dismissGuestAnnBtn" type="button">
          ✓ Rendben, elolvastam
        </button>
      </div>`;
    const btn = $('#dismissGuestAnnBtn');
    if (btn) {
      btn.addEventListener('click', () => {
        localStorage.setItem(dismissKey, '1');
        box.classList.add('hidden');
        box.innerHTML = '';
      });
    }
  }

  function renderGuestReminderActionBox(allFuture) {
    const box = $('#guestReminderActionBox');
    if (!box || !state.guest) return;
    const pendingRem = allFuture.find((a) => a.reminderPending && a.guestId === state.guestId);
    if (!pendingRem) {
      box.classList.add('hidden');
      box.innerHTML = '';
      return;
    }

    const dateLabel = `${formatHuDateFull(pendingRem.startIso)} (${formatHuTimeRange(pendingRem.startIso, pendingRem.endIso)})`;
    box.classList.remove('hidden');
    box.innerHTML = `
      <div class="card" style="border:2px solid var(--accent);background:linear-gradient(145deg,var(--surface),color-mix(in srgb,var(--accent) 18%,var(--surface)));box-shadow:0 12px 30px rgba(0,0,0,0.35);">
        <div class="row-between">
          <span class="card-eyebrow">🔔 Emlékeztető a fodrászodtól</span>
          <span class="badge badge-danger">Visszajelzés kérése</span>
        </div>
        <h2 class="card-title mt-1">${esc(dateLabel)}</h2>
        ${pendingRem.title ? `<p class="small mt-1" style="font-weight:600;">📝 ${esc(pendingRem.title)}</p>` : ''}
        <p class="mt-1" style="font-size:0.95rem;">${esc(pendingRem.reminderMessage || 'Kérlek, jelezd vissza, hogy számíthatok-e rád ezen az időponton!')}</p>
        <div class="stack-sm mt-2">
          <button class="btn btn-success btn-block" type="button" data-rsvp-resp="confirmed" data-rsvp-id="${pendingRem.id}">
            ✅ Igen, ott leszek!
          </button>
          <button class="btn btn-danger btn-block" type="button" data-rsvp-resp="cancelled" data-rsvp-id="${pendingRem.id}">
            ❌ Sajnos nem tudok menni
          </button>
        </div>
      </div>
    `;

    $$('[data-rsvp-resp]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const status = btn.dataset.rsvpResp;
        const aid = btn.dataset.rsvpId;
        if (status === 'cancelled' && !window.confirm('Biztosan jelzed a fodrászodnak, hogy sajnos nem tudsz elmenni erre az időpontra?')) {
          return;
        }
        await window.SalonService.respondAttendance(aid, status, state.guest.name, dateLabel);
        showToast(
          status === 'confirmed'
            ? 'Köszönjük! Visszaigazoltad a fodrászodnak, hogy ott leszel. ✅'
            : 'Elküldve! Jelezted a fodrászodnak, hogy sajnos nem tudsz menni.'
        );
      });
    });
  }

  function renderHome() {
    if (!state.guest) return;
    $('#guestGreeting').textContent = `Szia, ${state.guest.name}!`;

    const { lastPast, nextAppt, allFuture } = getNextAndPastAppointments();
    renderGuestAnnouncement();
    renderGuestReminderActionBox(allFuture);
    renderSeasonalGreeting();
    renderPriceChangeNotice();
    renderAndroidBatteryTip();
    renderHairHealth(lastPast);

    // Kezdőképernyő ikon jelvény szinkronizálása (olvasatlan üzenet + válaszra váró emlékeztető)
    try {
      const pendingRem = allFuture.some((a) => a.reminderPending && a.guestId === state.guestId) ? 1 : 0;
      const badgeTotal = (Number(state.guest && state.guest.unreadForGuest) || 0) + pendingRem;
      if (navigator.setAppBadge && badgeTotal > 0) {
        navigator.setAppBadge(badgeTotal).catch(() => {});
      } else if (navigator.clearAppBadge && badgeTotal === 0) {
        navigator.clearAppBadge().catch(() => {});
      }
    } catch (_) {}

    const nextContent = $('#nextApptContent');
    const countdownEl = $('#nextApptCountdown');
    const lateWrap = $('#lateNoticeWrap');
    const lateBtn = $('#late10Btn');
    const lateStatus = $('#lateNoticeStatus');
    const checkinCard = $('#checkinCard');
    const checkinSummaryMeta = $('#checkinSummaryMeta');
    const upcomingCard = $('#upcomingApptsCard');
    const upcomingPreviewMeta = $('#allApptsPreviewMeta');

    if (!nextAppt) {
      if (countdownEl) countdownEl.classList.add('hidden');
      const pairingHint = !state.guest.paired
        ? 'A profilod párosításra vár – amint a fodrászod összeköti a neveddel a Google Naptárt, minden időpontod élőben megjelenik itt.'
        : 'Jelenleg nincs lefoglalt időpontod a naptárban.';
      const msgUrl = buildMessengerUrl(state.contact && state.contact.messengerHandle);
      const phoneRaw = (state.contact && state.contact.phoneRaw) || window.APP_CONFIG.SOS_PHONE_RAW;
      const phoneDisp = (state.contact && state.contact.phoneDisplay) || window.APP_CONFIG.SOS_PHONE_DISPLAY;
      nextContent.innerHTML = `
        <p class="muted mt-1">${esc(pairingHint)}</p>
        <div class="no-appt-cta">
          <strong style="font-size:0.95rem;">Szeretnél új időpontot foglalni?</strong>
          <button class="btn btn-primary btn-block" id="homeRequestApptBtn" type="button">
            Üzenet az appban (Időpontkérés)
          </button>
          ${msgUrl ? `<a class="btn btn-messenger btn-block" href="${esc(msgUrl)}" data-messenger-open="1">Írás Facebook Messengeren</a>` : ''}
          <a class="btn btn-secondary btn-block" href="tel:${esc(phoneRaw)}">Hívás: ${esc(phoneDisp)}</a>
        </div>
      `;
      const reqBtn = $('#homeRequestApptBtn');
      if (reqBtn) {
        reqBtn.addEventListener('click', () => {
          switchTab('appointments');
          openGuestChat(true);
        });
      }
      lateWrap.classList.add('hidden');
      checkinCard.classList.add('hidden');
      if (upcomingCard) upcomingCard.classList.add('hidden');
    } else {
      if (upcomingCard) upcomingCard.classList.remove('hidden');
      const now = new Date();
      const d = new Date(nextAppt.startIso);
      const isToday = isSameCalendarDay(d, now);
      const dayStartNow = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
      const dayStartTarget = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
      const diffDays = Math.round((dayStartTarget - dayStartNow) / 86400000);
      if (countdownEl) {
        countdownEl.classList.remove('hidden');
        countdownEl.classList.toggle('is-today', isToday);
        if (isToday) countdownEl.textContent = 'Ma';
        else if (diffDays === 1) countdownEl.textContent = 'Holnap';
        else if (diffDays < 14) countdownEl.textContent = `${diffDays} nap múlva`;
        else countdownEl.textContent = `${Math.round(diffDays / 7)} hét múlva`;
      }

      const ownerLabel = getApptOwnerLabel(nextAppt);
      const rsvpBadge = nextAppt.attendanceStatus === 'confirmed'
        ? '<span class="badge badge-success">✓ Visszaigazolva</span>'
        : nextAppt.attendanceStatus === 'cancelled'
          ? '<span class="badge badge-danger">Lemondva</span>'
          : '';
      nextContent.innerHTML = `
        <div class="hero-date">${esc(formatHuDateFull(nextAppt.startIso))}</div>
        <div class="hero-time-row">
          <span class="hero-time-chip">
            <svg class="ui-ico ui-ico-sm" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>
            ${esc(formatHuTimeRange(nextAppt.startIso, nextAppt.endIso))}
          </span>
          <span class="badge">${nextAppt.durationMin || 60} perc</span>
          ${ownerLabel ? `<span class="badge badge-accent">${esc(ownerLabel)}</span>` : ''}
          ${rsvpBadge}
        </div>
        ${nextAppt.title ? `<div class="hero-service-line">${esc(nextAppt.title)}</div>` : ''}
        <div class="hero-actions-row">
          <button class="btn btn-secondary" type="button" id="addNextToCalIcsBtn">
            <svg class="ui-ico ui-ico-sm" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="17" rx="2"/><path d="M8 2v4M16 2v4M3 10h18M12 14v4M10 16h4"/></svg>
            <span>Saját naptárba</span>
          </button>
          <a class="btn btn-ghost" href="${esc(buildGoogleCalendarUrl(nextAppt))}" target="_blank" rel="noopener">
            <span>Google Naptár</span>
          </a>
        </div>
      `;
      const addNextBtn = $('#addNextToCalIcsBtn');
      if (addNextBtn) {
        addNextBtn.addEventListener('click', () => downloadIcsForAppointments([nextAppt], 'forfex-kovetkezo-idopont.ics'));
      }

      // Időpont napján aktív 10 perc késés gomb (más napokon nem terheli a Hero kártyát inaktív gombbal)
      if (isToday) {
        lateWrap.classList.remove('hidden');
        lateBtn.classList.remove('hidden');
        if (nextAppt.lateAcknowledged && !nextAppt.lateNotice) {
          lateBtn.disabled = true;
          lateBtn.className = 'btn btn-secondary btn-block';
          lateBtn.textContent = '✓ A fodrászod nyugtázta a 10 perces késést';
          lateStatus.textContent = 'Nyugodtan érkezz, várunk!';
        } else if (nextAppt.lateNotice) {
          lateBtn.disabled = true;
          lateBtn.className = 'btn btn-secondary btn-block';
          lateBtn.textContent = '✓ 10 perces késés elküldve a fodrászodnak';
          lateStatus.textContent = 'Köszönjük, hogy szóltál!';
        } else {
          lateBtn.disabled = false;
          lateBtn.className = 'btn btn-danger btn-block';
          lateBtn.textContent = '⏱️ Késni fogok 10 percet';
          lateStatus.textContent = 'Azonnali értesítést küld a fodrászodnak.';
        }
      } else {
        lateWrap.classList.remove('hidden');
        lateBtn.classList.add('hidden');
        lateBtn.disabled = true;
        lateStatus.textContent = 'Az időpontod napján itt jelenik meg az egygombos 10 perces késés jelzés.';
      }

      // Check-in összefoglaló & állapot frissítése
      checkinCard.classList.remove('hidden');
      const ciParts = [];
      if (nextAppt.mood) ciParts.push(nextAppt.mood);
      if (nextAppt.drink) ciParts.push(nextAppt.drink);
      if (nextAppt.photoDataUrl) ciParts.push('Fotó csatolva');
      if (checkinSummaryMeta) {
        checkinSummaryMeta.textContent = ciParts.length
          ? `Beállítva: ${ciParts.join(' · ')}`
          : 'Hangulat, frissítő vagy inspirációs fotó megadása';
      }
      $$('#moodChoices .choice-btn').forEach((b) => {
        b.classList.toggle('selected', b.dataset.mood === nextAppt.mood);
      });
      $$('#drinkChoices .choice-btn').forEach((b) => {
        b.classList.toggle('selected', b.dataset.drink === nextAppt.drink);
      });

      const preview = $('#inspoPhotoPreview');
      if (nextAppt.photoDataUrl) {
        preview.src = nextAppt.photoDataUrl;
        preview.classList.remove('hidden');
      } else if (!state.pendingPhotoDataUrl) {
        preview.classList.add('hidden');
      }
      if ($('#inspoPhotoNote').value === '' && nextAppt.photoNote) {
        $('#inspoPhotoNote').value = nextAppt.photoNote;
      }
    }

    // Összes lefoglalt időpont dinamikus évszámok szerinti csoportosítása (naptárbejegyzés szövegével + családi névvel!)
    const hasFamily = Array.isArray(state.guest.familyMemberIds) && state.guest.familyMemberIds.length > 1;
    const famLabel = state.guest.familyGroupName ? ` (${state.guest.familyGroupName})` : '';
    $('#allApptsTitle').textContent = hasFamily
      ? `Közös családi időpontok${famLabel} (${allFuture.length})`
      : `Összes lefoglalt időpontom (${allFuture.length})`;
    if (upcomingPreviewMeta) {
      if (allFuture.length > 1) {
        const previewDates = allFuture
          .slice(1, 3)
          .map((a) => new Date(a.startIso).toLocaleDateString('hu-HU', { month: 'short', day: 'numeric' }))
          .join(', ');
        upcomingPreviewMeta.textContent = `További alkalmak: ${previewDates}${allFuture.length > 3 ? '…' : ''} · Koppints a megnyitáshoz`;
      } else if (allFuture.length === 1) {
        upcomingPreviewMeta.textContent = 'Koppints a részletekhez és naptárba mentéshez';
      } else {
        upcomingPreviewMeta.textContent = 'Jelenleg nincs további előjegyzett időpont';
      }
    }
    const body = $('#allApptsBody');
    if (!allFuture.length) {
      body.innerHTML = '<p class="muted small">Még nincs rögzített jövőbeli időpontod.</p>';
    } else {
      const grouped = {};
      allFuture.forEach((appt) => {
        const y = new Date(appt.startIso).getFullYear();
        if (!grouped[y]) grouped[y] = [];
        grouped[y].push(appt);
      });
      const years = Object.keys(grouped).sort((a, b) => Number(a) - Number(b));
      const apptById = {};
      allFuture.forEach((a) => { apptById[a.id] = a; });
      body.innerHTML = `
        <button class="btn btn-secondary btn-sm btn-block" id="exportAllApptsIcsBtn" type="button" style="margin-bottom:8px;">
          📅 Összes jövőbeli időpont mentése a telefonom naptárába (${allFuture.length})
        </button>
        <p class="small muted" style="margin:0 0 12px;text-align:center;">💡 Bármelyik időpontra külön is rákoppintva elmentheted azt az egyet a naptáradba.</p>
        ${years
          .map(
            (year) => `
            <div class="year-group">
              <div class="year-heading">${year}</div>
              ${grouped[year]
                .map((a) => {
                  const ownerBadge = getApptOwnerLabel(a);
                  const timeStr = new Date(a.startIso).toLocaleTimeString('hu-HU', { hour: '2-digit', minute: '2-digit' });
                  return `
                  <div class="appt-list-item" data-single-cal-row="${esc(a.id)}" style="cursor:pointer;" title="Koppints a naptárba mentéshez">
                    <div style="min-width:0;flex:1;">
                      <div style="font-weight:600;font-size:0.93rem;">${esc(formatHuDateFull(a.startIso))}</div>
                      <div class="small muted">${esc(formatHuTimeRange(a.startIso, a.endIso))} · ${a.durationMin || 60} perc</div>
                      ${a.title ? `<div class="small" style="margin-top:3px;font-weight:500;color:var(--text);">📝 ${esc(a.title)}</div>` : ''}
                      ${ownerBadge ? `<div style="margin-top:4px;"><span class="badge">${esc(ownerBadge)}</span></div>` : ''}
                    </div>
                    <div style="display:flex;flex-direction:column;align-items:flex-end;gap:6px;flex-shrink:0;">
                      <span class="badge badge-accent">${timeStr}</span>
                      <div style="display:flex;gap:6px;">
                        <button class="btn btn-secondary btn-sm" type="button" data-single-cal-btn="${esc(a.id)}" style="min-height:32px;padding:4px 9px;font-size:0.78rem;" title="Mentés a saját naptárba">📅 Naptárba</button>
                        <a class="btn btn-ghost btn-sm" href="${esc(buildGoogleCalendarUrl(a))}" target="_blank" rel="noopener" data-single-gcal="1" style="min-height:32px;padding:4px 8px;font-size:0.78rem;" title="Mentés Google Naptárba">📆</a>
                      </div>
                    </div>
                  </div>`;
                })
                .join('')}
            </div>`
          )
          .join('')}
      `;
      const exportAllBtn = $('#exportAllApptsIcsBtn');
      if (exportAllBtn) {
        exportAllBtn.addEventListener('click', () => downloadIcsForAppointments(allFuture, 'forfex-osszes-idopont.ics'));
      }
      body.querySelectorAll('[data-single-gcal]').forEach((lnk) => {
        lnk.addEventListener('click', (e) => e.stopPropagation());
      });
      body.querySelectorAll('[data-single-cal-btn]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const appt = apptById[btn.dataset.singleCalBtn];
          if (appt) {
            const safeDate = new Date(appt.startIso).toISOString().slice(0, 10);
            downloadIcsForAppointments([appt], `forfex-idopont-${safeDate}.ics`);
          }
        });
      });
      body.querySelectorAll('[data-single-cal-row]').forEach((row) => {
        row.addEventListener('click', () => {
          const appt = apptById[row.dataset.singleCalRow];
          if (appt) {
            const safeDate = new Date(appt.startIso).toISOString().slice(0, 10);
            downloadIcsForAppointments([appt], `forfex-idopont-${safeDate}.ics`);
          }
        });
      });
    }
  }

  // ---------------- HAJÁPOLÁS VARÁZSLÓ ----------------
  function getWizardSteps() {
    const isMale = state.guest && state.guest.theme === 'male';
    const steps = [
      { key: 'texture', title: '1. Milyen a hajad természetes szerkezete?', single: true, options: window.HaircareEngine.OPTIONS.textures },
      { key: 'thickness', title: '2. Milyen vastag egy-egy hajszálad?', single: true, options: window.HaircareEngine.OPTIONS.thicknesses },
      { key: 'porosity', title: '3. Milyen a hajad porozitása?', single: true, options: window.HaircareEngine.OPTIONS.porosities, showPorosityGuide: true }
    ];
    if (isMale) {
      steps.push({
        key: 'maleExtra',
        title: '4. Szakállápolás & Rövid haj formázás',
        single: true,
        options: window.HaircareEngine.OPTIONS.maleExtras
      });
    }
    steps.push(
      { key: 'treatment', title: `${isMale ? '5' : '4'}. Milyen kémiai vagy hőkezelés éri a hajadat?`, single: true, options: window.HaircareEngine.OPTIONS.treatments },
      { key: 'scalp', title: `${isMale ? '6' : '5'}. Milyen a fejbőröd állapota?`, single: true, options: window.HaircareEngine.OPTIONS.scalps },
      { key: 'concerns', title: `${isMale ? '7' : '6'}. Mi a fő problémád? (Több is választható)`, single: false, options: window.HaircareEngine.OPTIONS.concerns }
    );
    return steps;
  }

  function renderAdviceResult(advice, isSavedView) {
    const redFlagHtml = advice.redFlag
      ? `
        <div class="red-flag-card">
          <div class="card-eyebrow" style="color:#EF4444;">Kiemelt szakmai jelzés</div>
          <h3>🩺 ${esc(advice.redFlag.title)}</h3>
          <p class="small" style="margin-bottom:10px;">${esc(advice.redFlag.lead)}</p>
          <ul class="protocol-list">
            ${advice.redFlag.points.map((p) => `<li>${esc(p)}</li>`).join('')}
          </ul>
        </div>`
      : '';

    const protocolHtml = `
      <div class="card">
        <div class="card-eyebrow">Hogyan csináld lépésről lépésre</div>
        <h2 class="card-title">Részletes Hajmosási &amp; Ápolási Protokoll</h2>
        ${advice.washingProtocol
          .map(
            (blk) => `
            <div class="protocol-step">
              <div class="protocol-step-title">${esc(blk.title)}</div>
              <ul class="protocol-list">
                ${blk.items.map((it) => `<li>${esc(it)}</li>`).join('')}
              </ul>
            </div>`
          )
          .join('')}
      </div>`;

    const cgmHtml = advice.cgmTemplate
      ? `
        <div class="card card-accent">
          <div class="card-eyebrow">Hullámos &amp; Göndör Sablon</div>
          <h2 class="card-title">${esc(advice.cgmTemplate.title)}</h2>
          ${advice.cgmTemplate.steps
            .map(
              (st) => `
              <div class="protocol-step">
                <div class="protocol-step-title">${esc(st.name)}</div>
                <p class="small" style="line-height:1.58;">${esc(st.detail)}</p>
              </div>`
            )
            .join('')}
        </div>`
      : '';

    const maleHtml = advice.maleExtras
      ? `
        <div class="card">
          <div class="card-eyebrow">Férfi kiegészítő rutin</div>
          <h2 class="card-title">Rövid haj &amp; Szakállápolás</h2>
          ${advice.maleExtras
            .map(
              (blk) => `
              <div class="protocol-step">
                <div class="protocol-step-title">${esc(blk.title)}</div>
                <ul class="protocol-list">
                  ${blk.items.map((it) => `<li>${esc(it)}</li>`).join('')}
                </ul>
              </div>`
            )
            .join('')}
        </div>`
      : '';

    const keywordsHtml = `
      <div class="card">
        <div class="card-eyebrow">Hatóanyag-kalauz (Márkanevek nélkül)</div>
        <h2 class="card-title">Másolható keresőszavak drogériába / webshopba</h2>
        <p class="muted small mt-1">Koppints a másolásra, és írd be bármelyik drogéria vagy webshop keresőjébe:</p>
        <div class="mt-2">
          ${advice.keywords
            .map(
              (kw, idx) => `
              <div class="copy-keyword-row">
                <div>
                  <div class="copy-keyword-text">„${esc(kw.term)}”</div>
                  <div class="small muted">${esc(kw.why)}</div>
                </div>
                <button class="btn btn-sm btn-secondary" type="button" data-copy-kw="${idx}">Másolás</button>
              </div>`
            )
            .join('')}
        </div>
      </div>`;

    return `
      <div class="card">
        <div class="row-between">
          <span class="card-eyebrow">${isSavedView ? 'Elmentett rutinod' : 'Személyre szabott eredmény'}</span>
          <button class="btn btn-sm btn-ghost" id="restartWizardBtn" type="button">Új kitöltés</button>
        </div>
        <div class="chip-row mt-1">
          ${advice.summaryTags.map((t) => `<span class="badge badge-accent">${esc(t)}</span>`).join('')}
        </div>
        ${
          !isSavedView
            ? `<button class="btn btn-primary btn-block mt-2" id="saveRoutineBtn" type="button">💾 Rutin mentése a profilomba</button>`
            : ''
        }
      </div>
      ${redFlagHtml}
      ${protocolHtml}
      ${cgmHtml}
      ${maleHtml}
      ${keywordsHtml}
      <div class="disclaimer-box">
        ${esc(advice.disclaimer)}
      </div>
    `;
  }

  function renderHaircare() {
    const root = $('#haircareRoot');
    if (!root) return;

    // Ha van mentett rutin és nincs aktív varázsló, mutassuk a mentett rutint
    if (!state.wizard.active && !state.wizard.generated && state.guest && state.guest.savedRoutine) {
      root.innerHTML = renderAdviceResult(state.guest.savedRoutine, true);
      bindHaircareResultEvents(state.guest.savedRoutine);
      return;
    }

    // Ha frissen generált eredmény van
    if (state.wizard.generated) {
      root.innerHTML = renderAdviceResult(state.wizard.generated, false);
      bindHaircareResultEvents(state.wizard.generated);
      return;
    }

    // Ha még nem indult el a varázsló és nincs mentett rutin
    if (!state.wizard.active) {
      root.innerHTML = `
        <div class="card card-accent">
          <div class="card-eyebrow">1 képernyő = 1 döntés</div>
          <h2 class="card-title">Készítsük el a személyes hajápolási protokollodat!</h2>
          <p class="muted mt-1">Pár egyszerű kérdés után kapsz egy részletes, bőrgyógyászati és trichológiai alapokon nyugvó, lépésről lépésre követhető hajmosási és ápolási útmutatót – tévhitek és reklámok nélkül.</p>
          <button class="btn btn-primary btn-block mt-3" id="startWizardBtn" type="button">
            Tanácsadó indítása →
          </button>
        </div>`;
      $('#startWizardBtn').addEventListener('click', () => {
        state.wizard.active = true;
        state.wizard.step = 0;
        renderHaircare();
      });
      return;
    }

    // Aktív varázsló lépés
    const steps = getWizardSteps();
    const cur = steps[state.wizard.step];
    const progressDots = steps
      .map((_, i) => `<span class="wizard-dot ${i < state.wizard.step ? 'done' : i === state.wizard.step ? 'active' : ''}"></span>`)
      .join('');

    let optionsHtml = '';
    if (cur.single) {
      const selectedVal = state.wizard.answers[cur.key];
      optionsHtml = cur.options
        .map(
          (opt) => `
          <button class="option-card ${selectedVal === opt.id ? 'selected' : ''}" type="button" data-wiz-opt="${opt.id}">
            <div>
              <div class="option-card-title">${esc(opt.label)}</div>
              ${opt.desc ? `<div class="option-card-desc">${esc(opt.desc)}</div>` : ''}
            </div>
            <span>${selectedVal === opt.id ? '✓' : '›'}</span>
          </button>`
        )
        .join('');
    } else {
      const selectedArr = state.wizard.answers.concerns || [];
      optionsHtml = `
        <div class="chip-row">
          ${cur.options
            .map(
              (opt) => `
              <button class="chip ${selectedArr.includes(opt.id) ? 'selected' : ''}" type="button" data-wiz-multi="${opt.id}">
                ${esc(opt.label)}
              </button>`
            )
            .join('')}
        </div>
        <p class="small muted mt-2">Ha nincs különösebb problémád, egyszerűen kattints az „Eredmény készítése” gombra.</p>
      `;
    }

    const guide = window.HaircareEngine.POROSITY_GUIDE;
    const porosityGuideHtml = cur.showPorosityGuide
      ? `
        <div class="disclosure mt-2" id="porosityGuideDisc">
          <button class="disclosure-trigger" type="button" data-disclosure="porosityGuideDisc">
            <span>💧 Nem tudod? Vízpróbás &amp; tapintásos segédlet</span>
            <span class="disclosure-chevron">▾</span>
          </button>
          <div class="disclosure-body">
            <p class="small muted">${esc(guide.intro)}</p>
            ${guide.methods
              .map(
                (m) => `
                <div class="mt-2">
                  <strong class="small">${esc(m.name)}</strong>
                  <p class="small muted mt-1">${esc(m.steps)}</p>
                </div>`
              )
              .join('')}
          </div>
        </div>`
      : '';

    const isLast = state.wizard.step === steps.length - 1;
    const canContinue = cur.single ? !!state.wizard.answers[cur.key] : true;

    root.innerHTML = `
      <div class="card">
        <div class="wizard-progress">${progressDots}</div>
        <h2 class="card-title" style="margin-bottom:14px;">${esc(cur.title)}</h2>
        ${optionsHtml}
        ${porosityGuideHtml}
        <div class="row-between mt-3">
          <button class="btn btn-ghost" id="wizBackBtn" type="button">← Vissza</button>
          <button class="btn btn-primary" id="wizNextBtn" type="button" ${canContinue ? '' : 'disabled'}>
            ${isLast ? 'Protokoll elkészítése ✓' : 'Tovább →'}
          </button>
        </div>
      </div>
    `;

    $$('[data-wiz-opt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.wizard.answers[cur.key] = btn.dataset.wizOpt;
        if (!isLast) {
          state.wizard.step++;
        }
        renderHaircare();
      });
    });

    $$('[data-wiz-multi]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = btn.dataset.wizMulti;
        const arr = state.wizard.answers.concerns;
        const idx = arr.indexOf(val);
        if (idx >= 0) arr.splice(idx, 1);
        else arr.push(val);
        renderHaircare();
      });
    });

    $('#wizBackBtn').addEventListener('click', () => {
      if (state.wizard.step > 0) state.wizard.step--;
      else state.wizard.active = false;
      renderHaircare();
    });

    $('#wizNextBtn').addEventListener('click', () => {
      if (!isLast) {
        state.wizard.step++;
        renderHaircare();
      } else {
        const answersCopy = JSON.parse(JSON.stringify(state.wizard.answers));
        if (!(state.guest && state.guest.theme === 'male')) {
          answersCopy.maleExtra = 'none';
        }
        state.wizard.generated = window.HaircareEngine.generateAdvice(answersCopy);
        state.wizard.active = false;
        renderHaircare();
      }
    });
  }

  function bindHaircareResultEvents(advice) {
    const restartBtn = $('#restartWizardBtn');
    if (restartBtn) {
      restartBtn.addEventListener('click', () => {
        state.wizard.generated = null;
        state.wizard.active = true;
        state.wizard.step = 0;
        renderHaircare();
      });
    }

    const saveBtn = $('#saveRoutineBtn');
    if (saveBtn) {
      saveBtn.addEventListener('click', async () => {
        await window.SalonService.updateGuest(state.guestId, { savedRoutine: advice });
        state.wizard.generated = null;
        showToast('Hajápolási rutinod elmentve a profilodba!');
      });
    }

    $$('[data-copy-kw]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const kw = advice.keywords[Number(btn.dataset.copyKw)];
        if (!kw) return;
        try {
          await navigator.clipboard.writeText(kw.term);
          showToast(`Vágólapra másolva: ${kw.term}`);
        } catch (_) {
          showToast(`Keresőszó: ${kw.term}`);
        }
      });
    });
  }

  // ---------------- IDŐPONTOK (VILLÁM + SOS) ----------------
  function renderAppointmentsTab() {
    if (!state.guest) return;

    const subToggle = $('#flashSubToggle');
    const prefWrap = $('#flashPrefWrap');
    const urgentToggle = $('#urgentEarlierToggle');

    subToggle.checked = !!state.guest.flashSubscribed;
    prefWrap.classList.toggle('hidden', !state.guest.flashSubscribed);
    urgentToggle.checked = !!state.guest.urgentEarlier;

    $$('#flashPrefChips .chip').forEach((ch) => {
      ch.classList.toggle('selected', ch.dataset.pref === (state.guest.flashPreference || 'any'));
    });

    // Aktív és frissen lezárt Villám-ajánlatok
    const container = $('#flashOffersContainer');
    const relevantSlots = state.flashSlots.filter((slot) => {
      const iApplied = slot.applicants && slot.applicants[state.guestId];
      return slot.status === 'open' || iApplied;
    });

    let hasBadgeAlert = false;
    if (!relevantSlots.length) {
      container.innerHTML = `
        <div class="card">
          <div class="card-eyebrow">Aktuális ajánlatok</div>
          <p class="muted small">Jelenleg nincs szabad villám-időpont. Kapcsold be a fenti riasztást, hogy azonnal értesülj a következőről!</p>
        </div>`;
    } else {
      container.innerHTML = relevantSlots
        .map((slot) => {
          const iApplied = slot.applicants && slot.applicants[state.guestId];
          let actionHtml = '';

          if (slot.status === 'open') {
            hasBadgeAlert = true;
            actionHtml = iApplied
              ? `<div class="badge badge-accent mt-2">✓ Jelentkeztél – A fodrászod hamarosan visszaigazolja</div>`
              : `<button class="btn btn-primary btn-block mt-2" type="button" data-apply-flash="${slot.id}">⚡ Jelentkezem erre az időpontra!</button>`;
          } else if (slot.winnerGuestId === state.guestId) {
            actionHtml = `<div class="sos-status-card sos-status-approved mt-2"><strong>🎉 Visszaigazolva!</strong> Tiéd lett ez a VIP villám-időpont – szeretettel várlak!</div>`;
          } else if (iApplied) {
            actionHtml = `<div class="sos-status-card sos-status-rejected mt-2 small">Sajnos erről most egy hajszállal lemaradtál, valaki más gyorsabb volt – de a következő villám-lehetőségnél újra elsőként értesítünk!</div>`;
          }

          const dateText = isNaN(Date.parse(slot.dateLabel))
            ? slot.dateLabel
            : `${formatHuDateFull(slot.dateLabel)} · ${new Date(slot.dateLabel).toLocaleTimeString('hu-HU', { hour: '2-digit', minute: '2-digit' })}`;

          return `
            <div class="card card-accent">
              <div class="row-between">
                <span class="card-eyebrow">⚡ VIP Villám-időpont</span>
                <span class="badge">${slot.durationMin} perc</span>
              </div>
              <h3 class="mt-1">${esc(dateText)}</h3>
              ${slot.note ? `<p class="muted small mt-1">${esc(slot.note)}</p>` : ''}
              ${actionHtml}
            </div>`;
        })
        .join('');

      $$('[data-apply-flash]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          await window.SalonService.applyToFlashSlot(btn.dataset.applyFlash, state.guest);
          showToast('Jelentkezésed elküldve a fodrászodnak!');
        });
      });
    }

    // SOS státusz kártya megjelenítése
    const sosContainer = $('#sosStatusContainer');
    const latestSos = state.sosRequests[0];
    if (!latestSos) {
      sosContainer.innerHTML = '';
    } else if (latestSos.status === 'pending') {
      sosContainer.innerHTML = `
        <div class="sos-status-card sos-status-pending">
          <strong>⏳ SOS kérés elküldve – Ellenőrzöm, hogy a körülmények engedik-e...</strong>
          <div class="small muted mt-1">${esc(latestSos.serviceName)} (${formatHuf(latestSos.sosPrice)}) · ${esc(latestSos.intervalSummary)}</div>
        </div>`;
    } else if (latestSos.status === 'approved') {
      hasBadgeAlert = true;
      sosContainer.innerHTML = `
        <div class="sos-status-card sos-status-approved">
          <strong>SOS kérésed elfogadva! Kérlek, hívj a ${esc(window.APP_CONFIG.SOS_PHONE_DISPLAY)} számon a pontosításért!</strong>
          <div class="small muted mt-1">${esc(latestSos.serviceName)} · 4x SOS díj: ${formatHuf(latestSos.sosPrice)}</div>
          <a class="btn btn-success btn-block mt-2" href="tel:${esc(window.APP_CONFIG.SOS_PHONE_RAW)}">
            📞 Hívás most: ${esc(window.APP_CONFIG.SOS_PHONE_DISPLAY)}
          </a>
        </div>`;
    } else if (latestSos.status === 'rejected') {
      sosContainer.innerHTML = `
        <div class="sos-status-card sos-status-rejected">
          <strong>Sajnos a megadott időintervallumban a körülmények most nem engedik, hogy megoldjam ezt az időpontot.</strong>
          <div class="small muted mt-1">${esc(latestSos.serviceName)} · ${esc(latestSos.intervalSummary)}</div>
        </div>`;
    }

    const openFlashCount = state.flashSlots.filter((s) => s.status === 'open').length;
    const sosApprovedCount = latestSos && latestSos.status === 'approved' ? 1 : 0;
    const unreadChat = Number(state.guest && state.guest.unreadForGuest) || 0;
    const totalUrgent = openFlashCount + sosApprovedCount + unreadChat;
    if (window.PwaUX) {
      window.PwaUX.setNavBadge('apptNavBadge', totalUrgent, totalUrgent > 0);
    }
    renderGuestContactAndChat();
    renderGuestUrgentAlerts();
    populateSosServices();
  }

  function extractMessengerHandle(raw) {
    const val = String(raw || '').trim();
    if (!val) return '';
    const idMatch = val.match(/profile\.php\?[^#]*id=(\d+)/i);
    if (idMatch && idMatch[1]) return idMatch[1];
    const mMatch = val.match(/(?:m\.me|messenger\.com\/t|facebook\.com)\/([^/?#]+)/i);
    if (mMatch && mMatch[1] && mMatch[1] !== 'profile.php') return mMatch[1];
    return val.replace(/^https?:\/\//i, '').replace(/^@/, '').replace(/\/.*$/, '');
  }

  function buildMessengerUrl(raw) {
    const handle = extractMessengerHandle(raw);
    if (!handle) return '';
    return `https://m.me/${handle}`;
  }

  // iOS-en a Messenger alkalmazás KÖZVETLENÜL a konkrét beszélgetést kizárólag a számos Facebook ID-val
  // (fb-messenger://user-thread/<SZÁM>) nyitja meg. Ha nincs megadva számos ID, a messenger.com/t/<felhasználónév>
  // Universal Linkkel nyitjuk (nem az elavult fb-messenger://user/ sémával, ami csak a főoldalra dob!).
  function openMessengerSmart(event) {
    const c = state.contact || {};
    const handle = extractMessengerHandle(c.messengerHandle);
    const numericId = String(c.messengerNumericId || '').replace(/\D/g, '') || (/^\d+$/.test(handle) ? handle : '');
    if (!handle && !numericId) return;

    const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);
    if (!isIos) return; // Androidon és asztalin az m.me link hibátlanul nyitja!

    event.preventDefault();
    const webThreadUrl = `https://www.messenger.com/t/${handle || numericId}`;

    if (numericId) {
      const nativeThreadUrl = `fb-messenger://user-thread/${numericId}`;
      let leftApp = false;
      const onVis = () => {
        if (document.visibilityState === 'hidden') leftApp = true;
      };
      document.addEventListener('visibilitychange', onVis);
      window.location.href = nativeThreadUrl;

      setTimeout(() => {
        document.removeEventListener('visibilitychange', onVis);
        if (!leftApp && document.visibilityState === 'visible') {
          window.location.href = webThreadUrl;
        }
      }, 1300);
    } else {
      window.location.href = webThreadUrl;
    }
  }

  function isAppointmentsTabActive() {
    const sec = $('#tab-appointments');
    return !!(sec && sec.classList.contains('active'));
  }

  function openGuestChat(forceOpen) {
    state.chatOpen = true;
    const panel = $('#guestChatPanel');
    if (panel) panel.classList.remove('hidden');
    renderGuestContactAndChat();
    if (isAppointmentsTabActive() && state.guest && Number(state.guest.unreadForGuest) > 0 && !document.getElementById('pwaAttentionOverlay')) {
      window.SalonService.markChatRead(state.guestId, 'guest');
    }
    const thread = $('#guestChatThread');
    if (thread) thread.scrollTop = thread.scrollHeight;
  }

  function renderGuestContactAndChat() {
    const c = state.contact || {};
    const phoneRaw = c.phoneRaw || window.APP_CONFIG.SOS_PHONE_RAW;
    const phoneDisp = c.phoneDisplay || window.APP_CONFIG.SOS_PHONE_DISPLAY;
    const phoneLink = $('#guestPhoneLink');
    if (phoneLink) {
      phoneLink.href = `tel:${phoneRaw}`;
      phoneLink.textContent = `📞 Hívás: ${phoneDisp}`;
    }

    const msgUrl = buildMessengerUrl(c.messengerHandle);
    const msgLink = $('#guestMessengerLink');
    if (msgLink) {
      if (msgUrl) {
        msgLink.href = msgUrl;
        if (/iphone|ipad|ipod/i.test(navigator.userAgent)) {
          msgLink.removeAttribute('target');
        }
        msgLink.classList.remove('hidden');
      } else {
        msgLink.classList.add('hidden');
      }
    }

    const unread = Number(state.guest && state.guest.unreadForGuest) || 0;
    const hdrCount = $('#guestHeaderChatCount');
    const hdrBtn = $('#guestHeaderChatBtn');
    if (hdrCount) hdrCount.textContent = String(unread);
    if (hdrBtn) {
      hdrBtn.style.borderColor = unread > 0 ? '#EF4444' : '';
      hdrBtn.style.background = unread > 0 ? 'rgba(220, 38, 38, 0.28)' : '';
      hdrBtn.style.color = unread > 0 ? '#FFFFFF' : '';
    }
    const badge = $('#guestChatUnreadBadge');
    if (badge) {
      badge.classList.toggle('hidden', unread <= 0);
      badge.textContent = unread === 1 ? '1 új válasz!' : `${unread} új válasz!`;
    }

    const toggleBtn = $('#toggleGuestChatBtn');
    if (toggleBtn) {
      toggleBtn.textContent = state.chatOpen
        ? '💬 Üzenetablak bezárása'
        : unread > 0
          ? `💬 Üzenetek megnyitása (${unread} új)`
          : '💬 Üzenet küldése az appban';
    }

    const panel = $('#guestChatPanel');
    if (panel) panel.classList.remove('hidden');

    const thread = $('#guestChatThread');
    if (!thread || !state.guest) return;
    const msgs = Array.isArray(state.guest.chatMessages) ? state.guest.chatMessages : [];
    if (!msgs.length) {
      thread.innerHTML = '<div class="chat-empty">Írj nyugodtan egy üzenetet (pl. milyen nap és napszak jó neked) – a fodrászod azonnal értesítést kap róla!</div>';
    } else {
      const adminReadMs = state.guest.adminReadAt ? new Date(state.guest.adminReadAt).getTime() : 0;
      const unreadForAdmin = Number(state.guest.unreadForAdmin) || 0;
      const isSeenByAdmin = (m) => {
        if (m.sender !== 'guest') return false;
        const msgMs = m.createdAt ? new Date(m.createdAt).getTime() : 0;
        if (adminReadMs && msgMs) return adminReadMs >= msgMs;
        return unreadForAdmin === 0;
      };

      const bubblesHtml = msgs
        .map((m) => {
          const mine = m.sender === 'guest';
          const t = m.createdAt
            ? new Date(m.createdAt).toLocaleString('hu-HU', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
            : '';
          const ticks = mine ? (isSeenByAdmin(m) ? ' · ✓✓' : ' · ✓') : '';
          return `
            <div class="chat-bubble ${mine ? 'chat-bubble-mine' : 'chat-bubble-theirs'}">
              <div>${esc(m.text)}</div>
              <div class="chat-time">${esc(t)}${ticks}</div>
            </div>`;
        })
        .join('');

      const lastMsg = msgs[msgs.length - 1];
      let receiptFooter = '';
      if (lastMsg && lastMsg.sender === 'guest') {
        if (isSeenByAdmin(lastMsg)) {
          const seenTime = state.guest.adminReadAt
            ? ' · ' + new Date(state.guest.adminReadAt).toLocaleString('hu-HU', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
            : '';
          receiptFooter = `<div class="small" style="text-align:right;color:var(--accent);font-weight:600;padding:2px 4px 0;">👁 Látta${esc(seenTime)}</div>`;
        } else {
          receiptFooter = `<div class="small muted" style="text-align:right;padding:2px 4px 0;">✓ Elküldve</div>`;
        }
      }

      thread.innerHTML = bubblesHtml + receiptFooter;
      thread.scrollTop = thread.scrollHeight;
    }
  }

  function renderGuestUrgentAlerts() {
    if (!window.PwaUX || !state.guest) return;
    const alerts = [];
    const latestSos = state.sosRequests[0];

    if (Number(state.guest.unreadForGuest) > 0) {
      alerts.push({
        type: 'accent',
        icon: '💬',
        title: `ÚJ VÁLASZ A FODRÁSZODTÓL! (${state.guest.unreadForGuest})`,
        subtitle: state.guest.lastMessagePreview || 'Koppints a megnyitáshoz!',
        cta: 'Megnyitás',
        onClick: () => {
          switchTab('appointments');
          openGuestChat(true);
        }
      });
    }

    if (latestSos && latestSos.status === 'approved') {
      alerts.push({
        type: 'success',
        icon: '✅',
        title: 'SOS KÉRÉSED ELFOGADVA!',
        subtitle: `Hívj a ${window.APP_CONFIG.SOS_PHONE_DISPLAY} számon a pontosításért!`,
        cta: '📞 Hívás',
        href: `tel:${window.APP_CONFIG.SOS_PHONE_RAW}`
      });
    }

    const openUnapplied = state.flashSlots.filter(
      (s) => s.status === 'open' && !(s.applicants && s.applicants[state.guestId])
    );
    if (openUnapplied.length) {
      alerts.push({
        type: 'accent',
        icon: '⚡',
        title: `ÚJ VIP VILLÁM-IDŐPONT SZABADULT FEL! (${openUnapplied.length})`,
        subtitle: 'Koppints, és jelentkezz egy érintéssel!',
        cta: 'Megnézem',
        onClick: () => switchTab('appointments')
      });
    }

    const { nextAppt } = getNextAndPastAppointments();
    if (nextAppt && isSameCalendarDay(new Date(nextAppt.startIso), new Date())) {
      alerts.push({
        type: 'accent',
        icon: '📅',
        title: `Ma várunk a szalonban! (${new Date(nextAppt.startIso).toLocaleTimeString('hu-HU', { hour: '2-digit', minute: '2-digit' })})`,
        subtitle: 'Állítsd be a kávéd, hangulatod, vagy jelezz ha 10 percet késel.',
        cta: 'Főoldal',
        onClick: () => switchTab('home')
      });
    }

    window.PwaUX.renderUrgentStack('guestUrgentStack', alerts);
  }

  function populateSosServices() {
    const sel = $('#sosServiceSelect');
    if (!sel) return;
    const prev = sel.value;
    const eff = getEffectivePricingState(state.pricing);
    const categories = eff.activeList || [];
    const items = [];
    categories.forEach((cat) => {
      (cat.items || []).forEach((it) => items.push({ category: cat.category, name: it.name, price: Number(it.price) }));
    });
    sel.innerHTML = items
      .map(
        (it, idx) =>
          `<option value="${idx}" data-price="${it.price}" data-name="${esc(it.name)}">${esc(it.name)} (alap: ${formatHuf(it.price)})</option>`
      )
      .join('');
    if (prev && sel.options[prev]) sel.value = prev;
    updateSosCalculatedPrice();
  }

  function updateSosCalculatedPrice() {
    const sel = $('#sosServiceSelect');
    const opt = sel && sel.options[sel.selectedIndex];
    if (!opt) return;
    const base = Number(opt.dataset.price || 0);
    const mult = window.APP_CONFIG.SOS_MULTIPLIER || 4;
    $('#sosBasePriceHint').textContent = `Alapár: ${formatHuf(base)} × ${mult}`;
    $('#sosCalculatedPrice').textContent = formatHuf(base * mult);
  }

  // ---------------- ÁRLISTA & AUTOMATIKUS ÁRVÁLTÁS (PL. 2027. 01. 01.) ----------------
  function parseHuEffectiveDate(dateStr) {
    const m = String(dateStr || '').match(/(\d{4})\D+(\d{1,2})\D+(\d{1,2})/);
    if (!m) return null;
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    if (!y || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    return {
      date: new Date(y, mo - 1, d, 0, 0, 0, 0),
      key: `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`
    };
  }

  function getEffectivePricingState(pricingObj) {
    const p = pricingObj || window.APP_CONFIG.DEFAULT_PRICING;
    const now = new Date();
    const curParsed = parseHuEffectiveDate(p.currentEffectiveDate);
    const upParsed = parseHuEffectiveDate(p.upcomingEffectiveDate);
    const hasUpcomingItems = Array.isArray(p.upcoming) && p.upcoming.length > 0;

    // 2027. 01. 01.-től (vagy bármely jövőbeli hatálybalépési dátumtól) a Várható árlista automatikusan átveszi a helyét,
    // és a régi, lejárt árak eltűnnek az oldalról!
    const upcomingNowActive = Boolean(
      hasUpcomingItems &&
      upParsed &&
      now.getTime() >= upParsed.date.getTime() &&
      (!curParsed || upParsed.date.getTime() > curParsed.date.getTime())
    );

    if (upcomingNowActive) {
      return {
        upcomingNowActive: true,
        hasFutureUpcoming: false,
        activeList: p.upcoming,
        activeEffectiveDate: p.upcomingEffectiveDate,
        activeEffectiveKey: upParsed.key,
        upcomingList: [],
        upcomingEffectiveDate: ''
      };
    }

    return {
      upcomingNowActive: false,
      hasFutureUpcoming: hasUpcomingItems,
      activeList: p.current || [],
      activeEffectiveDate: p.currentEffectiveDate || '',
      activeEffectiveKey: curParsed ? curParsed.key : '',
      upcomingList: p.upcoming || [],
      upcomingEffectiveDate: p.upcomingEffectiveDate || ''
    };
  }

  function renderAndroidBatteryTip() {
    const isNative = window.SalonService && window.SalonService.isNativeAndroidApp && window.SalonService.isNativeAndroidApp();
    const isAndroid = !isNative && /android/i.test(navigator.userAgent || '');
    const modalGuide = $('#modalAndroidBatteryGuide');
    if (modalGuide) modalGuide.classList.toggle('hidden', !isAndroid);

    const box = $('#androidBatteryTipBox');
    if (!box) return;

    const dismissKey = 'forfex_android_battery_tip_v1';
    const hasPush = typeof Notification !== 'undefined' && Notification.permission === 'granted';
    if (!isAndroid || !hasPush || localStorage.getItem(dismissKey) === '1') {
      box.classList.add('hidden');
      box.innerHTML = '';
      return;
    }

    const isSamsungBrowser = /samsungbrowser/i.test(navigator.userAgent || '');
    box.classList.remove('hidden');
    box.innerHTML = `
      <div class="card" style="border-color:var(--border-strong);">
        <div class="row-between">
          <span class="card-eyebrow">🔋 Biztos értesítések Androidon</span>
          <button class="icon-btn" id="closeAndroidTipX" type="button" style="min-width:32px;min-height:32px;padding:0;" aria-label="Bezárás">✕</button>
        </div>
        <p class="small muted mt-1" style="line-height:1.45;">
          ${isSamsungBrowser
            ? '<strong>Samsung böngészőt</strong> használsz – a biztos emlékeztetőkért érdemes Google Chrome-ból telepíteni, VAGY állítsd be ezt a 4 mp-es akkukivételt (0% plusz fogyasztás!):'
            : 'Samsung / Xiaomi telefonok néha elaltatják a háttér-értesítéseket tétlenség után. Ezzel a 4 mp-es beállítással biztosan megkapsz minden emlékeztetőt (0% plusz akkufogyasztás!):'}
        </p>
        <div class="ios-install-steps mt-2">
          <div class="ios-step"><strong>1.</strong> Nyomj hosszan a kezdőképernyőn a <strong>Forfex VIP</strong> (és a <strong>Chrome</strong>) ikonra.</div>
          <div class="ios-step"><strong>2.</strong> Koppints a jobb felső <strong>ⓘ</strong> ikonra → <strong>Akkumulátor</strong>.</div>
          <div class="ios-step"><strong>3.</strong> Válaszd a <strong>Nem korlátozott</strong> <em>(Xiaomi: Nincs korlátozás)</em> opciót!</div>
        </div>
        <button class="btn btn-secondary btn-sm btn-block mt-2" id="dismissAndroidTipBtn" type="button">
          ✅ Rendben, beállítottam / Elrejtés
        </button>
      </div>
    `;

    const hideTip = () => {
      localStorage.setItem(dismissKey, '1');
      box.classList.add('hidden');
      box.innerHTML = '';
    };
    const b1 = $('#dismissAndroidTipBtn');
    const b2 = $('#closeAndroidTipX');
    if (b1) b1.addEventListener('click', hideTip);
    if (b2) b2.addEventListener('click', hideTip);
  }

  function renderSeasonalGreeting() {
    const box = $('#seasonalGreetingBox');
    if (!box || !state.guest) return;

    const now = new Date();
    const y = now.getFullYear();
    const m = now.getMonth() + 1; // 1-12
    const d = now.getDate();

    let cfg = null;
    if (m === 12 && d >= 24 && d <= 26) {
      cfg = {
        key: `forfex_greeting_dismissed_xmas_${y}`,
        eyebrow: '🎄 Ünnepi jókívánság',
        title: 'Kellemes karácsonyi ünnepeket!',
        body: 'Békés, szeretetteljes karácsonyi ünnepeket kívánok! Köszönöm az egész éves bizalmadat – pihenj sokat, és hamarosan találkozunk a szalonban! ✨',
        btn: 'Köszönöm! ✨'
      };
    } else if (m === 1 && d >= 1 && d <= 2) {
      cfg = {
        key: `forfex_greeting_dismissed_newyear_${y}`,
        eyebrow: '🥂 Boldog új évet!',
        title: `Boldog, sikerekben gazdag ${y}. évet!`,
        body: `Boldog, sikerekben és örömökben gazdag új évet kívánok! Köszönöm, hogy velem tartasz ${y}-ben is – várlak szeretettel a szalonban! ✨`,
        btn: 'Köszönöm! 🥂'
      };
    }

    if (!cfg || localStorage.getItem(cfg.key) === '1') {
      box.classList.add('hidden');
      box.innerHTML = '';
      return;
    }

    box.classList.remove('hidden');
    box.innerHTML = `
      <div class="card card-accent" style="border-width:1.5px;border-color:var(--accent);">
        <div class="card-eyebrow">${cfg.eyebrow}</div>
        <h2 class="card-title mt-1">${esc(cfg.title)}</h2>
        <p class="small mt-1" style="line-height:1.55;">${esc(cfg.body)}</p>
        <button class="btn btn-secondary btn-sm mt-2" id="dismissSeasonalGreetingBtn" type="button">
          ${cfg.btn}
        </button>
      </div>
    `;
    const btn = $('#dismissSeasonalGreetingBtn');
    if (btn) {
      btn.addEventListener('click', () => {
        localStorage.setItem(cfg.key, '1');
        box.classList.add('hidden');
        box.innerHTML = '';
      });
    }
  }

  function renderPriceChangeNotice() {
    const box = $('#priceChangeNoticeBox');
    if (!box || !state.guest) return;

    const eff = getEffectivePricingState(state.pricing);
    if (!eff.upcomingNowActive || !eff.activeEffectiveKey || state.priceNoticeDismissedInSession) {
      box.classList.add('hidden');
      box.innerHTML = '';
      return;
    }

    // Ha az új árak január 1-jétől lépnek életbe, jan. 1–2-án CSAK az újévi köszöntő jelenjen meg,
    // a finom ártájékoztató pedig elegánsan január 3-ától (első belépéskor)!
    const parsedEff = parseHuEffectiveDate(eff.activeEffectiveDate);
    if (parsedEff && parsedEff.date.getMonth() === 0 && parsedEff.date.getDate() === 1) {
      const showAfter = new Date(parsedEff.date.getFullYear(), 0, 3, 0, 0, 0, 0);
      if (Date.now() < showAfter.getTime()) {
        box.classList.add('hidden');
        box.innerHTML = '';
        return;
      }
    }

    const storageKey = `forfex_price_notice_seen_${eff.activeEffectiveKey}`;
    const alreadySeenBefore =
      localStorage.getItem(storageKey) === '1' ||
      state.guest.seenPriceNoticeDate === eff.activeEffectiveKey;

    if (alreadySeenBefore && state.activePriceNoticeKey !== eff.activeEffectiveKey) {
      box.classList.add('hidden');
      box.innerHTML = '';
      return;
    }

    // Első belépés az ünnepek után (pl. jan. 3-tól) -> megmutatjuk egyszer, és azonnal elmentjük,
    // hogy a következő belépéskor már ne jelenjen meg újra!
    if (state.activePriceNoticeKey !== eff.activeEffectiveKey) {
      state.activePriceNoticeKey = eff.activeEffectiveKey;
      localStorage.setItem(storageKey, '1');
      if (state.guestId && state.guest.seenPriceNoticeDate !== eff.activeEffectiveKey) {
        window.SalonService.updateGuest(state.guestId, { seenPriceNoticeDate: eff.activeEffectiveKey }).catch(() => {});
      }
    }

    const effYear = parsedEff ? parsedEff.date.getFullYear() : new Date().getFullYear();
    box.classList.remove('hidden');
    box.innerHTML = `
      <div class="card card-accent" style="border-width:1.5px;border-color:var(--accent);">
        <div class="row-between">
          <span class="card-eyebrow">✨ Új év, frissített árlista</span>
          <span class="badge badge-accent">${esc(eff.activeEffectiveDate)}-től</span>
        </div>
        <h2 class="card-title mt-1">Frissült a szalonárlista</h2>
        <p class="muted small mt-1" style="line-height:1.5;">
          Köszönöm a bizalmadat ${effYear}-ben is! <strong>${esc(eff.activeEffectiveDate)}</strong>-től az új szalonárlista érvényes – egy koppintással át tudod nézni a részleteket.
        </p>
        <div class="row-gap mt-2">
          <button class="btn btn-primary btn-sm" id="priceNoticeOpenPricingBtn" type="button" style="flex:1;">
            📋 Árlista megtekintése
          </button>
          <button class="btn btn-secondary btn-sm" id="priceNoticeDismissBtn" type="button">
            Rendben
          </button>
        </div>
      </div>
    `;

    const dismiss = () => {
      state.priceNoticeDismissedInSession = true;
      box.classList.add('hidden');
      box.innerHTML = '';
    };
    const openBtn = $('#priceNoticeOpenPricingBtn');
    const disBtn = $('#priceNoticeDismissBtn');
    if (openBtn) {
      openBtn.addEventListener('click', () => {
        dismiss();
        switchTab('pricing');
      });
    }
    if (disBtn) disBtn.addEventListener('click', dismiss);
  }

  function renderPricing() {
    const p = state.pricing || window.APP_CONFIG.DEFAULT_PRICING;
    const eff = getEffectivePricingState(p);

    const tabBar = $('#pricingTabBar');
    if (tabBar) {
      tabBar.classList.toggle('hidden', !eff.hasFutureUpcoming);
    }

    if (!eff.hasFutureUpcoming) {
      state.pricingTab = 'current';
    }

    const isCurrent = state.pricingTab === 'current';
    const list = isCurrent ? eff.activeList : eff.upcomingList;
    const effDate = isCurrent ? eff.activeEffectiveDate : eff.upcomingEffectiveDate;

    $('#priceTabCurrent').classList.toggle('active', isCurrent);
    $('#priceTabUpcoming').classList.toggle('active', !isCurrent);
    $('#priceTabUpcoming').textContent = eff.upcomingEffectiveDate
      ? `Várható (${eff.upcomingEffectiveDate}-től)`
      : 'Várható árlista';

    const container = $('#pricingListContainer');
    container.innerHTML = `
      <div class="card">
        <div class="row-between" style="margin-bottom:14px;">
          <span class="card-eyebrow">${isCurrent ? 'Aktuálisan érvényes' : 'Tervezett új árlista'}</span>
          <span class="badge badge-accent">Hatályos: ${esc(effDate || '—')}</span>
        </div>
        ${list
          .map(
            (cat) => `
            <div class="price-category">
              <div class="price-category-title">${esc(cat.category)}</div>
              ${(cat.items || [])
                .map(
                  (item) => `
                  <div class="price-row">
                    <span class="price-name">${esc(item.name)}</span>
                    <span class="price-val">${formatHuf(item.price)}</span>
                  </div>`
                )
                .join('')}
            </div>`
          )
          .join('')}
      </div>
    `;

    $('#kidsPricingNote').textContent =
      p.kidsNote || 'A gyerek nyírás iskolás korig ingyenes, onnantól a fenti árak érvényesek.';
    const vatEl = $('#vatPricingNote');
    if (vatEl) {
      vatEl.textContent = p.vatNote || 'Az árak forintban értendők és az ÁFA-t tartalmazzák (alanyi adómentes).';
    }
  }

  // ---------------- ESEMÉNYKEZELŐK ----------------
  function bindEvents() {
    // Alsó navigáció
    $$('.nav-item').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    // Fejléc téma modál
    $('#openThemeBtn').addEventListener('click', () => $('#themeModal').classList.remove('hidden'));
    $('#closeThemeModal').addEventListener('click', () => $('#themeModal').classList.add('hidden'));
    $('#themeModal').addEventListener('click', (e) => {
      if (e.target.id === 'themeModal') $('#themeModal').classList.add('hidden');
    });

    $$('#modalThemeChoices [data-theme-switch]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const chosen = btn.dataset.themeSwitch;
        applyTheme(chosen);
        if (state.guestId) {
          await window.SalonService.updateGuest(state.guestId, {
            theme: chosen,
            gender: chosen === 'male' ? 'male' : 'female'
          });
        }
        renderHaircare();
        showToast('Megjelenési stílus frissítve!');
        $('#themeModal').classList.add('hidden');
      });
    });

    // Push gombok + 5 mp-es háttér teszt
    const updateGuestPushStatusUI = (text) => {
      const el = $('#guestPushStatusText');
      if (el) el.textContent = `Értesítések állapota: ${text}`;
    };
    state.updateGuestPushStatusUI = updateGuestPushStatusUI;

    const handleEnablePush = async () => {
      const res = await window.SalonService.requestPushPermission('guest', state.guestId);
      if (res.ok) {
        $('#pushBanner').classList.add('hidden');
        updateGuestPushStatusUI('Aktív ezen a telefonon ✅');
        showToast('Értesítések bekapcsolva és regisztrálva!');
      } else {
        updateGuestPushStatusUI(res.reason || 'Nincs engedélyezve');
        showToast(res.reason || 'Nem sikerült bekapcsolni az értesítéseket.');
      }
    };
    $('#enablePushBtn').addEventListener('click', handleEnablePush);
    $('#modalPushBtn').addEventListener('click', handleEnablePush);

    const guestTestPushBtn = $('#guestTestPushBtn');
    if (guestTestPushBtn) {
      guestTestPushBtn.addEventListener('click', async () => {
        const syncRes = await window.SalonService.syncPushTokenIfGranted('guest', state.guestId);
        if (!syncRes.ok) {
          showToast('Előbb kapcsold be a fenti „Push értesítések engedélyezése” gombot!');
          return;
        }
        showToast('Teszt értesítés elindítva! Zárd be az appot – 5 mp múlva csörög!');
        window.SalonService.sendPushNotification({
          targetRole: 'guest',
          guestId: state.guestId,
          title: '🧪 Forfex VIP – Teszt értesítés',
          body: 'Szuper! Zárt alkalmazásnál is megérkeznek az értesítések a telefonodra!',
          url: './index.html',
          delaySeconds: 5
        });
      });
    }

    let manualSyncBusy = false;
    const runGuestCalendarRefresh = async (fromModal) => {
      if (manualSyncBusy) return;
      manualSyncBusy = true;
      const badge = $('#syncStatusBadge');
      if (badge) badge.style.opacity = '0.5';
      if (fromModal) showToast('Google Naptár szinkronizálása...');
      try {
        localStorage.setItem('forfex_last_cal_sync_v1', String(Date.now()));
        const res = await window.SalonService.triggerCalendarSync();
        showToast(res && res.ok ? 'Időpontok frissítve!' : 'Élő szinkron aktív.');
        if (fromModal) $('#themeModal').classList.add('hidden');
      } finally {
        setTimeout(() => {
          manualSyncBusy = false;
          if (badge) badge.style.opacity = '1';
        }, 1200);
      }
    };

    $('#modalRefreshCalendarBtn').addEventListener('click', () => runGuestCalendarRefresh(true));
    const syncBadgeBtn = $('#syncStatusBadge');
    if (syncBadgeBtn) {
      syncBadgeBtn.addEventListener('click', () => runGuestCalendarRefresh(false));
    }

    $('#closeDemoBanner').addEventListener('click', () => $('#demoBanner').classList.add('hidden'));

    // Check-in Hangulat & Frissítő (1.8 mp-es összefűzéssel, hogy hangulat + ital együtt 1 szép push-ban menjen ki!)
    let checkinPushTimer = null;
    let pendingCheckinPush = null;
    const flushCheckinAdminPush = () => {
      if (checkinPushTimer) {
        clearTimeout(checkinPushTimer);
        checkinPushTimer = null;
      }
      if (!pendingCheckinPush) return;
      const info = pendingCheckinPush;
      pendingCheckinPush = null;
      const gName = (state.guest && state.guest.name) || 'Vendég';
      const parts = [];
      if (info.mood) parts.push(`Hangulat: ${info.mood}`);
      if (info.drink) parts.push(`Ital: ${info.drink}`);
      if (!parts.length) return;
      const title = info.mood && info.drink
        ? `☕ Check-in igény: ${gName}`
        : info.drink
          ? `☕ Ital igény: ${gName}`
          : `💬 Hangulat beállítva: ${gName}`;
      const body = `${info.whenLabel ? info.whenLabel + ' · ' : ''}${parts.join(' · ')}`;
      if (window.APP_CONFIG && window.APP_CONFIG.SERVER_DRIVEN_PUSH) return;
      window.SalonService.sendPushNotification({
        targetRole: 'admin',
        title,
        body,
        url: './admin.html#calendar'
      }).catch(() => {});
    };
    const scheduleCheckinAdminPush = (appt, field, val) => {
      const whenLabel = appt && appt.startIso
        ? `${formatHuDateFull(appt.startIso)} (${formatHuTimeRange(appt.startIso, appt.endIso)})`
        : '';
      if (!pendingCheckinPush || pendingCheckinPush.apptId !== (appt && appt.id)) {
        pendingCheckinPush = { apptId: appt && appt.id, whenLabel, mood: '', drink: '' };
      }
      pendingCheckinPush[field] = val;
      if (checkinPushTimer) clearTimeout(checkinPushTimer);
      checkinPushTimer = setTimeout(flushCheckinAdminPush, 1800);
    };
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushCheckinAdminPush();
    });

    $$('#moodChoices .choice-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const { nextAppt } = getNextAndPastAppointments();
        if (!nextAppt) return;
        const val = btn.dataset.mood;
        await window.SalonService.updateAppointmentMeta(nextAppt.id, { mood: val });
        scheduleCheckinAdminPush(nextAppt, 'mood', val);
        showToast(`Hangulat mentve: ${val}`);
      });
    });

    $$('#drinkChoices .choice-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const { nextAppt } = getNextAndPastAppointments();
        if (!nextAppt) return;
        const val = btn.dataset.drink;
        await window.SalonService.updateAppointmentMeta(nextAppt.id, { drink: val });
        scheduleCheckinAdminPush(nextAppt, 'drink', val);
        showToast(`Frissítő mentve: ${val}`);
      });
    });

    // 10 perc késés gomb
    $('#late10Btn').addEventListener('click', async () => {
      const { nextAppt } = getNextAndPastAppointments();
      if (!nextAppt) return;
      await window.SalonService.updateAppointmentMeta(nextAppt.id, {
        lateNotice: true,
        lateSentAt: new Date().toISOString()
      });
      if (!(window.APP_CONFIG && window.APP_CONFIG.SERVER_DRIVEN_PUSH)) {
        await window.SalonService.sendPushNotification({
          targetRole: 'admin',
          title: '⏱️ 10 perces késés jelzés!',
          body: `${state.guest.name} jelezte, hogy kb. 10 percet késni fog a mai időpontjáról.`,
          url: './admin.html'
        });
      }
      showToast('Késés elküldve a fodrászodnak!');
    });

    // Inspirációs fotó tömörítés + mentés
    $('#inspoPhotoInput').addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = (ev) => {
        const img = new Image();
        img.onload = () => {
          const maxW = 720;
          const scale = Math.min(1, maxW / img.width);
          const canvas = document.createElement('canvas');
          canvas.width = Math.round(img.width * scale);
          canvas.height = Math.round(img.height * scale);
          canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
          state.pendingPhotoDataUrl = canvas.toDataURL('image/jpeg', 0.72);
          const prev = $('#inspoPhotoPreview');
          prev.src = state.pendingPhotoDataUrl;
          prev.classList.remove('hidden');
        };
        img.src = ev.target.result;
      };
      reader.readAsDataURL(file);
    });

    $('#saveInspoBtn').addEventListener('click', async () => {
      const { nextAppt } = getNextAndPastAppointments();
      if (!nextAppt) return;
      const note = $('#inspoPhotoNote').value.trim();
      const patch = { photoNote: note };
      if (state.pendingPhotoDataUrl) patch.photoDataUrl = state.pendingPhotoDataUrl;
      await window.SalonService.updateAppointmentMeta(nextAppt.id, patch);
      if (!(window.APP_CONFIG && window.APP_CONFIG.SERVER_DRIVEN_PUSH)) {
        const gName = (state.guest && state.guest.name) || 'Vendég';
        window.SalonService.sendPushNotification({
          targetRole: 'admin',
          title: `📸 Inspiráció mentve: ${gName}`,
          body: note ? `Megjegyzés: ${note.slice(0, 120)}` : `${gName} inspirációs fotót csatolt a következő időpontjához.`,
          url: './admin.html#calendar'
        }).catch(() => {});
      }
      showToast('Inspirációs fotó és megjegyzés elmentve!');
      $('#photoDisclosure').classList.remove('open');
    });

    // Fejléc boríték gomb + iOS Messenger natív megnyitó
    const guestHdrChat = $('#guestHeaderChatBtn');
    if (guestHdrChat) {
      guestHdrChat.addEventListener('click', () => {
        switchTab('appointments');
        openGuestChat(true);
      });
    }
    document.addEventListener('click', (e) => {
      const mBtn = e.target.closest('#guestMessengerLink, [data-messenger-open]');
      if (mBtn) openMessengerSmart(e);
    });

    // Alkalmazáson belüli chat események
    const toggleChatBtn = $('#toggleGuestChatBtn');
    if (toggleChatBtn) {
      toggleChatBtn.addEventListener('click', () => openGuestChat(false));
    }

    let isGuestChatComposing = false;
    const resizeGuestChatInp = () => {
      if (isGuestChatComposing) return;
      const el = $('#guestChatInput');
      if (!el) return;
      const curH = el.offsetHeight;
      if (!el.value) {
        if (curH !== 46) el.style.height = '46px';
        return;
      }
      if (el.scrollHeight > curH + 2) {
        el.style.height = `${Math.min(120, el.scrollHeight)}px`;
      }
    };
    let guestSendBusy = false;
    const sendGuestMsg = async () => {
      if (guestSendBusy) return;
      const inp = $('#guestChatInput');
      const sendBtnEl = $('#guestChatSendBtn');
      const text = (inp.value || '').trim().slice(0, 500);
      if (!text || !state.guest) return;
      guestSendBusy = true;
      inp.value = '';
      inp.style.height = '46px';
      if (sendBtnEl) {
        sendBtnEl.disabled = true;
        sendBtnEl.textContent = '⏳...';
      }
      try {
        const sentObj = await window.SalonService.sendChatMessage(state.guestId, 'guest', text, state.guest.name);
        if (sentObj && sentObj._pushPromise) {
          const timeoutRace = new Promise((res) => setTimeout(() => res({ timeout: true }), 6500));
          await Promise.race([sentObj._pushPromise, timeoutRace]);
        }
        showToast('Üzenet és értesítés elküldve a fodrászodnak! 🔔');
      } finally {
        guestSendBusy = false;
        if (sendBtnEl) {
          sendBtnEl.disabled = false;
          sendBtnEl.textContent = 'Küldés';
        }
      }
    };
    const sendBtn = $('#guestChatSendBtn');
    if (sendBtn) sendBtn.addEventListener('click', sendGuestMsg);
    const chatInp = $('#guestChatInput');
    if (chatInp) {
      chatInp.addEventListener('compositionstart', () => { isGuestChatComposing = true; });
      chatInp.addEventListener('compositionend', () => {
        isGuestChatComposing = false;
        resizeGuestChatInp();
      });
      chatInp.addEventListener('input', resizeGuestChatInp);
      chatInp.addEventListener('keydown', (e) => {
        if (isGuestChatComposing || e.isComposing || e.keyCode === 229) return;
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          sendGuestMsg();
        }
      });
    }
    $$('#guestChatQuickChips [data-quick-msg]').forEach((chip) => {
      chip.addEventListener('click', () => {
        const inp = $('#guestChatInput');
        if (inp) {
          inp.value = chip.dataset.quickMsg;
          resizeGuestChatInp();
          inp.focus();
        }
      });
    });

    // VIP Villám beállítások
    $('#flashSubToggle').addEventListener('change', async (e) => {
      const enabled = e.target.checked;
      const patch = enabled ? { flashSubscribed: true } : { flashSubscribed: false, urgentEarlier: false };
      await window.SalonService.updateGuest(state.guestId, patch);
      if (enabled && state.guest && !(window.APP_CONFIG && window.APP_CONFIG.SERVER_DRIVEN_PUSH)) {
        window.SalonService.sendPushNotification({
          targetRole: 'admin',
          title: `⚡ Villám-időpontra feliratkozott: ${state.guest.name}`,
          body: `${state.guest.name} bekapcsolta a VIP Villám-időpont értesítéseket.`,
          url: './admin.html#flashsos'
        }).catch(() => {});
      }
      showToast(enabled ? 'Feliratkoztál a VIP Villám-időpontokra!' : 'Villám-riasztások kikapcsolva.');
    });

    $$('#flashPrefChips .chip').forEach((chip) => {
      chip.addEventListener('click', async () => {
        await window.SalonService.updateGuest(state.guestId, { flashPreference: chip.dataset.pref });
        showToast('Napszak preferencia elmentve.');
      });
    });

    $('#urgentEarlierToggle').addEventListener('change', async (e) => {
      const enabled = e.target.checked;
      await window.SalonService.updateGuest(state.guestId, { urgentEarlier: enabled });
      if (enabled && state.guest && !(window.APP_CONFIG && window.APP_CONFIG.SERVER_DRIVEN_PUSH)) {
        window.SalonService.sendPushNotification({
          targetRole: 'admin',
          title: `⚡ Sürgős villám-várólista: ${state.guest.name}`,
          body: `${state.guest.name} jelezte, hogy sürgősen hamarabb szeretne bejutni, ha felszabadul egy hely!`,
          url: './admin.html#flashsos'
        }).catch(() => {});
      }
      showToast('Sürgősségi jelzés frissítve.');
    });

    // SOS panel nyitás / zárás
    $('#sosToggleBtn').addEventListener('click', () => {
      $('#sosPanel').classList.toggle('hidden');
      if (!$('#sosPanel').classList.contains('hidden')) {
        $('#sosPanel').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    });

    $('#sosServiceSelect').addEventListener('change', updateSosCalculatedPrice);

    $$('#sosQuickInterval .chip').forEach((ch) => {
      ch.addEventListener('click', () => {
        state.sosQuick = state.sosQuick === ch.dataset.quick ? '' : ch.dataset.quick;
        $$('#sosQuickInterval .chip').forEach((b) => b.classList.toggle('selected', b.dataset.quick === state.sosQuick));
      });
    });

    $$('#sosDayChips .chip').forEach((ch) => {
      ch.addEventListener('click', () => {
        const day = ch.dataset.day;
        if (state.sosDays.has(day)) state.sosDays.delete(day);
        else state.sosDays.add(day);
        ch.classList.toggle('selected', state.sosDays.has(day));
      });
    });

    $('#sosSubmitBtn').addEventListener('click', async () => {
      const sel = $('#sosServiceSelect');
      const opt = sel.options[sel.selectedIndex];
      if (!opt) return;

      const parts = [];
      if (state.sosQuick) parts.push(state.sosQuick);
      if (state.sosDays.size) parts.push(Array.from(state.sosDays).join(', '));
      if (!parts.length) {
        showToast('Kérlek, válassz legalább egy időintervallumot vagy napot!');
        return;
      }
      if (!$('#sosAcceptCheckbox').checked) {
        showToast('A beküldéshez el kell fogadnod a 4-szeres árszorzó feltételeit.');
        return;
      }

      const basePrice = Number(opt.dataset.price || 0);
      const sosPrice = basePrice * (window.APP_CONFIG.SOS_MULTIPLIER || 4);

      await window.SalonService.createSosRequest({
        guestId: state.guestId,
        guestName: state.guest.name,
        gender: state.guest.gender,
        serviceName: opt.dataset.name,
        basePrice,
        sosPrice,
        intervalSummary: parts.join(' | '),
        note: $('#sosNoteInput').value.trim()
      });

      $('#sosPanel').classList.add('hidden');
      $('#sosAcceptCheckbox').checked = false;
      $('#sosNoteInput').value = '';
      state.sosQuick = '';
      state.sosDays.clear();
      $$('#sosQuickInterval .chip, #sosDayChips .chip').forEach((c) => c.classList.remove('selected'));
      showToast('SOS kérés elküldve!');
    });

    // Árlista tab váltó
    $('#priceTabCurrent').addEventListener('click', () => {
      state.pricingTab = 'current';
      renderPricing();
    });
    $('#priceTabUpcoming').addEventListener('click', () => {
      state.pricingTab = 'upcoming';
      renderPricing();
    });
  }

  // ---------------- ELSŐ LÉPÉS: TELEPÍTÉS -> ONBOARDING ----------------
  let installGateWired = false;
  function showInstallGateOrOnboarding() {
    const gate = $('#installGateOverlay');
    const isStandalone = window.PwaUX && window.PwaUX.isStandalone && window.PwaUX.isStandalone();
    const isMobileOrIos = window.PwaUX && ((window.PwaUX.isIOS && window.PwaUX.isIOS()) || (window.PwaUX.isMobile && window.PwaUX.isMobile()));

    // Ha már a Kezdőképernyőről (telepített appként) nyitotta meg, vagy asztali gép -> egyből belépés!
    if (!gate || isStandalone || !isMobileOrIos || sessionStorage.getItem('forfex_skip_install_gate') === '1') {
      setupOnboarding();
      return;
    }

    const bodyEl = $('#installGateBody');
    const titleEl = $('#installGateTitle');
    if (titleEl) titleEl.textContent = window.APP_CONFIG.SALON_NAME;

    const ua = navigator.userAgent || '';
    const isIos = /iphone|ipad|ipod/i.test(ua);
    const isIosChromeOrInApp = isIos && /crios|fxios|fban|fbav|instagram|line|messenger/i.test(ua);
    const isSamsung = /samsungbrowser/i.test(ua);
    const isAndroidInApp = !isIos && /fban|fbav|instagram|messenger|wv\)/i.test(ua);

    const renderGateContent = (installedNow) => {
      if (installedNow) {
        bodyEl.innerHTML = `
          <div class="card card-accent" style="margin-bottom:0;">
            <div class="card-eyebrow">✅ Sikeresen telepítve!</div>
            <p class="mt-1"><strong>Most zárd be ezt a böngésző ablakot</strong>, és nyisd meg a telefonod kezdőképernyőjén megjelent <strong>Forfex VIP</strong> ikonból!</p>
            <p class="small muted mt-1">Ott add majd meg a neved — így biztosan működni fognak az értesítések és nem duplázódik a profilod.</p>
          </div>`;
        return;
      }

      if (isIos) {
        bodyEl.innerHTML = `
          ${isIosChromeOrInApp ? `
            <div class="top-banner demo-banner" style="margin:0 0 12px;">
              <span><strong>⚠️ Fontos iPhone-on:</strong> Ezt a linket <strong>Safari böngészőben</strong> nyisd meg (jobb alul/felül iránytű vagy „Megnyitás Safariban”), mert csak Safariból lehet telepíteni!</span>
            </div>` : ''}
          <div class="ios-install-steps">
            <div class="ios-step"><strong>1.</strong> Koppints alul a Safari <strong>Megosztás (⬆️)</strong> gombra.</div>
            <div class="ios-step"><strong>2.</strong> Görgess le és válaszd a <strong>„Főképernyőhöz adás” (＋)</strong> opciót, majd jobb felül <strong>Hozzáadás</strong>.</div>
            <div class="ios-step"><strong>3.</strong> Zárd be a Safarit, és <strong>nyisd meg az új Forfex VIP ikonból</strong> — ott add meg a neved!</div>
          </div>
          <p class="small muted mt-2">💡 Miért fontos ez? iPhone-on csak a Főképernyőre telepített app tud emlékeztető értesítéseket küldeni, és így nem jön létre két külön profilod!</p>
        `;
        return;
      }

      const canNative = window.PwaUX && window.PwaUX.canNativeInstall && window.PwaUX.canNativeInstall();
      if (canNative) {
        bodyEl.innerHTML = `
          <button class="btn btn-primary btn-block" id="installGateNativeBtn" type="button">
            📲 Telepítés a kezdőképernyőre most
          </button>
          <p class="small muted mt-2">Telepítés után nyisd meg a telefonod kezdőképernyőjén megjelenő <strong>Forfex VIP</strong> ikonból, és ott add meg a neved!</p>
        `;
        const nativeBtn = $('#installGateNativeBtn');
        if (nativeBtn) {
          nativeBtn.addEventListener('click', async () => {
            const res = await window.PwaUX.triggerNativeInstall();
            if (res && res.ok) {
              renderGateContent(true);
            }
          });
        }
      } else {
        bodyEl.innerHTML = `
          ${isSamsung || isAndroidInApp ? `
            <div class="top-banner demo-banner" style="margin:0 0 12px;">
              <span><strong>💡 Android tipp:</strong> A biztos háttér-értesítésekhez <strong>Google Chrome-ban</strong> nyisd meg ezt az oldalt, majd onnan telepítsd!</span>
            </div>` : ''}
          <div class="ios-install-steps">
            <div class="ios-step"><strong>1.</strong> Koppints a böngésző jobb felső menüjére (<strong>⋮</strong>).</div>
            <div class="ios-step"><strong>2.</strong> Válaszd az <strong>„Alkalmazás telepítése”</strong> vagy <strong>„Hozzáadás a kezdőképernyőhöz”</strong> pontot.</div>
            <div class="ios-step"><strong>3.</strong> Nyisd meg az új <strong>Forfex VIP</strong> ikonból, és ott add meg a neved!</div>
          </div>
        `;
      }
    };

    renderGateContent(false);
    gate.classList.remove('hidden');

    if (!installGateWired) {
      installGateWired = true;
      const skipBtn = $('#skipInstallGateBtn');
      if (skipBtn) {
        skipBtn.addEventListener('click', () => {
          sessionStorage.setItem('forfex_skip_install_gate', '1');
          gate.classList.add('hidden');
          setupOnboarding();
        });
      }
      if (window.PwaUX && window.PwaUX.onInstallReady) {
        window.PwaUX.onInstallReady(() => {
          if (!gate.classList.contains('hidden')) renderGateContent(false);
        });
      }
      if (window.PwaUX && window.PwaUX.onAppInstalled) {
        window.PwaUX.onAppInstalled(() => {
          if (!gate.classList.contains('hidden')) renderGateContent(true);
        });
      }
    }
  }

  // ---------------- ONBOARDING ----------------
  let onboardingWired = false;
  function setupOnboarding() {
    let selectedTheme = 'male';
    const overlay = $('#onboardingOverlay');
    overlay.classList.remove('hidden');
    if (onboardingWired) return;
    onboardingWired = true;

    $$('#onboardingThemes .theme-card').forEach((card) => {
      card.addEventListener('click', () => {
        selectedTheme = card.dataset.themeChoice;
        applyTheme(selectedTheme);
        $$('#onboardingThemes .theme-card').forEach((c) =>
          c.classList.toggle('selected', c.dataset.themeChoice === selectedTheme)
        );
      });
    });

    let onboardingBusy = false;
    $('#onboardingSubmitBtn').addEventListener('click', async () => {
      if (onboardingBusy) return;
      const name = $('#onboardingName').value.trim();
      if (name.length < 2) {
        showToast('Kérlek, add meg a nevedet!');
        return;
      }
      const btn = $('#onboardingSubmitBtn');
      onboardingBusy = true;
      btn.disabled = true;
      btn.textContent = 'Belépés...';
      try {
        const created = await window.SalonService.createGuest({ name, theme: selectedTheme });
        state.guestId = created.id;
        localStorage.setItem(GUEST_ID_KEY, created.id);
        overlay.classList.add('hidden');
        startSubscriptions();
        showToast(
          created._reused
            ? `Üdv újra, ${created.name}! A meglévő profilod és időpontjaid betöltve. ✅`
            : `Üdvözlünk, ${created.name}!`
        );
      } finally {
        onboardingBusy = false;
        btn.disabled = false;
        btn.textContent = 'Belépés az alkalmazásba';
      }
    });
  }

  let unsubAppts = null;
  let subscribedFamilyKey = '';

  function ensureAppointmentsSubscription(familyMemberIds) {
    const ids = Array.from(
      new Set([state.guestId].concat(Array.isArray(familyMemberIds) ? familyMemberIds : []).filter(Boolean))
    ).sort();
    const key = ids.join('|');
    if (key === subscribedFamilyKey && unsubAppts) return;
    subscribedFamilyKey = key;
    if (typeof unsubAppts === 'function') {
      try { unsubAppts(); } catch (_) {}
    }
    unsubAppts = window.SalonService.subscribeGuestAppointments(
      state.guestId,
      (appts) => {
        state.appointments = appts;
        renderHome();
        renderGuestUrgentAlerts();
        maybeShowGuestEntryPopup();
      },
      ids
    );
  }

  // Belépéskor (push értesítésre koppintva) ÉS futás közben is felugró, leokézandó figyelmeztetés!
  function maybeShowGuestEntryPopup() {
    if (!window.PwaUX || !state.guest) return;
    if (document.getElementById('pwaAttentionOverlay')) return;

    const { nextAppt, allFuture } = getNextAndPastAppointments();

    // 1. Kézi emlékeztető visszaigazolás (reminderPending) -> kötelezően látható felugró ablak!
    const pendingRem = allFuture.find((a) => a.reminderPending && a.guestId === state.guestId);
    if (pendingRem) {
      const remKey = `rem_${pendingRem.id}_${pendingRem.reminderSentAt || '1'}`;
      if (sessionStorage.getItem('forfex_shown_rem_key') !== remKey) {
        sessionStorage.setItem('forfex_shown_rem_key', remKey);
        const dateLabel = `${formatHuDateFull(pendingRem.startIso)} (${formatHuTimeRange(pendingRem.startIso, pendingRem.endIso)})`;
        const msgBody = `${dateLabel}\n\n${pendingRem.reminderMessage || 'Kérlek, jelezd vissza, hogy számíthatok-e rád ezen az időponton!'}`;
        window.PwaUX.showAttentionAlert({
          title: '🔔 Emlékeztető a fodrászodtól!',
          body: msgBody,
          level: 'urgent',
          actionLabel: '✅ Igen, ott leszek!',
          onAction: async () => {
            await window.SalonService.respondAttendance(pendingRem.id, 'confirmed', state.guest.name, dateLabel);
            switchTab('home');
            showToast('Köszönjük! Visszaigazoltad, hogy ott leszel. ✅');
          },
          closeLabel: 'Részletek / Lemondás',
          onClose: () => {
            switchTab('home');
            const box = $('#guestReminderActionBox');
            if (box) box.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }
        });
        return;
      }
    }

    // 2. Olvasatlan üzenet a fodrásztól (unreadForGuest > 0) -> belépéskor is azonnal felugrik és le kell okézni / megnyitni!
    const unread = Number(state.guest.unreadForGuest) || 0;
    if (unread > 0) {
      const msgs = Array.isArray(state.guest.chatMessages) ? state.guest.chatMessages : [];
      const lastAdmin = msgs.slice().reverse().find((m) => m.sender === 'admin');
      const preview = (lastAdmin && lastAdmin.text) || state.guest.lastMessagePreview || 'Új üzeneted érkezett a fodrászodtól!';
      const msgKey = `msg_${(lastAdmin && lastAdmin.id) || state.guest.lastMessageAt || ''}_${unread}`;
      if (sessionStorage.getItem('forfex_shown_msg_key') !== msgKey) {
        sessionStorage.setItem('forfex_shown_msg_key', msgKey);
        window.PwaUX.showAttentionAlert({
          title: unread > 1 ? `💬 ${unread} új üzenet a fodrászodtól!` : '💬 Új üzenet a fodrászodtól!',
          body: `„${preview}”`,
          level: 'urgent',
          actionLabel: '💬 Megnyitás és válasz',
          onAction: () => {
            switchTab('appointments');
            openGuestChat(true);
            window.SalonService.markChatRead(state.guestId, 'guest');
            const inp = $('#guestChatInput');
            if (inp) setTimeout(() => inp.focus(), 180);
          },
          closeLabel: 'Rendben, elolvastam',
          onClose: () => {
            window.SalonService.markChatRead(state.guestId, 'guest');
          }
        });
        return;
      }
    }

    // 3. Automata 24 órás / 1 órás emlékeztető, új időpont vagy időpont-változás push-ra koppintva!
    const hash = String(window.location.hash || '').toLowerCase();
    if ((hash === '#reminder24' || hash === '#reminder1' || hash === '#changed' || hash === '#newappt') && nextAppt) {
      const dateLabel = `${formatHuDateFull(nextAppt.startIso)} (${formatHuTimeRange(nextAppt.startIso, nextAppt.endIso)})`;
      const hashTitle = hash === '#reminder1'
        ? '⏰ 1 óra múlva találkozunk!'
        : hash === '#changed'
          ? '📅 Változott az időpontod!'
          : hash === '#newappt'
            ? '📅 Új időpontod rögzítve!'
            : '✨ Holnap találkozunk!';
      const hashBody = hash === '#reminder1'
        ? `Következő időpontod:\n${dateLabel}\n\nMár nagyon várunk a szalonban!`
        : hash === '#changed'
          ? `Frissített következő időpontod:\n${dateLabel}`
          : hash === '#newappt'
            ? `Következő időpontod:\n${dateLabel}\n\nA Főoldalon egy koppintással a telefonod naptárába is mentheted!`
            : `Holnap ekkor várlak:\n${dateLabel}\n\nA Főoldalon beállíthatod a hangulatod és a kávédat is!`;
      try {
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
      } catch (_) {}
      window.PwaUX.showAttentionAlert({
        title: hashTitle,
        body: hashBody,
        level: 'normal',
        actionLabel: '📅 Időpontom megtekintése',
        onAction: () => switchTab('home'),
        closeLabel: 'Rendben, láttam'
      });
    }
  }

  function startSubscriptions() {
    ensureAppointmentsSubscription([state.guestId]);

    let guestLoaded = false;
    let prevUnreadForGuest = 0;
    let mergeRedirectBusy = false;
    window.SalonService.subscribeGuest(state.guestId, async (guest) => {
      if (!guest) {
        if (mergeRedirectBusy) return;
        mergeRedirectBusy = true;
        // Ha az Admin összevonta ezt az új eszközt a vendég meglévő VIP profiljával,
        // a guestSessions/{uid} már a régi profilra mutat -> automatikusan átváltunk rá!
        try {
          if (window.SalonService.getMyGuestSession) {
            const sess = await window.SalonService.getMyGuestSession();
            if (sess && sess.guestId && sess.guestId !== state.guestId) {
              localStorage.setItem(GUEST_ID_KEY, sess.guestId);
              sessionStorage.setItem('forfex_just_merged', '1');
              window.location.reload();
              return;
            }
          }
        } catch (_) {}
        localStorage.removeItem(GUEST_ID_KEY);
        setupOnboarding();
        return;
      }
      ensureAppointmentsSubscription(guest.familyMemberIds);
      const newUnread = Number(guest.unreadForGuest) || 0;
      const prevRoutineKey = state.guest ? JSON.stringify(state.guest.savedRoutine || null) + '|' + state.guest.theme : '';
      const nextRoutineKey = JSON.stringify(guest.savedRoutine || null) + '|' + guest.theme;
      state.guest = guest;
      // Ha új üzenet érkezett futás közben és épp a chat fülön ül, hanggal jelezünk; különben felugrik a kötelezően leokézandó ablak!
      if (guestLoaded && newUnread > prevUnreadForGuest && isAppointmentsTabActive() && window.PwaUX) {
        window.PwaUX.playTone('urgent');
        window.PwaUX.vibrate('urgent');
        window.SalonService.markChatRead(state.guestId, 'guest');
      } else {
        maybeShowGuestEntryPopup();
      }
      prevUnreadForGuest = newUnread;
      guestLoaded = true;
      // Eszköz/böngésző + kliens típus (Natív App vs PWA vs Böngésző) szinkronizálása
      if (window.SalonService && window.SalonService.detectDeviceLabel) {
        const curDev = window.SalonService.detectDeviceLabel();
        const curType = window.SalonService.detectClientType ? window.SalonService.detectClientType() : '';
        const syncSig = `${curDev}|${curType}`;
        if ((curDev && guest.deviceLabel !== curDev) || (curType && guest.clientType !== curType)) {
          if (sessionStorage.getItem('forfex_dev_synced') !== syncSig) {
            sessionStorage.setItem('forfex_dev_synced', syncSig);
            const patch = {};
            if (curDev) patch.deviceLabel = curDev;
            if (curType) patch.clientType = curType;
            window.SalonService.updateGuest(state.guestId, patch).catch(() => {});
          }
        }
      }
      applyTheme(guest.theme || localStorage.getItem(GUEST_THEME_KEY) || 'male');
      renderHome();
      if (prevRoutineKey !== nextRoutineKey) renderHaircare();
      renderAppointmentsTab();
    });

    window.SalonService.subscribeContactSettings((contact) => {
      state.contact = contact;
      renderGuestContactAndChat();
      renderHome();
    });

    window.SalonService.subscribePricing((pricing) => {
      state.pricing = pricing;
      renderPricing();
      populateSosServices();
      renderPriceChangeNotice();
    });

    if (window.SalonService.subscribeAnnouncement) {
      let annLoaded = false;
      let prevAnnId = '';
      window.SalonService.subscribeAnnouncement((ann) => {
        const nextId = ann && ann.active ? (ann.id || ann.createdAt || '') : '';
        if (annLoaded && nextId && nextId !== prevAnnId && window.PwaUX) {
          window.PwaUX.playTone(ann.level === 'urgent' ? 'urgent' : 'normal');
          window.PwaUX.vibrate(ann.level === 'urgent' ? 'urgent' : 'normal');
          showToast(`📢 Új szalon közlemény: ${ann.title || 'Fontos tájékoztató'}`);
        }
        prevAnnId = nextId;
        annLoaded = true;
        state.announcement = ann;
        renderGuestAnnouncement();
      });
    }

    let flashLoaded = false;
    let prevOpenFlashIds = new Set();
    window.SalonService.subscribeFlashSlots((slots) => {
      const openNow = slots.filter((s) => s.status === 'open');
      if (flashLoaded && window.PwaUX) {
        const brandNew = openNow.find((s) => !prevOpenFlashIds.has(s.id));
        if (brandNew) {
          window.PwaUX.showAttentionAlert({
            title: '⚡ Új VIP Villám-időpont!',
            body: brandNew.note || 'Most szabadult fel egy villám-időpont! Jelentkezz, amíg szabad!',
            level: 'urgent',
            actionLabel: 'Megnézem és jelentkezem',
            onAction: () => switchTab('appointments')
          });
        }
      }
      prevOpenFlashIds = new Set(openNow.map((s) => s.id));
      flashLoaded = true;
      state.flashSlots = slots;
      renderAppointmentsTab();
    });

    let sosLoaded = false;
    let prevSosStatus = {};
    window.SalonService.subscribeGuestSos(state.guestId, (reqs) => {
      if (sosLoaded && window.PwaUX) {
        reqs.forEach((r) => {
          const old = prevSosStatus[r.id];
          if (old && old !== r.status) {
            if (r.status === 'approved') {
              window.PwaUX.showAttentionAlert({
                title: '✅ SOS Kérésed Elfogadva!',
                body: `Kérlek, hívj a ${window.APP_CONFIG.SOS_PHONE_DISPLAY} számon a pontosításért!`,
                level: 'success',
                actionLabel: `📞 Hívás: ${window.APP_CONFIG.SOS_PHONE_DISPLAY}`,
                href: `tel:${window.APP_CONFIG.SOS_PHONE_RAW}`
              });
            } else if (r.status === 'rejected') {
              window.PwaUX.showAttentionAlert({
                title: 'SOS kérés válasza',
                body: 'Sajnos a megadott időintervallumban a körülmények most nem engedik, hogy megoldjam ezt az időpontot.',
                level: 'normal'
              });
            }
          }
        });
      }
      prevSosStatus = {};
      reqs.forEach((r) => { prevSosStatus[r.id] = r.status; });
      sosLoaded = true;
      state.sosRequests = reqs;
      renderAppointmentsTab();
    });

    // Push értesítés automatikus token-szinkron (Natív Android APK vs PWA böngésző)
    const setPushUI = state.updateGuestPushStatusUI || (() => {});
    const isNativeApp = window.SalonService.isNativeAndroidApp && window.SalonService.isNativeAndroidApp();
    const isSamsungBrowser = /samsungbrowser/i.test(navigator.userAgent || '');
    if (isNativeApp) {
      $('#pushBanner').classList.add('hidden');
      window.SalonService.syncPushTokenIfGranted('guest', state.guestId).then((r) => {
        if (r && r.ok) {
          setPushUI('Natív Android Push aktív ✅');
        } else {
          setPushUI((r && r.reason) || 'Koppints az értesítések engedélyezésére!');
        }
      });

      // Natív APK v1.4.0+ – 1 koppintásos akkumulátor-korlátozás feloldás (Samsung/Xiaomi mélyalvás ellen!)
      const nativeBridge = window.ForfexNative;
      if (nativeBridge && typeof nativeBridge.isBatteryOptimizationIgnored === 'function') {
        const refreshGuestBatteryUI = (ignored) => {
          const banner = $('#guestBatteryBanner');
          const statusEl = $('#guestBatteryStatusText');
          const modalBtn = $('#modalBatteryBtn');
          if (ignored) {
            if (banner) banner.classList.add('hidden');
            if (modalBtn) modalBtn.classList.add('hidden');
            if (statusEl) {
              statusEl.textContent = '🔋 Háttér-védelem: Nem korlátozott (soha nem alszik el) ✅';
              statusEl.classList.remove('hidden');
            }
          } else {
            if (banner) banner.classList.remove('hidden');
            if (modalBtn) modalBtn.classList.remove('hidden');
            if (statusEl) {
              statusEl.textContent = '🔋 Háttér-védelem: Korlátozott – koppints a feloldáshoz!';
              statusEl.classList.remove('hidden');
            }
          }
        };
        const askBattery = () => {
          try {
            nativeBridge.requestIgnoreBatteryOptimization();
          } catch (_) {}
        };
        const b1 = $('#enableBatteryBtn');
        const b2 = $('#modalBatteryBtn');
        if (b1 && !b1.dataset.bound) { b1.dataset.bound = '1'; b1.addEventListener('click', askBattery); }
        if (b2 && !b2.dataset.bound) { b2.dataset.bound = '1'; b2.addEventListener('click', askBattery); }
        window.__forfexBatteryStatusChanged = (ok) => {
          refreshGuestBatteryUI(!!ok);
          if (ok) showToast('🔋 Szuper! A telefonod többé nem altatja el az értesítéseket! ✅');
        };
        try {
          refreshGuestBatteryUI(!!nativeBridge.isBatteryOptimizationIgnored());
        } catch (_) {}
      }

      // Régi natív Android APK (< v1.4.0) frissítés jelzése:
      // Csak v1.3.0+ esetén mutatjuk a felső sávot (azok már a végleges kulccsal vannak aláírva -> simán ráfrissíthetők!).
      // A dec. 10. előtti (<= 1.2.x) APK-knál csak a Beállításokban jelenik meg, hogy senki ne ütközzön kulcs-hibába váratlanul.
      const latestCode = Number(window.APP_CONFIG && window.APP_CONFIG.LATEST_APK_VERSION_CODE) || 6;
      const appVerStr = (nativeBridge && typeof nativeBridge.getAppVersion === 'function')
        ? String(nativeBridge.getAppVersion() || '')
        : '';
      const isSignedReleaseEra = /^1\.([3-9]|\d{2,})\./.test(appVerStr) || /^[2-9]\./.test(appVerStr);
      const currentCode = nativeBridge && typeof nativeBridge.getAppVersionCode === 'function'
        ? Number(nativeBridge.getAppVersionCode() || 0)
        : (nativeBridge && typeof nativeBridge.isBatteryOptimizationIgnored === 'function' ? latestCode : 5);
      if (currentCode < latestCode) {
        const dismissKey = `forfex_guest_apk_dismiss_v${latestCode}`;
        const updBanner = $('#guestApkUpdateBanner');
        const updBtn = $('#guestApkUpdateBtn');
        const disBtn = $('#dismissGuestApkUpdateBtn');
        const modalUpdBtn = $('#modalApkUpdateBtn');
        const openApkUpdate = () => {
          const url = (window.APP_CONFIG && window.APP_CONFIG.GUEST_APK_URL) || 'https://github.com/levipaszi/szalon-app/releases/latest/download/ForfexVIP.apk';
          window.open(url, '_blank');
        };
        if (updBtn && !updBtn.dataset.bound) { updBtn.dataset.bound = '1'; updBtn.addEventListener('click', openApkUpdate); }
        if (modalUpdBtn) {
          modalUpdBtn.classList.remove('hidden');
          if (!isSignedReleaseEra) {
            modalUpdBtn.textContent = '🔄 Új verzió (v1.4.0 – régi app letörlése után telepíthető)';
          }
          if (!modalUpdBtn.dataset.bound) { modalUpdBtn.dataset.bound = '1'; modalUpdBtn.addEventListener('click', openApkUpdate); }
        }
        if (disBtn && !disBtn.dataset.bound) {
          disBtn.dataset.bound = '1';
          disBtn.addEventListener('click', () => {
            localStorage.setItem(dismissKey, '1');
            if (updBanner) updBanner.classList.add('hidden');
          });
        }
        if (updBanner && isSignedReleaseEra && !localStorage.getItem(dismissKey)) {
          updBanner.classList.remove('hidden');
        }
      }
    } else if (typeof Notification !== 'undefined') {
      if (Notification.permission === 'granted') {
        $('#pushBanner').classList.add('hidden');
        window.SalonService.syncPushTokenIfGranted('guest', state.guestId).then((r) => {
          if (r && r.ok) {
            setPushUI('Aktív ezen a telefonon ✅');
          } else {
            const msg = isSamsungBrowser
              ? 'Samsung böngészőben akadozhat – nyisd meg Chrome-ból, vagy koppints az engedélyezésre!'
              : (r && r.reason) || 'Koppints az engedélyezésre!';
            setPushUI(msg);
          }
        });
      } else if (Notification.permission === 'default') {
        $('#pushBanner').classList.remove('hidden');
        setPushUI('Még nincs bekapcsolva');
      } else {
        const pb = $('#pushBanner');
        pb.innerHTML = isSamsungBrowser
          ? '<span><strong>⚠️ Értesítések tiltva:</strong> Samsung böngészőben kapcsold be itt: Menü (☰) → Beállítások → Webhelyek → Értesítések (vagy használd Chrome-ból!).</span>'
          : '<span><strong>⚠️ Értesítések tiltva:</strong> A böngésző/telefon beállításaiban engedélyezd az értesítéseket a Forfex VIP-nek!</span>';
        pb.classList.remove('hidden');
        setPushUI('Tiltva a böngésző beállításaiban ⚠️');
      }
    } else if (/iphone|ipad|ipod/i.test(navigator.userAgent)) {
      const pb = $('#pushBanner');
      pb.innerHTML = '<span><strong>📲 iPhone tipp:</strong> A háttér értesítésekhez előbb add hozzá az appot a Főképernyőhöz (Megosztás ⬆️ → Főképernyőhöz adás ＋), és onnan nyisd meg!</span>';
      pb.classList.remove('hidden');
      setPushUI('iPhone-on a Főképernyő ikonból indítva működik');
    }

    const triggerBackgroundCalendarSync = () => {
      if (!window.SalonService.isAppsScriptConfigured()) return;
      const lastSyncKey = 'forfex_last_cal_sync_v1';
      const lastSync = Number(localStorage.getItem(lastSyncKey) || 0);
      // 5 mp-es védelemmel villámgyors 180 napos szinkront futtatunk, így az újonnan beírt időpont azonnal megjelenik!
      if (Date.now() - lastSync > 5 * 1000) {
        localStorage.setItem(lastSyncKey, String(Date.now()));
        window.SalonService.triggerCalendarSync({ fast: true });
      }
    };

    // Ha a vendég visszatér az appba, frissítsük a naptárat és szükség esetén a tokent is
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        triggerBackgroundCalendarSync();
        if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
          const lastTok = Number(sessionStorage.getItem('forfex_tok_sync_ts') || 0);
          if (Date.now() - lastTok > 30 * 60 * 1000) {
            sessionStorage.setItem('forfex_tok_sync_ts', String(Date.now()));
            window.SalonService.syncPushTokenIfGranted('guest', state.guestId);
          }
        }
      }
    });

    // Induláskor is gyors háttér-szinkron
    triggerBackgroundCalendarSync();
  }

  // ---------------- INDÍTÁS ----------------
  async function bootstrap() {
    $('#salonBrandTitle').textContent = window.APP_CONFIG.SALON_NAME;
    $('#onboardingTitle').textContent = window.APP_CONFIG.SALON_NAME;

    const savedTheme = localStorage.getItem(GUEST_THEME_KEY);
    if (savedTheme) applyTheme(savedTheme);

    if ('serviceWorker' in navigator) {
      const isNativeAndroid =
        !!(window.ForfexNative && window.ForfexNative.isNativeAndroid && window.ForfexNative.isNativeAndroid()) ||
        /ForfexNativeAndroid/i.test(navigator.userAgent || '');
      if (isNativeAndroid) {
        // Natív Android APK-ban NEM használunk böngészős Service Workert (a Push natívan jön),
        // a régi SW-ket kitakarítjuk, hogy Samsung WebView-ban soha ne ragadjon be hibás CSS/JS gyorsítótár!
        navigator.serviceWorker.getRegistrations().then((regs) => {
          regs.forEach((r) => r.unregister().catch(() => {}));
        }).catch(() => {});
        if (window.caches && caches.keys) {
          caches.keys().then((ks) => ks.forEach((k) => caches.delete(k).catch(() => {}))).catch(() => {});
        }
        // GitHub Pages 10 perces HTTP cache (max-age=600) megkerülése natív WebView-ban
        const checkNativeHtmlUpdate = () => {
          const curScript = document.querySelector('script[src*="js/guest.js?v="]');
          const curMatch = curScript && curScript.getAttribute('src').match(/\?v=(\d+)/);
          const curVer = curMatch ? curMatch[1] : '';
          if (!curVer) return;
          fetch(`./index.html?_chk=${Date.now()}`, { cache: 'no-store' })
            .then((r) => (r.ok ? r.text() : ''))
            .then((html) => {
              const m = html && html.match(/js\/guest\.js\?v=(\d+)/);
              const nextVer = m ? m[1] : '';
              if (nextVer && nextVer !== curVer && sessionStorage.getItem('forfex_native_reloaded_v') !== nextVer) {
                const activeTag = (document.activeElement && document.activeElement.tagName || '').toUpperCase();
                if (activeTag === 'INPUT' || activeTag === 'TEXTAREA') return;
                sessionStorage.setItem('forfex_native_reloaded_v', nextVer);
                const u = new URL(window.location.href);
                u.searchParams.set('_v', nextVer);
                window.location.replace(u.toString());
              }
            })
            .catch(() => {});
        };
        setTimeout(checkNativeHtmlUpdate, 1200);
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') checkNativeHtmlUpdate();
        });
      } else {
        const hadController = !!navigator.serviceWorker.controller;
        let swReloading = false;
        navigator.serviceWorker.addEventListener('controllerchange', () => {
          if (!hadController || swReloading) return;
          const activeTag = (document.activeElement && document.activeElement.tagName || '').toUpperCase();
          if (activeTag === 'INPUT' || activeTag === 'TEXTAREA') return;
          swReloading = true;
          window.location.reload();
        });
        navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then((reg) => {
          document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') {
              const lastUpd = Number(sessionStorage.getItem('forfex_sw_upd_ts') || 0);
              if (Date.now() - lastUpd > 10 * 60 * 1000) {
                sessionStorage.setItem('forfex_sw_upd_ts', String(Date.now()));
                reg.update().catch(() => {});
              }
            }
          });
        }).catch(() => {});
      }
    }

    const { demoMode } = await window.SalonService.init();
    if (demoMode) $('#demoBanner').classList.remove('hidden');

    if (window.PwaUX) {
      window.PwaUX.initInstallPrompt({
        role: 'guest',
        containerId: 'guestInstallBanner',
        headerBtnId: 'guestInstallHeaderBtn'
      });
    }

    window.SalonService.onForegroundPush(({ title, body }) => {
      if (window.PwaUX) {
        const isUrgent = /sos|villám|változott|1 óra|válasz|üzenet/i.test(`${title} ${body}`);
        window.PwaUX.showAttentionAlert({
          title,
          body,
          level: isUrgent ? 'urgent' : 'normal',
          actionLabel: /sos|villám|válasz|üzenet/i.test(`${title} ${body}`) ? 'Megnyitás most' : '',
          onAction: () => {
            switchTab('appointments');
            if (/válasz|üzenet/i.test(`${title} ${body}`)) openGuestChat(true);
          }
        });
      } else {
        showToast(`${title}${body ? ' – ' + body : ''}`);
      }
    });

    setupDisclosures();
    bindEvents();

    const handleGuestBackStep = () => {
      // 1. Nyitott Stílus/Profil modál bezárása
      if (!$('#themeModal').classList.contains('hidden')) {
        $('#themeModal').classList.add('hidden');
        return true;
      }
      // 2. Nyitott SOS űrlap bezárása
      const sosPanel = $('#sosPanel');
      if (sosPanel && !sosPanel.classList.contains('hidden')) {
        sosPanel.classList.add('hidden');
        return true;
      }
      // 4. Hajápolási varázslóban 1 lépést vissza
      const activeSec = document.querySelector('.tab-section.active');
      if (activeSec && activeSec.id === 'tab-haircare' && state.wizard.active) {
        if (state.wizard.step > 0) state.wizard.step--;
        else state.wizard.active = false;
        renderHaircare();
        return true;
      }
      // 5. Ha másik fülön vagyunk -> vissza a Főoldalra
      if (activeSec && activeSec.id !== 'tab-home') {
        switchTab('home');
        return true;
      }
      return false;
    };

    window.__forfexNativeBack = handleGuestBackStep;

    if (window.PwaUX && window.PwaUX.initBackHandler) {
      window.PwaUX.initBackHandler({
        onBack: handleGuestBackStep,
        onExitHint: (msg) => showToast(msg)
      });
    }

    const applyGuestHashRoute = () => {
      const h = String(window.location.hash || '').toLowerCase();
      if (h === '#appointments' || h === '#chat') {
        switchTab('appointments');
        if (h === '#chat') openGuestChat(true);
      } else if (h === '#reminder' || h === '#reminder24' || h === '#reminder1' || h === '#changed' || h === '#newappt') {
        switchTab('home');
        maybeShowGuestEntryPopup();
      }
    };
    applyGuestHashRoute();
    window.addEventListener('hashchange', applyGuestHashRoute);

    if (!demoMode) {
      await window.SalonService.ensureGuestAuth();
    }

    if (!state.guestId) {
      // Ha még nincs helyi guestId (vagy törlődött), ellenőrizzük, hátha ehhez az eszközhöz már van összevont session!
      if (!demoMode && window.SalonService.getMyGuestSession) {
        const sess = await window.SalonService.getMyGuestSession();
        if (sess && sess.guestId) {
          state.guestId = sess.guestId;
          localStorage.setItem(GUEST_ID_KEY, sess.guestId);
        }
      }
    }

    if (!state.guestId) {
      showInstallGateOrOnboarding();
    } else {
      if (!demoMode) {
        const claimRes = await window.SalonService.claimGuestSession(state.guestId);
        if (claimRes && (claimRes.missing || claimRes.mismatch) && window.SalonService.getMyGuestSession) {
          const sess = await window.SalonService.getMyGuestSession();
          if (sess && sess.guestId && sess.guestId !== state.guestId) {
            state.guestId = sess.guestId;
            localStorage.setItem(GUEST_ID_KEY, sess.guestId);
            await window.SalonService.claimGuestSession(state.guestId);
            sessionStorage.setItem('forfex_just_merged', '1');
          }
        }
      }
      // Azonnali feliratkozás (offline Firestore cache-ből 10ms alatt rajzol!)
      startSubscriptions();
      if (sessionStorage.getItem('forfex_just_merged') === '1') {
        sessionStorage.removeItem('forfex_just_merged');
        showToast('✅ Fiókod összekapcsolva a meglévő VIP profiloddal és időpontjaiddal!');
      }
    }
  }

  document.addEventListener('DOMContentLoaded', bootstrap);
})();

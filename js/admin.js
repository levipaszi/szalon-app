/* ==========================================================================
   Atelier Szalon – Admin PWA Vezérlőpult Logika (js/admin.js)
   ========================================================================== */

(function () {
  'use strict';

  const SESSION_UNLOCK_KEY = 'atelier_admin_unlocked_v1';
  const BIO_CRED_KEY = 'forfex_admin_bio_cred_v1';
  const PIN_CACHE_KEY = 'forfex_admin_pin_cache_v1';

  const state = {
    adminConfig: { pinHash: '' },
    pinMode: 'login', // 'setup1' | 'setup2' | 'login'
    pinBuffer: '',
    pinFirstEntry: '',
    calFilter: 'today',
    guests: [],
    appointments: [],
    sosRequests: [],
    flashSlots: [],
    pricing: JSON.parse(JSON.stringify(window.APP_CONFIG.DEFAULT_PRICING)),
    pricingEditTab: 'current',
    reminderTarget: null,
    activeChatGuestId: null,
    msgSearchQuery: '',
    guestSearchQuery: '',
    familySearchQuery: '',
    selectedFamilyIds: new Set(),
    openGuestIds: new Set(),
    contact: {
      phoneRaw: window.APP_CONFIG.SOS_PHONE_RAW,
      phoneDisplay: window.APP_CONFIG.SOS_PHONE_DISPLAY,
      messengerHandle: '',
      messengerNumericId: ''
    },
    announcement: null,
    annLevel: 'urgent'
  };

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  // Mobil billentyűzet-védelem: ha a felhasználó épp egy mezőben gépel, a háttér Firestore-frissítés
  // NEM írja felül az adott szekció DOM-ját, csak a fókusz elhagyása után (így soha nem ugrik el a billentyűzet!)
  const deferredRenders = {
    pending: false,
    allGuests: false,
    family: false,
    inbox: false
  };

  function isFocusInside(el) {
    if (!el || !document.activeElement) return false;
    const tag = (document.activeElement.tagName || '').toUpperCase();
    return (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') && el.contains(document.activeElement);
  }

  let focusFlushTimer = null;
  document.addEventListener('focusout', () => {
    clearTimeout(focusFlushTimer);
    // 350ms késleltetés, hogy a "Párosítás" / "Mentés" gomb kattintása biztosan lefusson még a DOM frissítése előtt!
    focusFlushTimer = setTimeout(() => {
      if (deferredRenders.inbox && !isFocusInside($('#adminMessagesInbox'))) {
        deferredRenders.inbox = false;
        renderMessagesInbox();
      }
      if (deferredRenders.family && !isFocusInside($('#adminFamilyGroups'))) {
        deferredRenders.family = false;
        renderFamilyGroups();
      }
      if (
        (deferredRenders.pending && !isFocusInside($('#adminPendingGuests'))) ||
        (deferredRenders.allGuests && !isFocusInside($('#adminAllGuests')))
      ) {
        deferredRenders.pending = false;
        deferredRenders.allGuests = false;
        renderGuests();
      }
    }, 350);
  });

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

  function formatHuf(amount) {
    return `${Number(amount || 0).toLocaleString('hu-HU')} Ft`;
  }

  function formatHuDateFull(iso) {
    const d = new Date(iso);
    return d.toLocaleDateString('hu-HU', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      weekday: 'short'
    });
  }

  function formatTimeRange(startIso, endIso) {
    const f = (dt) => new Date(dt).toLocaleTimeString('hu-HU', { hour: '2-digit', minute: '2-digit' });
    return `${f(startIso)} – ${f(endIso)}`;
  }

  function isSameDay(a, b) {
    return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  }

  function guestMap() {
    const m = {};
    state.guests.forEach((g) => { m[g.id] = g; });
    return m;
  }

  function guestInitials(name) {
    const parts = String(name || '?').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return '?';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  // ---------------- BIOMETRIKUS AZONOSÍTÁS (WebAuthn: Face ID / Ujjlenyomat) ----------------
  function bufToB64Url(buf) {
    const bytes = new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function b64UrlToBuf(str) {
    const pad = '='.repeat((4 - (str.length % 4)) % 4);
    const b64 = (str + pad).replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function hasNativeBiometricBridge() {
    return !!(
      window.ForfexNative &&
      typeof window.ForfexNative.isBiometricAvailable === 'function' &&
      typeof window.ForfexNative.authenticateBiometric === 'function'
    );
  }

  function runNativeBiometricPrompt(title, subtitle) {
    return new Promise((resolve) => {
      let settled = false;
      const done = (ok, message) => {
        if (settled) return;
        settled = true;
        window.__forfexBiometricResult = null;
        resolve({ ok: !!ok, message: String(message || '') });
      };
      window.__forfexBiometricResult = (ok, msg) => done(ok, msg);
      try {
        window.ForfexNative.authenticateBiometric(String(title || 'Forfex Admin belépés'), String(subtitle || 'Használd az ujjlenyomatodat vagy arcfelismerésedet'));
      } catch (err) {
        done(false, String(err));
      }
      setTimeout(() => done(false, 'Időtúllépés'), 65000);
    });
  }

  async function isBiometricsSupported() {
    if (hasNativeBiometricBridge()) {
      try {
        return !!window.ForfexNative.isBiometricAvailable();
      } catch (_) {
        return false;
      }
    }
    try {
      return !!(
        window.PublicKeyCredential &&
        typeof PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable === 'function' &&
        (await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable())
      );
    } catch (_) {
      return false;
    }
  }

  function hasSavedBiometric() {
    return !!localStorage.getItem(BIO_CRED_KEY);
  }

  async function updateBioSettingsUI() {
    const statusEl = $('#adminBioStatusText');
    const enableBtn = $('#enableBioBtn');
    const disableBtn = $('#disableBioBtn');
    if (!statusEl) return;

    const isNative = !!(window.SalonService && window.SalonService.isNativeAndroidApp && window.SalonService.isNativeAndroidApp());
    if (isNative && !hasNativeBiometricBridge()) {
      statusEl.textContent = 'Frissítsd a Forfex Admin Android alkalmazást (v1.1.0), hogy ujjlenyomattal is be tudj lépni!';
      if (enableBtn) enableBtn.classList.add('hidden');
      if (disableBtn) disableBtn.classList.add('hidden');
      return;
    }

    if (enableBtn) enableBtn.classList.remove('hidden');
    const supported = await isBiometricsSupported();
    if (!supported) {
      statusEl.textContent = 'Ezen az eszközön próbáld meg a gombbal — ha van beállított ujjlenyomat/Face ID, fel fogja ajánlani.';
      if (enableBtn) enableBtn.disabled = false;
      if (disableBtn) disableBtn.classList.toggle('hidden', !hasSavedBiometric());
      return;
    }

    if (hasSavedBiometric()) {
      statusEl.textContent = 'Aktív ezen az eszközön! A következő belépésnél ujjlenyomattal / Face ID-val is feloldhatod az Admin appot. ✅';
      if (enableBtn) {
        enableBtn.disabled = false;
        enableBtn.textContent = '🔄 Biometrikus kulcs újrarögzítése';
      }
      if (disableBtn) disableBtn.classList.remove('hidden');
    } else {
      statusEl.textContent = 'Támogatott! Kapcsold be, hogy PIN helyett ujjlenyomattal vagy arcfelismeréssel is beléphess.';
      if (enableBtn) {
        enableBtn.disabled = false;
        enableBtn.textContent = '👆 Biometrikus belépés bekapcsolása ezen az eszközön';
      }
      if (disableBtn) disableBtn.classList.add('hidden');
    }
  }

  async function registerBiometrics() {
    const statusEl = $('#adminBioStatusText');

    // Natív Android APK: közvetlen rendszer-ujjlenyomat / arcfelismerés (BiometricPrompt)
    if (hasNativeBiometricBridge()) {
      if (!window.ForfexNative.isBiometricAvailable()) {
        const msg = 'Nincs beállított ujjlenyomat vagy arcfelismerés ezen a telefonon.';
        if (statusEl) statusEl.textContent = msg;
        showToast(msg);
        return;
      }
      if (statusEl) statusEl.textContent = '⏳ Ujjlenyomat / arcfelismerés ellenőrzése...';
      const res = await runNativeBiometricPrompt(
        'Biometrikus belépés bekapcsolása',
        'Igazold magad ujjlenyomattal vagy arcfelismeréssel'
      );
      if (res.ok) {
        localStorage.setItem(BIO_CRED_KEY, 'native_android_bio_v1');
        await updateBioSettingsUI();
        showToast('Natív ujjlenyomat belépés sikeresen bekapcsolva! ✅');
      } else {
        if (statusEl) statusEl.textContent = res.message ? `Megszakítva: ${res.message}` : 'Biometrikus beállítás megszakítva.';
        showToast('Biometrikus beállítás megszakítva.');
      }
      return;
    }

    if (!window.PublicKeyCredential || !navigator.credentials || !navigator.credentials.create) {
      const msg = 'Ez a böngésző nem támogatja a WebAuthn biometriát.';
      if (statusEl) statusEl.textContent = msg;
      showToast(msg);
      return;
    }

    // FONTOS: Semmilyen await NEM lehet a navigator.credentials.create() előtt,
    // különben Android/iOS elveszíti a felhasználói kattintás-jogosultságot!
    const challenge = new Uint8Array(32);
    const userId = new Uint8Array(16);
    window.crypto.getRandomValues(challenge);
    window.crypto.getRandomValues(userId);

    if (statusEl) statusEl.textContent = '⏳ Ujjlenyomat / Face ID ablak megnyitása...';

    try {
      let cred = null;
      try {
        cred = await navigator.credentials.create({
          publicKey: {
            challenge,
            rp: { name: 'Forfex Admin' },
            user: { id: userId, name: 'forfex-admin', displayName: 'Forfex Admin' },
            pubKeyCredParams: [
              { alg: -7, type: 'public-key' },
              { alg: -257, type: 'public-key' }
            ],
            authenticatorSelection: {
              authenticatorAttachment: 'platform',
              residentKey: 'preferred',
              requireResidentKey: false,
              userVerification: 'required'
            },
            attestation: 'none',
            timeout: 60000
          }
        });
      } catch (firstErr) {
        // Fallback: ha a platform-kényszerítés elakadna, engedjük a telefon alapértelmezett képernyőzár-azonosítóját
        if (firstErr && firstErr.name === 'NotAllowedError') throw firstErr;
        cred = await navigator.credentials.create({
          publicKey: {
            challenge,
            rp: { name: 'Forfex Admin' },
            user: { id: userId, name: 'forfex-admin', displayName: 'Forfex Admin' },
            pubKeyCredParams: [
              { alg: -7, type: 'public-key' },
              { alg: -257, type: 'public-key' }
            ],
            authenticatorSelection: {
              userVerification: 'preferred'
            },
            attestation: 'none',
            timeout: 60000
          }
        });
      }

      if (cred && cred.rawId) {
        localStorage.setItem(BIO_CRED_KEY, bufToB64Url(cred.rawId));
        await updateBioSettingsUI();
        showToast('Biometrikus belépés sikeresen bekapcsolva! ✅');
      } else {
        if (statusEl) statusEl.textContent = 'Nem érkezett vissza azonosító kulcs a készüléktől.';
      }
    } catch (err) {
      const detail = err ? `${err.name || 'Hiba'}: ${err.message || ''}` : 'Ismeretlen hiba';
      if (err && err.name === 'NotAllowedError') {
        if (statusEl) statusEl.textContent = 'Megszakítva vagy nincs beállítva képernyőzár / ujjlenyomat a telefonon.';
        showToast('Biometrikus regisztráció megszakítva.');
      } else {
        if (statusEl) statusEl.textContent = `Nem sikerült (${detail})`;
        showToast('Nem sikerült a biometria beállítása.');
      }
    }
  }

  async function loginWithBiometrics(isAutoAttempt) {
    const saved = localStorage.getItem(BIO_CRED_KEY);
    if (!saved) return false;

    if (hasNativeBiometricBridge()) {
      if (!window.ForfexNative.isBiometricAvailable()) return false;
      const res = await runNativeBiometricPrompt(
        'Forfex Admin belépés',
        'Használd az ujjlenyomatodat vagy arcfelismerésedet'
      );
      if (res.ok) {
        sessionStorage.setItem(SESSION_UNLOCK_KEY, '1');
        $('#pinOverlay').classList.add('hidden');
        startAdminSubscriptions();
        showToast('Sikeres biometrikus belépés! ✅');
        return true;
      }
      if (!isAutoAttempt) {
        $('#pinError').textContent = 'A biometrikus azonosítás megszakadt – használd a PIN-kódot vagy koppints újra a gombra.';
      }
      return false;
    }

    if (!navigator.credentials || !navigator.credentials.get) return false;

    const challenge = new Uint8Array(32);
    window.crypto.getRandomValues(challenge);

    try {
      const assertion = await navigator.credentials.get({
        publicKey: {
          challenge,
          allowCredentials: [
            { id: b64UrlToBuf(saved), type: 'public-key', transports: ['internal'] }
          ],
          userVerification: 'required',
          timeout: 60000
        }
      });
      if (assertion) {
        sessionStorage.setItem(SESSION_UNLOCK_KEY, '1');
        $('#pinOverlay').classList.add('hidden');
        startAdminSubscriptions();
        showToast('Sikeres biometrikus belépés! ✅');
        return true;
      }
    } catch (err) {
      if (!isAutoAttempt) {
        $('#pinError').textContent = 'A biometrikus azonosítás megszakadt – használd a PIN-kódot vagy koppints újra a gombra.';
      }
    }
    return false;
  }

  // ---------------- PIN KEZELÉS ----------------
  function renderPinDots() {
    const count = Math.max(4, Math.min(6, state.pinBuffer.length || 4));
    const total = state.pinBuffer.length > 4 ? 6 : 4;
    let html = '';
    for (let i = 0; i < Math.max(total, count); i++) {
      html += `<span class="pin-dot ${i < state.pinBuffer.length ? 'filled' : ''}"></span>`;
    }
    $('#pinDots').innerHTML = html;
  }

  function configurePinScreen() {
    state.pinBuffer = '';
    $('#pinError').textContent = '';

    const bioWrap = $('#bioLoginWrap');
    if (!state.adminConfig.pinHash) {
      state.pinMode = 'setup1';
      $('#pinTitle').textContent = 'Admin PIN-kód létrehozása';
      $('#pinSubtitle').textContent = 'Első belépés: adj meg egy 4–6 számjegyű saját PIN-kódot, majd nyomd meg az OK gombot.';
      if (bioWrap) bioWrap.classList.add('hidden');
    } else {
      state.pinMode = 'login';
      $('#pinTitle').textContent = 'Admin belépés';
      $('#pinSubtitle').textContent = hasSavedBiometric()
        ? 'Lépj be ujjlenyomattal / Face ID-val, vagy írd be a PIN-kódodat.'
        : 'Írd be a 4–6 számjegyű Admin PIN-kódodat, majd nyomd meg az OK gombot.';
      if (bioWrap) bioWrap.classList.toggle('hidden', !hasSavedBiometric());
    }
    renderPinDots();
    $('#pinOverlay').classList.remove('hidden');

    if (state.pinMode === 'login' && hasSavedBiometric()) {
      setTimeout(() => loginWithBiometrics(true), 250);
    }
  }

  async function handlePinSubmit() {
    const pin = state.pinBuffer;
    if (pin.length < 4 || pin.length > 6) {
      $('#pinError').textContent = 'A PIN-kód 4–6 számjegy hosszú legyen.';
      return;
    }

    if (state.pinMode === 'setup1') {
      state.pinFirstEntry = pin;
      state.pinBuffer = '';
      state.pinMode = 'setup2';
      $('#pinTitle').textContent = 'PIN-kód megerősítése';
      $('#pinSubtitle').textContent = 'Írd be még egyszer ugyanazt a PIN-kódot a megerősítéshez.';
      $('#pinError').textContent = '';
      renderPinDots();
      return;
    }

    if (state.pinMode === 'setup2') {
      if (pin !== state.pinFirstEntry) {
        $('#pinError').textContent = 'A két PIN-kód nem egyezik! Próbáld újra.';
        state.pinFirstEntry = '';
        state.pinBuffer = '';
        state.pinMode = 'setup1';
        $('#pinTitle').textContent = 'Admin PIN-kód létrehozása';
        $('#pinSubtitle').textContent = 'Add meg újra a 4–6 számjegyű PIN-kódot.';
        renderPinDots();
        return;
      }
      const hash = await window.SalonService.hashPin(pin);
      await window.SalonService.saveAdminPinHash(hash);
      state.adminConfig.pinHash = hash;
      localStorage.setItem(PIN_CACHE_KEY, hash);
      sessionStorage.setItem(SESSION_UNLOCK_KEY, '1');
      $('#pinOverlay').classList.add('hidden');
      showToast('Admin PIN-kód elmentve!');
      startAdminSubscriptions();
      return;
    }

    // Login ellenőrzés
    const hash = await window.SalonService.hashPin(pin);
    if (hash === state.adminConfig.pinHash) {
      sessionStorage.setItem(SESSION_UNLOCK_KEY, '1');
      $('#pinOverlay').classList.add('hidden');
      startAdminSubscriptions();
    } else {
      $('#pinError').textContent = 'Hibás PIN-kód!';
      state.pinBuffer = '';
      renderPinDots();
    }
  }

  function setupPinPad() {
    $$('#pinPad .pin-key').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.key;
        if (key === 'clear') {
          state.pinBuffer = state.pinBuffer.slice(0, -1);
          renderPinDots();
        } else if (key === 'ok') {
          handlePinSubmit();
        } else if (state.pinBuffer.length < 6) {
          state.pinBuffer += key;
          $('#pinError').textContent = '';
          renderPinDots();
        }
      });
    });
  }

  // ---------------- 1. NAPTÁR & NAPI LISTA ----------------
  function renderCalendar() {
    const container = $('#adminCalendarList');
    const now = new Date();
    const gMap = guestMap();

    const future = state.appointments
      .filter((a) => new Date(a.endIso || a.startIso) >= now)
      .sort((a, b) => new Date(a.startIso) - new Date(b.startIso));

    let filtered = future;
    if (state.calFilter === 'today') {
      filtered = future.filter((a) => isSameDay(new Date(a.startIso), now));
    } else if (state.calFilter === 'upcoming') {
      const in14 = new Date(now.getTime() + 14 * 86400000);
      filtered = future.filter((a) => new Date(a.startIso) <= in14);
    }

    if (!filtered.length) {
      container.innerHTML = `
        <div class="card">
          <p class="muted">Nincs megjeleníthető időpont ebben a nézetben (${state.calFilter === 'today' ? 'Mai nap' : 'Közelgő'}).</p>
        </div>`;
      return;
    }

    const totalMin = filtered.reduce((acc, a) => acc + (Number(a.durationMin) || 60), 0);
    const hrs = Math.floor(totalMin / 60);
    const mins = totalMin % 60;
    const durSummary = hrs > 0 ? `${hrs} óra${mins ? ' ' + mins + ' perc' : ''}` : `${mins} perc`;
    const filterTitle = state.calFilter === 'today' ? 'Ma' : state.calFilter === 'upcoming' ? 'Következő 14 nap' : 'Összes jövőbeli';
    const summaryStrip = `
      <div class="admin-day-summary">
        <span><strong>${filterTitle}:</strong> ${filtered.length} időpont</span>
        <span>${durSummary}</span>
      </div>`;

    container.innerHTML =
      summaryStrip +
      filtered
        .map((appt) => {
          const g = gMap[appt.guestId] || {};
          const displayName = g.name || appt.title || 'Vendég';
          const isMale = g.gender === 'male';
          const avatarCls = isMale ? 'avatar-male' : 'avatar-female';

          const lateBadge = appt.lateNotice
            ? `<span class="badge badge-danger">⏱️ +10 perc késés</span>
               <button class="btn btn-sm btn-ghost" style="min-height:26px;padding:2px 8px;font-size:0.74rem;" type="button" data-dismiss-late="${appt.id}">✕</button>`
            : '';

          const rsvpBadge = appt.attendanceStatus === 'confirmed'
            ? `<span class="badge badge-success">✓ Ott lesz</span>`
            : appt.attendanceStatus === 'cancelled'
              ? `<span class="badge badge-danger">✕ Lemondta</span>${!appt.attendanceAlertDismissed ? `<button class="btn btn-sm btn-ghost" style="min-height:26px;padding:2px 8px;font-size:0.74rem;" type="button" data-dismiss-rsvp="${appt.id}">✕</button>` : ''}`
              : appt.reminderPending
                ? `<span class="badge badge-accent">Visszajelzésre vár</span>`
                : '';

          const photoBlock = appt.photoDataUrl || appt.photoNote
            ? `
              <div class="disclosure mt-2" id="adminPhoto_${appt.id}">
                <button class="disclosure-trigger" type="button" data-disclosure="adminPhoto_${appt.id}">
                  <span>📸 Inspirációs fotó / megjegyzés</span>
                  <span class="disclosure-chevron">▾</span>
                </button>
                <div class="disclosure-body">
                  ${
                    appt.photoDataUrl
                      ? `
                        <img class="photo-preview photo-preview-clickable" src="${appt.photoDataUrl}" alt="Inspiráció" data-zoom-photo="${appt.id}" title="Koppints a nagyításhoz" />
                        <div class="row-gap mt-2">
                          <button class="btn btn-secondary btn-sm" style="flex:1;" type="button" data-zoom-photo="${appt.id}">🔍 Belenagyítás</button>
                          <button class="btn btn-primary btn-sm" style="flex:1;" type="button" data-download-photo="${appt.id}">⬇ Letöltés</button>
                        </div>`
                      : ''
                  }
                  ${appt.photoNote ? `<p class="small mt-2">${esc(appt.photoNote)}</p>` : ''}
                </div>
              </div>`
            : '';

          return `
            <div class="card admin-cal-card">
              <div class="admin-cal-top">
                <div>
                  <div class="admin-cal-time">${esc(formatTimeRange(appt.startIso, appt.endIso))}</div>
                  <div class="admin-cal-date">${esc(formatHuDateFull(appt.startIso))}</div>
                </div>
                <div class="row-gap" style="justify-content:flex-end;">
                  <span class="badge">${appt.durationMin || 60} perc</span>
                  ${lateBadge}
                  ${rsvpBadge}
                </div>
              </div>

              <div class="admin-cal-guest-row">
                <span class="avatar-dot ${avatarCls}">${esc(guestInitials(displayName))}</span>
                <div style="min-width:0;flex:1;">
                  <div class="admin-cal-guest-name">${esc(displayName)}</div>
                  ${appt.title && appt.title !== displayName ? `<div class="small muted">${esc(appt.title)}</div>` : ''}
                </div>
              </div>

              <div class="admin-checkin-strip">
                <span class="checkin-pill ${appt.mood ? 'is-set' : ''}">💬 ${esc(appt.mood || 'Nincs hangulat')}</span>
                <span class="checkin-pill ${appt.drink ? 'is-set' : ''}">☕ ${esc(appt.drink || 'Nincs frissítő')}</span>
              </div>

              ${photoBlock}

              <div class="row-gap mt-2">
                <button class="btn btn-secondary btn-sm" style="flex:1;min-height:42px;" type="button" data-open-reminder="${appt.id}">
                  🔔 Emlékeztető
                </button>
                <button class="btn btn-primary btn-sm" style="flex:1;min-height:42px;" type="button" data-cal-chat="${appt.guestId}">
                  💬 Üzenet
                </button>
              </div>
            </div>`;
        })
        .join('');

    $$('[data-cal-chat]').forEach((btn) => {
      btn.addEventListener('click', () => openAdminChat(btn.dataset.calChat));
    });

    $$('[data-zoom-photo]').forEach((el) => {
      el.addEventListener('click', () => {
        const appt = state.appointments.find((a) => a.id === el.dataset.zoomPhoto);
        if (!appt || !appt.photoDataUrl) return;
        const g = gMap[appt.guestId] || {};
        openPhotoLightbox({
          dataUrl: appt.photoDataUrl,
          guestName: g.name || appt.title || 'Vendég',
          dateLabel: `${formatHuDateFull(appt.startIso)} · ${formatTimeRange(appt.startIso, appt.endIso)}`,
          note: appt.photoNote || '',
          filename: buildPhotoFilename(g.name || 'vendeg', appt.startIso)
        });
      });
    });

    $$('[data-download-photo]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const appt = state.appointments.find((a) => a.id === btn.dataset.downloadPhoto);
        if (!appt || !appt.photoDataUrl) return;
        const g = gMap[appt.guestId] || {};
        saveDataUrlImage(appt.photoDataUrl, buildPhotoFilename(g.name || 'vendeg', appt.startIso));
      });
    });

    $$('[data-dismiss-late]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await window.SalonService.dismissLateNotice(btn.dataset.dismissLate);
        showToast('10 perces késés jelzés törölve.');
      });
    });

    $$('[data-dismiss-rsvp]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await window.SalonService.dismissAttendanceAlert(btn.dataset.dismissRsvp);
        showToast('Lemondás jelzés eltávolítva.');
      });
    });

    $$('[data-open-reminder]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const appt = state.appointments.find((a) => a.id === btn.dataset.openReminder);
        if (!appt) return;
        const g = gMap[appt.guestId] || {};
        state.reminderTarget = { appt, guest: g };
        $('#reminderTargetInfo').textContent = `${g.name || appt.title} – ${formatHuDateFull(appt.startIso)} (${formatTimeRange(appt.startIso, appt.endIso)})`;
        $('#reminderCustomMsg').value = '';
        $('#reminderModal').classList.remove('hidden');
      });
    });
  }

  // ---------------- 2. VILLÁM & SOS ----------------
  function renderFlashAndSos() {
    const sosList = $('#adminSosList');
    const pendingSos = state.sosRequests.filter((r) => r.status === 'pending');
    const historySos = state.sosRequests.filter((r) => r.status !== 'pending').slice(0, 25);
    renderAdminUrgentAlerts();

    let sosHtml = '';
    if (pendingSos.length) {
      sosHtml += pendingSos
        .map(
          (req) => `
          <div class="card" style="border:1.5px solid rgba(220,38,38,0.55);background:linear-gradient(155deg,var(--surface),rgba(220,38,38,0.08));">
            <div class="row-between">
              <span class="badge badge-danger">🚨 ÚJ SOS KÉRÉS (4x ár)</span>
              <div class="row-gap">
                <span class="badge ${req.gender === 'male' ? 'badge-male' : 'badge-female'}">${req.gender === 'male' ? 'Férfi' : 'Női'}</span>
                <button class="btn btn-sm btn-ghost" style="min-height:32px;padding:4px 8px;" type="button" data-delete-sos="${req.id}" title="SOS kérés törlése">🗑</button>
              </div>
            </div>
            <h3 class="mt-1">${esc(req.guestName)}</h3>
            <p class="mt-1"><strong>${esc(req.serviceName)}</strong> · <span style="color:#EF4444;font-weight:700;">${formatHuf(req.sosPrice)}</span></p>
            <p class="small muted mt-1"><strong>Időintervallum:</strong> ${esc(req.intervalSummary)}</p>
            ${req.note ? `<p class="small mt-1">„${esc(req.note)}”</p>` : ''}
            <div class="row-gap mt-2">
              <button class="btn btn-success" type="button" style="flex:1;" data-sos-decide="approved" data-sos-id="${req.id}" data-sos-guest="${req.guestId}">
                ✓ Elfogadás (Hívás küldése)
              </button>
              <button class="btn btn-secondary" type="button" style="flex:1;" data-sos-decide="rejected" data-sos-id="${req.id}" data-sos-guest="${req.guestId}">
                ✕ Elutasítás
              </button>
            </div>
          </div>`
        )
        .join('');
    } else {
      sosHtml += `
        <div class="card">
          <div class="card-eyebrow">SOS Vészhelyzeti kérések</div>
          <p class="muted small">Jelenleg nincs függőben lévő 4x-es SOS kérés.</p>
        </div>`;
    }

    if (historySos.length) {
      sosHtml += `
        <div class="disclosure open" id="sosHistoryDisc" style="margin-bottom:16px;">
          <button class="disclosure-trigger" type="button" data-disclosure="sosHistoryDisc">
            <span>Korábbi SOS döntések (${historySos.length})</span>
            <span class="disclosure-chevron">▾</span>
          </button>
          <div class="disclosure-body">
            ${historySos
              .map(
                (r) => `
                <div class="appt-list-item">
                  <div style="min-width:0;flex:1;">
                    <div style="font-weight:600;font-size:0.9rem;">${esc(r.guestName)} – ${esc(r.serviceName)}</div>
                    <div class="small muted">${esc(r.intervalSummary)} · ${formatHuf(r.sosPrice)}</div>
                  </div>
                  <div class="row-gap" style="flex-shrink:0;">
                    <span class="badge ${r.status === 'approved' ? 'badge-success' : ''}">${r.status === 'approved' ? 'Elfogadva' : 'Elutasítva'}</span>
                    <button class="btn btn-sm btn-ghost" style="min-height:34px;padding:4px 8px;" type="button" data-delete-sos="${r.id}" title="Törlés">🗑</button>
                  </div>
                </div>`
              )
              .join('')}
            <button class="btn btn-ghost btn-sm btn-block mt-2" id="clearAllResolvedSosBtn" type="button">
              🗑 Összes lezárt SOS törlése
            </button>
          </div>
        </div>`;
    }
    sosList.innerHTML = sosHtml;

    $$('[data-sos-decide]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const decision = btn.dataset.sosDecide;
        await window.SalonService.respondSosRequest(btn.dataset.sosId, decision, btn.dataset.sosGuest);
        showToast(
          decision === 'approved'
            ? 'SOS kérés elfogadva! A vendég megkapta a telefonszámodat push-ban.'
            : 'SOS kérés elutasítva, az asszertív válasz elküldve.'
        );
      });
    });

    $$('[data-delete-sos]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!window.confirm('Biztosan törlöd ezt az SOS bejegyzést?')) return;
        await window.SalonService.deleteSosRequest(btn.dataset.deleteSos);
        showToast('SOS bejegyzés törölve!');
      });
    });

    const clearAllSosBtn = $('#clearAllResolvedSosBtn');
    if (clearAllSosBtn) {
      clearAllSosBtn.addEventListener('click', async () => {
        if (!window.confirm(`Biztosan törlöd mind a(z) ${historySos.length} lezárt SOS bejegyzést?`)) return;
        await Promise.all(historySos.map((r) => window.SalonService.deleteSosRequest(r.id)));
        showToast('Összes lezárt SOS törölve!');
      });
    }

    // Villám-időpontra váró (feliratkozott) vendégek listája
    renderFlashWaitlist();

    // Villám-időpontok és jelentkezők
    const flashList = $('#adminFlashSlotsList');
    if (!state.flashSlots.length) {
      flashList.innerHTML = '';
      return;
    }

    flashList.innerHTML = state.flashSlots
      .slice(0, 8)
      .map((slot) => {
        const applicants = Object.values(slot.applicants || {});
        const dateText = isNaN(Date.parse(slot.dateLabel))
          ? slot.dateLabel
          : `${formatHuDateFull(slot.dateLabel)} · ${new Date(slot.dateLabel).toLocaleTimeString('hu-HU', { hour: '2-digit', minute: '2-digit' })}`;

        const appRows = !applicants.length
          ? `<p class="small muted mt-1">Még nincs jelentkező erre az időpontra.</p>`
          : applicants
              .map((a) => {
                const isWinner = slot.winnerGuestId === a.guestId;
                return `
                  <div class="appt-list-item mt-1">
                    <div>
                      <div style="font-weight:600;">
                        ${esc(a.guestName)}
                        ${a.urgentEarlier ? '<span class="badge badge-danger" style="margin-left:6px;">Sürgős!</span>' : ''}
                      </div>
                      <div class="small muted">${a.gender === 'male' ? 'Férfi' : 'Női'}</div>
                    </div>
                    ${
                      slot.status === 'open'
                        ? `<button class="btn btn-sm btn-primary" type="button" data-approve-flash="${slot.id}" data-winner="${a.guestId}">Kiválasztás</button>`
                        : isWinner
                          ? `<span class="badge badge-success">✓ Nyertes</span>`
                          : `<span class="badge">Elutasítva</span>`
                    }
                  </div>`;
              })
              .join('');

        return `
          <div class="card">
            <div class="row-between">
              <span class="card-eyebrow">${slot.status === 'open' ? '⚡ Aktív Villám-időpont' : 'Lezárt Villám-időpont'}</span>
              <div class="row-gap">
                <span class="badge">${slot.durationMin} perc</span>
                <button class="btn btn-sm btn-ghost" type="button" data-delete-flash="${slot.id}" title="Villám-időpont törlése">🗑 Törlés</button>
              </div>
            </div>
            <h3 class="mt-1">${esc(dateText)}</h3>
            ${slot.note ? `<p class="small muted">${esc(slot.note)}</p>` : ''}
            <div class="mt-2">${appRows}</div>
          </div>`;
      })
      .join('');

    $$('[data-approve-flash]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const slot = state.flashSlots.find((s) => s.id === btn.dataset.approveFlash);
        if (!slot) return;
        const allIds = Object.keys(slot.applicants || {});
        await window.SalonService.approveFlashApplicant(slot.id, btn.dataset.winner, allIds);
        showToast('Vendég kiválasztva! A többi jelentkező kedves értesítést kapott.');
      });
    });

    $$('[data-delete-flash]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const sid = btn.dataset.deleteFlash;
        if (!window.confirm('Biztosan törlöd ezt a villám-időpont értesítést?')) return;
        await window.SalonService.deleteFlashSlot(sid);
        showToast('Villám-időpont törölve!');
      });
    });
  }

  function renderFlashWaitlist() {
    const el = $('#adminFlashWaitlist');
    if (!el) return;

    const waiting = state.guests
      .filter((g) => g.flashSubscribed === true)
      .sort((a, b) => {
        if (!!a.urgentEarlier !== !!b.urgentEarlier) return a.urgentEarlier ? -1 : 1;
        return (a.name || '').localeCompare(b.name || '', 'hu');
      });

    const prefLabel = (p) => {
      if (p === 'morning') return '☀️ Délelőtt';
      if (p === 'afternoon') return '🌤 Délután';
      return '🕐 Bármikor';
    };

    const rowsHtml = !waiting.length
      ? '<p class="small muted mt-1">Jelenleg egyetlen vendég sincs feliratkozva a VIP Villám-időpontokra.</p>'
      : waiting
          .map((g) => {
            const tokenCount = Array.from(new Set([g.fcmToken].concat(Array.isArray(g.fcmTokens) ? g.fcmTokens : []).filter(Boolean))).length;
            return `
              <div class="appt-list-item mt-1" style="${g.urgentEarlier ? 'border-color:#EF4444;background:rgba(220,38,38,0.08);' : ''}">
                <div style="min-width:0;flex:1;">
                  <div class="row-gap">
                    <strong>${esc(g.name)}</strong>
                    <span class="badge ${g.gender === 'male' ? 'badge-male' : 'badge-female'}">${g.gender === 'male' ? 'Férfi' : 'Női'}</span>
                    ${g.urgentEarlier ? '<span class="badge badge-danger">🔥 Sürgős</span>' : ''}
                  </div>
                  <div class="small muted" style="margin-top:3px;">
                    ${prefLabel(g.flashPreference)} · ⏱ ${Number(g.serviceDuration) || 60} perc · ${tokenCount > 0 ? '🔔 Push aktív' : '🔕 Nincs push'}
                  </div>
                </div>
                <div class="row-gap" style="flex-shrink:0;">
                  <button class="btn btn-sm btn-secondary" type="button" data-waitlist-chat="${g.id}" title="Üzenet írása">💬</button>
                  <button class="btn btn-sm btn-ghost" type="button" data-waitlist-remove="${g.id}" data-waitlist-name="${esc(g.name)}" title="Levétel a várólistáról">✕</button>
                </div>
              </div>`;
          })
          .join('');

    el.innerHTML = `
      <div class="card">
        <div class="row-between">
          <span class="card-eyebrow">⚡ Villám-időpontra várók</span>
          <span class="badge badge-accent">${waiting.length} fő</span>
        </div>
        <h2 class="card-title">Feliratkozott vendégek (várólista)</h2>
        <p class="small muted mt-1">Csak azok látszanak itt, akiknél jelenleg aktív a Villám-riasztás (a sürgősek elöl). A ✕ gombbal bármikor leveheted őket.</p>
        <div class="mt-2">${rowsHtml}</div>
      </div>`;

    $$('[data-waitlist-chat]').forEach((btn) => {
      btn.addEventListener('click', () => openAdminChat(btn.dataset.waitlistChat));
    });

    $$('[data-waitlist-remove]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const gid = btn.dataset.waitlistRemove;
        const gname = btn.dataset.waitlistName || 'a vendéget';
        if (!window.confirm(`Biztosan leveszed ${gname} nevét a Villám várólistáról?`)) return;
        await window.SalonService.updateGuest(gid, { flashSubscribed: false, urgentEarlier: false });
        showToast(`${gname} levéve a Villám várólistáról.`);
      });
    });
  }

  // ---------------- 3. ÜZENETEK (INBOX) & VENDÉGEK ----------------
  function normSearch(str) {
    return String(str || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim();
  }

  function guestMatchesMessageSearch(g, qNorm) {
    if (!qNorm) return true;
    if (normSearch(g.name).includes(qNorm)) return true;
    if (normSearch(g.calendarKeyword).includes(qNorm)) return true;
    if (normSearch(g.lastMessagePreview).includes(qNorm)) return true;
    if (Array.isArray(g.chatMessages)) {
      return g.chatMessages.some((m) => normSearch(m.text).includes(qNorm));
    }
    return false;
  }

  function guestMatchesProfileSearch(g, qNorm) {
    if (!qNorm) return true;
    if (normSearch(g.name).includes(qNorm)) return true;
    if (normSearch(g.calendarKeyword).includes(qNorm)) return true;
    return false;
  }

  function isAnnouncementCurrentlyActive(ann) {
    if (!ann || !ann.active || !ann.message) return false;
    if (ann.expiresDate) {
      const exp = new Date(`${ann.expiresDate}T23:59:59`);
      if (!Number.isNaN(exp.getTime()) && Date.now() > exp.getTime()) return false;
    }
    return true;
  }

  function renderAdminAnnouncementStatus() {
    const badge = $('#adminAnnActiveBadge');
    const summary = $('#adminAnnActiveSummary');
    if (!badge || !summary) return;
    const ann = state.announcement;
    if (!isAnnouncementCurrentlyActive(ann)) {
      badge.classList.add('hidden');
      summary.classList.add('hidden');
      summary.innerHTML = '';
      return;
    }
    badge.classList.remove('hidden');
    badge.className = ann.level === 'urgent' ? 'badge badge-danger' : 'badge badge-success';
    badge.textContent = ann.level === 'urgent' ? '🚨 Aktív sürgős' : '📢 Aktív';

    const expTxt = ann.expiresDate ? ` · Eltűnik: ${ann.expiresDate}` : '';
    summary.classList.remove('hidden');
    summary.innerHTML = `
      <div style="padding:12px;border-radius:12px;border:1.5px solid ${ann.level === 'urgent' ? 'rgba(239,68,68,0.55)' : 'var(--border-strong)'};background:${ann.level === 'urgent' ? 'rgba(220,38,38,0.1)' : 'var(--bg-elevated)'};">
        <div class="row-between">
          <strong>${ann.level === 'urgent' ? '🚨' : '📢'} ${esc(ann.title || 'Szalon közlemény')}</strong>
          <button class="btn btn-ghost btn-sm" id="clearActiveAnnBtn" type="button" style="min-height:30px;padding:4px 10px;">🗑 Levétel</button>
        </div>
        <p class="small mt-1" style="white-space:pre-wrap;margin-bottom:4px;">${esc(ann.message)}</p>
        <div class="small muted">Jelenleg látható minden vendég főoldalán${esc(expTxt)}</div>
      </div>`;
    const clrBtn = $('#clearActiveAnnBtn');
    if (clrBtn) {
      clrBtn.addEventListener('click', async () => {
        if (!window.confirm('Leveszed az aktív közleményt a vendégek főoldaláról?')) return;
        await window.SalonService.clearAnnouncement();
        showToast('Közlemény levéve a vendégek főoldaláról.');
      });
    }
  }

  function renderMessagesInbox() {
    const inboxEl = $('#adminMessagesInbox');
    if (!inboxEl) return;
    if (isFocusInside(inboxEl)) {
      deferredRenders.inbox = true;
      return;
    }
    deferredRenders.inbox = false;

    const qNorm = normSearch(state.msgSearchQuery);
    const matchingGuests = state.guests.filter((g) => guestMatchesMessageSearch(g, qNorm));

    const sortedAll = matchingGuests.slice().sort((a, b) => (a.name || '').localeCompare(b.name || '', 'hu'));
    const allWithChats = state.guests.filter(
      (g) => (Array.isArray(g.chatMessages) && g.chatMessages.length > 0) || Number(g.unreadForAdmin) > 0
    );
    const withChats = allWithChats
      .filter((g) => guestMatchesMessageSearch(g, qNorm))
      .sort((a, b) => {
        const ua = Number(a.unreadForAdmin) || 0;
        const ub = Number(b.unreadForAdmin) || 0;
        if (ua !== ub) return ub - ua;
        return new Date(b.lastMessageAt || 0) - new Date(a.lastMessageAt || 0);
      });

    const totalUnread = allWithChats.reduce((sum, g) => sum + (Number(g.unreadForAdmin) || 0), 0);
    const hdrCount = $('#adminHeaderChatCount');
    const hdrBtn = $('#adminHeaderChatBtn');
    if (hdrCount) hdrCount.textContent = String(totalUnread);
    if (hdrBtn) {
      hdrBtn.style.borderColor = totalUnread > 0 ? '#EF4444' : '';
      hdrBtn.style.background = totalUnread > 0 ? 'rgba(220, 38, 38, 0.22)' : '';
    }

    const startNewBlock = sortedAll.length
      ? `
        <div class="row-gap mt-2">
          <select class="select" id="newChatGuestSelect" style="flex:1;">
            <option value="">Válassz vendéget új beszélgetéshez (${sortedAll.length})...</option>
            ${sortedAll.map((g) => `<option value="${g.id}">${esc(g.name)}</option>`).join('')}
          </select>
          <button class="btn btn-primary btn-sm" id="startNewChatBtn" type="button">💬 Írás</button>
        </div>`
      : `<p class="small muted mt-1">${qNorm ? 'Nincs a keresésnek megfelelő vendég.' : 'Még nincs regisztrált vendég.'}</p>`;

    const listBlock = !withChats.length
      ? `<p class="small muted mt-2">${qNorm ? 'Nincs a keresésnek megfelelő beszélgetés.' : 'Még nincs beérkező üzenet. A fenti listából bármelyik vendéggel kezdeményezhetsz beszélgetést!'}</p>`
      : withChats
          .map((g) => {
            const unread = Number(g.unreadForAdmin) || 0;
            const msgs = Array.isArray(g.chatMessages) ? g.chatMessages : [];
            const lastMsg = msgs.length ? msgs[msgs.length - 1] : null;
            const lastFromAdmin = lastMsg && lastMsg.sender === 'admin';
            const guestSeenLast = Boolean(
              lastFromAdmin && (
                (g.guestReadAt && lastMsg.createdAt && new Date(g.guestReadAt).getTime() >= new Date(lastMsg.createdAt).getTime()) ||
                Number(g.unreadForGuest) === 0
              )
            );
            const seenBadge = !unread && lastFromAdmin
              ? (guestSeenLast
                  ? '<span class="micro-badge micro-badge-ok" title="A vendég elolvasta az üzenetedet">✓✓ Látta</span>'
                  : '<span class="micro-badge" title="Még nem nyitotta meg a vendég">✓ Elküldve</span>')
              : '';
            const timeStr = g.lastMessageAt
              ? new Date(g.lastMessageAt).toLocaleString('hu-HU', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
              : '';
            const avCls = g.gender === 'male' ? 'avatar-male' : 'avatar-female';
            return `
              <div class="inbox-row ${unread > 0 ? 'is-unread' : ''}" data-inbox-open="${g.id}">
                <span class="avatar-dot ${avCls}">${esc(guestInitials(g.name))}</span>
                <div style="min-width:0;flex:1;">
                  <div class="row-between" style="gap:6px;">
                    <strong style="font-size:0.95rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(g.name)}</strong>
                    ${timeStr ? `<span class="small muted" style="font-size:0.74rem;flex-shrink:0;">${esc(timeStr)}</span>` : ''}
                  </div>
                  <div class="row-between" style="gap:8px;margin-top:3px;">
                    <span class="small muted" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
                      ${esc(g.lastMessagePreview || 'Üzenet megnyitása...')}
                    </span>
                    ${unread > 0 ? `<span class="micro-badge micro-badge-danger" style="flex-shrink:0;">${unread} új</span>` : seenBadge}
                  </div>
                </div>
              </div>`;
          })
          .join('');

    inboxEl.innerHTML = `
      <div class="card card-accent">
        <div class="row-between">
          <span class="card-eyebrow">💬 Üzenetek Központ</span>
          ${totalUnread > 0 ? `<span class="badge badge-danger">${totalUnread} olvasatlan</span>` : `<span class="badge">${withChats.length} beszélgetés</span>`}
        </div>
        <h2 class="card-title">Beszélgetések &amp; Új üzenet</h2>
        ${startNewBlock}
        <div class="mt-2">${listBlock}</div>
      </div>
    `;

    const startBtn = $('#startNewChatBtn');
    if (startBtn) {
      startBtn.addEventListener('click', () => {
        const gid = $('#newChatGuestSelect').value;
        if (!gid) {
          showToast('Válassz ki egy vendéget a listából!');
          return;
        }
        openAdminChat(gid);
      });
    }

    $$('[data-inbox-open]').forEach((btn) => {
      btn.addEventListener('click', () => openAdminChat(btn.dataset.inboxOpen));
    });
  }

  function renderMsgSearchQuickResults() {
    const resEl = $('#adminMsgSearchResults');
    if (!resEl) return;
    const qNorm = normSearch(state.msgSearchQuery);
    if (!qNorm) {
      resEl.classList.add('hidden');
      resEl.innerHTML = '';
      return;
    }
    const matches = state.guests
      .filter((g) => guestMatchesMessageSearch(g, qNorm))
      .sort((a, b) => (a.name || '').localeCompare(b.name || '', 'hu'));

    resEl.classList.remove('hidden');
    if (!matches.length) {
      resEl.innerHTML = `<div class="card" style="padding:14px;"><p class="small muted">Nincs találat erre: „${esc(state.msgSearchQuery)}”</p></div>`;
      return;
    }

    resEl.innerHTML = `
      <div class="card card-accent" style="padding:14px;">
        <div class="card-eyebrow">Gyors találatok (${matches.length})</div>
        ${matches
          .map((g) => {
            const unread = Number(g.unreadForAdmin) || 0;
            const msgCount = Array.isArray(g.chatMessages) ? g.chatMessages.length : 0;
            return `
              <div class="appt-list-item mt-1">
                <div style="min-width:0;flex:1;">
                  <div class="row-gap">
                    <strong>${esc(g.name)}</strong>
                    <span class="badge ${g.gender === 'male' ? 'badge-male' : 'badge-female'}">${g.gender === 'male' ? 'Férfi' : 'Női'}</span>
                    ${unread > 0 ? `<span class="badge badge-danger">${unread} új</span>` : ''}
                  </div>
                  <div class="small muted" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:2px;">
                    ${g.lastMessagePreview ? esc(g.lastMessagePreview) : msgCount ? `${msgCount} üzenet` : 'Nincs még üzenet – koppints a 💬 gombra!'}
                  </div>
                </div>
                <button class="btn btn-sm btn-primary" type="button" data-quick-chat="${g.id}">💬 Üzenet</button>
              </div>`;
          })
          .join('')}
      </div>
    `;

    $$('[data-quick-chat]').forEach((btn) => {
      btn.addEventListener('click', () => openAdminChat(btn.dataset.quickChat));
    });
  }

  function renderFamilyGroups(forceFromInput) {
    const el = $('#adminFamilyGroups');
    if (!el) return;
    if (!forceFromInput && isFocusInside(el)) {
      deferredRenders.family = true;
      return;
    }
    deferredRenders.family = false;

    // Meglévő családi csoportok kigyűjtése
    const groupsMap = {};
    state.guests.forEach((g) => {
      if (g.familyGroupId) {
        if (!groupsMap[g.familyGroupId]) {
          groupsMap[g.familyGroupId] = {
            id: g.familyGroupId,
            name: g.familyGroupName || 'Családi csoport',
            members: []
          };
        }
        groupsMap[g.familyGroupId].members.push(g);
      }
    });
    const groups = Object.values(groupsMap);
    const allSorted = state.guests.slice().sort((a, b) => (a.name || '').localeCompare(b.name || '', 'hu'));
    const famQ = normSearch(state.familySearchQuery);
    const filteredForPicker = famQ
      ? allSorted.filter((g) => normSearch(g.name).includes(famQ) || normSearch(g.calendarKeyword).includes(famQ))
      : allSorted;
    const wasOpen = el.querySelector('#familyGroupDisc') && el.querySelector('#familyGroupDisc').classList.contains('open');

    const selectedGuests = allSorted.filter((g) => state.selectedFamilyIds.has(g.id));
    const selectedSummaryHtml = selectedGuests.length
      ? `
        <div class="chip-row mt-1" style="margin-bottom:8px;">
          ${selectedGuests
            .map(
              (g) => `
              <span class="badge badge-accent">
                ✓ ${esc(g.name)}
                <button type="button" data-fam-unpick="${g.id}" style="background:none;border:none;color:inherit;cursor:pointer;padding:0 2px;font-weight:700;">✕</button>
              </span>`
            )
            .join('')}
        </div>`
      : '';

    const groupsHtml = !groups.length
      ? '<p class="small muted">Még nincs összevont családi csoport. Alább bármely 2 vagy több vendéget össze tudsz kapcsolni.</p>'
      : groups
          .map(
            (grp) => `
            <div class="protocol-step">
              <div class="row-between">
                <strong>👨‍👩‍👧 ${esc(grp.name)} (${grp.members.length} fő)</strong>
                <button class="btn btn-sm btn-ghost" type="button" data-dissolve-family="${grp.id}">Szétválasztás</button>
              </div>
              <div class="chip-row mt-1">
                ${grp.members
                  .map(
                    (m) => `
                    <span class="badge badge-accent">
                      ${esc(m.name)}
                      <button type="button" data-remove-family-member="${m.id}" style="background:none;border:none;color:inherit;cursor:pointer;padding:0 2px;font-weight:700;" title="Eltávolítás a csoportból">✕</button>
                    </span>`
                  )
                  .join('')}
              </div>
            </div>`
          )
          .join('');

    const pickerChips = filteredForPicker
      .map((g) => {
        const sel = state.selectedFamilyIds.has(g.id);
        return `<button class="chip ${sel ? 'selected' : ''}" type="button" data-fam-pick="${g.id}">${esc(g.name)}${g.familyGroupId ? ' (csoportban)' : ''}</button>`;
      })
      .join('');

    el.innerHTML = `
      <div class="card">
        <div class="disclosure ${wasOpen ? 'open' : ''}" id="familyGroupDisc" style="margin-top:0;border:none;background:transparent;">
          <button class="disclosure-trigger" style="padding:0;min-height:38px;" type="button" data-disclosure="familyGroupDisc">
            <div>
              <div class="card-eyebrow">Családi / Közös nézet (${groups.length} csoport)</div>
              <div class="card-title">👨‍👩‍👧 Időpontok összevonása (Férj / Feleség / Gyerek)</div>
            </div>
            <span class="disclosure-chevron">▾</span>
          </button>
          <div class="disclosure-body" style="padding:14px 0 0;">
            <p class="small muted">Csak azok a vendégek látják egymás időpontjait, akiket itt összevonsz. Mindenki más kizárólag a sajátját látja.</p>
            <div class="mt-2">${groupsHtml}</div>

            <div class="protocol-step mt-2">
              <div class="protocol-step-title">➕ Új csoport összevonása</div>
              <div class="form-group mt-1">
                <label class="form-label" for="familyGroupNameInput">Csoport neve (opcionális)</label>
                <input class="input" id="familyGroupNameInput" type="text" placeholder="Pl. Kovács család" />
              </div>
              <div class="form-group">
                <label class="form-label" for="familyMemberSearchInput">🔍 Vendég keresése az összevonáshoz</label>
                <div class="row-gap">
                  <input class="input" id="familyMemberSearchInput" type="search" style="flex:1;" value="${esc(state.familySearchQuery)}" placeholder="Írd be a nevet (pl. Kovács)..." autocomplete="off" />
                  ${state.familySearchQuery ? '<button class="icon-btn" id="familySearchClearBtn" type="button" aria-label="Törlés">✕</button>' : ''}
                </div>
              </div>
              <span class="form-label">Kijelölt tagok (${state.selectedFamilyIds.size} fő):</span>
              ${selectedSummaryHtml}
              <div class="chip-row mt-1">${pickerChips || '<span class="small muted">Nincs a keresésnek megfelelő vendég.</span>'}</div>
              <button class="btn btn-primary btn-block mt-2" id="saveFamilyGroupBtn" type="button">
                🔗 Kijelöltek összevonása (${state.selectedFamilyIds.size} fő)
              </button>
            </div>
          </div>
        </div>
      </div>
    `;

    const famSearchInp = $('#familyMemberSearchInput');
    if (famSearchInp) {
      famSearchInp.addEventListener('input', () => {
        const pos = famSearchInp.selectionStart;
        state.familySearchQuery = famSearchInp.value || '';
        renderFamilyGroups(true);
        const nextInp = $('#familyMemberSearchInput');
        if (nextInp) {
          nextInp.focus();
          try { nextInp.setSelectionRange(pos, pos); } catch (_) {}
        }
      });
    }
    const famClearBtn = $('#familySearchClearBtn');
    if (famClearBtn) {
      famClearBtn.addEventListener('click', () => {
        state.familySearchQuery = '';
        renderFamilyGroups();
      });
    }

    $$('[data-fam-pick], [data-fam-unpick]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const gid = btn.dataset.famPick || btn.dataset.famUnpick;
        if (state.selectedFamilyIds.has(gid)) state.selectedFamilyIds.delete(gid);
        else state.selectedFamilyIds.add(gid);
        renderFamilyGroups();
      });
    });

    const saveBtn = $('#saveFamilyGroupBtn');
    if (saveBtn) {
      saveBtn.addEventListener('click', async () => {
        if (state.selectedFamilyIds.size < 2) {
          showToast('Jelölj ki legalább 2 vendéget az összevonáshoz!');
          return;
        }
        const members = state.guests.filter((g) => state.selectedFamilyIds.has(g.id));
        const gName = ($('#familyGroupNameInput').value || '').trim() || 'Családi csoport';
        await window.SalonService.saveFamilyGroup(members, gName);
        state.selectedFamilyIds.clear();
        showToast(`Összevonva (${members.length} fő): ${gName}! Mostantól látják egymás időpontjait.`);
      });
    }

    $$('[data-remove-family-member]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await window.SalonService.removeFromFamilyGroup(btn.dataset.removeFamilyMember, state.guests);
        showToast('Vendég eltávolítva a közös csoportból.');
      });
    });

    $$('[data-dissolve-family]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!window.confirm('Biztosan szétválasztod ezt a csoportot? Ezután újra csak a saját időpontjaikat látják.')) return;
        await window.SalonService.dissolveFamilyGroup(btn.dataset.dissolveFamily, state.guests);
        showToast('Csoport szétválasztva.');
      });
    });
  }

  function renderGuests() {
    renderMsgSearchQuickResults();
    renderMessagesInbox();
    renderFamilyGroups();
    const qNorm = normSearch(state.guestSearchQuery);
    // Párosítási kérések MINDIG láthatóak maradnak a Vendégek fül legfelső részén!
    const pending = state.guests.filter((g) => !g.paired);
    const allPairedSorted = state.guests
      .filter((g) => g.paired)
      .sort((a, b) => (a.name || '').localeCompare(b.name || '', 'hu'));
    const paired = allPairedSorted.filter((g) => guestMatchesProfileSearch(g, qNorm));
    renderAdminUrgentAlerts();

    const formatShortClientTag = (g) => {
      const isNative = g.clientType === 'native-android' || (g.deviceLabel && /natív/i.test(g.deviceLabel));
      if (isNative) return '📲 Natív App';
      if (g.deviceLabel) return `🌐 ${g.deviceLabel.replace(/\(App\)/i, '(PWA)')}`;
      return '🌐 PWA';
    };

    const findBestPairedMatch = (pendingGuest) => {
      const pNorm = normSearch(pendingGuest.name);
      if (!pNorm) return null;
      // 1. Pontos név- vagy kulcsszó-egyezés
      let hit = allPairedSorted.find((pg) => {
        if (normSearch(pg.name) === pNorm) return true;
        const kws = String(pg.calendarKeyword || '').split(/[,;\n]+/).map(normSearch).filter(Boolean);
        return kws.includes(pNorm);
      });
      if (hit) return hit;
      // 2. Részleges egyezés (legalább 3 karakteres névnél)
      if (pNorm.length >= 3) {
        hit = allPairedSorted.find((pg) => {
          const tNorm = normSearch(pg.name);
          return tNorm && (tNorm.includes(pNorm) || pNorm.includes(tNorm));
        });
      }
      return hit || null;
    };

    const pendingEl = $('#adminPendingGuests');
    const skipPending = isFocusInside(pendingEl);
    if (skipPending) {
      deferredRenders.pending = true;
    } else {
      deferredRenders.pending = false;
      if (pending.length) {
        pendingEl.innerHTML = `
        <div class="card card-accent">
          <div class="card-eyebrow">Párosításra vár (${pending.length})</div>
          <h2 class="card-title">Új regisztrált vendégek</h2>
          <p class="small muted mt-1">Új vendégnél írd be a Google Naptár nevét és nyomj <strong>Párosítás</strong>ra. Ha egy már meglévő vendéged váltott <strong>Natív Appra</strong> (vagy új telefonra), használd alul az <strong>🔗 Összevonás</strong> gombot — így nem duplikálódik!</p>
          ${pending
            .map((g) => {
              const isNativePend = g.clientType === 'native-android' || (g.deviceLabel && /natív/i.test(g.deviceLabel));
              const pendDevBadge = isNativePend
                ? `<span class="badge badge-success" title="${esc(g.deviceLabel || 'Natív Android App')}">📲 Natív App</span>`
                : g.deviceLabel
                  ? `<span class="badge badge-accent">🌐 ${esc(g.deviceLabel.replace(/\(App\)/i, '(PWA)'))}</span>`
                  : '';
              const suggested = findBestPairedMatch(g);
              const mergeBlock = allPairedSorted.length
                ? `
                <div style="margin-top:10px;padding:10px 12px;border-radius:12px;border:1px solid ${suggested ? 'rgba(34,197,94,0.45)' : 'var(--border)'};background:${suggested ? 'rgba(34,197,94,0.08)' : 'var(--bg-elevated)'};">
                  <div class="small" style="font-weight:600;margin-bottom:6px;${suggested ? 'color:#22C55E;' : ''}">
                    ${
                      suggested
                        ? `💡 Meglévő vendég felismerve: „${esc(suggested.name)}” (${esc(formatShortClientTag(suggested))}) — vond össze, hogy ne duplikálódjon!`
                        : '🔗 Már meglévő vendég váltott alkalmazásra / új telefonra?'
                    }
                  </div>
                  <div class="row-gap">
                    <select class="select" id="mergeSelect_${g.id}" style="flex:1;min-height:40px;padding:8px 10px;font-size:0.86rem;">
                      <option value="">Válassz meglévő párosított fiókot...</option>
                      ${allPairedSorted
                        .map(
                          (pg) =>
                            `<option value="${pg.id}" ${suggested && suggested.id === pg.id ? 'selected' : ''}>${esc(pg.name)} (${esc(formatShortClientTag(pg))})</option>`
                        )
                        .join('')}
                    </select>
                    <button class="btn ${suggested ? 'btn-success' : 'btn-secondary'} btn-sm" type="button" data-merge-guest="${g.id}" data-pending-name="${esc(g.name)}">
                      🔗 Összevonás
                    </button>
                  </div>
                </div>`
                : '';

              return `
              <div class="protocol-step">
                <div class="row-between">
                  <div class="row-gap">
                    <strong>${esc(g.name)}</strong>
                    ${pendDevBadge}
                  </div>
                  <span class="badge ${g.gender === 'male' ? 'badge-male' : 'badge-female'}">${g.gender === 'male' ? 'Férfi' : 'Női'}</span>
                </div>
                <div class="row-gap mt-1">
                  <input class="input" style="flex:1;" type="text" id="pairInput_${g.id}" value="${esc(g.name)}" placeholder="Pl. Kovács Zsófi, Zsó" />
                  <button class="btn btn-primary btn-sm" type="button" data-pair-guest="${g.id}">Párosítás</button>
                  <button class="btn btn-secondary btn-sm" type="button" data-open-chat="${g.id}" title="Üzenetváltás">💬${Number(g.unreadForAdmin) > 0 ? ' ' + g.unreadForAdmin : ''}</button>
                  <button class="btn btn-ghost btn-sm" type="button" data-delete-guest="${g.id}" data-delete-name="${esc(g.name)}" title="Vendég törlése">🗑</button>
                </div>
                ${mergeBlock}
              </div>`;
            })
            .join('')}
        </div>`;
      } else {
        pendingEl.innerHTML = '';
      }
    }

    const now = new Date();
    const apptsByGuest = {};
    state.appointments.forEach((a) => {
      if (!apptsByGuest[a.guestId]) apptsByGuest[a.guestId] = [];
      apptsByGuest[a.guestId].push(a);
    });

    const allEl = $('#adminAllGuests');
    const skipAll = isFocusInside(allEl);
    if (skipAll) {
      deferredRenders.allGuests = true;
    } else {
      deferredRenders.allGuests = false;
      allEl.innerHTML = `
      <div class="card">
        <div class="card-eyebrow">Párosított vendégkör (${paired.length})</div>
        <h2 class="card-title">Vendégbeállítások &amp; Időpontjaik</h2>
        ${
          !paired.length
            ? `<p class="muted small mt-1">${qNorm ? 'Nincs a keresésnek megfelelő vendég.' : 'Még nincs párosított vendég.'}</p>`
            : paired
                .map((g) => {
                  const gAppts = (apptsByGuest[g.id] || []).slice().sort((a, b) => new Date(a.startIso) - new Date(b.startIso));
                  const futureAppts = gAppts.filter((a) => new Date(a.endIso || a.startIso) >= now);
                  const pastAppts = gAppts.filter((a) => new Date(a.endIso || a.startIso) < now).slice(-5).reverse();
                  const kwTags = String(g.calendarKeyword || g.name || '')
                    .split(/[,;\n]+/)
                    .map((s) => s.trim())
                    .filter(Boolean);
                  const isOpen = state.openGuestIds.has(g.id);

                  const futureRowsHtml = !futureAppts.length
                    ? '<p class="small muted">Jelenleg nincs beírt jövőbeli időpontja.</p>'
                    : futureAppts
                        .map((a) => {
                          const rsvpTxt = a.attendanceStatus === 'confirmed'
                            ? ' ✅'
                            : a.attendanceStatus === 'cancelled'
                              ? ' ❌'
                              : '';
                          return `
                            <div class="appt-list-item mt-1">
                              <div style="min-width:0;flex:1;">
                                <div style="font-weight:600;font-size:0.88rem;">${esc(formatHuDateFull(a.startIso))}${rsvpTxt}</div>
                                <div class="small muted">${esc(formatTimeRange(a.startIso, a.endIso))} · ${a.durationMin || 60} perc</div>
                                ${a.title ? `<div class="small" style="margin-top:2px;">📝 ${esc(a.title)}</div>` : ''}
                              </div>
                              <div class="row-gap" style="gap:6px;flex-shrink:0;">
                                ${a.photoDataUrl ? `<button class="btn btn-sm btn-secondary" type="button" data-guest-photo="${a.id}" title="Inspirációs fotó nagyítása / letöltése">📸</button>` : ''}
                                <button class="btn btn-sm btn-secondary" type="button" data-guest-rem="${a.id}" title="Emlékeztető küldése">🔔</button>
                              </div>
                            </div>`;
                        })
                        .join('');

                  const pastRowsHtml = pastAppts.length
                    ? `
                      <div class="mt-2">
                        <span class="form-label">Legutóbbi látogatások (${pastAppts.length})</span>
                        ${pastAppts
                          .map(
                            (a) => `
                            <div class="small muted" style="padding:4px 0;border-bottom:1px solid var(--border);">
                              ${esc(formatHuDateFull(a.startIso))} (${esc(formatTimeRange(a.startIso, a.endIso))})${a.title ? ' – ' + esc(a.title) : ''}
                            </div>`
                          )
                          .join('')}
                      </div>`
                    : '';

                  const tokenCount = Array.from(new Set([g.fcmToken].concat(Array.isArray(g.fcmTokens) ? g.fcmTokens : []).filter(Boolean))).length;
                  const pushBadge = tokenCount > 0
                    ? `<span class="micro-badge micro-badge-ok" title="Háttér Push értesítés aktív">🔔 Push</span>`
                    : `<span class="micro-badge" title="Még nincs bekapcsolva a push értesítés ennél a vendégnél">🔕 Nincs push</span>`;
                  const isNativeGuest = g.clientType === 'native-android' || (g.deviceLabel && /natív/i.test(g.deviceLabel));
                  const isRiskyDevice = !isNativeGuest && g.deviceLabel && /samsung|böngésző/i.test(g.deviceLabel);
                  let deviceBadge = '';
                  if (isNativeGuest) {
                    deviceBadge = `<span class="micro-badge micro-badge-ok" title="${esc(g.deviceLabel || 'Natív Android App')}">📲 Natív App</span>`;
                  } else if (g.deviceLabel) {
                    const cleanLabel = g.deviceLabel.replace(/\(App\)/i, '(PWA)');
                    deviceBadge = `<span class="micro-badge ${isRiskyDevice ? 'micro-badge-danger' : 'micro-badge-accent'}" title="Webes PWA / böngésző">${isRiskyDevice ? '⚠️' : '🌐'} ${esc(cleanLabel)}</span>`;
                  }
                  const avCls = g.gender === 'male' ? 'avatar-male' : 'avatar-female';

                  return `
                  <div class="disclosure ${isOpen ? 'open' : ''}" id="guestEdit_${g.id}">
                    <button class="disclosure-trigger" type="button" data-disclosure="guestEdit_${g.id}" data-track-guest-open="${g.id}">
                      <div class="guest-row-header">
                        <span class="avatar-dot ${avCls}">${esc(guestInitials(g.name))}</span>
                        <div class="guest-row-info">
                          <div class="guest-row-top">
                            <span class="guest-row-name">${esc(g.name)}</span>
                            <span class="micro-badge">📅 ${futureAppts.length}</span>
                            ${Number(g.unreadForAdmin) > 0 ? `<span class="micro-badge micro-badge-danger">💬 ${g.unreadForAdmin} új</span>` : ''}
                          </div>
                          <div class="guest-row-meta">
                            ${deviceBadge}
                            ${pushBadge}
                            ${g.familyGroupId ? `<span class="micro-badge micro-badge-accent">👨‍👩‍👧 ${esc(g.familyGroupName || 'Család')}</span>` : ''}
                          </div>
                        </div>
                      </div>
                      <span class="disclosure-chevron">▾</span>
                    </button>
                    <div class="disclosure-body">
                      <!-- Vendég beírt időpontjai -->
                      <div class="protocol-step" style="padding-top:0;">
                        <div class="protocol-step-title">📅 Beírt jövőbeli időpontjai (${futureAppts.length})</div>
                        ${futureRowsHtml}
                        ${pastRowsHtml}
                      </div>

                      <div class="form-group mt-2">
                        <label class="form-label">Google Naptár nevek / kulcsszavak (vesszővel több is megadható!)</label>
                        <input class="input" type="text" id="gKey_${g.id}" value="${esc(g.calendarKeyword || g.name)}" placeholder="Pl. Kovács Zsófi, Zsó, Zsófi + fia" />
                        <div class="chip-row mt-1">
                          ${kwTags.map((k) => `<span class="badge badge-accent">🏷️ ${esc(k)}</span>`).join('')}
                        </div>
                        <p class="small muted mt-1">Csak pontos, különálló szóként egyező nevekre szűr (a „Zsó” nem kapja meg a „Zsolti” időpontokat).</p>
                      </div>
                      <div class="row-gap">
                        <div class="form-group" style="flex:1;">
                          <label class="form-label">Időtartam (perc)</label>
                          <select class="select" id="gDur_${g.id}">
                            ${[30, 45, 60, 90, 120, 150]
                              .map((m) => `<option value="${m}" ${Number(g.serviceDuration) === m ? 'selected' : ''}>${m === 120 ? '120+ perc' : m + ' perc'}</option>`)
                              .join('')}
                          </select>
                        </div>
                        <div class="form-group" style="flex:1;">
                          <label class="form-label">Ciklusidő (nap)</label>
                          <input class="input" type="number" id="gCyc_${g.id}" value="${g.cycleDays || 35}" min="7" max="180" />
                        </div>
                      </div>
                      <div class="form-group">
                        <label class="form-label">Nem / Megjelenési téma</label>
                        <select class="select" id="gTheme_${g.id}">
                          <option value="male" ${g.theme === 'male' ? 'selected' : ''}>Férfi (Barber &amp; Obsidian)</option>
                          <option value="female-light" ${g.theme === 'female-light' ? 'selected' : ''}>Női (Világos Selyem)</option>
                          <option value="female-dark" ${g.theme === 'female-dark' ? 'selected' : ''}>Női (Sötét Bársony)</option>
                        </select>
                      </div>
                      <div class="row-gap">
                        <button class="btn btn-primary" style="flex:1;" type="button" data-save-guest="${g.id}">Mentés &amp; Szinkron</button>
                        <button class="btn btn-secondary" type="button" data-open-chat="${g.id}">💬 Üzenet${Number(g.unreadForAdmin) > 0 ? ` (${g.unreadForAdmin})` : ''}</button>
                        <button class="btn btn-danger" type="button" data-delete-guest="${g.id}" data-delete-name="${esc(g.name)}">🗑</button>
                      </div>
                    </div>
                  </div>`;
                })
                .join('')
        }
      </div>`;

      allEl.querySelectorAll('[data-track-guest-open]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const gid = btn.dataset.trackGuestOpen;
          if (state.openGuestIds.has(gid)) state.openGuestIds.delete(gid);
          else state.openGuestIds.add(gid);
        });
      });

      const gMapLocal = guestMap();
      allEl.querySelectorAll('[data-guest-photo]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const appt = state.appointments.find((a) => a.id === btn.dataset.guestPhoto);
          if (!appt || !appt.photoDataUrl) return;
          const g = gMapLocal[appt.guestId] || {};
          openPhotoLightbox({
            dataUrl: appt.photoDataUrl,
            guestName: g.name || appt.title || 'Vendég',
            dateLabel: `${formatHuDateFull(appt.startIso)} · ${formatTimeRange(appt.startIso, appt.endIso)}`,
            note: appt.photoNote || '',
            filename: buildPhotoFilename(g.name || 'vendeg', appt.startIso)
          });
        });
      });

      allEl.querySelectorAll('[data-guest-rem]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const appt = state.appointments.find((a) => a.id === btn.dataset.guestRem);
          if (!appt) return;
          const g = gMapLocal[appt.guestId] || {};
          state.reminderTarget = { appt, guest: g };
          $('#reminderTargetInfo').textContent = `${g.name || appt.title} – ${formatHuDateFull(appt.startIso)} (${formatTimeRange(appt.startIso, appt.endIso)})`;
          $('#reminderCustomMsg').value = '';
          $('#reminderModal').classList.remove('hidden');
        });
      });

      allEl.querySelectorAll('[data-save-guest]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const gid = btn.dataset.saveGuest;
          const theme = $(`#gTheme_${gid}`).value;
          const rawKw = $(`#gKey_${gid}`).value.trim();
          const kwArr = rawKw.split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean);
          if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
          await window.SalonService.updateGuest(gid, {
            calendarKeyword: rawKw,
            calendarKeywords: kwArr,
            serviceDuration: Number($(`#gDur_${gid}`).value),
            cycleDays: Number($(`#gCyc_${gid}`).value) || 35,
            theme,
            gender: theme === 'male' ? 'male' : 'female'
          });
          showToast('Vendég adatai és kulcsszavai mentve! Naptár szinkronizálása...');
          window.SalonService.triggerCalendarSync();
        });
      });

      allEl.querySelectorAll('[data-delete-guest]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const gid = btn.dataset.deleteGuest;
          const gname = btn.dataset.deleteName || 'ezt a vendéget';
          if (!window.confirm(`Biztosan törlöd ${gname} profilját és a hozzá tartozó szinkronizált időpontokat az alkalmazásból? (A Google Naptáradból semmi nem törlődik!)`)) {
            return;
          }
          await window.SalonService.deleteGuest(gid);
          showToast(`Vendég törölve: ${gname}`);
        });
      });

      allEl.querySelectorAll('[data-open-chat]').forEach((btn) => {
        btn.addEventListener('click', () => openAdminChat(btn.dataset.openChat));
      });
    }

    if (!skipPending && pendingEl) {
      pendingEl.querySelectorAll('[data-pair-guest]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const gid = btn.dataset.pairGuest;
          const kw = ($(`#pairInput_${gid}`).value || '').trim();
          if (!kw) {
            showToast('Add meg a naptár kulcsszót!');
            return;
          }
          if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
          const kwArr = kw.split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean);
          await window.SalonService.updateGuest(gid, { calendarKeyword: kw, calendarKeywords: kwArr, paired: true });
          showToast(`Párosítva: ${kw}! Naptár szinkronizálása...`);
          window.SalonService.triggerCalendarSync();
        });
      });

      pendingEl.querySelectorAll('[data-merge-guest]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const pendingId = btn.dataset.mergeGuest;
          const pendingName = btn.dataset.pendingName || 'új kérés';
          const sel = $(`#mergeSelect_${pendingId}`);
          const targetId = sel ? sel.value : '';
          if (!targetId) {
            showToast('Válaszd ki a listából, melyik meglévő vendéggel vonjuk össze!');
            return;
          }
          const targetG = state.guests.find((x) => x.id === targetId);
          const targetName = (targetG && targetG.name) || 'kiválasztott vendég';
          if (
            !window.confirm(
              `Összevonod „${pendingName}” új eszközét „${targetName}” már párosított fiókjával?\n\n• Minden korábbi időpont, chat, naptár-kulcsszó és családi beállítás megmarad\n• A vendég telefonja automatikusan átvált a meglévő fiókjára\n• Nem jön létre duplikátum`
            )
          ) {
            return;
          }
          if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
          btn.disabled = true;
          btn.textContent = '⏳...';
          try {
            const res = await window.SalonService.mergePendingGuestIntoExisting(pendingId, targetId);
            if (res && res.ok) {
              showToast(`✅ Összevonva: ${targetName} mostantól az új appból éri el a meglévő fiókját!`);
            } else {
              btn.disabled = false;
              btn.textContent = '🔗 Összevonás';
              showToast((res && res.reason) || 'Nem sikerült az összevonás.');
            }
          } catch (err) {
            btn.disabled = false;
            btn.textContent = '🔗 Összevonás';
            showToast('Hiba az összevonás során – próbáld újra!');
          }
        });
      });

      pendingEl.querySelectorAll('[data-delete-guest]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const gid = btn.dataset.deleteGuest;
          const gname = btn.dataset.deleteName || 'ezt a vendéget';
          if (!window.confirm(`Biztosan törlöd ${gname} profilját és a hozzá tartozó szinkronizált időpontokat az alkalmazásból? (A Google Naptáradból semmi nem törlődik!)`)) {
            return;
          }
          await window.SalonService.deleteGuest(gid);
          showToast(`Vendég törölve: ${gname}`);
        });
      });

      pendingEl.querySelectorAll('[data-open-chat]').forEach((btn) => {
        btn.addEventListener('click', () => openAdminChat(btn.dataset.openChat));
      });
    }
  }

  let lastChatRenderSig = '';
  let isAdminChatComposing = false;
  let deferredChatThreadRender = false;
  let deferredBgRender = false;

  function openAdminChat(guestId) {
    const g = state.guests.find((x) => x.id === guestId);
    if (!g) return;
    state.activeChatGuestId = guestId;
    lastChatRenderSig = '';
    const hasPush = !!(g.fcmToken || (Array.isArray(g.fcmTokens) && g.fcmTokens.length));
    $('#adminChatTitle').textContent = `${g.name} ${hasPush ? '🔔' : '🔕'}`;
    $('#adminChatModal').classList.remove('hidden');
    renderAdminChatThread(true);
    if (Number(g.unreadForAdmin) > 0) {
      window.SalonService.markChatRead(guestId, 'admin');
    }
  }

  function renderAdminChatThread(force) {
    if (!state.activeChatGuestId) return;
    const g = state.guests.find((x) => x.id === state.activeChatGuestId);
    const thread = $('#adminChatThread');
    if (!thread) return;
    if (!g) {
      $('#adminChatModal').classList.add('hidden');
      state.activeChatGuestId = null;
      lastChatRenderSig = '';
      return;
    }
    const msgs = Array.isArray(g.chatMessages) ? g.chatMessages : [];
    const lastM = msgs.length ? msgs[msgs.length - 1] : null;
    const sig = `${g.id}|${msgs.length}|${lastM ? lastM.id : ''}|${g.guestReadAt || ''}|${Number(g.unreadForGuest) || 0}`;
    if (!force && sig === lastChatRenderSig) {
      // Nem változott a beszélgetés tartalma (pl. csak markChatRead futott le!) -> NE bántsuk a DOM-ot, így a Samsung billentyűzet ékezetei SOHA nem akadnak el!
      return;
    }
    if (!force && isAdminChatComposing) {
      deferredChatThreadRender = true;
      return;
    }
    deferredChatThreadRender = false;
    lastChatRenderSig = sig;
    if (!msgs.length) {
      thread.innerHTML = '<div class="chat-empty">Még nincs üzenetváltás ezzel a vendéggel.</div>';
    } else {
      const guestReadMs = g.guestReadAt ? new Date(g.guestReadAt).getTime() : 0;
      const unreadForGuest = Number(g.unreadForGuest) || 0;
      const isSeenByGuest = (m) => {
        if (m.sender !== 'admin') return false;
        const msgMs = m.createdAt ? new Date(m.createdAt).getTime() : 0;
        if (guestReadMs && msgMs) return guestReadMs >= msgMs;
        return unreadForGuest === 0;
      };

      const bubblesHtml = msgs
        .map((m) => {
          const mine = m.sender === 'admin';
          const t = m.createdAt
            ? new Date(m.createdAt).toLocaleString('hu-HU', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
            : '';
          const ticks = mine ? (isSeenByGuest(m) ? ' · ✓✓' : ' · ✓') : '';
          return `
            <div class="chat-bubble ${mine ? 'chat-bubble-mine' : 'chat-bubble-theirs'}">
              <div>${esc(m.text)}</div>
              <div class="chat-time">${esc(t)}${ticks}</div>
            </div>`;
        })
        .join('');

      const lastMsg = msgs[msgs.length - 1];
      let receiptFooter = '';
      if (lastMsg && lastMsg.sender === 'admin') {
        if (isSeenByGuest(lastMsg)) {
          const seenTime = g.guestReadAt
            ? ' · ' + new Date(g.guestReadAt).toLocaleString('hu-HU', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
            : '';
          receiptFooter = `<div class="small" style="text-align:right;color:var(--accent);font-weight:600;padding:2px 4px 0;">👁 Látta${esc(seenTime)}</div>`;
        } else {
          receiptFooter = `<div class="small muted" style="text-align:right;padding:2px 4px 0;">✓ Elküldve (még nem látta)</div>`;
        }
      }

      thread.innerHTML = bubblesHtml + receiptFooter;
      thread.scrollTop = thread.scrollHeight;
    }
  }

  // ---------------- 4. ÁRLISTA & QR GENERÁTOR ----------------
  function renderPricingEditor() {
    const isCurrent = state.pricingEditTab === 'current';
    $('#adminPriceTabCurrent').classList.toggle('active', isCurrent);
    $('#adminPriceTabUpcoming').classList.toggle('active', !isCurrent);

    $('#adminPriceEffectiveDate').value = isCurrent
      ? state.pricing.currentEffectiveDate || ''
      : state.pricing.upcomingEffectiveDate || '';

    const list = isCurrent ? state.pricing.current || [] : state.pricing.upcoming || [];
    const editor = $('#adminPricingEditor');

    editor.innerHTML = list
      .map(
        (cat, ci) => `
        <div class="protocol-step">
          <div class="row-gap" style="margin-bottom:8px;">
            <input class="input" style="flex:1;font-weight:700;" type="text" data-cat-title="${ci}" value="${esc(cat.category)}" />
            <button class="btn btn-sm btn-ghost" type="button" data-del-cat="${ci}" title="Kategória törlése">🗑</button>
          </div>
          ${(cat.items || [])
            .map(
              (item, ii) => `
              <div class="row-gap mt-1">
                <input class="input" style="flex:2;" type="text" data-item-name="${ci}:${ii}" value="${esc(item.name)}" placeholder="Szolgáltatás" />
                <input class="input" style="flex:1;min-width:96px;" type="number" data-item-price="${ci}:${ii}" value="${item.price}" step="100" />
                <button class="btn btn-sm btn-ghost" type="button" data-del-item="${ci}:${ii}">✕</button>
              </div>`
            )
            .join('')}
          <button class="btn btn-sm btn-secondary mt-1" type="button" data-add-item="${ci}">+ Tétel hozzáadása</button>
        </div>`
      )
      .join('');

    // Kötések
    $$('[data-cat-title]').forEach((inp) => {
      inp.addEventListener('input', () => {
        list[Number(inp.dataset.catTitle)].category = inp.value;
      });
    });
    $$('[data-item-name]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const [ci, ii] = inp.dataset.itemName.split(':').map(Number);
        list[ci].items[ii].name = inp.value;
      });
    });
    $$('[data-item-price]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const [ci, ii] = inp.dataset.itemPrice.split(':').map(Number);
        list[ci].items[ii].price = Number(inp.value) || 0;
      });
    });
    $$('[data-add-item]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const ci = Number(btn.dataset.addItem);
        list[ci].items.push({ id: `i_${Date.now()}`, name: 'Új szolgáltatás', price: 5000 });
        renderPricingEditor();
      });
    });
    $$('[data-del-item]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const [ci, ii] = btn.dataset.delItem.split(':').map(Number);
        list[ci].items.splice(ii, 1);
        renderPricingEditor();
      });
    });
    $$('[data-del-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        list.splice(Number(btn.dataset.delCat), 1);
        renderPricingEditor();
      });
    });
  }

  function getDefaultBaseUrl() {
    const loc = window.location;
    const basePath = loc.pathname.replace(/admin\.html$/i, '');
    return `${loc.origin}${basePath.endsWith('/') ? basePath : basePath + '/'}`;
  }

  function renderQrCodes() {
    let base = ($('#qrBaseUrlInput').value || '').trim();
    if (!base) {
      base = getDefaultBaseUrl();
      $('#qrBaseUrlInput').value = base;
    }
    if (!base.endsWith('/')) base += '/';

    const apkUrl = `${base}letoltes.html`;
    const guestUrl = `${base}index.html`;
    const adminUrl = `${base}admin.html`;

    const apkTextEl = $('#qrApkUrlText');
    if (apkTextEl) apkTextEl.textContent = apkUrl;
    $('#qrGuestUrlText').textContent = guestUrl;
    $('#qrAdminUrlText').textContent = adminUrl;

    try {
      const apkCanvas = $('#qrApkCanvas');
      if (apkCanvas) window.QRCodeGen.renderToCanvas(apkCanvas, apkUrl, { size: 220 });
      window.QRCodeGen.renderToCanvas($('#qrGuestCanvas'), guestUrl, { size: 220 });
      window.QRCodeGen.renderToCanvas($('#qrAdminCanvas'), adminUrl, { size: 220 });
    } catch (err) {
      showToast(err.message || 'QR-kód generálási hiba.');
    }
  }

  function buildPhotoFilename(guestName, startIso) {
    const cleanName = String(guestName || 'vendeg')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .toLowerCase() || 'vendeg';
    const dStr = startIso ? new Date(startIso).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10);
    return `forfex-inspo-${cleanName}-${dStr}.jpg`;
  }

  async function saveDataUrlImage(dataUrl, filename) {
    if (!dataUrl) return;
    const safeName = filename || 'forfex-kep.jpg';

    // 1. Natív Android APK (v1.3.0+): közvetlen mentés a telefon Galériájába (Pictures/Forfex)
    if (window.ForfexNative && typeof window.ForfexNative.saveImageToGallery === 'function') {
      try {
        const ok = window.ForfexNative.saveImageToGallery(dataUrl, safeName);
        if (ok) {
          showToast('✅ Kép elmentve a telefon Galériájába (Forfex mappa)!');
          return;
        }
      } catch (_) {}
    }

    // 2. DataURL -> Blob átalakítás (böngészők + mobil megosztás tartalék)
    try {
      const parts = dataUrl.split(',');
      const mimeMatch = (parts[0] || '').match(/:(.*?);/);
      const mime = (mimeMatch && mimeMatch[1]) || 'image/jpeg';
      const bin = atob(parts[1] || '');
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const blob = new Blob([bytes], { type: mime });

      const isNative = !!(window.SalonService && window.SalonService.isNativeAndroidApp && window.SalonService.isNativeAndroidApp());
      if (isNative) {
        // Régebbi Admin APK (v1.3.0 előtt): próbáljuk a natív fájl-megosztást, vagy jelezzük az APK frissítést
        if (navigator.share && navigator.canShare) {
          const f = new File([blob], safeName, { type: mime });
          if (navigator.canShare({ files: [f] })) {
            await navigator.share({ files: [f], title: safeName });
            return;
          }
        }
        showToast('A közvetlen Galériába mentéshez frissítsd a Forfex Admin appot (v1.3.0)!');
        return;
      }

      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.download = safeName;
      link.href = url;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      showToast('Kép letöltve! ✅');
    } catch (_) {
      const link = document.createElement('a');
      link.download = safeName;
      link.href = dataUrl;
      link.click();
    }
  }

  function downloadCanvasPng(canvasId, filename) {
    const canvas = document.getElementById(canvasId);
    if (!canvas) return;
    saveDataUrlImage(canvas.toDataURL('image/png'), filename);
  }

  // ---------------- TELJES KÉPERNYŐS INSPIRÁCIÓS FOTÓ NAGYÍTÓ (LIGHTBOX) ----------------
  const photoViewer = {
    dataUrl: '',
    filename: '',
    scale: 1,
    tx: 0,
    ty: 0,
    pinchStartDist: 0,
    pinchStartScale: 1,
    dragStartX: 0,
    dragStartY: 0,
    dragOriginX: 0,
    dragOriginY: 0,
    dragging: false,
    lastTapAt: 0,
    bound: false
  };

  function applyPhotoTransform() {
    const img = $('#photoLightboxImg');
    const resetBtn = $('#photoZoomResetBtn');
    if (photoViewer.scale <= 1.01) {
      photoViewer.scale = 1;
      photoViewer.tx = 0;
      photoViewer.ty = 0;
    } else {
      const maxOffset = (photoViewer.scale - 1) * 260;
      photoViewer.tx = Math.max(-maxOffset, Math.min(maxOffset, photoViewer.tx));
      photoViewer.ty = Math.max(-maxOffset, Math.min(maxOffset, photoViewer.ty));
    }
    if (img) {
      img.style.transform = `translate3d(${photoViewer.tx}px, ${photoViewer.ty}px, 0) scale(${photoViewer.scale})`;
    }
    if (resetBtn) {
      resetBtn.textContent = `${Math.round(photoViewer.scale * 100)}%`;
    }
  }

  function setPhotoScale(nextScale) {
    photoViewer.scale = Math.max(1, Math.min(4.5, nextScale));
    applyPhotoTransform();
  }

  function closePhotoLightbox() {
    const box = $('#adminPhotoLightbox');
    if (box) box.classList.add('hidden');
    photoViewer.scale = 1;
    photoViewer.tx = 0;
    photoViewer.ty = 0;
    applyPhotoTransform();
  }

  function bindPhotoLightboxEvents() {
    if (photoViewer.bound) return;
    photoViewer.bound = true;

    const stage = $('#photoLightboxStage');
    const closeBtn = $('#closePhotoLightbox');
    const zoomInBtn = $('#photoZoomInBtn');
    const zoomOutBtn = $('#photoZoomOutBtn');
    const zoomResetBtn = $('#photoZoomResetBtn');
    const dlBtn = $('#photoDownloadBtn');

    if (closeBtn) closeBtn.addEventListener('click', closePhotoLightbox);
    if (zoomInBtn) zoomInBtn.addEventListener('click', () => setPhotoScale(photoViewer.scale + 0.6));
    if (zoomOutBtn) zoomOutBtn.addEventListener('click', () => setPhotoScale(photoViewer.scale - 0.6));
    if (zoomResetBtn) zoomResetBtn.addEventListener('click', () => setPhotoScale(1));
    if (dlBtn) {
      dlBtn.addEventListener('click', () => {
        if (photoViewer.dataUrl) saveDataUrlImage(photoViewer.dataUrl, photoViewer.filename);
      });
    }

    if (stage) {
      const touchDist = (t1, t2) => Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);

      stage.addEventListener('touchstart', (e) => {
        if (e.touches.length === 2) {
          photoViewer.dragging = false;
          photoViewer.pinchStartDist = touchDist(e.touches[0], e.touches[1]);
          photoViewer.pinchStartScale = photoViewer.scale;
        } else if (e.touches.length === 1) {
          const now = Date.now();
          if (now - photoViewer.lastTapAt < 280) {
            setPhotoScale(photoViewer.scale > 1.2 ? 1 : 2.5);
            photoViewer.lastTapAt = 0;
            return;
          }
          photoViewer.lastTapAt = now;
          if (photoViewer.scale > 1.02) {
            photoViewer.dragging = true;
            photoViewer.dragStartX = e.touches[0].clientX;
            photoViewer.dragStartY = e.touches[0].clientY;
            photoViewer.dragOriginX = photoViewer.tx;
            photoViewer.dragOriginY = photoViewer.ty;
          }
        }
      }, { passive: true });

      stage.addEventListener('touchmove', (e) => {
        if (e.touches.length === 2 && photoViewer.pinchStartDist > 0) {
          e.preventDefault();
          const dist = touchDist(e.touches[0], e.touches[1]);
          setPhotoScale(photoViewer.pinchStartScale * (dist / photoViewer.pinchStartDist));
        } else if (e.touches.length === 1 && photoViewer.dragging) {
          e.preventDefault();
          photoViewer.tx = photoViewer.dragOriginX + (e.touches[0].clientX - photoViewer.dragStartX);
          photoViewer.ty = photoViewer.dragOriginY + (e.touches[0].clientY - photoViewer.dragStartY);
          applyPhotoTransform();
        }
      }, { passive: false });

      stage.addEventListener('touchend', (e) => {
        if (e.touches.length < 2) photoViewer.pinchStartDist = 0;
        if (e.touches.length === 0) photoViewer.dragging = false;
      }, { passive: true });

      stage.addEventListener('wheel', (e) => {
        e.preventDefault();
        setPhotoScale(photoViewer.scale + (e.deltaY < 0 ? 0.35 : -0.35));
      }, { passive: false });

      stage.addEventListener('dblclick', () => {
        setPhotoScale(photoViewer.scale > 1.2 ? 1 : 2.5);
      });
    }
  }

  function openPhotoLightbox({ dataUrl, guestName, dateLabel, note, filename }) {
    bindPhotoLightboxEvents();
    photoViewer.dataUrl = dataUrl;
    photoViewer.filename = filename || 'forfex-inspiracio.jpg';
    photoViewer.scale = 1;
    photoViewer.tx = 0;
    photoViewer.ty = 0;

    const img = $('#photoLightboxImg');
    const titleEl = $('#photoLightboxTitle');
    const metaEl = $('#photoLightboxMeta');
    const noteEl = $('#photoLightboxNote');
    if (img) img.src = dataUrl;
    if (titleEl) titleEl.textContent = `📸 ${guestName || 'Inspirációs fotó'}`;
    if (metaEl) metaEl.textContent = dateLabel || 'Két ujjal vagy dupla koppintással nagyíthatod';
    if (noteEl) {
      if (note) {
        noteEl.textContent = `„${note}”`;
        noteEl.classList.remove('hidden');
      } else {
        noteEl.textContent = '';
        noteEl.classList.add('hidden');
      }
    }
    applyPhotoTransform();
    const box = $('#adminPhotoLightbox');
    if (box) box.classList.remove('hidden');
  }

  function printQrCard(canvasId, title, subtitle) {
    const canvas = document.getElementById(canvasId);
    const dataUrl = canvas.toDataURL('image/png');
    const win = window.open('', '_blank', 'width=520,height=680');
    if (!win) {
      showToast('Engedélyezd a felugró ablakot a nyomtatáshoz!');
      return;
    }
    win.document.write(`
      <!DOCTYPE html><html lang="hu"><head><meta charset="UTF-8"><title>${esc(title)}</title>
      <style>
        body{font-family:sans-serif;text-align:center;padding:40px;color:#111;}
        .card{border:2px solid #222;border-radius:20px;padding:32px;max-width:380px;margin:0 auto;}
        h1{margin:0 0 8px;font-size:24px;}
        p{color:#555;margin:0 0 24px;font-size:15px;}
        img{width:240px;height:240px;}
      </style></head><body>
      <div class="card">
        <h1>${esc(window.APP_CONFIG.SALON_NAME)}</h1>
        <p><strong>${esc(title)}</strong><br>${esc(subtitle)}</p>
        <img src="${dataUrl}" alt="QR kód" />
      </div>
      <script>window.onload=function(){window.print();};</script></body></html>
    `);
    win.document.close();
  }

  // ---------------- ESEMÉNYKEZELŐK ----------------
  function bindEvents() {
    // Navigáció
    $$('[data-admin-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.adminTab;
        $$('.tab-section').forEach((s) => s.classList.toggle('active', s.id === `admin-tab-${target}`));
        $$('[data-admin-tab]').forEach((b) => b.classList.toggle('active', b.dataset.adminTab === target));
        if (target === 'settings') renderQrCodes();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    });

    // Progressive disclosure
    document.addEventListener('click', (e) => {
      const trig = e.target.closest('[data-disclosure]');
      if (!trig) return;
      const box = document.getElementById(trig.dataset.disclosure);
      if (box) box.classList.toggle('open');
    });

    // Naptár szűrők
    $$('#calFilterChips .chip').forEach((ch) => {
      ch.addEventListener('click', () => {
        state.calFilter = ch.dataset.calFilter;
        $$('#calFilterChips .chip').forEach((c) => c.classList.toggle('selected', c.dataset.calFilter === state.calFilter));
        renderCalendar();
      });
    });

    // Fejléc Üzenetek gomb -> külön Üzenetek fül
    $('#adminHeaderChatBtn').addEventListener('click', () => {
      switchAdminTab('messages');
    });

    // Külön Üzenetek keresősáv & Közlemény küldő (minden vendégnek)
    const setAnnLevelUI = (lvl) => {
      state.annLevel = lvl === 'info' ? 'info' : 'urgent';
      $$('#annLevelSwitch [data-ann-level]').forEach((b) => {
        b.classList.toggle('active', b.dataset.annLevel === state.annLevel);
      });
    };
    $$('#annLevelSwitch [data-ann-level]').forEach((btn) => {
      btn.addEventListener('click', () => setAnnLevelUI(btn.dataset.annLevel));
    });
    const annTemplates = {
      sick: {
        level: 'urgent',
        title: 'Betegség miatt zárva tartok',
        message: 'Kedves Vendégeim! Sajnos betegség miatt átmenetileg zárva tartok [dátumtól] – [dátumig]. Az érintett időpontokkal kapcsolatban hamarosan jelentkezem – nagyon köszönöm a megértéseteket!'
      },
      vacation: {
        level: 'info',
        title: 'Szabadság / Zárva tartás',
        message: 'Kedves Vendégeim! Szabadság miatt [dátumtól] – [dátumig] a szalon zárva tart. Előtte és utána a megszokott rendben várlak benneteket!'
      },
      holiday: {
        level: 'info',
        title: 'Ünnepi nyitvatartás',
        message: 'Kedves Vendégeim! Az ünnepi időszakban az alábbi nyitvatartás szerint dolgozom: '
      }
    };
    $$('#annTemplateChips [data-ann-tpl]').forEach((chip) => {
      chip.addEventListener('click', () => {
        const tpl = annTemplates[chip.dataset.annTpl];
        if (!tpl) return;
        setAnnLevelUI(tpl.level);
        if ($('#annTitleInput')) $('#annTitleInput').value = tpl.title;
        if ($('#annMessageInput')) {
          $('#annMessageInput').value = tpl.message;
          $('#annMessageInput').focus();
        }
      });
    });
    const publishAnnBtn = $('#publishAnnBtn');
    if (publishAnnBtn) {
      publishAnnBtn.addEventListener('click', async () => {
        const title = ($('#annTitleInput').value || '').trim() || 'Fontos szalon közlemény';
        const message = ($('#annMessageInput').value || '').trim();
        const expiresDate = ($('#annExpiresInput').value || '').trim();
        const sendPush = !!($('#annSendPushCheck') && $('#annSendPushCheck').checked);
        if (!message) {
          showToast('Írd be a közlemény szövegét!');
          return;
        }
        const totalGuests = state.guests.length;
        const pushWarn = sendPush
          ? `\n• Azonnali Push értesítés is kimegy minden Push-os vendég telefonjára!`
          : `\n• Csak a vendégek főoldalán jelenik meg (Push nélkül).`;
        if (!window.confirm(`Közzéteszed ezt a közleményt minden vendégnek (${totalGuests} fő)?\n\n„${title}”\n${message.slice(0, 140)}${message.length > 140 ? '…' : ''}${pushWarn}`)) {
          return;
        }
        publishAnnBtn.disabled = true;
        publishAnnBtn.textContent = sendPush ? '⏳ Közzététel és Push küldése...' : '⏳ Közzététel...';
        try {
          const res = await window.SalonService.publishAnnouncement({
            title,
            message,
            level: state.annLevel,
            expiresDate,
            sendPush
          });
          if (res && res.ok) {
            $('#annTitleInput').value = '';
            $('#annMessageInput').value = '';
            $('#annExpiresInput').value = '';
            const disc = $('#adminAnnDisclosure');
            if (disc) disc.classList.remove('open');
            const pr = res.pushResult || {};
            if (sendPush && pr.ok && !pr.skipped) {
              showToast(`📢 Közlemény közzétéve és Push kiküldve ${pr.sentGuests || 0} vendég telefonjára! ✅`);
            } else if (sendPush && !pr.ok) {
              showToast('📢 Közlemény kiírva a főoldalra, de a Push kiküldésnél hiba lépett fel.');
            } else {
              showToast('📢 Közlemény sikeresen közzétéve minden vendég főoldalán! ✅');
            }
          } else {
            showToast((res && res.reason) || 'Nem sikerült közzétenni.');
          }
        } catch (err) {
          showToast('Hiba történt a közzététel során!');
        } finally {
          publishAnnBtn.disabled = false;
          publishAnnBtn.textContent = '📢 Közlemény közzététele mindenkinek';
        }
      });
    }

    const msgSearchInp = $('#adminMsgSearchInput');
    const msgSearchClr = $('#adminMsgSearchClear');
    if (msgSearchInp) {
      msgSearchInp.addEventListener('input', () => {
        state.msgSearchQuery = msgSearchInp.value || '';
        if (msgSearchClr) msgSearchClr.classList.toggle('hidden', !state.msgSearchQuery.trim());
        renderMsgSearchQuickResults();
        renderMessagesInbox();
      });
    }
    if (msgSearchClr) {
      msgSearchClr.addEventListener('click', () => {
        state.msgSearchQuery = '';
        if (msgSearchInp) msgSearchInp.value = '';
        msgSearchClr.classList.add('hidden');
        renderMsgSearchQuickResults();
        renderMessagesInbox();
      });
    }

    // Külön Vendégek keresősáv
    const searchInp = $('#adminGuestSearchInput');
    const searchClr = $('#adminGuestSearchClear');
    if (searchInp) {
      searchInp.addEventListener('input', () => {
        state.guestSearchQuery = searchInp.value || '';
        if (searchClr) searchClr.classList.toggle('hidden', !state.guestSearchQuery.trim());
        renderGuests();
      });
    }
    if (searchClr) {
      searchClr.addEventListener('click', () => {
        state.guestSearchQuery = '';
        if (searchInp) searchInp.value = '';
        searchClr.classList.add('hidden');
        renderGuests();
      });
    }

    // Szinkron & Zárolás
    $('#adminSyncBtn').addEventListener('click', async () => {
      showToast('Google Naptár szinkronizálása...');
      const res = await window.SalonService.triggerCalendarSync();
      showToast(res.ok ? 'Naptár szinkronizálva!' : 'Demo / offline mód – Apps Script beállítás után élőben szinkronizál.');
    });

    $('#adminLockBtn').addEventListener('click', () => {
      sessionStorage.removeItem(SESSION_UNLOCK_KEY);
      configurePinScreen();
    });

    $('#closeAdminDemo').addEventListener('click', () => $('#adminDemoBanner').classList.add('hidden'));

    const handleAdminPushConnect = async () => {
      const res = await window.SalonService.requestPushPermission('admin');
      if (res.ok) {
        $('#adminPushBanner').classList.add('hidden');
        updateAdminPushStatusUI('aktív – ez az eszköz regisztrálva van háttér Push értesítésekre! ✅');
        showToast('Admin háttér értesítések aktívak!');
      } else {
        updateAdminPushStatusUI(`nem aktív: ${res.reason || 'nincs engedélyezve'}`);
        showToast(res.reason || 'Nem sikerült az értesítések bekapcsolása.');
      }
    };
    $('#adminEnablePushBtn').addEventListener('click', handleAdminPushConnect);
    $('#adminSyncPushBtn').addEventListener('click', handleAdminPushConnect);

    $('#adminTestPushBtn').addEventListener('click', async () => {
      const syncRes = await window.SalonService.syncPushTokenIfGranted('admin');
      if (!syncRes.ok) {
        showToast('Előbb kapcsold be az értesítéseket a fenti gombbal!');
        return;
      }
      showToast('Teszt Push elindítva! Zárd be az appot / zárold a kijelzőt — 5 mp múlva csörög!');
      const res = await window.SalonService.sendPushNotification({
        targetRole: 'admin',
        title: '🧪 Háttér Push Teszt SIKERES!',
        body: 'Szuper! Zárt alkalmazásnál is megérkezett a jelzés erre a telefonra!',
        url: 'https://levipaszi.github.io/szalon-app/admin.html',
        delaySeconds: 5
      });
      if (!res || !res.ok || res.sent === false) {
        showToast('A szerver (Apps Script) nem tudta elküldeni — frissítsd a Code.gs-t!');
      }
    });

    const flushDeferredBgRender = () => {
      if (!deferredBgRender) return;
      deferredBgRender = false;
      renderGuests();
      renderCalendar();
      renderFlashWaitlist();
      renderAdminUrgentAlerts();
    };

    // Admin Chat modál események
    const closeAdminChat = () => {
      const inp = $('#adminChatInput');
      if (inp && document.activeElement === inp) inp.blur();
      $('#adminChatModal').classList.add('hidden');
      state.activeChatGuestId = null;
      lastChatRenderSig = '';
      isAdminChatComposing = false;
      deferredChatThreadRender = false;
      flushDeferredBgRender();
    };
    $('#closeAdminChatModal').addEventListener('click', closeAdminChat);
    $('#adminChatModal').addEventListener('click', (e) => {
      if (e.target.id === 'adminChatModal') closeAdminChat();
    });
    const resizeAdminChatInp = () => {
      if (isAdminChatComposing) return;
      const el = $('#adminChatInput');
      if (!el) return;
      const curH = el.offsetHeight;
      if (!el.value) {
        if (curH !== 46) el.style.height = '46px';
        return;
      }
      // Csak akkor nyúlunk a magassághoz, ha tényleg több sorra nőtt (elkerüli a Samsung WebView IME reflow hibát!)
      if (el.scrollHeight > curH + 2) {
        el.style.height = `${Math.min(120, el.scrollHeight)}px`;
      }
    };
    let adminSendBusy = false;
    const sendAdminMsg = async () => {
      if (adminSendBusy) return;
      const inp = $('#adminChatInput');
      const sendBtn = $('#adminChatSendBtn');
      const text = (inp.value || '').trim().slice(0, 500);
      if (!text || !state.activeChatGuestId) return;
      const targetG = state.guests.find((x) => x.id === state.activeChatGuestId);
      const hasPush = !!(targetG && (targetG.fcmToken || (Array.isArray(targetG.fcmTokens) && targetG.fcmTokens.length)));

      adminSendBusy = true;
      inp.value = '';
      inp.style.height = '46px';
      if (sendBtn) {
        sendBtn.disabled = true;
        sendBtn.textContent = '⏳ Küldés...';
      }

      try {
        const sentObj = await window.SalonService.sendChatMessage(state.activeChatGuestId, 'admin', text);
        // Ha időpontot / napot / „Beírtalak” / „Beszúrlak” üzenetet küldtél, villámgyors 180 napos szinkront indítunk!
        if (/beírtalak|beirtalak|beírlak|beirlak|beszúrlak|beszurlak|beírtam|beirtam|naptárba|naptarba|várlak|varlak|időpont|idopont|hétfő|kedd|szerda|csütörtök|péntek|szombat|holnap|\b\d{1,2}[:.]\d{2}\b/i.test(text) && window.SalonService.triggerCalendarSync) {
          window.SalonService.triggerCalendarSync({ fast: true }).catch(() => {});
        }
        if (!hasPush) {
          showToast('Válasz elküldve! (Nincs Push a vendégnél – belépéskor látja.)');
        } else if (sentObj && sentObj._pushPromise) {
          const timeoutRace = new Promise((res) => setTimeout(() => res({ timeout: true }), 7000));
          const pr = await Promise.race([sentObj._pushPromise, timeoutRace]);
          if (pr && pr.ok && pr.sent) {
            showToast('🔔 Push sikeresen kiküldve a vendég telefonjára!');
          } else if (pr && pr.ok && pr.sent === false) {
            showToast('⚠️ A vendég push tokenje lejárt – belépéskor frissül.');
          } else if (pr && pr.timeout) {
            showToast('Válasz elküldve – Push kézbesítés folyamatban...');
          } else {
            showToast('⚠️ Push továbbítási hiba (ellenőrizd a netet).');
          }
        }
      } finally {
        adminSendBusy = false;
        if (sendBtn) {
          sendBtn.disabled = false;
          sendBtn.textContent = 'Küldés';
        }
      }
    };
    $('#adminChatSendBtn').addEventListener('click', sendAdminMsg);
    const adminChatInpEl = $('#adminChatInput');
    adminChatInpEl.addEventListener('compositionstart', () => { isAdminChatComposing = true; });
    adminChatInpEl.addEventListener('compositionend', () => {
      isAdminChatComposing = false;
      resizeAdminChatInp();
      if (deferredChatThreadRender) {
        deferredChatThreadRender = false;
        renderAdminChatThread(true);
      }
    });
    adminChatInpEl.addEventListener('input', resizeAdminChatInp);
    adminChatInpEl.addEventListener('keydown', (e) => {
      if (isAdminChatComposing || e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendAdminMsg();
      }
    });
    $$('#adminChatQuickChips [data-admin-quick]').forEach((chip) => {
      chip.addEventListener('click', () => {
        $('#adminChatInput').value = chip.dataset.adminQuick;
        resizeAdminChatInp();
        $('#adminChatInput').focus();
      });
    });
    $('#adminChatClearBtn').addEventListener('click', async () => {
      if (!state.activeChatGuestId) return;
      if (!window.confirm('Biztosan törlöd a beszélgetés előzményeit ennél a vendégnél?')) return;
      await window.SalonService.clearGuestChat(state.activeChatGuestId);
      showToast('Beszélgetés törölve.');
    });

    // Elérhetőségek & Messenger mentése
    const normalizeMessengerUrl = (raw) => {
      const val = String(raw || '').trim();
      if (!val) return '';
      if (/^https?:\/\/(m\.me|messenger\.com)\//i.test(val)) return val;
      if (/^(www\.)?(m\.me|messenger\.com)\//i.test(val)) return `https://${val.replace(/^www\./i, '')}`;
      const idMatch = val.match(/profile\.php\?[^#]*id=(\d+)/i);
      if (idMatch && idMatch[1]) return `https://m.me/${idMatch[1]}`;
      const fbMatch = val.match(/facebook\.com\/([^/?#]+)/i);
      if (fbMatch && fbMatch[1] && fbMatch[1] !== 'profile.php') return `https://m.me/${fbMatch[1]}`;
      if (/^https?:\/\//i.test(val)) return val;
      return `https://m.me/${val.replace(/^@/, '')}`;
    };

    const updateMessengerPreview = () => {
      const prev = $('#adminMessengerPreview');
      if (!prev) return;
      const url = normalizeMessengerUrl($('#adminMessengerInput').value);
      prev.innerHTML = url
        ? `Aktív vendég link: <a href="${esc(url)}" target="_blank" rel="noopener">${esc(url)} ↗</a>`
        : 'Üresen hagyva a Messenger gomb rejtve marad a vendégeknél.';
    };
    $('#adminMessengerInput').addEventListener('input', updateMessengerPreview);

    $('#saveContactSettingsBtn').addEventListener('click', async () => {
      const phoneDisp = ($('#adminContactPhoneInput').value || '').trim();
      const messengerRaw = ($('#adminMessengerInput').value || '').trim();
      const iosIdRaw = ($('#adminMessengerIosIdInput').value || '').replace(/\D/g, '').trim();
      const normalized = normalizeMessengerUrl(messengerRaw);
      await window.SalonService.saveContactSettings({
        phoneRaw: phoneDisp.replace(/[^+\d]/g, '') || window.APP_CONFIG.SOS_PHONE_RAW,
        phoneDisplay: phoneDisp || window.APP_CONFIG.SOS_PHONE_DISPLAY,
        messengerHandle: normalized || messengerRaw,
        messengerNumericId: iosIdRaw
      });
      updateMessengerPreview();
      showToast('Telefonszám és Messenger beállítások elmentve!');
    });

    // Extra emlékeztető modál
    $('#closeReminderModal').addEventListener('click', () => $('#reminderModal').classList.add('hidden'));
    $('#reminderModal').addEventListener('click', (e) => {
      if (e.target.id === 'reminderModal') $('#reminderModal').classList.add('hidden');
    });

    $('#sendReminderConfirmBtn').addEventListener('click', async () => {
      if (!state.reminderTarget) return;
      const { appt, guest } = state.reminderTarget;
      const custom = $('#reminderCustomMsg').value.trim();
      const defaultMsg = `Emlékeztető: ${formatHuDateFull(appt.startIso)} (${formatTimeRange(appt.startIso, appt.endIso)}) – szeretettel várlak a szalonban! Kérlek, jelezd vissza, hogy ott leszel-e.`;

      await window.SalonService.sendAppointmentReminder(
        appt.id,
        appt.guestId,
        `🔔 Emlékeztető – ${window.APP_CONFIG.SALON_NAME}`,
        custom || defaultMsg
      );

      $('#reminderModal').classList.add('hidden');
      showToast(`Extra emlékeztető + visszaigazolás kérés elküldve: ${guest.name || appt.title}`);
    });

    // Új Villám-időpont kiküldése
    $('#createFlashSlotBtn').addEventListener('click', async () => {
      const dtVal = $('#flashDateTimeInput').value;
      if (!dtVal) {
        showToast('Add meg a villám-időpont dátumát és idejét!');
        return;
      }
      const durationMin = Number($('#flashDurationSelect').value);
      const note = $('#flashNoteInput').value.trim();

      await window.SalonService.createFlashSlot({
        dateLabel: new Date(dtVal).toISOString(),
        durationMin,
        note
      });
      $('#flashNoteInput').value = '';
      showToast('VIP Villám-időpont kiküldve a feliratkozóknak!');
    });

    // Árlista tabok & mentés
    $('#adminPriceTabCurrent').addEventListener('click', () => {
      state.pricingEditTab = 'current';
      renderPricingEditor();
    });
    $('#adminPriceTabUpcoming').addEventListener('click', () => {
      state.pricingEditTab = 'upcoming';
      renderPricingEditor();
    });

    $('#adminPriceEffectiveDate').addEventListener('input', (e) => {
      if (state.pricingEditTab === 'current') state.pricing.currentEffectiveDate = e.target.value;
      else state.pricing.upcomingEffectiveDate = e.target.value;
    });

    $('#addCategoryBtn').addEventListener('click', () => {
      const target = state.pricingEditTab === 'current' ? state.pricing.current : state.pricing.upcoming;
      target.push({ category: 'Új kategória', items: [{ id: `i_${Date.now()}`, name: 'Új szolgáltatás', price: 6000 }] });
      renderPricingEditor();
    });

    $('#copyAndRaiseBtn').addEventListener('click', () => {
      const raise = Number($('#raiseAmountInput').value) || 0;
      state.pricing.upcoming = (state.pricing.current || []).map((cat) => ({
        category: cat.category,
        items: (cat.items || []).map((it) => ({
          id: it.id,
          name: it.name,
          price: Math.max(0, Number(it.price || 0) + raise)
        }))
      }));
      state.pricingEditTab = 'upcoming';
      renderPricingEditor();
      $('#copyRaiseDisclosure').classList.remove('open');
      showToast(`Aktuális árlista átmásolva +${raise.toLocaleString('hu-HU')} Ft emeléssel! Ne felejtsd el elmenteni.`);
    });

    $('#savePricingBtn').addEventListener('click', async () => {
      await window.SalonService.savePricing(state.pricing);
      showToast('Árlista sikeresen elmentve!');
    });

    // QR gombok
    $('#regenerateQrBtn').addEventListener('click', renderQrCodes);
    const dlApkBtn = $('#downloadApkQrBtn');
    const prApkBtn = $('#printApkQrBtn');
    if (dlApkBtn) dlApkBtn.addEventListener('click', () => downloadCanvasPng('qrApkCanvas', 'android-app-letoltes-qr.png'));
    if (prApkBtn) {
      prApkBtn.addEventListener('click', () =>
        printQrCard('qrApkCanvas', 'Forfex VIP – Android Alkalmazás', 'Olvasd be Android telefonnal a natív alkalmazás letöltéséhez!')
      );
    }
    $('#downloadGuestQrBtn').addEventListener('click', () => downloadCanvasPng('qrGuestCanvas', 'vendeg-szalon-qr.png'));
    $('#downloadAdminQrBtn').addEventListener('click', () => downloadCanvasPng('qrAdminCanvas', 'admin-szalon-qr.png'));
    $('#printGuestQrBtn').addEventListener('click', () =>
      printQrCard('qrGuestCanvas', 'VIP Vendég Alkalmazás', 'Olvasd be a kameráddal és add a kezdőképernyődhöz!')
    );
    $('#printAdminQrBtn').addEventListener('click', () =>
      printQrCard('qrAdminCanvas', 'Admin Vezérlőpult', 'Fodrász alkalmazás telepítéséhez')
    );

    // Biometrikus belépés gombok
    const bioLoginBtn = $('#bioLoginBtn');
    if (bioLoginBtn) {
      bioLoginBtn.addEventListener('click', () => loginWithBiometrics(false));
    }
    const enableBioBtn = $('#enableBioBtn');
    if (enableBioBtn) {
      enableBioBtn.addEventListener('click', registerBiometrics);
    }
    const disableBioBtn = $('#disableBioBtn');
    if (disableBioBtn) {
      disableBioBtn.addEventListener('click', async () => {
        localStorage.removeItem(BIO_CRED_KEY);
        await updateBioSettingsUI();
        showToast('Biometrikus belépés kikapcsolva ezen az eszközön.');
      });
    }

    // PIN módosítás
    $('#changePinBtn').addEventListener('click', async () => {
      const p1 = $('#newPinInput').value.trim();
      const p2 = $('#confirmNewPinInput').value.trim();
      if (!/^\d{4,6}$/.test(p1)) {
        showToast('A PIN-kód pontosan 4–6 számjegyből álljon!');
        return;
      }
      if (p1 !== p2) {
        showToast('A két beírt PIN-kód nem egyezik!');
        return;
      }
      const hash = await window.SalonService.hashPin(p1);
      await window.SalonService.saveAdminPinHash(hash);
      state.adminConfig.pinHash = hash;
      localStorage.setItem(PIN_CACHE_KEY, hash);
      $('#newPinInput').value = '';
      $('#confirmNewPinInput').value = '';
      showToast('Admin PIN-kód sikeresen megváltoztatva!');
    });
  }

  function switchAdminTab(target) {
    $$('.tab-section').forEach((s) => s.classList.toggle('active', s.id === `admin-tab-${target}`));
    $$('[data-admin-tab]').forEach((b) => b.classList.toggle('active', b.dataset.adminTab === target));
    if (target === 'settings') renderQrCodes();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function renderAdminUrgentAlerts() {
    if (!window.PwaUX) return;
    const now = new Date();
    const gMap = guestMap();
    const alerts = [];

    // 1. Függőben lévő 4x SOS kérések (LEGKIEMELTEBB PIROS PULZÁLÓ SÁV)
    const pendingSos = state.sosRequests.filter((r) => r.status === 'pending');
    pendingSos.forEach((req) => {
      alerts.push({
        type: 'danger',
        icon: '🚨',
        title: `SOS (4x ÁR) KÉRÉS: ${req.guestName}`,
        subtitle: `${req.serviceName} (${formatHuf(req.sosPrice)}) · ${req.intervalSummary}`,
        cta: 'Elbírálás',
        onClick: () => switchAdminTab('flashsos')
      });
    });

    // 2. Mai 10 perces késések (közvetlen Törlés gombbal a sávon!)
    const lateToday = state.appointments.filter(
      (a) => a.lateNotice && isSameDay(new Date(a.startIso), now)
    );
    lateToday.forEach((a) => {
      const g = gMap[a.guestId] || {};
      alerts.push({
        type: 'danger',
        icon: '⏱️',
        title: `+10 PERC KÉSÉS: ${g.name || a.title || 'Vendég'}`,
        subtitle: `Mai időpont: ${formatTimeRange(a.startIso, a.endIso)}`,
        cta: '✓ Törlés',
        onClick: async () => {
          await window.SalonService.dismissLateNotice(a.id);
          showToast('Késés jelzés törölve.');
        },
        secondaryCta: 'Naptár',
        onSecondaryClick: () => switchAdminTab('calendar')
      });
    });

    // 2b. Emlékeztetőre érkezett LEMONDÁSOK (felszabadult időpont!)
    const cancelledAppts = state.appointments.filter(
      (a) => a.attendanceStatus === 'cancelled' && !a.attendanceAlertDismissed && new Date(a.endIso || a.startIso) >= now
    );
    cancelledAppts.forEach((a) => {
      const g = gMap[a.guestId] || {};
      alerts.push({
        type: 'danger',
        icon: '❌',
        title: `LEMONDÁS: ${g.name || a.title || 'Vendég'} nem tud jönni!`,
        subtitle: `${formatHuDateFull(a.startIso)} · ${formatTimeRange(a.startIso, a.endIso)}`,
        cta: '✓ Törlés',
        onClick: async () => {
          await window.SalonService.dismissAttendanceAlert(a.id);
          showToast('Lemondás jelzés eltávolítva.');
        },
        secondaryCta: '⚡ Villám',
        onSecondaryClick: () => switchAdminTab('flashsos')
      });
    });

    // 3. Aktív villám-időpont jelentkezők
    let flashApplicantsCount = 0;
    state.flashSlots
      .filter((s) => s.status === 'open')
      .forEach((s) => {
        flashApplicantsCount += Object.keys(s.applicants || {}).length;
      });
    if (flashApplicantsCount > 0) {
      alerts.push({
        type: 'accent',
        icon: '⚡',
        title: `${flashApplicantsCount} VIP VILLÁM-JELENTKEZŐ VÁR JÓVÁHAGYÁSRA!`,
        subtitle: 'Válaszd ki, kié legyen a felszabadult időpont.',
        cta: 'Megnézem',
        onClick: () => switchAdminTab('flashsos')
      });
    }

    // 4. Olvasatlan vendég üzenetek (Időpontkérés / Chat)
    const unreadGuests = state.guests.filter((g) => Number(g.unreadForAdmin) > 0);
    unreadGuests.forEach((g) => {
      alerts.push({
        type: 'accent',
        icon: '💬',
        title: `ÚJ ÜZENET: ${g.name} (${g.unreadForAdmin})`,
        subtitle: g.lastMessagePreview || 'Koppints a válaszhoz!',
        cta: 'Válasz',
        onClick: () => openAdminChat(g.id)
      });
    });

    // 5. Párosításra váró új vendégek
    const pendingGuests = state.guests.filter((g) => !g.paired);
    if (pendingGuests.length > 0) {
      alerts.push({
        type: 'accent',
        icon: '👤',
        title: `${pendingGuests.length} új vendég párosításra vár`,
        subtitle: 'Add meg a Google Naptár nevét a szinkronhoz.',
        cta: 'Párosítás',
        onClick: () => switchAdminTab('guests')
      });
    }

    const totalUnreadMsgs = unreadGuests.reduce((acc, g) => acc + (Number(g.unreadForAdmin) || 0), 0);
    const hdrCount = $('#adminHeaderChatCount');
    const hdrBtn = $('#adminHeaderChatBtn');
    if (hdrCount) hdrCount.textContent = String(totalUnreadMsgs);
    if (hdrBtn) {
      hdrBtn.style.borderColor = totalUnreadMsgs > 0 ? '#EF4444' : '';
      hdrBtn.style.background = totalUnreadMsgs > 0 ? 'rgba(220, 38, 38, 0.28)' : '';
      hdrBtn.style.color = totalUnreadMsgs > 0 ? '#FFFFFF' : '';
    }
    window.PwaUX.renderUrgentStack('adminUrgentStack', alerts);
    window.PwaUX.setNavBadge('adminCalNavBadge', lateToday.length, lateToday.length > 0);
    window.PwaUX.setNavBadge('adminSosNavBadge', pendingSos.length + flashApplicantsCount, pendingSos.length > 0 || flashApplicantsCount > 0);
    window.PwaUX.setNavBadge('adminMsgNavBadge', totalUnreadMsgs, totalUnreadMsgs > 0);
    window.PwaUX.setNavBadge('adminGuestNavBadge', pendingGuests.length, false);

    // Admin Főképernyő ikon jelvény (piros pötty/szám a telefon asztalán!)
    try {
      const adminTotal = pendingSos.length + lateToday.length + cancelledAppts.length + totalUnreadMsgs + flashApplicantsCount;
      if (navigator.setAppBadge && adminTotal > 0) {
        navigator.setAppBadge(adminTotal).catch(() => {});
      } else if (navigator.clearAppBadge && adminTotal === 0) {
        navigator.clearAppBadge().catch(() => {});
      }
    } catch (_) {}
  }

  function updateAdminPushStatusUI(text) {
    const el = $('#adminPushStatusText');
    if (el) el.textContent = `Állapot: ${text}`;
  }

  let subscriptionsStarted = false;
  function startAdminSubscriptions() {
    if (subscriptionsStarted) return;
    subscriptionsStarted = true;

    let guestsLoaded = false;
    let prevPendingGuestIds = new Set();
    let prevUnreadMap = {};
    window.SalonService.subscribeAllGuests((guests) => {
      const pendingNow = guests.filter((g) => !g.paired);
      if (guestsLoaded && window.PwaUX) {
        const newest = pendingNow.find((g) => !prevPendingGuestIds.has(g.id));
        if (newest) {
          window.PwaUX.playTone('normal');
          window.PwaUX.vibrate('normal');
          showToast(`👤 Új vendég regisztrált: ${newest.name}`);
        }
        guests.forEach((g) => {
          const curU = Number(g.unreadForAdmin) || 0;
          const oldU = prevUnreadMap[g.id] || 0;
          if (curU > oldU && state.activeChatGuestId !== g.id) {
            window.PwaUX.showAttentionAlert({
              title: `💬 Új üzenet: ${g.name}`,
              body: g.lastMessagePreview || 'Új üzenetet küldött az alkalmazásban.',
              level: 'urgent',
              actionLabel: 'Válasz most',
              onAction: () => openAdminChat(g.id)
            });
          }
        });
      }
      prevPendingGuestIds = new Set(pendingNow.map((g) => g.id));
      prevUnreadMap = {};
      guests.forEach((g) => { prevUnreadMap[g.id] = Number(g.unreadForAdmin) || 0; });
      guestsLoaded = true;
      state.guests = guests;
      if (state.activeChatGuestId) {
        // Nyitott chat modálnál NE építsük újra a háttér DOM-ot (a Samsung billentyűzet emojijai/ékezetei így SOHA nem vesznek el elsőre sem!)
        deferredBgRender = true;
        renderAdminChatThread();
        const openG = guests.find((x) => x.id === state.activeChatGuestId);
        if (openG && Number(openG.unreadForAdmin) > 0) {
          window.SalonService.markChatRead(state.activeChatGuestId, 'admin');
        }
      } else {
        renderGuests();
        renderCalendar();
        renderFlashWaitlist();
      }
    });

    window.SalonService.subscribeContactSettings((contact) => {
      state.contact = contact;
      const pInp = $('#adminContactPhoneInput');
      const mInp = $('#adminMessengerInput');
      const iosInp = $('#adminMessengerIosIdInput');
      if (pInp && document.activeElement !== pInp) pInp.value = contact.phoneDisplay || '';
      if (mInp && document.activeElement !== mInp) mInp.value = contact.messengerHandle || '';
      if (iosInp && document.activeElement !== iosInp) iosInp.value = contact.messengerNumericId || '';
      const prev = $('#adminMessengerPreview');
      if (prev && contact.messengerHandle) {
        prev.innerHTML = `Aktív vendég link: <a href="${esc(contact.messengerHandle)}" target="_blank" rel="noopener">${esc(contact.messengerHandle)} ↗</a>`;
      }
    });

    let apptsLoaded = false;
    let prevLateIds = new Set();
    let prevCancelledIds = new Set();
    let prevConfirmedIds = new Set();
    let prevCheckinMap = {};
    window.SalonService.subscribeAllAppointments((appts) => {
      const now = new Date();
      const lateNow = appts.filter((a) => a.lateNotice && isSameDay(new Date(a.startIso), now));
      const cancelledNow = appts.filter((a) => a.attendanceStatus === 'cancelled' && !a.attendanceAlertDismissed && new Date(a.endIso || a.startIso) >= now);
      const confirmedNow = appts.filter((a) => a.attendanceStatus === 'confirmed' && new Date(a.endIso || a.startIso) >= now);

      if (apptsLoaded && window.PwaUX) {
        appts.forEach((a) => {
          const prev = prevCheckinMap[a.id];
          if (!prev) return;
          const moodChanged = a.mood && a.mood !== prev.mood;
          const drinkChanged = a.drink && a.drink !== prev.drink;
          if (moodChanged || drinkChanged) {
            const g = guestMap()[a.guestId] || {};
            const bits = [];
            if (moodChanged) bits.push(`Hangulat: ${a.mood}`);
            if (drinkChanged) bits.push(`Ital: ${a.drink}`);
            window.PwaUX.playTone('normal');
            window.PwaUX.vibrate('normal');
            showToast(`☕ ${g.name || 'Vendég'} – ${bits.join(' · ')}`);
          }
        });
        const newLate = lateNow.find((a) => !prevLateIds.has(a.id));
        if (newLate) {
          const g = guestMap()[newLate.guestId] || {};
          window.PwaUX.showAttentionAlert({
            title: '⏱️ +10 perc késés jelzés!',
            body: `${g.name || newLate.title || 'Egy vendéged'} jelezte, hogy 10 percet késik a mai időpontjáról (${formatTimeRange(newLate.startIso, newLate.endIso)}).`,
            level: 'urgent',
            actionLabel: 'Naptár megnyitása',
            onAction: () => switchAdminTab('calendar')
          });
        }
        const newCancel = cancelledNow.find((a) => !prevCancelledIds.has(a.id));
        if (newCancel) {
          const g = guestMap()[newCancel.guestId] || {};
          window.PwaUX.showAttentionAlert({
            title: `❌ LEMONDÁS: ${g.name || newCancel.title || 'Vendég'}`,
            body: `Jelezte, hogy sajnos nem tud elmenni (${formatHuDateFull(newCancel.startIso)} ${formatTimeRange(newCancel.startIso, newCancel.endIso)}). Akár ki is küldheted Villám-időpontként!`,
            level: 'urgent',
            actionLabel: '⚡ Villám-időpont küldése',
            onAction: () => switchAdminTab('flashsos')
          });
        }
        const newConfirm = confirmedNow.find((a) => !prevConfirmedIds.has(a.id));
        if (newConfirm) {
          const g = guestMap()[newConfirm.guestId] || {};
          window.PwaUX.playTone('normal');
          window.PwaUX.vibrate('normal');
          showToast(`✅ ${g.name || 'Vendég'} visszaigazolta: Ott leszek!`);
        }
      }
      prevLateIds = new Set(lateNow.map((a) => a.id));
      prevCancelledIds = new Set(cancelledNow.map((a) => a.id));
      prevConfirmedIds = new Set(confirmedNow.map((a) => a.id));
      prevCheckinMap = {};
      appts.forEach((a) => { prevCheckinMap[a.id] = { mood: a.mood || '', drink: a.drink || '' }; });
      apptsLoaded = true;
      state.appointments = appts;
      if (state.activeChatGuestId) {
        deferredBgRender = true;
      } else {
        renderCalendar();
        renderGuests();
        renderAdminUrgentAlerts();
      }
    });

    let sosLoaded = false;
    let prevSosIds = new Set();
    window.SalonService.subscribeAllSos((sos) => {
      const pendingNow = sos.filter((r) => r.status === 'pending');
      if (sosLoaded && window.PwaUX) {
        const newSos = pendingNow.find((r) => !prevSosIds.has(r.id));
        if (newSos) {
          window.PwaUX.showAttentionAlert({
            title: '🚨 ÚJ SOS (4x ÁR) KÉRÉS!',
            body: `${newSos.guestName}: ${newSos.serviceName} (${formatHuf(newSos.sosPrice)}) – ${newSos.intervalSummary}`,
            level: 'urgent',
            actionLabel: 'Elbírálás most',
            onAction: () => switchAdminTab('flashsos')
          });
        }
      }
      prevSosIds = new Set(pendingNow.map((r) => r.id));
      sosLoaded = true;
      state.sosRequests = sos;
      renderFlashAndSos();
    });

    let flashLoaded = false;
    let prevApplicantCount = 0;
    window.SalonService.subscribeFlashSlots((slots) => {
      let count = 0;
      slots.filter((s) => s.status === 'open').forEach((s) => { count += Object.keys(s.applicants || {}).length; });
      if (flashLoaded && count > prevApplicantCount && window.PwaUX) {
        window.PwaUX.showAttentionAlert({
          title: '⚡ Új Villám-időpont jelentkező!',
          body: 'Egy vendéged jelentkezett az aktív VIP villám-időpontra!',
          level: 'urgent',
          actionLabel: 'Jelentkezők megnyitása',
          onAction: () => switchAdminTab('flashsos')
        });
      }
      prevApplicantCount = count;
      flashLoaded = true;
      state.flashSlots = slots;
      renderFlashAndSos();
    });

    window.SalonService.subscribePricing((pricing) => {
      state.pricing = JSON.parse(JSON.stringify(pricing));
      renderPricingEditor();
    });

    if (window.SalonService.subscribeAnnouncement) {
      window.SalonService.subscribeAnnouncement((ann) => {
        state.announcement = ann;
        renderAdminAnnouncementStatus();
      });
    }

    if (window.SalonService.subscribePushLogs) {
      window.SalonService.subscribePushLogs((logs) => {
        if (state.activeChatGuestId) return;
        const box = $('#adminPushLogsList');
        if (!box) return;
        if (!logs || !logs.length) {
          box.innerHTML = '<p class="small muted">Még nincs rögzített szerver-push (az első új értesítés után azonnal itt jelenik meg).</p>';
          return;
        }
        box.innerHTML = logs.map((l) => {
          const dt = l.createdAt ? new Date(l.createdAt) : null;
          const timeStr = dt && !isNaN(dt.getTime())
            ? dt.toLocaleString('hu-HU', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
            : '';
          const target = l.targetRole === 'admin' ? 'Admin' : (l.guestName || l.guestId || 'Vendég');
          const ok = l.status === 'delivered_fcm' && Number(l.sentCount) > 0;
          const badge = ok
            ? `<span class="badge badge-success">✓ ${l.sentCount}/${l.totalTokens} eszköz</span>`
            : l.status === 'no_tokens'
              ? '<span class="badge badge-warning">Nincs Push engedélyezve</span>'
              : '<span class="badge badge-danger">Sikertelen</span>';
          return `
            <div style="padding:8px 10px;border:1px solid var(--border);border-radius:10px;background:var(--surface-2);">
              <div class="row-between" style="gap:6px;flex-wrap:wrap;">
                <strong style="font-size:0.84rem;">${esc(target)} · ${esc(l.title || '')}</strong>
                ${badge}
              </div>
              <div class="small muted" style="margin-top:2px;">${esc((l.body || '').slice(0, 90))}</div>
              <div class="small muted" style="font-size:0.72rem;margin-top:2px;">${esc(timeStr)}</div>
            </div>`;
        }).join('');
      }, 25);
    }

    if (window.SalonService.subscribeCalendarTypos) {
      const DISMISSED_TYPOS_KEY = 'forfex_dismissed_cal_typos_v1';
      const getDismissedTypos = () => {
        try { return JSON.parse(localStorage.getItem(DISMISSED_TYPOS_KEY) || '{}'); } catch (_) { return {}; }
      };
      const dismissTypoKey = (k) => {
        const map = getDismissedTypos();
        map[k] = Date.now();
        localStorage.setItem(DISMISSED_TYPOS_KEY, JSON.stringify(map));
      };
      let latestTypoItems = [];
      const renderCalendarTypos = () => {
        const wrap = $('#adminCalendarTyposWrap');
        if (!wrap) return;
        const dismissed = getDismissedTypos();
        const visible = (latestTypoItems || []).filter((t) => {
          if (!t || !t.title) return false;
          const dKey = `${t.title.toLowerCase()}::${t.suggestedGuestId || ''}`;
          return !dismissed[dKey] && !dismissed[t.id];
        });
        if (!visible.length) {
          wrap.classList.add('hidden');
          wrap.innerHTML = '';
          return;
        }
        wrap.classList.remove('hidden');
        wrap.innerHTML = `
          <div class="card" style="border-color:rgba(245,158,11,0.45);background:rgba(245,158,11,0.08);">
            <div class="row-between" style="gap:8px;">
              <div>
                <div class="card-eyebrow" style="color:#d97706;">⚠️ Naptár elírás-figyelő</div>
                <div style="font-weight:700;font-size:0.95rem;">${visible.length} gyanús elírás a következő 30 napban</div>
              </div>
            </div>
            <div class="stack-sm mt-2">
              ${visible.map((t) => {
                const when = t.startIso ? `${formatHuDateFull(t.startIso)} ${formatTimeRange(t.startIso, t.startIso).split('–')[0]}` : '';
                const dKey = `${t.title.toLowerCase()}::${t.suggestedGuestId || ''}`;
                return `
                  <div style="padding:10px 12px;border-radius:10px;background:var(--surface);border:1px solid var(--border);">
                    <div style="font-weight:600;font-size:0.88rem;">„${esc(t.title)}” → <strong>${esc(t.suggestedGuestName || t.suggestedKeyword)}</strong>?</div>
                    <div class="small muted" style="margin-top:2px;">${esc(when)} · Javítsd a Google Naptárban, vagy add hozzá kulcsszóként!</div>
                    <div class="row-gap mt-2" style="flex-wrap:wrap;">
                      <button class="btn btn-sm btn-primary" type="button" data-typo-add-kw="${esc(t.suggestedGuestId || '')}" data-typo-title="${esc(t.title)}" data-typo-dkey="${esc(dKey)}">+ Kulcsszóként hozzáadom</button>
                      <button class="btn btn-sm btn-ghost" type="button" data-typo-dismiss="${esc(dKey)}">✕ Nem elírás (elrejtés)</button>
                    </div>
                  </div>`;
              }).join('')}
            </div>
          </div>`;

        wrap.querySelectorAll('[data-typo-dismiss]').forEach((btn) => {
          btn.addEventListener('click', () => {
            dismissTypoKey(btn.dataset.typoDismiss);
            renderCalendarTypos();
            showToast('Figyelmeztetés elrejtve.');
          });
        });
        wrap.querySelectorAll('[data-typo-add-kw]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const gid = btn.dataset.typoAddKw;
            const rawTitle = (btn.dataset.typoTitle || '').trim();
            const dKey = btn.dataset.typoDkey;
            const g = state.guests.find((x) => x.id === gid);
            if (!g || !rawTitle) return;
            const existingKw = String(g.calendarKeyword || '').trim();
            const nextKw = existingKw ? `${existingKw}, ${rawTitle}` : rawTitle;
            await window.SalonService.updateGuest(gid, { calendarKeyword: nextKw });
            dismissTypoKey(dKey);
            renderCalendarTypos();
            showToast(`✅ „${rawTitle}” hozzáadva ${g.name} kulcsszavaihoz – szinkronizálás...`);
            if (window.SalonService.triggerCalendarSync) {
              window.SalonService.triggerCalendarSync().catch(() => {});
            }
          });
        });
      };
      window.SalonService.subscribeCalendarTypos((doc) => {
        latestTypoItems = (doc && Array.isArray(doc.items)) ? doc.items : [];
        if (!state.activeChatGuestId) renderCalendarTypos();
      });
    }

    if (window.SalonService.subscribeServerUsage) {
      window.SalonService.subscribeServerUsage(({ usage, calSync }) => {
        if (state.activeChatGuestId) return;
        const box = $('#adminServerUsageBody');
        if (!box) return;
        const now = new Date();
        const ymKey = `${now.getFullYear()}_${String(now.getMonth() + 1).padStart(2, '0')}`;
        const ymLabel = `${now.getFullYear()}. ${String(now.getMonth() + 1).padStart(2, '0')}. hó`;
        const m = (usage && usage.months && usage.months[ymKey]) || {};
        const inv = Number(m.invocations || 0);
        const reads = Number(m.estReads || 0);
        const writes = Number(m.estWrites || 0);
        const pushes = Number(m.pushes || 0);
        const syncs = Number(m.calendarSyncs || 0);

        const barRow = (label, used, limit, unitSuffix) => {
          const pct = Math.min(100, (used / limit) * 100);
          const pctText = pct < 0.01 && used > 0 ? '< 0,01%' : `${pct.toFixed(2).replace('.', ',')}%`;
          const color = pct >= 85 ? '#ef4444' : pct >= 60 ? '#f59e0b' : '#10b981';
          const visualWidth = used > 0 ? Math.max(2, pct) : 0;
          return `
            <div style="padding:8px 10px;border:1px solid var(--border);border-radius:10px;background:var(--surface-2);">
              <div class="row-between" style="font-size:0.84rem;gap:6px;">
                <span><strong>${esc(label)}</strong></span>
                <span style="font-weight:700;color:${color};">${esc(pctText)}</span>
              </div>
              <div style="height:6px;border-radius:99px;background:rgba(148,163,184,0.22);margin:6px 0 4px;overflow:hidden;">
                <div style="height:100%;width:${visualWidth}%;background:${color};border-radius:99px;transition:width 0.3s ease;"></div>
              </div>
              <div class="small muted" style="font-size:0.74rem;">${used.toLocaleString('hu-HU')} / ${limit.toLocaleString('hu-HU')} ${esc(unitSuffix || '')}</div>
            </div>`;
        };

        const expMs = Number(calSync && calSync.watchExpirationMs || 0);
        const watchOk = expMs > Date.now();
        const watchDate = expMs ? new Date(expMs).toLocaleDateString('hu-HU', { month: 'short', day: 'numeric' }) : '–';

        box.innerHTML = `
          <div class="row-between small muted" style="margin-bottom:4px;">
            <span>Aktuális hónap: <strong>${esc(ymLabel)}</strong></span>
            <span>${watchOk ? `🟢 Webhook él (${esc(watchDate)}-ig)` : '🟡 Webhook frissül'}</span>
          </div>
          ${barRow('Szerver hívások (Cloud Functions)', inv, 2000000, 'hívás / hó ingyenes')}
          ${barRow('Szerver adatbázis-olvasás (becsült)', reads, 1500000, 'olvasás / hó ingyenes')}
          ${barRow('Szerver adatbázis-írás (becsült)', writes, 600000, 'írás / hó ingyenes')}
          ${barRow('Időzített feladatok (Scheduler)', 1, 3, 'db ingyenes feladat')}
          <div class="small muted" style="padding:6px 2px 0;font-size:0.78rem;">
            🔔 Push értesítések ebben a hónapban: <strong>${pushes.toLocaleString('hu-HU')} db</strong> (korlátlan · 0 Ft) · 🔄 Naptárszinkron: <strong>${syncs.toLocaleString('hu-HU')}×</strong>
          </div>`;
      });
    }

    // Villámgyors automatikus Google Naptár háttér-szinkron (180 napos turbó ablak):
    // Amint visszaváltasz a Google Naptárból a Forfex Adminba (5 mp-es védelemmel), 2-3 mp alatt átírja az új időpontot a vendéghez is!
    const triggerAdminAutoCalendarSync = () => {
      if (!window.SalonService.isAppsScriptConfigured || !window.SalonService.isAppsScriptConfigured()) return;
      const key = 'forfex_admin_auto_sync_ts';
      const lastTs = Number(localStorage.getItem(key) || 0);
      if (Date.now() - lastTs > 5 * 1000) {
        localStorage.setItem(key, String(Date.now()));
        window.SalonService.triggerCalendarSync({ fast: true }).catch(() => {});
      }
    };
    triggerAdminAutoCalendarSync();
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') triggerAdminAutoCalendarSync();
    });
    window.addEventListener('focus', triggerAdminAutoCalendarSync);

    if (window.SalonService.isNativeAndroidApp && window.SalonService.isNativeAndroidApp()) {
      const syncNativeAdminPush = () => {
        window.SalonService.syncPushTokenIfGranted('admin').then((r) => {
          if (r && r.ok) {
            $('#adminPushBanner').classList.add('hidden');
            updateAdminPushStatusUI('aktív – Natív Android Admin App Push engedélyezve (zárt appnál is ébred)! ✅');
          } else if (r && r.enabled === false) {
            $('#adminPushBanner').classList.remove('hidden');
            updateAdminPushStatusUI('nincs engedélyezve – koppints a Bekapcsolás gombra!');
          } else {
            $('#adminPushBanner').classList.add('hidden');
            updateAdminPushStatusUI('natív Push csatlakozás folyamatban...');
            setTimeout(() => {
              window.SalonService.syncPushTokenIfGranted('admin').then((r2) => {
                if (r2 && r2.ok) {
                  $('#adminPushBanner').classList.add('hidden');
                  updateAdminPushStatusUI('aktív – Natív Android Admin App Push engedélyezve (zárt appnál is ébred)! ✅');
                }
              });
            }, 2500);
          }
          const prevCb = window.onForfexNativeFcmToken;
          window.onForfexNativeFcmToken = (freshTok) => {
            if (typeof prevCb === 'function') prevCb(freshTok);
            if (freshTok) {
              $('#adminPushBanner').classList.add('hidden');
              updateAdminPushStatusUI('aktív – Natív Android Admin App Push engedélyezve (zárt appnál is ébred)! ✅');
            }
          };
        });
      };
      syncNativeAdminPush();

      // Natív Admin APK v1.4.0+ – 1 koppintásos akkumulátor-korlátozás feloldás
      const nativeBridge = window.ForfexNative;
      if (nativeBridge && typeof nativeBridge.isBatteryOptimizationIgnored === 'function') {
        const refreshAdminBatteryUI = (ignored) => {
          const banner = $('#adminBatteryBanner');
          const statusEl = $('#adminBatteryStatusText');
          const btn = $('#adminBatteryBtn');
          if (ignored) {
            if (banner) banner.classList.add('hidden');
            if (btn) btn.classList.add('hidden');
            if (statusEl) {
              statusEl.textContent = '🔋 Háttér-védelem: Nem korlátozott (soha nem alszik el) ✅';
              statusEl.classList.remove('hidden');
            }
          } else {
            if (banner) banner.classList.remove('hidden');
            if (btn) btn.classList.remove('hidden');
            if (statusEl) {
              statusEl.textContent = '🔋 Háttér-védelem: Korlátozott – koppints az 1 gombos feloldáshoz!';
              statusEl.classList.remove('hidden');
            }
          }
        };
        const askAdminBattery = () => {
          try {
            nativeBridge.requestIgnoreBatteryOptimization();
          } catch (_) {}
        };
        const b1 = $('#adminEnableBatteryBtn');
        const b2 = $('#adminBatteryBtn');
        if (b1 && !b1.dataset.bound) { b1.dataset.bound = '1'; b1.addEventListener('click', askAdminBattery); }
        if (b2 && !b2.dataset.bound) { b2.dataset.bound = '1'; b2.addEventListener('click', askAdminBattery); }
        window.__forfexBatteryStatusChanged = (ok) => {
          refreshAdminBatteryUI(!!ok);
          if (ok) showToast('🔋 Háttér-védelem bekapcsolva! Az Admin app többé nem alszik el. ✅');
        };
        try {
          refreshAdminBatteryUI(!!nativeBridge.isBatteryOptimizationIgnored());
        } catch (_) {}
      }

      // Régi Admin APK (< v1.4.0) 1 koppintásos frissítés jelzése
      const latestAdminCode = Number(window.APP_CONFIG && window.APP_CONFIG.LATEST_APK_VERSION_CODE) || 6;
      const curAdminCode = nativeBridge && typeof nativeBridge.getAppVersionCode === 'function'
        ? Number(nativeBridge.getAppVersionCode() || 0)
        : (nativeBridge && typeof nativeBridge.isBatteryOptimizationIgnored === 'function' ? latestAdminCode : 5);
      if (curAdminCode < latestAdminCode) {
        const disKey = `forfex_admin_apk_dismiss_v${latestAdminCode}`;
        const ab = $('#adminApkUpdateBanner');
        const abBtn = $('#adminApkUpdateBtn');
        const abDis = $('#dismissAdminApkUpdateBtn');
        const openAdminApk = () => {
          const url = (window.APP_CONFIG && window.APP_CONFIG.ADMIN_APK_URL) || 'https://github.com/levipaszi/szalon-app/releases/latest/download/ForfexAdmin.apk';
          window.open(url, '_blank');
        };
        if (abBtn && !abBtn.dataset.bound) { abBtn.dataset.bound = '1'; abBtn.addEventListener('click', openAdminApk); }
        if (abDis && !abDis.dataset.bound) {
          abDis.dataset.bound = '1';
          abDis.addEventListener('click', () => {
            localStorage.setItem(disKey, '1');
            if (ab) ab.classList.add('hidden');
          });
        }
        if (ab && !localStorage.getItem(disKey)) ab.classList.remove('hidden');
      }
    } else if (typeof Notification !== 'undefined') {
      if (Notification.permission === 'granted') {
        $('#adminPushBanner').classList.add('hidden');
        window.SalonService.syncPushTokenIfGranted('admin').then((r) => {
          updateAdminPushStatusUI(
            r.ok
              ? 'aktív – ez az eszköz regisztrálva van háttér Push értesítésekre! ✅'
              : `figyelem: ${r.reason || 'kattints az Eszköz regisztrálása gombra!'}`
          );
        });
      } else if (Notification.permission === 'default') {
        $('#adminPushBanner').classList.remove('hidden');
        updateAdminPushStatusUI('még nincs engedélyezve – koppints a Bekapcsolás gombra!');
      } else {
        updateAdminPushStatusUI('le van tiltva a böngészőben! A telefon beállításaiban engedélyezd az értesítéseket.');
      }
    } else if (/iphone|ipad|ipod/i.test(navigator.userAgent)) {
      const pb = $('#adminPushBanner');
      pb.innerHTML = '<span><strong>📲 iPhone:</strong> Háttér értesítésekhez előbb add hozzá az Admin oldalt a Főképernyőhöz (Megosztás ⬆️ → Főképernyőhöz adás ＋), és onnan nyisd meg!</span>';
      pb.classList.remove('hidden');
      updateAdminPushStatusUI('iPhone-on csak a Főképernyőre telepített ikonból megnyitva működnek a háttér értesítések.');
    }
  }

  async function bootstrap() {
    $('#adminSalonTitle').textContent = 'Forfex Admin';

    if ('serviceWorker' in navigator) {
      const isNativeAndroid =
        !!(window.ForfexNative && window.ForfexNative.isNativeAndroid && window.ForfexNative.isNativeAndroid()) ||
        /ForfexNativeAndroid/i.test(navigator.userAgent || '');
      if (isNativeAndroid) {
        navigator.serviceWorker.getRegistrations().then((regs) => {
          regs.forEach((r) => r.unregister().catch(() => {}));
        }).catch(() => {});
        if (window.caches && caches.keys) {
          caches.keys().then((ks) => ks.forEach((k) => caches.delete(k).catch(() => {}))).catch(() => {});
        }
        // GitHub Pages 10 perces HTTP cache (max-age=600) megkerülése natív WebView-ban:
        // Ha újabb ?v=XX verzió van kint a szerveren, azonnal frissít!
        const checkNativeHtmlUpdate = () => {
          const curScript = document.querySelector('script[src*="js/admin.js?v="]');
          const curMatch = curScript && curScript.getAttribute('src').match(/\?v=(\d+)/);
          const curVer = curMatch ? curMatch[1] : '';
          if (!curVer) return;
          fetch(`./admin.html?_chk=${Date.now()}`, { cache: 'no-store' })
            .then((r) => (r.ok ? r.text() : ''))
            .then((html) => {
              const m = html && html.match(/js\/admin\.js\?v=(\d+)/);
              const nextVer = m ? m[1] : '';
              if (nextVer && nextVer !== curVer && sessionStorage.getItem('forfex_native_reloaded_v') !== nextVer) {
                const activeTag = (document.activeElement && document.activeElement.tagName || '').toUpperCase();
                if (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT') return;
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
          if (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT') return;
          swReloading = true;
          window.location.reload();
        });
        navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then((reg) => {
          document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') {
              const lastUpd = Number(sessionStorage.getItem('forfex_admin_sw_upd_ts') || 0);
              if (Date.now() - lastUpd > 10 * 60 * 1000) {
                sessionStorage.setItem('forfex_admin_sw_upd_ts', String(Date.now()));
                reg.update().catch(() => {});
              }
            }
          });
        }).catch(() => {});
      }
    }

    if (window.PwaUX) {
      window.PwaUX.initInstallPrompt({
        role: 'admin',
        containerId: 'adminInstallBanner',
        headerBtnId: 'adminInstallHeaderBtn'
      });
    }

    const { demoMode } = await window.SalonService.init();
    if (demoMode) $('#adminDemoBanner').classList.remove('hidden');

    window.SalonService.onForegroundPush(({ title, body }) => {
      if (window.PwaUX) {
        window.PwaUX.showAttentionAlert({
          title,
          body,
          level: 'urgent',
          actionLabel: /sos|villám/i.test(`${title} ${body}`) ? 'Villám & SOS megnyitása' : 'Naptár megnyitása',
          onAction: () => switchAdminTab(/sos|villám/i.test(`${title} ${body}`) ? 'flashsos' : 'calendar')
        });
      } else {
        showToast(`${title}${body ? ' – ' + body : ''}`);
      }
    });

    // Alapértelmezett villám-időpont mező (holnap 15:00)
    const tomorrow = new Date(Date.now() + 86400000);
    tomorrow.setHours(15, 0, 0, 0);
    const localIso = new Date(tomorrow.getTime() - tomorrow.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    $('#flashDateTimeInput').value = localIso;

    setupPinPad();
    bindEvents();
    updateBioSettingsUI();

    const applyAdminHashTab = () => {
      const h = String(window.location.hash || '').replace(/^#/, '').toLowerCase();
      if (['calendar', 'flashsos', 'messages', 'guests', 'settings'].includes(h)) {
        switchAdminTab(h);
      }
    };
    applyAdminHashTab();
    window.addEventListener('hashchange', applyAdminHashTab);

    if (window.PwaUX && window.PwaUX.initBackHandler) {
      window.PwaUX.initBackHandler({
        onBack: () => {
          // 0. Nyitott inspirációs fotó nagyító bezárása
          const lb = $('#adminPhotoLightbox');
          if (lb && !lb.classList.contains('hidden')) {
            closePhotoLightbox();
            return true;
          }
          // 1. Nyitott Chat ablak bezárása
          if (state.activeChatGuestId || !$('#adminChatModal').classList.contains('hidden')) {
            $('#adminChatModal').classList.add('hidden');
            state.activeChatGuestId = null;
            return true;
          }
          // 2. Nyitott Emlékeztető ablak bezárása
          if (!$('#reminderModal').classList.contains('hidden')) {
            $('#reminderModal').classList.add('hidden');
            return true;
          }
          // 3. Ha másik fülön vagyunk (pl. Vendégek, Villám & SOS, Beállítások) -> vissza a Naptárra
          const activeSec = document.querySelector('.tab-section.active');
          if (activeSec && activeSec.id !== 'admin-tab-calendar') {
            switchAdminTab('calendar');
            return true;
          }
          return false;
        },
        onExitHint: (msg) => showToast(msg)
      });
    }

    const updateGoogleAuthUI = () => {
      const infoEl = $('#adminGoogleAuthInfo');
      if (!infoEl) return;
      if (demoMode) {
        infoEl.textContent = 'Előnézeti (Demo) mód aktív.';
      } else if (window.SalonService.isCurrentUserAdmin()) {
        infoEl.textContent = `✅ Hitelesítve: ${window.SalonService.getAuthEmail()}`;
      } else {
        infoEl.textContent = '⚠️ Google Admin hitelesítés szükséges.';
      }
    };

    const proceedToAdminPinAndApp = async () => {
      updateGoogleAuthUI();
      // Gyors indulás gyorsítótárazott PIN hash-sel (0ms várakozás), háttérben frissítve
      const cachedPinHash = localStorage.getItem(PIN_CACHE_KEY) || '';
      if (cachedPinHash) {
        state.adminConfig = { pinHash: cachedPinHash };
        if (sessionStorage.getItem(SESSION_UNLOCK_KEY) === '1') {
          $('#pinOverlay').classList.add('hidden');
          startAdminSubscriptions();
        } else {
          configurePinScreen();
        }
        window.SalonService.getAdminConfig().then((cfg) => {
          if (cfg && cfg.pinHash) {
            state.adminConfig = cfg;
            localStorage.setItem(PIN_CACHE_KEY, cfg.pinHash);
          }
        }).catch(() => {});
      } else {
        state.adminConfig = await window.SalonService.getAdminConfig();
        if (state.adminConfig && state.adminConfig.pinHash) {
          localStorage.setItem(PIN_CACHE_KEY, state.adminConfig.pinHash);
        }
        if (state.adminConfig.pinHash && sessionStorage.getItem(SESSION_UNLOCK_KEY) === '1') {
          $('#pinOverlay').classList.add('hidden');
          startAdminSubscriptions();
        } else {
          configurePinScreen();
        }
      }
    };

    if (!demoMode) {
      await window.SalonService.waitForAuthState();
    }

    if (!demoMode && !window.SalonService.isCurrentUserAdmin()) {
      $('#pinOverlay').classList.add('hidden');
      const authOverlay = $('#adminGoogleAuthOverlay');
      const emailBtn = $('#adminEmailSignInBtn');
      const passInp = $('#adminAuthPasswordInput');
      const googleBtn = $('#adminGoogleSignInBtn');
      const authStatus = $('#adminGoogleAuthStatus');
      authOverlay.classList.remove('hidden');

      const handleEmailLogin = async () => {
        const pw = (passInp && passInp.value) || '';
        emailBtn.disabled = true;
        emailBtn.textContent = 'Bejelentkezés...';
        authStatus.textContent = '';
        const res = await window.SalonService.signInAdminWithPassword(pw);
        if (res && res.ok) {
          if (passInp) passInp.value = '';
          authOverlay.classList.add('hidden');
          await proceedToAdminPinAndApp();
        } else {
          emailBtn.disabled = false;
          emailBtn.textContent = '🔑 Bejelentkezés Adminként';
          authStatus.style.color = '#EF4444';
          authStatus.textContent = (res && res.reason) || 'Sikertelen bejelentkezés.';
        }
      };

      if (emailBtn) emailBtn.addEventListener('click', handleEmailLogin);
      if (passInp) {
        passInp.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            handleEmailLogin();
          }
        });
      }

      if (googleBtn) {
        googleBtn.addEventListener('click', async () => {
          googleBtn.disabled = true;
          authStatus.textContent = '';
          const res = await window.SalonService.signInAdminWithGoogle();
          if (res && res.ok) {
            authOverlay.classList.add('hidden');
            await proceedToAdminPinAndApp();
          } else {
            googleBtn.disabled = false;
            authStatus.style.color = '#EF4444';
            authStatus.textContent = (res && res.reason) || 'Sikertelen Google bejelentkezés.';
          }
        });
      }
    } else {
      await proceedToAdminPinAndApp();
    }
  }

  document.addEventListener('DOMContentLoaded', bootstrap);
})();

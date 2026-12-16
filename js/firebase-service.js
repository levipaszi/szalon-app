/* ==========================================================================
   Firebase Firestore + Cloud Messaging + Google Apps Script Híd Szolgáltatás
   Élő módban Firebase Firestore-t és FCM-et használ; beállítás előtti
   kipróbáláshoz automatikus helyi Előnézet (Demo) módot biztosít.
   ========================================================================== */

(function (global) {
  'use strict';

  const DEMO_KEY = 'atelier_szalon_demo_db_v1';
  let db = null;
  let auth = null;
  let messaging = null;
  let demoMode = true;
  let demoListeners = [];

  function getConfiguredAdminEmail() {
    return String((global.APP_CONFIG && global.APP_CONFIG.ADMIN_EMAIL) || 'levi.paszi@gmail.com').trim().toLowerCase();
  }

  function isFirebaseConfigured() {
    const cfg = global.APP_CONFIG && global.APP_CONFIG.FIREBASE;
    return !!(
      cfg &&
      cfg.apiKey &&
      !cfg.apiKey.startsWith('IDE_ILLESZD') &&
      cfg.projectId &&
      !cfg.projectId.startsWith('IDE_ILLESZD') &&
      typeof firebase !== 'undefined'
    );
  }

  function isAppsScriptConfigured() {
    const url = global.APP_CONFIG && global.APP_CONFIG.APPS_SCRIPT_URL;
    return !!(url && url.startsWith('https://') && !url.includes('IDE_ILLESZD'));
  }

  function genId(prefix) {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  }

  // Relatív dátumok a Demo módhoz (fix évszám nélkül, mindig a mindenkori dátumhoz viszonyítva)
  function addDays(base, days, hours = 10, mins = 0) {
    const d = new Date(base.getTime() + days * 86400000);
    d.setHours(hours, mins, 0, 0);
    return d;
  }

  function buildInitialDemoDB() {
    const now = new Date();
    const past1 = addDays(now, -22, 14, 0);
    const next1 = addDays(now, 0, Math.min(20, now.getHours() + 2), 30); // Ma, hogy látszódjon a 10 perc késés gomb is!
    const next2 = addDays(now, 35, 16, 0);
    const next3 = addDays(now, 95, 11, 30);
    const next4 = addDays(now, 410, 15, 0); // Következő / azutáni évben is legyen példa

    const mkAppt = (id, guestId, title, start, durationMin) => {
      const end = new Date(start.getTime() + durationMin * 60000);
      return {
        id,
        eventId: id,
        guestId,
        title,
        startIso: start.toISOString(),
        endIso: end.toISOString(),
        durationMin,
        mood: '',
        drink: '',
        lateNotice: false,
        lateSentAt: null,
        photoDataUrl: '',
        photoNote: ''
      };
    };

    const g1 = {
      id: 'demo_guest_anna',
      name: 'Kovács Anna',
      gender: 'female',
      theme: 'female-light',
      calendarKeyword: 'Kovács Anna',
      paired: true,
      serviceDuration: 90,
      cycleDays: 42,
      flashSubscribed: true,
      flashPreference: 'afternoon',
      urgentEarlier: false,
      savedRoutine: null,
      fcmToken: '',
      createdAt: addDays(now, -60).toISOString()
    };

    const g2 = {
      id: 'demo_guest_bence',
      name: 'Szabó Bence',
      gender: 'male',
      theme: 'male',
      calendarKeyword: 'Szabó Bence',
      paired: true,
      serviceDuration: 45,
      cycleDays: 28,
      flashSubscribed: true,
      flashPreference: 'any',
      urgentEarlier: true,
      savedRoutine: null,
      fcmToken: '',
      createdAt: addDays(now, -45).toISOString()
    };

    const g3 = {
      id: 'demo_guest_uj',
      name: 'Tóth Eszter',
      gender: 'female',
      theme: 'female-dark',
      calendarKeyword: '',
      paired: false,
      serviceDuration: 60,
      cycleDays: 45,
      flashSubscribed: false,
      flashPreference: 'any',
      urgentEarlier: false,
      savedRoutine: null,
      fcmToken: '',
      createdAt: addDays(now, -1).toISOString()
    };

    return {
      guests: { [g1.id]: g1, [g2.id]: g2, [g3.id]: g3 },
      appointments: {
        evt_past_1: mkAppt('evt_past_1', g1.id, 'Kovács Anna – Festés + vágás', past1, 90),
        evt_next_1: mkAppt('evt_next_1', g1.id, 'Kovács Anna – Hajvágás & ápolás', next1, 90),
        evt_next_2: mkAppt('evt_next_2', g1.id, 'Kovács Anna – Tőfestés + szárítás', next2, 90),
        evt_next_3: mkAppt('evt_next_3', g1.id, 'Kovács Anna – Balayage frissítés', next3, 120),
        evt_next_4: mkAppt('evt_next_4', g1.id, 'Kovács Anna – Előjegyzett hajvágás', next4, 90),
        evt_bence_past: mkAppt('evt_bence_past', g2.id, 'Szabó Bence – Skin Fade', addDays(now, -19, 17, 0), 45),
        evt_bence_next: mkAppt('evt_bence_next', g2.id, 'Szabó Bence – Férfi hajvágás + szakáll', addDays(now, 0, Math.min(21, now.getHours() + 3), 0), 45)
      },
      sosRequests: {},
      flashSlots: {
        flash_demo_1: {
          id: 'flash_demo_1',
          dateLabel: addDays(now, 2, 15, 0).toISOString(),
          durationMin: 60,
          note: 'Felszabadult délutáni 60 perces hely!',
          status: 'open',
          winnerGuestId: null,
          applicants: {},
          createdAt: now.toISOString()
        }
      },
      pricing: JSON.parse(JSON.stringify(global.APP_CONFIG.DEFAULT_PRICING)),
      admin: {
        pinHash: '',
        fcmToken: ''
      }
    };
  }

  function loadDemoDB() {
    try {
      const raw = localStorage.getItem(DEMO_KEY);
      if (raw) return JSON.parse(raw);
    } catch (_) {}
    const fresh = buildInitialDemoDB();
    saveDemoDB(fresh);
    return fresh;
  }

  function saveDemoDB(data) {
    try {
      localStorage.setItem(DEMO_KEY, JSON.stringify(data));
    } catch (_) {}
    demoListeners.forEach((fn) => {
      try { fn(data); } catch (_) {}
    });
  }

  window.addEventListener('storage', (e) => {
    if (e.key === DEMO_KEY) {
      const data = loadDemoDB();
      demoListeners.forEach((fn) => {
        try { fn(data); } catch (_) {}
      });
    }
  });

  function subscribeDemo(cb) {
    demoListeners.push(cb);
    cb(loadDemoDB());
    return () => {
      demoListeners = demoListeners.filter((f) => f !== cb);
    };
  }

  // SHA-256 PIN hashelés (biztonságos Firestore tároláshoz)
  async function hashPin(pin) {
    const str = `atelier_pin_salt_v1:${pin}`;
    if (global.crypto && global.crypto.subtle) {
      const buf = await global.crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
      return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
    }
    // Fallback egyszerű hash nem-HTTPS helyi teszteléshez
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return `fallback_${(h >>> 0).toString(16)}`;
  }

  async function init() {
    if (isFirebaseConfigured()) {
      try {
        if (!firebase.apps.length) {
          firebase.initializeApp(global.APP_CONFIG.FIREBASE);
        }
        db = firebase.firestore();
        try {
          if (firebase.auth) {
            auth = firebase.auth();
          }
        } catch (authErr) {
          console.warn('Firebase Auth inicializálási hiba:', authErr);
        }
        try {
          await db.enablePersistence({ synchronizeTabs: true });
        } catch (_) {}
        try {
          if (firebase.messaging && firebase.messaging.isSupported && firebase.messaging.isSupported()) {
            messaging = firebase.messaging();
          }
        } catch (msgErr) {
          console.warn('FCM nem érhető el ezen a böngészőn:', msgErr);
        }
        demoMode = false;
      } catch (err) {
        console.warn('Firebase inicializálási hiba, Demo mód aktív:', err);
        demoMode = true;
      }
    } else {
      demoMode = true;
    }
    return { demoMode };
  }

  // ---------------- FIREBASE AUTH (NÉVTELEN VENDÉG + GOOGLE ADMIN) ----------------
  function getAuthUid() {
    return (auth && auth.currentUser && auth.currentUser.uid) || '';
  }

  function getAuthEmail() {
    return (auth && auth.currentUser && auth.currentUser.email) || '';
  }

  function isCurrentUserAdmin() {
    if (demoMode) return true;
    const u = auth && auth.currentUser;
    if (!u || u.isAnonymous) return false;
    return String(u.email || '').trim().toLowerCase() === getConfiguredAdminEmail();
  }

  async function waitForAuthState() {
    if (demoMode || !auth) return null;
    try {
      await auth.getRedirectResult().catch(() => null);
    } catch (_) {}
    if (auth.currentUser) return auth.currentUser;
    return new Promise((resolve) => {
      let done = false;
      const timer = setTimeout(() => {
        if (!done) {
          done = true;
          resolve(auth.currentUser || null);
        }
      }, 3500);
      const unsub = auth.onAuthStateChanged((user) => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          try { unsub(); } catch (_) {}
          resolve(user || null);
        }
      });
    });
  }

  async function ensureGuestAuth() {
    if (demoMode || !auth) return { ok: true, uid: '' };
    await waitForAuthState();
    if (auth.currentUser) {
      return { ok: true, uid: auth.currentUser.uid };
    }
    try {
      const cred = await auth.signInAnonymously();
      return { ok: true, uid: (cred && cred.user && cred.user.uid) || '' };
    } catch (err) {
      console.warn('Névtelen vendég hitelesítés még nincs engedélyezve vagy hiba:', err);
      return { ok: false, uid: '', code: err && err.code, reason: String((err && err.message) || err) };
    }
  }

  function isNativeAndroidApp() {
    try {
      return !!(
        (global.ForfexNative && typeof global.ForfexNative.isNativeAndroid === 'function' && global.ForfexNative.isNativeAndroid()) ||
        /ForfexNativeAndroid/i.test(navigator.userAgent || '')
      );
    } catch (_) {
      return false;
    }
  }

  function detectClientType() {
    if (isNativeAndroidApp()) return 'native-android';
    const isStandalone =
      (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
      window.navigator.standalone === true;
    return isStandalone ? 'pwa' : 'browser';
  }

  function detectDeviceLabel() {
    try {
      if (isNativeAndroidApp()) {
        let model = '';
        try {
          if (global.ForfexNative && typeof global.ForfexNative.getDeviceModel === 'function') {
            model = String(global.ForfexNative.getDeviceModel() || '').trim();
          }
        } catch (_) {}
        return model ? `Natív Android App (${model})` : 'Natív Android App';
      }

      const ua = navigator.userAgent || '';
      const isStandalone =
        (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
        window.navigator.standalone === true;

      let os = 'Asztali';
      if (/iphone/i.test(ua)) os = 'iPhone';
      else if (/ipad/i.test(ua)) os = 'iPad';
      else if (/android/i.test(ua)) os = 'Android';
      else if (/windows/i.test(ua)) os = 'Windows';
      else if (/mac os/i.test(ua)) os = 'Mac';

      let browser = '';
      if (/samsungbrowser/i.test(ua)) browser = 'Samsung';
      else if (/edg|edga|edgios/i.test(ua)) browser = 'Edge';
      else if (/firefox|fxios/i.test(ua)) browser = 'Firefox';
      else if (/crios|chrome/i.test(ua)) browser = 'Chrome';
      else if (/safari/i.test(ua)) browser = 'Safari';

      const mode = isStandalone ? 'PWA' : 'Böngésző';
      return browser ? `${os} · ${browser} (${mode})` : `${os} (${mode})`;
    } catch (_) {
      return '';
    }
  }

  async function claimGuestSession(guestId) {
    if (demoMode || !auth || !guestId) return { ok: true };
    const res = await ensureGuestAuth();
    const uid = res.uid;
    if (!uid) return { ok: false };
    if (isCurrentUserAdmin()) return { ok: true, admin: true };

    const cacheKey = `forfex_claimed_uid_${guestId}`;
    const alreadyCached = localStorage.getItem(cacheKey) === uid;

    const doClaim = async () => {
      try {
        const snap = await db.collection('guests').doc(guestId).get();
        if (!snap.exists) return { ok: true, missing: true };
        const data = snap.data() || {};
        const devLabel = detectDeviceLabel();
        const cType = detectClientType();
        const guestPatch = {};
        if (!data.authUid) {
          guestPatch.authUid = uid;
        } else if (data.authUid !== uid) {
          return { ok: false, mismatch: true };
        }
        if (devLabel && data.deviceLabel !== devLabel) {
          guestPatch.deviceLabel = devLabel;
        }
        if (cType && data.clientType !== cType) {
          guestPatch.clientType = cType;
        }
        if (Object.keys(guestPatch).length) {
          await db.collection('guests').doc(guestId).set(guestPatch, { merge: true });
        }
        await db.collection('guestSessions').doc(uid).set({
          guestId,
          updatedAt: new Date().toISOString()
        }, { merge: true });
        localStorage.setItem(cacheKey, uid);
        return { ok: true };
      } catch (err) {
        console.warn('Vendég session bekötési hiba:', err);
        return { ok: false, error: String(err) };
      }
    };

    if (alreadyCached) {
      // Gyors indulás: 0ms várakozás, háttérben ellenőrizzük
      doClaim().catch(() => {});
      return { ok: true, cached: true };
    }
    return doClaim();
  }

  async function getMyGuestSession() {
    if (demoMode || !auth) return null;
    try {
      const res = await ensureGuestAuth();
      const uid = res && res.uid;
      if (!uid) return null;
      const snap = await db.collection('guestSessions').doc(uid).get();
      return snap.exists ? snap.data() : null;
    } catch (_) {
      return null;
    }
  }

  async function signInAdminWithPassword(password) {
    if (demoMode || !auth) return { ok: true, email: getConfiguredAdminEmail() };
    const cleanPass = String(password || '');
    if (cleanPass.length < 6) {
      return { ok: false, reason: 'Add meg az Admin jelszót (min. 6 karakter)!' };
    }
    try {
      const cred = await auth.signInWithEmailAndPassword(getConfiguredAdminEmail(), cleanPass);
      const email = String((cred && cred.user && cred.user.email) || '').trim().toLowerCase();
      return { ok: true, email };
    } catch (err) {
      const code = (err && err.code) || '';
      if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found') {
        return { ok: false, reason: 'Hibás jelszó, vagy még nem hoztad létre a levi.paszi@gmail.com felhasználót a Firebase Authentication → Users fülön!' };
      }
      if (code === 'auth/operation-not-allowed' || code === 'auth/admin-restricted-operation') {
        return { ok: false, reason: 'Az Email/Password belépés még nincs bekapcsolva a Firebase Authentication → Sign-in method fülön!' };
      }
      if (code === 'auth/too-many-requests') {
        return { ok: false, reason: 'Túl sok próbálkozás – várj 1-2 percet és próbáld újra!' };
      }
      return { ok: false, reason: String((err && err.message) || err) };
    }
  }

  async function signInAdminWithGoogle() {
    if (demoMode || !auth) return { ok: true, email: getConfiguredAdminEmail() };
    const provider = new firebase.auth.GoogleAuthProvider();
    provider.setCustomParameters({
      login_hint: getConfiguredAdminEmail(),
      prompt: 'select_account'
    });
    try {
      const cred = await auth.signInWithPopup(provider);
      const email = String((cred && cred.user && cred.user.email) || '').trim().toLowerCase();
      if (email !== getConfiguredAdminEmail()) {
        await auth.signOut().catch(() => {});
        return {
          ok: false,
          reason: `Rossz Google-fiók (${email || 'ismeretlen'})! Kérlek a(z) ${getConfiguredAdminEmail()} fiókkal lépj be!`
        };
      }
      return { ok: true, email };
    } catch (err) {
      const code = (err && err.code) || '';
      if (
        code === 'auth/popup-blocked' ||
        code === 'auth/operation-not-supported-in-this-environment'
      ) {
        return {
          ok: false,
          reason: 'Mobil app módban a felugró Google ablakot a rendszer blokkolja – használd a fenti Admin jelszavas belépést (100%-ban működik telefonon is)!'
        };
      }
      if (code === 'auth/operation-not-allowed' || code === 'auth/admin-restricted-operation') {
        return {
          ok: false,
          reason: 'A Google bejelentkezés még nincs bekapcsolva a Firebase Console-ban.'
        };
      }
      if (code === 'auth/unauthorized-domain') {
        return {
          ok: false,
          reason: 'A domain (levipaszi.github.io) még nincs hozzáadva az Authorized domains listához!'
        };
      }
      if (code === 'auth/popup-closed-by-user') {
        return { ok: false, reason: 'Bezártad a Google ablakot – próbáld újra, vagy használd a fenti jelszavas belépést!' };
      }
      return { ok: false, reason: String((err && err.message) || err) };
    }
  }

  async function signOutAuth() {
    if (auth) await auth.signOut().catch(() => {});
  }

  // Firebase Cloud Functions v2 hitelesített API hívás (kriptográfiai Firebase Auth ID Tokennel, BRIDGE_SECRET nélkül!)
  async function callAppsScript(payload) {
    if (!isAppsScriptConfigured()) {
      return { ok: false, skipped: true, reason: 'Szerver URL nincs beállítva' };
    }
    let idToken = '';
    try {
      if (auth && !auth.currentUser && !demoMode) {
        await Promise.race([
          waitForAuthState(),
          new Promise((r) => setTimeout(r, 1500))
        ]);
      }
      if (auth && auth.currentUser) {
        idToken = await auth.currentUser.getIdToken();
      }
    } catch (_) {}

    const bodyStr = JSON.stringify(Object.assign({}, payload, { idToken }));
    const shouldRetry = payload && (payload.action === 'sendPush' || payload.action === 'broadcastFlash');
    const maxAttempts = shouldRetry ? 2 : 1;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const res = await fetch(global.APP_CONFIG.APPS_SCRIPT_URL, {
          method: 'POST',
          mode: 'cors',
          redirect: 'follow',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: bodyStr
        });
        if (res.ok) {
          const parsed = await res.json().catch(() => ({ ok: true }));
          if (parsed && parsed.ok !== false) return parsed;
          if (attempt === maxAttempts) return parsed;
        } else if (attempt === maxAttempts) {
          return { ok: false, status: res.status };
        }
      } catch (err) {
        if (attempt === maxAttempts) {
          console.warn('Szerver API hívás hiba:', err);
          return { ok: false, error: String(err) };
        }
      }
      await new Promise((r) => setTimeout(r, 1500));
    }
    return { ok: false };
  }

  async function triggerCalendarSync(opts) {
    if (opts && opts.fast) {
      return callAppsScript({ action: 'fastSync', fastWindowDays: Number(opts.fastWindowDays) || 180 });
    }
    return callAppsScript({ action: 'sync' });
  }

  function absoluteAppUrl(relPath) {
    try {
      return new URL(relPath || './index.html', window.location.href).href;
    } catch (_) {
      return 'https://levipaszi.github.io/szalon-app/index.html';
    }
  }

  async function sendPushNotification({ targetRole, guestId, title, body, url, delaySeconds, dedupeKey }) {
    const resolvedUrl = url && url.startsWith('https://')
      ? url
      : absoluteAppUrl(url || (targetRole === 'admin' ? './admin.html' : './index.html'));
    return callAppsScript({
      action: 'sendPush',
      targetRole: targetRole || 'guest',
      guestId: guestId || '',
      title,
      body,
      url: resolvedUrl,
      delaySeconds: Number(delaySeconds) || 0,
      dedupeKey: dedupeKey || ''
    });
  }

  async function getUnifiedSwRegistration() {
    if (!('serviceWorker' in navigator)) return null;
    // Régi ütköző firebase-messaging-sw.js regisztrációk kitakarítása (pl. Samsung Internet / régi telepítés!)
    try {
      const regs = await navigator.serviceWorker.getRegistrations();
      for (const r of regs) {
        const scriptUrl = (r.active && r.active.scriptURL) || (r.waiting && r.waiting.scriptURL) || (r.installing && r.installing.scriptURL) || '';
        if (scriptUrl.includes('firebase-messaging-sw.js')) {
          await r.unregister();
        }
      }
    } catch (_) {}
    const reg = await navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' });
    await navigator.serviceWorker.ready;
    return reg;
  }

  async function saveTokenForRole(role, guestId, token) {
    if (!token) return;
    if (role === 'admin') {
      await saveAdminFcmToken(token);
    } else if (guestId) {
      if (demoMode) {
        await updateGuest(guestId, { fcmToken: token });
      } else {
        await db.collection('guests').doc(guestId).set({
          fcmToken: token,
          fcmTokens: firebase.firestore.FieldValue.arrayUnion(token),
          fcmUpdatedAt: new Date().toISOString(),
          deviceLabel: detectDeviceLabel(),
          clientType: detectClientType()
        }, { merge: true });
      }
    }
  }

  async function syncPushTokenIfGranted(role, guestId) {
    // Natív Android APK (.apk): közvetlenül a natív Android Firebase SDK tokenjét használjuk!
    if (isNativeAndroidApp() && global.ForfexNative) {
      global.onForfexNativeFcmToken = (freshToken) => {
        if (freshToken) saveTokenForRole(role, guestId, freshToken).catch(() => {});
      };
      try {
        const enabled = typeof global.ForfexNative.hasNotificationPermission === 'function'
          ? global.ForfexNative.hasNotificationPermission()
          : true;
        const nativeTok = typeof global.ForfexNative.getFcmToken === 'function'
          ? String(global.ForfexNative.getFcmToken() || '').trim()
          : '';
        if (nativeTok) {
          await saveTokenForRole(role, guestId, nativeTok);
          return { ok: true, token: nativeTok, native: true, enabled };
        }
        return { ok: false, native: true, reason: enabled ? 'Natív Push token inicializálása folyamatban...' : 'Engedélyezd az értesítéseket a gombra koppintva!' };
      } catch (err) {
        return { ok: false, native: true, reason: String(err) };
      }
    }

    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') {
      return { ok: false, permission: typeof Notification !== 'undefined' ? Notification.permission : 'unsupported' };
    }
    if (demoMode || !messaging) {
      return { ok: false, reason: 'Messaging nem aktív ezen a böngészőn.' };
    }
    const vapid = global.APP_CONFIG.VAPID_KEY;
    if (!vapid || vapid.startsWith('IDE_ILLESZD')) {
      return { ok: false, reason: 'VAPID kulcs hiányzik.' };
    }
    try {
      const reg = await getUnifiedSwRegistration();
      const token = await messaging.getToken({ vapidKey: vapid, serviceWorkerRegistration: reg });
      if (token) {
        await saveTokenForRole(role, guestId, token);
        return { ok: true, token };
      }
      return { ok: false, reason: 'Üres push token.' };
    } catch (err) {
      console.warn('Automatikus FCM token szinkron hiba:', err);
      return { ok: false, reason: String(err && err.message ? err.message : err) };
    }
  }

  async function requestPushPermission(role, guestId) {
    if (isNativeAndroidApp() && global.ForfexNative) {
      try {
        if (typeof global.ForfexNative.requestNotificationPermission === 'function') {
          global.ForfexNative.requestNotificationPermission();
        }
        const res = await syncPushTokenIfGranted(role, guestId);
        if (res && res.ok) return res;
        return { ok: true, pending: true, native: true };
      } catch (err) {
        return { ok: false, reason: String(err) };
      }
    }

    const ua = navigator.userAgent || '';
    const isIosDevice = /iphone|ipad|ipod/i.test(ua);
    const isSamsung = /samsungbrowser/i.test(ua);

    if (typeof Notification === 'undefined' || !('PushManager' in window)) {
      return {
        ok: false,
        reason: isIosDevice
          ? 'iPhone-on előbb add hozzá az appot a Főképernyőhöz (Megosztás -> Főképernyőhöz adás), és onnan nyisd meg!'
          : isSamsung
            ? 'A Samsung Internet régebbi verziójában nincs bekapcsolva a Web Push – frissítsd, vagy nyisd meg Google Chrome-ból!'
            : 'Ez a böngésző nem támogatja a háttér push értesítéseket (próbáld Google Chrome-ból).'
      };
    }
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') {
      return {
        ok: false,
        reason: isSamsung
          ? 'Samsung böngészőben engedélyezd az értesítéseket: Menü (☰) → Beállítások → Webhelyek és letöltések → Értesítések!'
          : 'Az értesítési engedély tiltva van a telefonod böngészőjében.'
      };
    }
    if (demoMode || !messaging) {
      return {
        ok: false,
        reason: isSamsung
          ? 'A Samsung Internet blokkolta a háttér értesítést – telepítsd át Google Chrome-ból a biztos push értesítésekért!'
          : 'A push szolgáltatás nem indult el ezen a böngészőn.'
      };
    }
    return syncPushTokenIfGranted(role, guestId);
  }

  function onForegroundPush(cb) {
    if (messaging) {
      messaging.onMessage((payload) => {
        const title = (payload.notification && payload.notification.title) || (payload.data && payload.data.title) || 'Forfex VIP';
        const body = (payload.notification && payload.notification.body) || (payload.data && payload.data.body) || '';
        cb({ title, body, raw: payload });
      });
    }
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', (event) => {
        if (event.data && event.data.type === 'FORFEX_PUSH') {
          cb({
            title: event.data.title || 'Forfex VIP',
            body: event.data.body || '',
            raw: event.data
          });
        }
      });
    }
  }

  // ---------------- VENDÉGEK ----------------
  function normalizeGuestName(str) {
    return String(str || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function guestNamesMatch(nameA, nameB) {
    const a = normalizeGuestName(nameA);
    const b = normalizeGuestName(nameB);
    if (!a || !b) return false;
    if (a === b) return true;
    // Megfordított névsorrend védelem (pl. "Kovács Anna" vs "Anna Kovács")
    const pa = a.split(' ');
    const pb = b.split(' ');
    if (pa.length >= 2 && pa.length === pb.length) {
      return pa.slice().sort().join(' ') === pb.slice().sort().join(' ');
    }
    return false;
  }

  function pickBestExistingGuest(matches) {
    return matches.slice().sort((a, b) => {
      if (!!a.paired !== !!b.paired) return a.paired ? -1 : 1;
      const ma = Array.isArray(a.chatMessages) ? a.chatMessages.length : 0;
      const mb = Array.isArray(b.chatMessages) ? b.chatMessages.length : 0;
      if (ma !== mb) return mb - ma;
      return new Date(a.createdAt || 0) - new Date(b.createdAt || 0);
    })[0];
  }

  async function createGuest(guestData) {
    const cleanName = guestData.name.trim().replace(/\s+/g, ' ');
    const normName = normalizeGuestName(cleanName);
    const id = guestData.id || genId('guest');
    const doc = {
      id,
      name: cleanName,
      nameNormalized: normName,
      gender: guestData.theme === 'male' ? 'male' : 'female',
      theme: guestData.theme || 'male',
      calendarKeyword: '',
      paired: false,
      serviceDuration: guestData.theme === 'male' ? 45 : 90,
      cycleDays: guestData.theme === 'male' ? 28 : 45,
      flashSubscribed: false,
      flashPreference: 'any',
      urgentEarlier: false,
      savedRoutine: null,
      fcmToken: '',
      createdAt: new Date().toISOString()
    };

    if (demoMode) {
      const state = loadDemoDB();
      const existingMatches = Object.values(state.guests).filter(
        (g) => normalizeGuestName(g.name) === normName
      );
      if (existingMatches.length) {
        const chosen = pickBestExistingGuest(existingMatches);
        chosen.theme = doc.theme;
        chosen.gender = doc.gender;
        chosen.nameNormalized = normName;
        saveDemoDB(state);
        return Object.assign({}, chosen, { _reused: true });
      }
      const lower = doc.name.toLowerCase();
      if (lower.includes('anna')) {
        state.guests['demo_guest_anna'].theme = doc.theme;
        saveDemoDB(state);
        return Object.assign({}, state.guests['demo_guest_anna'], { _reused: true });
      }
      if (lower.includes('bence')) {
        state.guests['demo_guest_bence'].theme = doc.theme;
        saveDemoDB(state);
        return Object.assign({}, state.guests['demo_guest_bence'], { _reused: true });
      }
      // Új demo vendéghez is generáljunk pár jövőbeli demó időpontot, hogy azonnal látványos legyen
      const now = new Date();
      state.guests[id] = doc;
      const past = addDays(now, -14, 15, 0);
      const next = addDays(now, 0, Math.min(20, now.getHours() + 2), 0);
      const fut1 = addDays(now, 38, 14, 30);
      const fut2 = addDays(now, 390, 10, 0);
      const mk = (aid, start, dur, title) => ({
        id: aid,
        eventId: aid,
        guestId: id,
        title,
        startIso: start.toISOString(),
        endIso: new Date(start.getTime() + dur * 60000).toISOString(),
        durationMin: dur,
        mood: '',
        drink: '',
        lateNotice: false,
        photoDataUrl: '',
        photoNote: ''
      });
      state.appointments[genId('evt')] = mk(genId('evt'), past, doc.serviceDuration, `${doc.name} – Előző alkalom`);
      state.appointments[genId('evt')] = mk(genId('evt'), next, doc.serviceDuration, `${doc.name} – Következő alkalom`);
      state.appointments[genId('evt')] = mk(genId('evt'), fut1, doc.serviceDuration, `${doc.name} – Előjegyzett időpont`);
      state.appointments[genId('evt')] = mk(genId('evt'), fut2, doc.serviceDuration, `${doc.name} – Jövő évi időpont`);
      saveDemoDB(state);
      return doc;
    }

    if (!demoMode) {
      await ensureGuestAuth();
    }
    const uid = getAuthUid();
    if (uid && !isCurrentUserAdmin()) {
      doc.authUid = uid;
    }

    await db.collection('guests').doc(id).set(doc);
    if (uid && !isCurrentUserAdmin()) {
      try {
        await db.collection('guestSessions').doc(uid).set({
          guestId: id,
          updatedAt: new Date().toISOString()
        }, { merge: true });
        localStorage.setItem(`forfex_claimed_uid_${id}`, uid);
      } catch (sessErr) {
        console.warn('guestSessions mentési hiba:', sessErr);
      }
    }
    return doc;
  }

  async function getGuest(guestId) {
    if (demoMode) {
      const state = loadDemoDB();
      return state.guests[guestId] || null;
    }
    const snap = await db.collection('guests').doc(guestId).get();
    return snap.exists ? Object.assign({ id: snap.id }, snap.data()) : null;
  }

  async function updateGuest(guestId, patch) {
    if (demoMode) {
      const state = loadDemoDB();
      if (!state.guests[guestId]) return;
      state.guests[guestId] = Object.assign({}, state.guests[guestId], patch);
      saveDemoDB(state);
      return;
    }
    await db.collection('guests').doc(guestId).set(patch, { merge: true });
  }

  async function deleteGuest(guestId) {
    if (demoMode) {
      const state = loadDemoDB();
      delete state.guests[guestId];
      Object.keys(state.appointments).forEach((aid) => {
        if (state.appointments[aid].guestId === guestId) delete state.appointments[aid];
      });
      saveDemoDB(state);
      return;
    }
    await db.collection('guests').doc(guestId).delete();
    try {
      const appts = await db.collection('appointments').where('guestId', '==', guestId).get();
      const batch = db.batch();
      appts.forEach((doc) => batch.delete(doc.ref));
      await batch.commit();
    } catch (_) {}
  }

  // Új (pl. Natív Android APK-ra váltó) vendégkérés összevonása egy már létező párosított profillal:
  // - Megőrzi a célprofil összes időpontját, kulcsszavát, családi csoportját, rutinját és chatjét
  // - Átveszi az új eszköz authUid-ját, clientType/deviceLabel-jét és natív FCM tokenjét
  // - Átirányítja a vendég guestSessions/{uid} rekordját a célprofilra, majd törli az ideiglenes duplikátumot!
  async function mergePendingGuestIntoExisting(pendingGuestId, targetGuestId) {
    if (!pendingGuestId || !targetGuestId || pendingGuestId === targetGuestId) {
      return { ok: false, reason: 'Érvénytelen összevonási kijelölés.' };
    }
    const nowIso = new Date().toISOString();

    if (demoMode) {
      const state = loadDemoDB();
      const pending = state.guests[pendingGuestId];
      const target = state.guests[targetGuestId];
      if (!pending || !target) return { ok: false, reason: 'A vendég profil nem található.' };
      if (pending.clientType) target.clientType = pending.clientType;
      if (pending.deviceLabel) target.deviceLabel = pending.deviceLabel;
      if (pending.fcmToken) target.fcmToken = pending.fcmToken;
      delete state.guests[pendingGuestId];
      saveDemoDB(state);
      return { ok: true, targetName: target.name, pendingName: pending.name };
    }

    const [pendingSnap, targetSnap] = await Promise.all([
      db.collection('guests').doc(pendingGuestId).get(),
      db.collection('guests').doc(targetGuestId).get()
    ]);
    if (!pendingSnap.exists || !targetSnap.exists) {
      return { ok: false, reason: 'Az egyik vendég profil már nem létezik.' };
    }
    const pending = pendingSnap.data() || {};
    const target = targetSnap.data() || {};

    // FCM tokenek összefésülése: Natív Androidra váltáskor előnyben részesítjük az új natív tokent (nincs dupla/halott Chrome push!)
    const pendingTokens = Array.from(
      new Set([pending.fcmToken].concat(Array.isArray(pending.fcmTokens) ? pending.fcmTokens : []).filter(Boolean))
    );
    const targetTokens = Array.from(
      new Set([target.fcmToken].concat(Array.isArray(target.fcmTokens) ? target.fcmTokens : []).filter(Boolean))
    );
    const isSwitchingToNative = pending.clientType === 'native-android' || /natív/i.test(pending.deviceLabel || '');

    let mergedTokens = targetTokens;
    let mainToken = target.fcmToken || '';
    if (pendingTokens.length) {
      if (isSwitchingToNative) {
        mergedTokens = pendingTokens;
        mainToken = pendingTokens[pendingTokens.length - 1];
      } else {
        mergedTokens = Array.from(new Set(targetTokens.concat(pendingTokens))).slice(-6);
        mainToken = pendingTokens[pendingTokens.length - 1];
      }
    }

    // Chat üzenetek biztonságos összefésülése (ha az új eszközről már írt volna összevonás előtt)
    const targetMsgs = Array.isArray(target.chatMessages) ? target.chatMessages : [];
    const pendingMsgs = Array.isArray(pending.chatMessages) ? pending.chatMessages : [];
    const msgMap = {};
    targetMsgs.concat(pendingMsgs).forEach((m) => {
      if (m && m.id) msgMap[m.id] = m;
    });
    const mergedMsgs = Object.values(msgMap).sort(
      (a, b) => new Date(a.createdAt || 0) - new Date(b.createdAt || 0)
    );

    const targetPatch = {
      mergedFromDeviceAt: nowIso
    };
    if (pending.authUid) targetPatch.authUid = pending.authUid;
    if (pending.clientType) targetPatch.clientType = pending.clientType;
    if (pending.deviceLabel) targetPatch.deviceLabel = pending.deviceLabel;
    if (mainToken) {
      targetPatch.fcmToken = mainToken;
      targetPatch.fcmTokens = mergedTokens;
      targetPatch.fcmUpdatedAt = pending.fcmUpdatedAt || nowIso;
    }
    if (pendingMsgs.length) {
      targetPatch.chatMessages = mergedMsgs;
      targetPatch.unreadForAdmin = (Number(target.unreadForAdmin) || 0) + (Number(pending.unreadForAdmin) || 0);
      const lastM = mergedMsgs[mergedMsgs.length - 1];
      if (lastM) {
        targetPatch.lastMessageAt = lastM.createdAt || nowIso;
        targetPatch.lastMessagePreview = String(lastM.text || '').slice(0, 90);
      }
    }

    // 1. Célprofil frissítése az új eszköz adataival (authUid + natív token + kliens típus)
    await db.collection('guests').doc(targetGuestId).set(targetPatch, { merge: true });

    // 2. FONTOS SORREND: A vendég új telefonjának guestSessions/{uid} mutatóját ELŐBB irányítjuk át a célprofilra,
    //    hogy a régi ideiglenes profil törlésekor azonnal automatikusan átváltson a telefonja!
    if (pending.authUid) {
      await db.collection('guestSessions').doc(pending.authUid).set({
        guestId: targetGuestId,
        mergedFromGuestId: pendingGuestId,
        updatedAt: nowIso
      }, { merge: true });
    }

    // 3. Ideiglenes duplikátum törlése
    await db.collection('guests').doc(pendingGuestId).delete();

    // 4. Barátságos értesítés a vendég új appjára
    if (mainToken) {
      sendPushNotification({
        targetRole: 'guest',
        guestId: targetGuestId,
        title: '✅ Fiókod összekapcsolva!',
        body: 'Szuper! Az új alkalmazásod össze lett kapcsolva a meglévő VIP profiloddal és minden időpontoddal.',
        url: './index.html'
      }).catch(() => {});
    }

    return { ok: true, targetName: target.name || 'Vendég', pendingName: pending.name || '' };
  }

  function subscribeGuest(guestId, cb) {
    if (demoMode) {
      return subscribeDemo((state) => cb(state.guests[guestId] || null));
    }
    return db.collection('guests').doc(guestId).onSnapshot((snap) => {
      cb(snap.exists ? Object.assign({ id: snap.id }, snap.data()) : null);
    });
  }

  function subscribeAllGuests(cb) {
    if (demoMode) {
      return subscribeDemo((state) => cb(Object.values(state.guests)));
    }
    return db.collection('guests').onSnapshot((qs) => {
      cb(qs.docs.map((d) => Object.assign({ id: d.id }, d.data())));
    });
  }

  // ---------------- IDŐPONTOK (SAJÁT + ADMIN ÁLTAL ÖSSZEVONT CSALÁDI CSOPORT) ----------------
  function subscribeGuestAppointments(guestId, cb, familyMemberIds) {
    const ids = Array.from(
      new Set([guestId].concat(Array.isArray(familyMemberIds) ? familyMemberIds : []).filter(Boolean))
    ).slice(0, 10);

    if (demoMode) {
      return subscribeDemo((state) => {
        const list = Object.values(state.appointments)
          .filter((a) => ids.includes(a.guestId))
          .sort((a, b) => new Date(a.startIso) - new Date(b.startIso));
        cb(list);
      });
    }

    // Külön-külön egyenlőség-lekérdezés tagonként -> 100%-osan kompatibilis a szigorú Firestore szabályokkal!
    const perMember = {};
    const emit = () => {
      const merged = [];
      Object.keys(perMember).forEach((k) => {
        merged.push(...perMember[k]);
      });
      merged.sort((a, b) => new Date(a.startIso) - new Date(b.startIso));
      cb(merged);
    };

    const unsubs = ids.map((memberId) =>
      db.collection('appointments')
        .where('guestId', '==', memberId)
        .onSnapshot(
          (qs) => {
            perMember[memberId] = qs.docs.map((d) => Object.assign({ id: d.id }, d.data()));
            emit();
          },
          (err) => {
            console.warn('Időpont figyelési hiba:', memberId, err);
          }
        )
    );

    return () => {
      unsubs.forEach((u) => {
        try { u(); } catch (_) {}
      });
    };
  }

  async function saveFamilyGroup(memberGuests, groupName) {
    if (!Array.isArray(memberGuests) || memberGuests.length < 2) return;
    const groupId = genId('fam');
    const cleanName = String(groupName || '').trim() || 'Családi csoport';
    const memberIds = memberGuests.map((g) => g.id);
    const memberNames = {};
    memberGuests.forEach((g) => { memberNames[g.id] = g.name; });

    const patch = {
      familyGroupId: groupId,
      familyGroupName: cleanName,
      familyMemberIds: memberIds,
      familyMemberNames: memberNames
    };

    if (demoMode) {
      const state = loadDemoDB();
      memberIds.forEach((gid) => {
        if (state.guests[gid]) {
          state.guests[gid] = Object.assign({}, state.guests[gid], patch);
        }
      });
      saveDemoDB(state);
      return;
    }

    const batch = db.batch();
    memberIds.forEach((gid) => {
      batch.set(db.collection('guests').doc(gid), patch, { merge: true });
    });
    await batch.commit();
  }

  async function removeFromFamilyGroup(targetGuestId, allGuests) {
    const target = (allGuests || []).find((g) => g.id === targetGuestId);
    if (!target || !target.familyGroupId) return;
    const gid = target.familyGroupId;
    const remaining = (allGuests || []).filter((g) => g.familyGroupId === gid && g.id !== targetGuestId);
    const emptyPatch = {
      familyGroupId: '',
      familyGroupName: '',
      familyMemberIds: [],
      familyMemberNames: {}
    };

    if (demoMode) {
      const state = loadDemoDB();
      if (state.guests[targetGuestId]) {
        state.guests[targetGuestId] = Object.assign({}, state.guests[targetGuestId], emptyPatch);
      }
      if (remaining.length < 2) {
        remaining.forEach((g) => {
          if (state.guests[g.id]) state.guests[g.id] = Object.assign({}, state.guests[g.id], emptyPatch);
        });
      } else {
        const remIds = remaining.map((g) => g.id);
        const remNames = {};
        remaining.forEach((g) => { remNames[g.id] = g.name; });
        remaining.forEach((g) => {
          if (state.guests[g.id]) {
            state.guests[g.id] = Object.assign({}, state.guests[g.id], {
              familyMemberIds: remIds,
              familyMemberNames: remNames
            });
          }
        });
      }
      saveDemoDB(state);
      return;
    }

    const batch = db.batch();
    batch.set(db.collection('guests').doc(targetGuestId), emptyPatch, { merge: true });
    if (remaining.length < 2) {
      remaining.forEach((g) => {
        batch.set(db.collection('guests').doc(g.id), emptyPatch, { merge: true });
      });
    } else {
      const remIds = remaining.map((g) => g.id);
      const remNames = {};
      remaining.forEach((g) => { remNames[g.id] = g.name; });
      remaining.forEach((g) => {
        batch.set(db.collection('guests').doc(g.id), {
          familyMemberIds: remIds,
          familyMemberNames: remNames
        }, { merge: true });
      });
    }
    await batch.commit();
  }

  async function dissolveFamilyGroup(groupId, allGuests) {
    const members = (allGuests || []).filter((g) => g.familyGroupId === groupId);
    if (!members.length) return;
    const emptyPatch = {
      familyGroupId: '',
      familyGroupName: '',
      familyMemberIds: [],
      familyMemberNames: {}
    };
    if (demoMode) {
      const state = loadDemoDB();
      members.forEach((g) => {
        if (state.guests[g.id]) state.guests[g.id] = Object.assign({}, state.guests[g.id], emptyPatch);
      });
      saveDemoDB(state);
      return;
    }
    const batch = db.batch();
    members.forEach((g) => {
      batch.set(db.collection('guests').doc(g.id), emptyPatch, { merge: true });
    });
    await batch.commit();
  }

  function subscribeAllAppointments(cb) {
    if (demoMode) {
      return subscribeDemo((state) => {
        const list = Object.values(state.appointments)
          .sort((a, b) => new Date(a.startIso) - new Date(b.startIso));
        cb(list);
      });
    }
    return db.collection('appointments').onSnapshot((qs) => {
      const list = qs.docs
        .map((d) => Object.assign({ id: d.id }, d.data()))
        .sort((a, b) => new Date(a.startIso) - new Date(b.startIso));
      cb(list);
    });
  }

  async function updateAppointmentMeta(apptId, patch) {
    if (demoMode) {
      const state = loadDemoDB();
      if (!state.appointments[apptId]) return;
      state.appointments[apptId] = Object.assign({}, state.appointments[apptId], patch);
      saveDemoDB(state);
      return;
    }
    await db.collection('appointments').doc(apptId).set(patch, { merge: true });
  }

  // ---------------- ÁRLISTA ----------------
  function subscribePricing(cb) {
    const def = global.APP_CONFIG.DEFAULT_PRICING;
    const targetVer = (def && def.pricingVersion) || 2;
    if (demoMode) {
      return subscribeDemo((state) => {
        if (!state.pricing || (state.pricing.pricingVersion || 0) < targetVer) {
          state.pricing = JSON.parse(JSON.stringify(def));
          saveDemoDB(state);
        }
        cb(state.pricing);
      });
    }
    return db.collection('settings').doc('pricing').onSnapshot(async (snap) => {
      const data = snap.exists ? snap.data() : null;
      if (data && (data.pricingVersion || 0) >= targetVer) {
        cb(data);
      } else {
        if (isCurrentUserAdmin()) {
          try { await db.collection('settings').doc('pricing').set(def); } catch (_) {}
        }
        cb(def);
      }
    });
  }

  async function savePricing(pricingData) {
    const payload = Object.assign({ pricingVersion: (global.APP_CONFIG.DEFAULT_PRICING && global.APP_CONFIG.DEFAULT_PRICING.pricingVersion) || 2 }, pricingData);
    if (demoMode) {
      const state = loadDemoDB();
      state.pricing = payload;
      saveDemoDB(state);
      return;
    }
    await db.collection('settings').doc('pricing').set(payload, { merge: true });
  }

  // ---------------- SOS VÉSZHELYZETI KÉRÉSEK ----------------
  async function createSosRequest(req) {
    const id = genId('sos');
    const doc = Object.assign({
      id,
      status: 'pending',
      createdAt: new Date().toISOString()
    }, req);

    if (demoMode) {
      const state = loadDemoDB();
      state.sosRequests[id] = doc;
      saveDemoDB(state);
    } else {
      await db.collection('sosRequests').doc(id).set(doc);
    }

    // Push értesítés az Adminnak (ha a Cloud Functions szerver-trigger aktív, az 0,3 mp alatt küldi magától!)
    if (!(global.APP_CONFIG && global.APP_CONFIG.SERVER_DRIVEN_PUSH)) {
      await sendPushNotification({
        targetRole: 'admin',
        title: '🚨 Új SOS (4x ár) kérés érkezett!',
        body: `${doc.guestName}: ${doc.serviceName} (${doc.sosPrice.toLocaleString('hu-HU')} Ft) – ${doc.intervalSummary}`,
        url: './admin.html#flashsos'
      }).catch(() => {});
    }
    return doc;
  }

  function subscribeGuestSos(guestId, cb) {
    if (demoMode) {
      return subscribeDemo((state) => {
        const list = Object.values(state.sosRequests)
          .filter((r) => r.guestId === guestId)
          .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
        cb(list);
      });
    }
    return db.collection('sosRequests')
      .where('guestId', '==', guestId)
      .onSnapshot((qs) => {
        const list = qs.docs
          .map((d) => Object.assign({ id: d.id }, d.data()))
          .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
        cb(list);
      });
  }

  function subscribeAllSos(cb) {
    if (demoMode) {
      return subscribeDemo((state) => {
        const list = Object.values(state.sosRequests)
          .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
        cb(list);
      });
    }
    return db.collection('sosRequests').onSnapshot((qs) => {
      const list = qs.docs
        .map((d) => Object.assign({ id: d.id }, d.data()))
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
      cb(list);
    });
  }

  async function respondSosRequest(sosId, decision, guestId) {
    const patch = {
      status: decision, // 'approved' | 'rejected'
      respondedAt: new Date().toISOString()
    };
    if (demoMode) {
      const state = loadDemoDB();
      if (state.sosRequests[sosId]) {
        state.sosRequests[sosId] = Object.assign({}, state.sosRequests[sosId], patch);
        saveDemoDB(state);
      }
    } else {
      await db.collection('sosRequests').doc(sosId).set(patch, { merge: true });
    }

    const title = decision === 'approved'
      ? '✅ SOS kérésed elfogadva!'
      : 'SOS időpont kérés válasza';
    const body = decision === 'approved'
      ? `SOS kérésed elfogadva! Kérlek, hívj a ${global.APP_CONFIG.SOS_PHONE_DISPLAY} számon a pontosításért!`
      : 'Sajnos a megadott időintervallumban a körülmények most nem engedik, hogy megoldjam ezt az időpontot.';

    await sendPushNotification({
      targetRole: 'guest',
      guestId,
      title,
      body,
      url: './index.html#appointments'
    });
  }

  async function deleteSosRequest(sosId) {
    if (!sosId) return;
    if (demoMode) {
      const state = loadDemoDB();
      delete state.sosRequests[sosId];
      saveDemoDB(state);
      return;
    }
    await db.collection('sosRequests').doc(sosId).delete();
  }

  async function dismissLateNotice(apptId) {
    if (!apptId) return;
    await updateAppointmentMeta(apptId, {
      lateNotice: false,
      lateAcknowledged: true,
      lateDismissedAt: new Date().toISOString()
    });
  }

  async function sendAppointmentReminder(apptId, guestId, title, body) {
    if (apptId) {
      await updateAppointmentMeta(apptId, {
        reminderPending: true,
        reminderMessage: body,
        reminderSentAt: new Date().toISOString(),
        attendanceStatus: 'pending',
        attendanceAlertDismissed: false
      });
    }
    return sendPushNotification({
      targetRole: 'guest',
      guestId,
      title,
      body,
      url: './index.html#reminder'
    });
  }

  async function respondAttendance(apptId, status, guestName, dateLabel) {
    if (!apptId) return;
    await updateAppointmentMeta(apptId, {
      reminderPending: false,
      attendanceStatus: status, // 'confirmed' | 'cancelled'
      attendanceRespondedAt: new Date().toISOString(),
      attendanceAlertDismissed: false
    });
    const isCancel = status === 'cancelled';
    sendPushNotification({
      targetRole: 'admin',
      title: isCancel
        ? `❌ LEMONDÁS: ${guestName || 'Vendég'} nem tud jönni!`
        : `✅ Visszaigazolva: ${guestName || 'Vendég'} ott lesz!`,
      body: isCancel
        ? `${guestName || 'A vendég'} jelezte, hogy sajnos nem tud jönni (${dateLabel || 'következő időpont'}). Felszabadult a hely!`
        : `${guestName || 'A vendég'} visszaigazolta, hogy jön (${dateLabel || 'következő időpont'}).`,
      url: './admin.html'
    }).catch(() => {});
  }

  async function dismissAttendanceAlert(apptId) {
    if (!apptId) return;
    await updateAppointmentMeta(apptId, { attendanceAlertDismissed: true });
  }

  // ---------------- VIP VILLÁM-IDŐPONTOK ----------------
  async function createFlashSlot(slot) {
    const id = genId('flash');
    const doc = Object.assign({
      id,
      status: 'open',
      winnerGuestId: null,
      applicants: {},
      createdAt: new Date().toISOString()
    }, slot);

    if (demoMode) {
      const state = loadDemoDB();
      state.flashSlots[id] = doc;
      saveDemoDB(state);
    } else {
      await db.collection('flashSlots').doc(id).set(doc);
    }

    await callAppsScript({
      action: 'broadcastFlash',
      durationMin: doc.durationMin,
      dateLabel: doc.dateLabel,
      note: doc.note || ''
    });
    return doc;
  }

  function subscribeFlashSlots(cb) {
    if (demoMode) {
      return subscribeDemo((state) => {
        const list = Object.values(state.flashSlots)
          .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
        cb(list);
      });
    }
    return db.collection('flashSlots').onSnapshot((qs) => {
      const list = qs.docs
        .map((d) => Object.assign({ id: d.id }, d.data()))
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
      cb(list);
    });
  }

  async function applyToFlashSlot(slotId, guest) {
    const applicant = {
      guestId: guest.id,
      guestName: guest.name,
      gender: guest.gender,
      urgentEarlier: !!guest.urgentEarlier,
      appliedAt: new Date().toISOString()
    };

    if (demoMode) {
      const state = loadDemoDB();
      if (state.flashSlots[slotId]) {
        state.flashSlots[slotId].applicants = state.flashSlots[slotId].applicants || {};
        state.flashSlots[slotId].applicants[guest.id] = applicant;
        saveDemoDB(state);
      }
    } else {
      await db.collection('flashSlots').doc(slotId).set({
        applicants: { [guest.id]: applicant }
      }, { merge: true });
    }

    if (!(global.APP_CONFIG && global.APP_CONFIG.SERVER_DRIVEN_PUSH)) {
      await sendPushNotification({
        targetRole: 'admin',
        title: '⚡ Villám-időpont jelentkező!',
        body: `${guest.name} jelentkezett a villám-időpontra.`,
        url: './admin.html#flashsos'
      }).catch(() => {});
    }
  }

  async function approveFlashApplicant(slotId, winnerGuestId, allApplicantIds) {
    const patch = {
      status: 'filled',
      winnerGuestId,
      resolvedAt: new Date().toISOString()
    };

    if (demoMode) {
      const state = loadDemoDB();
      if (state.flashSlots[slotId]) {
        state.flashSlots[slotId] = Object.assign({}, state.flashSlots[slotId], patch);
        saveDemoDB(state);
      }
    } else {
      await db.collection('flashSlots').doc(slotId).set(patch, { merge: true });
    }

    // Nyertes értesítése
    await sendPushNotification({
      targetRole: 'guest',
      guestId: winnerGuestId,
      title: '⚡ Tiéd a VIP Villám-időpont!',
      body: 'Visszaigazolva! Nagyon várlak a kiválasztott villám-időpontban.',
      url: './index.html#appointments'
    });

    // Többi jelentkező kedves, asszertív értesítése
    for (const gid of allApplicantIds) {
      if (gid === winnerGuestId) continue;
      await sendPushNotification({
        targetRole: 'guest',
        guestId: gid,
        title: 'Villám-időpont frissítés',
        body: 'Sajnos erről most egy hajszállal lemaradtál, valaki más gyorsabb volt – de a következő villám-lehetőségnél újra elsőként értesítünk!',
        url: './index.html#appointments'
      });
    }
  }

  async function deleteFlashSlot(slotId) {
    if (demoMode) {
      const state = loadDemoDB();
      delete state.flashSlots[slotId];
      saveDemoDB(state);
      return;
    }
    await db.collection('flashSlots').doc(slotId).delete();
  }

  // ---------------- KAPCSOLAT (TELEFON & MESSENGER) ÉS BELSŐ CHAT ----------------
  function defaultContactSettings() {
    return {
      phoneRaw: (global.APP_CONFIG && global.APP_CONFIG.SOS_PHONE_RAW) || '+36702155375',
      phoneDisplay: (global.APP_CONFIG && global.APP_CONFIG.SOS_PHONE_DISPLAY) || '+36 70 215 5375',
      messengerHandle: '',
      messengerNumericId: ''
    };
  }

  function subscribeContactSettings(cb) {
    const def = defaultContactSettings();
    if (demoMode) {
      return subscribeDemo((state) => cb(Object.assign({}, def, state.contact || {})));
    }
    return db.collection('settings').doc('contact').onSnapshot((snap) => {
      cb(snap.exists ? Object.assign({}, def, snap.data()) : def);
    });
  }

  async function saveContactSettings(contact) {
    const clean = {
      phoneRaw: String(contact.phoneRaw || '').replace(/[^+\d]/g, '') || '+36702155375',
      phoneDisplay: String(contact.phoneDisplay || contact.phoneRaw || '+36 70 215 5375').trim(),
      messengerHandle: String(contact.messengerHandle || '').trim(),
      messengerNumericId: String(contact.messengerNumericId || '').replace(/\D/g, '').trim()
    };
    if (demoMode) {
      const state = loadDemoDB();
      state.contact = clean;
      saveDemoDB(state);
      return;
    }
    await db.collection('settings').doc('contact').set(clean, { merge: true });
  }

  // ---------------- SZALON KÖZLEMÉNY / KÖRLEVÉL MINDEN VENDÉGNEK ----------------
  function subscribeAnnouncement(cb) {
    if (demoMode) {
      return subscribeDemo((state) => cb(state.announcement || null));
    }
    return db.collection('settings').doc('announcement').onSnapshot(
      (snap) => cb(snap.exists ? snap.data() : null),
      () => cb(null)
    );
  }

  async function publishAnnouncement({ title, message, level, expiresDate, sendPush }) {
    const cleanTitle = String(title || 'Szalon közlemény').trim().slice(0, 120);
    const cleanMsg = String(message || '').trim().slice(0, 1000);
    if (!cleanMsg) return { ok: false, reason: 'Add meg a közlemény szövegét!' };

    const doc = {
      id: genId('ann'),
      active: true,
      title: cleanTitle,
      message: cleanMsg,
      level: level === 'urgent' ? 'urgent' : 'info',
      expiresDate: String(expiresDate || '').trim(),
      createdAt: new Date().toISOString()
    };

    if (demoMode) {
      const state = loadDemoDB();
      state.announcement = doc;
      saveDemoDB(state);
      return { ok: true, doc, pushResult: { ok: true, skipped: true } };
    }

    await db.collection('settings').doc('announcement').set(doc);

    let pushResult = { ok: true, skipped: true };
    if (sendPush) {
      const prefix = doc.level === 'urgent' ? '🚨 ' : '📢 ';
      pushResult = await callAppsScript({
        action: 'broadcastAnnouncement',
        title: `${prefix}${doc.title}`,
        body: doc.message.slice(0, 220)
      });
    }
    return { ok: true, doc, pushResult };
  }

  async function clearAnnouncement() {
    const cleared = {
      active: false,
      title: '',
      message: '',
      expiresDate: '',
      clearedAt: new Date().toISOString()
    };
    if (demoMode) {
      const state = loadDemoDB();
      state.announcement = cleared;
      saveDemoDB(state);
      return;
    }
    await db.collection('settings').doc('announcement').set(cleared);
  }

  async function sendChatMessage(guestId, senderRole, text, guestName) {
    const trimmed = String(text || '').trim().slice(0, 600);
    if (!trimmed || !guestId) return null;

    const msg = {
      id: genId('msg'),
      sender: senderRole, // 'guest' | 'admin'
      text: trimmed,
      createdAt: new Date().toISOString()
    };

    if (demoMode) {
      const state = loadDemoDB();
      const g = state.guests[guestId];
      if (!g) return null;
      const list = Array.isArray(g.chatMessages) ? g.chatMessages.slice(-49) : [];
      list.push(msg);
      g.chatMessages = list;
      g.lastMessageAt = msg.createdAt;
      g.lastMessagePreview = trimmed.slice(0, 90);
      if (senderRole === 'guest') g.unreadForAdmin = (Number(g.unreadForAdmin) || 0) + 1;
      else g.unreadForGuest = (Number(g.unreadForGuest) || 0) + 1;
      saveDemoDB(state);
    } else {
      // Egyetlen atomi írás (0 extra olvasás!) -> azonnali (<20ms) megjelenés és gyors szinkron
      const ref = db.collection('guests').doc(guestId);
      const patch = {
        chatMessages: firebase.firestore.FieldValue.arrayUnion(msg),
        lastMessageAt: msg.createdAt,
        lastMessagePreview: trimmed.slice(0, 90)
      };
      if (senderRole === 'guest') {
        patch.unreadForAdmin = firebase.firestore.FieldValue.increment(1);
      } else {
        patch.unreadForGuest = firebase.firestore.FieldValue.increment(1);
      }
      await ref.set(patch, { merge: true });
    }

    // Push értesítés a háttérben (nem blokkolja a chat felületet, de visszaadja a pushPromise-t ellenőrzéshez!)
    let pushPromise = Promise.resolve({ ok: true, skipped: true });
    const dedupeKey = `${guestId}_${msg.createdAt}`;
    if (senderRole === 'guest') {
      pushPromise = sendPushNotification({
        targetRole: 'admin',
        title: `💬 Új üzenet: ${guestName || 'Vendég'}`,
        body: trimmed.slice(0, 120),
        url: './admin.html',
        dedupeKey
      }).catch((e) => ({ ok: false, error: String(e) }));
    } else {
      pushPromise = sendPushNotification({
        targetRole: 'guest',
        guestId,
        title: `💬 Üzenet érkezett (${global.APP_CONFIG.SALON_NAME})`,
        body: trimmed.slice(0, 120),
        url: './index.html#chat',
        dedupeKey
      }).catch((e) => ({ ok: false, error: String(e) }));
    }
    return Object.assign({}, msg, { _pushPromise: pushPromise });
  }

  async function markChatRead(guestId, readerRole) {
    if (!guestId) return;
    const nowIso = new Date().toISOString();
    const patch = readerRole === 'admin'
      ? { unreadForAdmin: 0, adminReadAt: nowIso }
      : { unreadForGuest: 0, guestReadAt: nowIso };
    await updateGuest(guestId, patch);
  }

  async function clearGuestChat(guestId) {
    if (!guestId) return;
    await updateGuest(guestId, {
      chatMessages: [],
      unreadForAdmin: 0,
      unreadForGuest: 0,
      adminReadAt: '',
      guestReadAt: '',
      lastMessagePreview: ''
    });
  }

  // ---------------- ADMIN BEÁLLÍTÁSOK & PIN ----------------
  async function getAdminConfig() {
    if (demoMode) {
      return loadDemoDB().admin || { pinHash: '', fcmToken: '' };
    }
    const snap = await db.collection('settings').doc('admin').get();
    return snap.exists ? snap.data() : { pinHash: '', fcmToken: '' };
  }

  async function saveAdminPinHash(pinHash) {
    if (demoMode) {
      const state = loadDemoDB();
      state.admin = Object.assign({}, state.admin, { pinHash });
      saveDemoDB(state);
      return;
    }
    await db.collection('settings').doc('admin').set({ pinHash }, { merge: true });
  }

  async function saveAdminFcmToken(fcmToken) {
    if (demoMode) {
      const state = loadDemoDB();
      state.admin = Object.assign({}, state.admin, { fcmToken });
      saveDemoDB(state);
      return;
    }
    await db.collection('settings').doc('admin').set({
      fcmToken,
      fcmTokens: firebase.firestore.FieldValue.arrayUnion(fcmToken),
      fcmUpdatedAt: new Date().toISOString()
    }, { merge: true });
  }

  function subscribePushLogs(cb, maxCount) {
    if (demoMode) {
      cb([]);
      return () => {};
    }
    return db.collection('pushLogs')
      .orderBy('createdAt', 'desc')
      .limit(Number(maxCount) || 25)
      .onSnapshot(
        (qs) => cb(qs.docs.map((d) => Object.assign({ id: d.id }, d.data()))),
        () => cb([])
      );
  }

  function subscribeCalendarTypos(cb) {
    if (demoMode) {
      cb({ items: [] });
      return () => {};
    }
    return db.collection('settings').doc('calendarTypos').onSnapshot(
      (snap) => cb(snap.exists ? snap.data() : { items: [] }),
      () => cb({ items: [] })
    );
  }

  function subscribeServerUsage(cb) {
    if (demoMode) {
      cb({ usage: null, calSync: null });
      return () => {};
    }
    let usage = null;
    let calSync = null;
    const emit = () => cb({ usage, calSync });
    const u1 = db.collection('settings').doc('serverUsage').onSnapshot(
      (snap) => { usage = snap.exists ? snap.data() : null; emit(); },
      () => {}
    );
    const u2 = db.collection('settings').doc('calendarSync').onSnapshot(
      (snap) => { calSync = snap.exists ? snap.data() : null; emit(); },
      () => {}
    );
    return () => {
      try { u1(); } catch (_) {}
      try { u2(); } catch (_) {}
    };
  }

  global.SalonService = {
    init,
    isDemoMode: () => demoMode,
    isAppsScriptConfigured,
    isNativeAndroidApp,
    detectClientType,
    detectDeviceLabel,
    waitForAuthState,
    ensureGuestAuth,
    claimGuestSession,
    getMyGuestSession,
    isCurrentUserAdmin,
    getAuthEmail,
    signInAdminWithPassword,
    signInAdminWithGoogle,
    signOutAuth,
    hashPin,
    requestPushPermission,
    syncPushTokenIfGranted,
    onForegroundPush,
    triggerCalendarSync,
    sendPushNotification,
    createGuest,
    getGuest,
    updateGuest,
    deleteGuest,
    mergePendingGuestIntoExisting,
    subscribeGuest,
    subscribeAllGuests,
    subscribeGuestAppointments,
    subscribeAllAppointments,
    updateAppointmentMeta,
    saveFamilyGroup,
    removeFromFamilyGroup,
    dissolveFamilyGroup,
    subscribePricing,
    savePricing,
    subscribeContactSettings,
    saveContactSettings,
    subscribeAnnouncement,
    publishAnnouncement,
    clearAnnouncement,
    subscribePushLogs,
    subscribeCalendarTypos,
    subscribeServerUsage,
    sendChatMessage,
    markChatRead,
    clearGuestChat,
    createSosRequest,
    subscribeGuestSos,
    subscribeAllSos,
    respondSosRequest,
    deleteSosRequest,
    dismissLateNotice,
    sendAppointmentReminder,
    respondAttendance,
    dismissAttendanceAlert,
    createFlashSlot,
    subscribeFlashSlots,
    applyToFlashSlot,
    approveFlashApplicant,
    deleteFlashSlot,
    getAdminConfig,
    saveAdminPinHash,
    saveAdminFcmToken
  };
})(window);

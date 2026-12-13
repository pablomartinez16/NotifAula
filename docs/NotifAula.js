// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: deep-blue; icon-glyph: bell;

/**
 * ============================================================================
 * 🔔 NotifAula para iOS (Scriptable) — v1.1.0-beta.3
 * ============================================================================
 * Recibe notificaciones del Aula Virtual de la UAL (aulavirtual.ual.es) en tu
 * iPhone y ábrelas directamente en Safari con un toque.
 *
 * 100 % Privada y sin servidores intermedios:
 * - Te autenticas directamente en https://aulavirtual.ual.es
 * - El estado se guarda únicamente en tu iPhone (FileManager local + Keychain)
 * - Licencia MIT · Proyecto estudiantil independiente no oficial
 * ============================================================================
 */

const SCRIPT_VERSION = "1.1.0-beta.3";
const HOST = "aulavirtual.ual.es";
const BASE_URL = `https://${HOST}`;
const ULTRA_URL = `${BASE_URL}/ultra/`;
const STATE_FILE = "notifaula-state.json";
const KEYCHAIN_USER_KEY = "notifaula_user_info";
const KEYCHAIN_COOKIES_KEY = "notifaula_cookies";
const WIDGET_REFRESH_MS = 5 * 60 * 1000; // Refresco solicitado para el Widget: 5 min
const SHORTCUT_DEBOUNCE_MS = 4 * 60 * 1000; // Mínimo 4 min entre ejecuciones en segundo plano (~5 min reales sin saltar ciclos)
const EXPIRED_NOTIF_COOLDOWN_MS = 6 * 60 * 60 * 1000; // Máximo 1 aviso de sesión caducada cada 6 horas

const LOWERCASE_WORDS = new Set([
  "de", "del", "la", "las", "el", "los", "y", "e", "o", "u", "a", "en", "con", "por", "para", "al"
]);
const ROMAN_NUMERALS = new Set(["i", "ii", "iii", "iv", "v", "vi"]);

// ───────────────────────── Almacenamiento local ─────────────────────────

const fm = FileManager.local();
const statePath = fm.joinPath(fm.documentsDirectory(), STATE_FILE);

function loadState() {
  if (!fm.fileExists(statePath)) {
    return { seen: {}, history: [], lastPoll: 0, runCounter: 0 };
  }
  try {
    return JSON.parse(fm.readString(statePath));
  } catch (e) {
    return { seen: {}, history: [], lastPoll: 0, runCounter: 0 };
  }
}

function saveState(state) {
  if (state.history && state.history.length > 100) {
    state.history = state.history.slice(0, 100);
  }
  fm.writeString(statePath, JSON.stringify(state));
}

function getUserInfo() {
  if (!Keychain.contains(KEYCHAIN_USER_KEY)) return null;
  try {
    return JSON.parse(Keychain.get(KEYCHAIN_USER_KEY));
  } catch (e) {
    return null;
  }
}

function saveUserInfo(info) {
  Keychain.set(KEYCHAIN_USER_KEY, JSON.stringify(info));
}

function clearAllData() {
  if (fm.fileExists(statePath)) fm.remove(statePath);
  if (Keychain.contains(KEYCHAIN_USER_KEY)) Keychain.remove(KEYCHAIN_USER_KEY);
  if (Keychain.contains(KEYCHAIN_COOKIES_KEY)) Keychain.remove(KEYCHAIN_COOKIES_KEY);
}

function getSavedCookies() {
  if (!Keychain.contains(KEYCHAIN_COOKIES_KEY)) return "";
  try {
    return Keychain.get(KEYCHAIN_COOKIES_KEY) || "";
  } catch (e) {
    return "";
  }
}

function saveCookies(cookieStr) {
  if (cookieStr) {
    Keychain.set(KEYCHAIN_COOKIES_KEY, cookieStr);
  }
}

function mergeCookieString(existing, newPairs) {
  const map = new Map();
  for (const part of String(existing || "").split(";")) {
    const idx = part.indexOf("=");
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      if (k) map.set(k, v);
    }
  }
  for (const c of newPairs || []) {
    if (c && c.name) {
      map.set(c.name, c.value || "");
    }
  }
  return Array.from(map.entries()).map(([k, v]) => `${k}=${v}`).join("; ");
}

function extractXsrfFromCookies(cookieStr) {
  const decoded = decodeURIComponent(cookieStr || "");
  const m = decoded.match(/xsrf:([0-9a-fA-F-]{16,64})/);
  return (m && m[1]) || "";
}

// ───────────────────────── Formato y utilidades ─────────────────────────

function formatPersonName(raw) {
  if (!raw) return "";
  return String(raw)
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((w, idx) => {
      if (idx > 0 && LOWERCASE_WORDS.has(w)) return w;
      return w.charAt(0).toUpperCase() + w.slice(1);
    })
    .join(" ");
}

function extractDisplayName(me) {
  if (!me) return "";
  const n = (me.name && typeof me.name === "object") ? me.name : {};
  const u = (me.user && typeof me.user === "object") ? me.user : {};
  const un = (u.name && typeof u.name === "object") ? u.name : {};

  const given =
    me.givenName || n.given || n.givenName || me.firstName || u.givenName || un.given || "";
  const family =
    me.familyName || n.family || n.familyName || me.lastName || u.familyName || un.family || "";
  const middle =
    me.middleName || n.middle || n.middleName || u.middleName || un.middle || "";

  const combined = [given, middle, family].map(s => String(s || "").trim()).filter(Boolean).join(" ");
  const full =
    combined ||
    (typeof me.name === "string" ? me.name.trim() : "") ||
    me.fullName ||
    me.displayName ||
    n.fullName ||
    n.displayName ||
    u.fullName ||
    u.displayName ||
    "";

  if (full) return formatPersonName(full);
  return me.userName || me.batchUid || u.userName || "";
}

async function resolveUserInfo(api, me) {
  const userId = me.id;
  let displayName = extractDisplayName(me);
  // Si /learn/api/v1/users/me no trajo nombre/apellidos, consultamos el perfil público v1
  if (!displayName || displayName === userId || displayName.startsWith("_")) {
    try {
      const pubMe = await api.get(
        `/learn/api/public/v1/users/${encodeURIComponent(userId)}`
      );
      if (pubMe) {
        const pubName = extractDisplayName(pubMe);
        if (pubName) displayName = pubName;
      }
    } catch (e) {
      // Ignorar si no está disponible
    }
  }
  if (!displayName || displayName.startsWith("_")) {
    displayName = me.userName || "Estudiante UAL";
  }
  const info = { userId, displayName };
  saveUserInfo(info);
  return info;
}

function shortCourseName(full) {
  if (!full) return "";
  const parts = full.split(" - ").map(s => s.trim()).filter(Boolean);
  let candidate = full;
  if (parts.length >= 2 && parts[0].startsWith("[")) {
    candidate = parts[1];
  } else if (parts.length > 0) {
    candidate = parts[0];
  }
  const words = candidate.toLowerCase().split(/\s+/).filter(Boolean);
  return words.map((w, idx) => {
    if (ROMAN_NUMERALS.has(w)) return w.toUpperCase();
    if (idx > 0 && LOWERCASE_WORDS.has(w)) return w;
    return w.charAt(0).toUpperCase() + w.slice(1);
  }).join(" ").slice(0, 60);
}

function htmlToText(html, maxChars = 450) {
  if (!html) return "";
  return String(html)
    .replace(/<br\s*\/?>|<\/p>|<\/div>|<\/li>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim()
    .slice(0, maxChars);
}

function fmtNum(n) {
  if (n === null || n === undefined) return "";
  const num = Number(n);
  if (Number.isNaN(num)) return String(n);
  if (num % 1 === 0) return String(Math.trunc(num));
  return num.toFixed(2).replace(/\.?0+$/, "").replace(".", ",");
}

function prettyDate(isoStr) {
  if (!isoStr) return "";
  try {
    const d = new Date(isoStr);
    return d.toLocaleString("es-ES", {
      weekday: "short",
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit"
    });
  } catch (e) {
    return isoStr;
  }
}

function timeAgo(ts) {
  if (!ts) return "nunca";
  const diff = Math.max(0, Date.now() - ts);
  const mins = Math.floor(diff / 60000);
  const hours = Math.floor(diff / 3600000);
  const days = Math.floor(diff / 86400000);
  if (diff < 60000) return "ahora mismo";
  if (mins < 60) return `hace ${mins} min`;
  if (hours < 24) return `hace ${hours} h`;
  if (days === 1) return "hace 1 día";
  return `hace ${days} días`;
}

// ───────────────────────── Notificaciones nativas iOS ─────────────────────────

async function sendNotification(item, index = 0) {
  try {
    const n = new Notification();
    n.identifier = String(item.id || ("notifaula_" + Date.now()));
    n.title = item.title || "NotifAula";
    if (item.courseName) n.subtitle = item.courseName;
    n.body = item.body || item.courseName || "";
    if (item.url) n.openURL = item.url;
    n.sound = "default";
    n.threadIdentifier = "notifaula";
    n.setTriggerDate(new Date(Date.now() + 1500 + index * 400));
    await n.schedule();
  } catch (e) {
    // No bloquear el resto del flujo si iOS restringe notificaciones en este contexto
  }
}

async function sendSessionExpiredNotification() {
  const state = loadState();
  const now = Date.now();
  // Cooldown de 6 horas para no molestar en cada apertura/cierre de apps en Atajos
  if (state.lastExpiredNotif && (now - state.lastExpiredNotif) < EXPIRED_NOTIF_COOLDOWN_MS) {
    return;
  }
  state.lastExpiredNotif = now;
  saveState(state);
  try {
    const n = new Notification();
    n.identifier = "notifaula_session_expired";
    n.title = "⚠️ Sesión del Aula Virtual caducada";
    n.body = "Abre Scriptable → NotifAula para volver a iniciar sesión.";
    n.openURL = "scriptable:///run/" + encodeURIComponent(Script.name());
    n.sound = "default";
    n.setTriggerDate(new Date(Date.now() + 1500));
    await n.schedule();
  } catch (e) {
    // Ignorar
  }
}

// ───────────────────────── Login y Motor WebKit ─────────────────────────

async function captureCookiesFromWebView(wv) {
  try {
    const rawCookie = await wv.evaluateJavaScript("document.cookie || '';", false);
    if (rawCookie && String(rawCookie).trim()) {
      const merged = mergeCookieString(getSavedCookies(),
        String(rawCookie).split(";").map(p => {
          const i = p.indexOf("=");
          return i > 0 ? { name: p.slice(0, i).trim(), value: p.slice(i + 1).trim() } : null;
        }).filter(Boolean)
      );
      saveCookies(merged);
      return merged;
    }
  } catch (e) {
    // Ignorar
  }
  return getSavedCookies();
}

/**
 * Cliente HTTP ligero basado en Request (URLSession, ~1 MB RAM) que funciona
 * dentro del límite estricto de 30 MB de iOS WidgetKit sin abrir WebKit.
 */
async function apiGetWithRequest(pathAndQuery) {
  const cookieStr = getSavedCookies();
  if (!cookieStr) {
    throw new Error("SESSION_EXPIRED");
  }
  const fullUrl = pathAndQuery.startsWith("http")
    ? pathAndQuery
    : `${BASE_URL}${pathAndQuery.startsWith("/") ? "" : "/"}${pathAndQuery}`;

  const req = new Request(fullUrl);
  req.method = "GET";
  req.timeoutInterval = 15;
  const headers = {
    "Accept": "application/json, text/plain, */*",
    "Cookie": cookieStr
  };
  const xsrf = extractXsrfFromCookies(cookieStr);
  if (xsrf) {
    headers["X-Blackboard-XSRF"] = xsrf;
  }
  req.headers = headers;

  const text = await req.loadString();
  const status = (req.response && req.response.statusCode) || 0;
  if (req.response && Array.isArray(req.response.cookies) && req.response.cookies.length > 0) {
    saveCookies(mergeCookieString(cookieStr, req.response.cookies));
  }
  if (status === 401 || (status === 403 && fullUrl.includes("/users/me"))) {
    throw new Error("SESSION_EXPIRED");
  }
  if (status < 200 || status >= 300) {
    return null;
  }
  if (!text || String(text).trim().startsWith("<")) {
    throw new Error("SESSION_EXPIRED");
  }
  return JSON.parse(text);
}

function createApiClient(wvOrNull) {
  if (!wvOrNull) {
    return {
      get: (p) => apiGetWithRequest(p),
      batch: (paths) => Promise.all(paths.map(p => apiGetWithRequest(p).catch(() => null)))
    };
  }
  return {
    get: (p) => evaluateApiInWebView(wvOrNull, p),
    batch: (paths) => evaluateBatchInWebView(wvOrNull, paths)
  };
}

function getHeaderCI(headersObj, targetName) {
  if (!headersObj) return "";
  const lower = targetName.toLowerCase();
  for (const [k, v] of Object.entries(headersObj)) {
    if (String(k).toLowerCase() === lower && v) return String(v);
  }
  return "";
}

/**
 * Inicia sesión directamente contra https://aulavirtual.ual.es/webapps/login/
 * usando Request para poder guardar la cookie persistente BbRouter (HttpOnly)
 * en el Keychain de iOS. La contraseña NO se guarda en ningún sitio.
 */
async function interactiveLogin() {
  const form = new Alert();
  form.title = "🔑 Iniciar sesión (UAL)";
  form.message = "Se conecta directamente a https://aulavirtual.ual.es. Tu contraseña NO se guarda; solo se conserva la cookie de sesión cifrada en el Keychain de tu iPhone.";
  form.addTextField("Usuario UAL (sin @inlumine.ual.es)", "");
  form.addSecureTextField("Contraseña", "");
  form.addAction("Entrar");
  form.addCancelAction("Cancelar");

  const btn = await form.presentAlert();
  if (btn !== 0) return null;

  const username = (form.textFieldValue(0) || "").trim();
  const password = form.textFieldValue(1) || "";
  if (!username || !password) return null;

  let debugStatus = "";
  try {
    const ua = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

    // 1) GET inicial para obtener las cookies nativas (BbRouter/JSESSIONID/AWSALB) y el nonce del formulario
    const getReq = new Request(`${BASE_URL}/webapps/login/`);
    getReq.method = "GET";
    getReq.timeoutInterval = 15;
    getReq.headers = {
      "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "User-Agent": ua
    };
    const html = await getReq.loadString();

    let cookieStr = "";
    if (getReq.response && Array.isArray(getReq.response.cookies)) {
      cookieStr = mergeCookieString(cookieStr, getReq.response.cookies);
    }

    const nonceMatch = String(html || "").match(/name="blackboard\.platform\.security\.NonceUtil\.nonce\.ajax"\s+value="([^"]+)"/);
    const nonce = (nonceMatch && nonceMatch[1]) || "";

    // 2) POST al formulario oficial de Blackboard deteniendo el 302 para capturar las cookies de cada salto
    const params = [
      `user_id=${encodeURIComponent(username)}`,
      `password=${encodeURIComponent(password)}`,
      `login=${encodeURIComponent("Iniciar sesión")}`,
      `action=login`,
      `new_loc=`
    ];
    if (nonce) {
      params.push(`blackboard.platform.security.NonceUtil.nonce.ajax=${encodeURIComponent(nonce)}`);
    }

    const postReq = new Request(`${BASE_URL}/webapps/login/`);
    postReq.method = "POST";
    postReq.timeoutInterval = 20;
    postReq.headers = {
      "Content-Type": "application/x-www-form-urlencoded",
      "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Origin": BASE_URL,
      "Referer": `${BASE_URL}/webapps/login/`,
      "User-Agent": ua,
      "Cookie": cookieStr
    };
    postReq.body = params.join("&");
    postReq.onRedirect = () => null;

    await postReq.loadString();
    let status = (postReq.response && postReq.response.statusCode) || 0;
    let loc = getHeaderCI(postReq.response && postReq.response.headers, "location");
    if (postReq.response && Array.isArray(postReq.response.cookies)) {
      cookieStr = mergeCookieString(cookieStr, postReq.response.cookies);
    }
    debugStatus = `POST=${status},loc=${loc ? loc.slice(0, 40) : "none"}`;

    // Seguir hasta 3 redirecciones (301/302/303) acumulando cookies nativas en cada salto
    let hops = 0;
    while (loc && status >= 300 && status < 400 && hops < 3) {
      hops++;
      const nextUrl = loc.startsWith("http") ? loc : `${BASE_URL}${loc.startsWith("/") ? "" : "/"}${loc}`;
      if (nextUrl.includes("/webapps/login")) break;
      const hopReq = new Request(nextUrl);
      hopReq.method = "GET";
      hopReq.timeoutInterval = 15;
      hopReq.headers = { "Cookie": cookieStr, "User-Agent": ua };
      hopReq.onRedirect = () => null;
      await hopReq.loadString();
      status = (hopReq.response && hopReq.response.statusCode) || 0;
      loc = getHeaderCI(hopReq.response && hopReq.response.headers, "location");
      if (hopReq.response && Array.isArray(hopReq.response.cookies)) {
        cookieStr = mergeCookieString(cookieStr, hopReq.response.cookies);
      }
    }

    saveCookies(cookieStr);

    // 3) Verificar la sesión directamente con Request contra /learn/api/v1/users/me
    const api = createApiClient(null);
    const me = await api.get("/learn/api/v1/users/me");
    if (!me || !me.id) {
      throw new Error("INVALID_LOGIN");
    }

    const state = loadState();
    state.lastExpiredNotif = 0;
    saveState(state);

    return await resolveUserInfo(api, me);
  } catch (e) {
    const hasBb = getSavedCookies().includes("BbRouter=");
    const hasXsrf = Boolean(extractXsrfFromCookies(getSavedCookies()));
    const a = new Alert();
    a.title = "No se pudo iniciar sesión";
    a.message = `Comprueba que tu usuario (sin @inlumine.ual.es) y contraseña de la UAL sean correctos.\n\n[Info beta: ${debugStatus || String(e.message)} | bb=${hasBb ? "sí" : "no"} | xsrf=${hasXsrf ? "sí" : "no"}]`;
    a.addAction("Entendido");
    await a.present();
    return null;
  }
}

/**
 * Ejecuta una petición autenticada a la API interna de Blackboard Ultra
 * desde el contexto del WebView de Scriptable (usando completion() + null final
 * requerido por WKWebView en iOS cuando useCallback = true).
 */
async function evaluateApiInWebView(wv, pathAndQuery) {
  const fullUrl = pathAndQuery.startsWith("http")
    ? pathAndQuery
    : `${BASE_URL}${pathAndQuery.startsWith("/") ? "" : "/"}${pathAndQuery}`;
  const js = `
    (function() {
      const done = (typeof completion === 'function') ? completion : function(v) { return v; };
      (async function() {
        try {
          const headers = { 'Accept': 'application/json, text/plain, */*' };
          const decodedCookie = decodeURIComponent(document.cookie || '');
          const m = decodedCookie.match(/xsrf:([0-9a-fA-F-]{16,64})/);
          if (m && m[1]) {
            headers['X-Blackboard-XSRF'] = m[1];
          }
          const res = await fetch(${JSON.stringify(fullUrl)}, {
            method: 'GET',
            credentials: 'include',
            headers: headers
          });
          if (res.status === 401 || (res.status === 403 && ${JSON.stringify(fullUrl)}.indexOf('/users/me') !== -1)) {
            done(JSON.stringify({ __authError: true, status: res.status }));
            return;
          }
          if (!res.ok) {
            done(JSON.stringify({ __httpError: true, status: res.status }));
            return;
          }
          const text = await res.text();
          if (text.trim().startsWith('<')) {
            done(JSON.stringify({ __authError: true, status: 401 }));
            return;
          }
          done(text);
        } catch (err) {
          done(JSON.stringify({ __networkError: true, message: String(err) }));
        }
      })();
    })();
    null;
  `;
  const raw = await wv.evaluateJavaScript(js, true);
  if (!raw) return null;
  const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (parsed && parsed.__authError) {
    throw new Error("SESSION_EXPIRED");
  }
  if (parsed && (parsed.__httpError || parsed.__networkError)) {
    return null;
  }
  return parsed;
}

/**
 * Ejecuta un lote de peticiones GET en paralelo dentro de una única llamada
 * a WKWebView.evaluateJavaScript (evitando colisiones de completion en iOS).
 */
async function evaluateBatchInWebView(wv, paths) {
  if (!paths.length) return [];
  const fullUrls = paths.map(p =>
    p.startsWith("http") ? p : `${BASE_URL}${p.startsWith("/") ? "" : "/"}${p}`
  );
  const js = `
    (function() {
      const done = (typeof completion === 'function') ? completion : function(v) { return v; };
      (async function() {
        try {
          const headers = { 'Accept': 'application/json, text/plain, */*' };
          const decodedCookie = decodeURIComponent(document.cookie || '');
          const m = decodedCookie.match(/xsrf:([0-9a-fA-F-]{16,64})/);
          if (m && m[1]) {
            headers['X-Blackboard-XSRF'] = m[1];
          }
          const urls = ${JSON.stringify(fullUrls)};
          const results = await Promise.all(urls.map(async function(u) {
            try {
              const r = await fetch(u, { method: 'GET', credentials: 'include', headers: headers });
              if (!r.ok) return null;
              return await r.json();
            } catch (e) {
              return null;
            }
          }));
          done(JSON.stringify(results));
        } catch (err) {
          done("[]");
        }
      })();
    })();
    null;
  `;
  const raw = await wv.evaluateJavaScript(js, true);
  if (!raw) return [];
  try {
    return typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch (e) {
    return [];
  }
}

// ───────────────────────── Sincronización completa ─────────────────────────

function diff(state, scope, items, keyFn, fpFn, buildNotificationFn) {
  const baselineKey = `init:${scope}`;
  if (!state.seen[baselineKey]) {
    for (const item of items) {
      state.seen[keyFn(item)] = fpFn(item);
    }
    state.seen[baselineKey] = "1";
    return [];
  }

  const out = [];
  for (const item of items) {
    const k = keyFn(item);
    const fp = fpFn(item);
    const oldFp = state.seen[k];
    if (oldFp === undefined || oldFp !== fp) {
      const notif = buildNotificationFn(item, oldFp);
      if (notif) out.push(notif);
      state.seen[k] = fp;
    }
  }
  return out;
}

async function runSync(source = "manual") {
  const state = loadState();
  state.diag = state.diag || {};
  let api = null;
  let me = null;
  let authMode = "none";

  // 1) Intentar primero con Request ligero solo si tenemos BbRouter en Keychain
  // (en iOS, BbRouter es HttpOnly y vive en WKWebView, así que evitamos una petición inútil)
  const savedCookies = getSavedCookies();
  if (savedCookies && savedCookies.includes("BbRouter=")) {
    try {
      const reqApi = createApiClient(null);
      const candidateMe = await reqApi.get("/learn/api/v1/users/me");
      if (candidateMe && candidateMe.id) {
        api = reqApi;
        me = candidateMe;
        authMode = "request";
      }
    } catch (e) {
      api = null;
      me = null;
    }
  }

  // 2) Si Request no tiene cookies válidas: en Widget nunca abrimos WebView (causa OOM en iOS WidgetKit);
  // fuera del Widget usamos WebView como respaldo y guardamos las cookies para futuras ejecuciones del Widget.
  if (!api || !me) {
    if (config.runsInWidget) {
      state.diag.lastError = "WIDGET_NO_REQUEST_SESSION";
      state.diag.lastErrorAt = Date.now();
      saveState(state);
      throw new Error("SESSION_EXPIRED");
    }
    const wv = new WebView();
    await wv.loadURL(`${BASE_URL}/learn/api/v1/utilities/timeUntilBbSessionInactive?forceLogout=false`);
    me = await evaluateApiInWebView(wv, "/learn/api/v1/users/me");
    if (!me || !me.id) {
      state.diag.lastError = "WEBVIEW_SESSION_EXPIRED";
      state.diag.lastErrorAt = Date.now();
      saveState(state);
      throw new Error("SESSION_EXPIRED");
    }
    await captureCookiesFromWebView(wv);
    api = createApiClient(wv);
    authMode = "webview";
  }

  const userInfo = await resolveUserInfo(api, me);
  const userId = userInfo.userId;

  state.runCounter = (state.runCounter || 0) + 1;
  const fullContentScan = (state.runCounter % 4 === 1);

  // 1) Obtener asignaturas activas
  const membershipsResp = await api.get(
    `/learn/api/v1/users/${encodeURIComponent(userId)}/memberships?expand=course.effectiveAvailability,courseRole&includeCount=true&limit=10000`
  );
  const memberships = (membershipsResp && membershipsResp.results) || [];
  const courses = [];
  for (const m of memberships) {
    const c = m.course;
    if (!c) continue;
    const id = c.id || m.courseId;
    const avail = (m.isAvailable !== false) &&
      (c.effectiveAvailability !== false) &&
      (c.isAvailable !== false) &&
      (c.isClosed !== true);
    if (!id || !avail) continue;
    const name = c.displayName || c.name || id;
    courses.push({ id, name, shortName: shortCourseName(name) });
  }

  const newNotifications = [];
  const readExactIds = new Set();
  const readPrefixes = [];

  for (const course of courses) {
    const cid = course.id;

    // En modo Widget hacemos las 4 consultas base (incluyendo raíz de contenidos) en 1 solo lote
    // para no superar el límite de memoria/tiempo de iOS WidgetKit
    const [annResp, gradesResp, convCounts, rootContentResp] = await api.batch([
      `/learn/api/v1/courses/${encodeURIComponent(cid)}/announcements?limit=25&offset=0&sort=${encodeURIComponent("startDateRestriction(desc)")}`,
      `/learn/api/v1/courses/${encodeURIComponent(cid)}/gradebook/grades?userId=${encodeURIComponent(userId)}&limit=100&offset=0&expand=${encodeURIComponent("lastAttempt,column")}&includeNoGradeItems=true`,
      `/learn/api/v1/courses/${encodeURIComponent(cid)}/conversations/counts`,
      `/learn/api/v1/courses/${encodeURIComponent(cid)}/contents/ROOT/children?@view=Summary&limit=200`
    ]);

    // 2) Anuncios
    const announcements = ((annResp && annResp.results) || []).filter(a => !a.isDraft);
    for (const a of announcements) {
      if (a.readStatus && a.readStatus.isRead) {
        readExactIds.add(`ann:${cid}:${a.id}`);
      }
    }
    newNotifications.push(...diff(
      state,
      `ann:${cid}`,
      announcements,
      a => `ann:${cid}:${a.id}`,
      a => a.modifiedDate || "1",
      (a, oldFp) => {
        if (oldFp !== undefined) return null;
        if (a.readStatus && a.readStatus.isRead) return null;
        const bodyText = htmlToText(a.body && (a.body.rawText || a.body.displayText), 500);
        const dateStr = prettyDate(a.startDateRestriction || a.createdDate);
        const body = [bodyText, dateStr ? `🕒 Publicado: ${dateStr}` : ""].filter(Boolean).join("\n");
        return {
          id: `ann:${cid}:${a.id}`,
          type: "ANNOUNCEMENT",
          courseId: cid,
          courseName: course.shortName,
          title: `📢 ${a.title || "Nuevo anuncio"}`,
          body: body || `Nuevo anuncio en ${course.shortName}`,
          url: `${ULTRA_URL}courses/${cid}/announcements/announcement-detail?courseId=${cid}&announcementId=${a.id}`,
          timestamp: Date.now()
        };
      }
    ));

    // 3) Calificaciones
    const grades = ((gradesResp && gradesResp.results) || []).filter(g => {
      const col = g.column || {};
      return col.visible !== false && col.gradesReleased !== false;
    });
    for (const g of grades) {
      if (g.hasBeenViewedByStudent || g.studentReviewedTimestamp) {
        readPrefixes.push(`grade:${cid}:${g.columnId}:`);
      }
    }

    function gradeScoreText(g) {
      const dg = g.displayGrade;
      if (!dg) return "";
      if (dg.score !== undefined && dg.score !== null) return fmtNum(dg.score);
      return dg.text || dg.letter || "";
    }

    newNotifications.push(...diff(
      state,
      `grade:${cid}`,
      grades,
      g => `grade:${cid}:${g.columnId}`,
      g => gradeScoreText(g),
      (g, oldScore) => {
        const nowScore = gradeScoreText(g);
        if (!nowScore) return null;
        if (oldScore === nowScore) return null;
        if ((g.hasBeenViewedByStudent || g.studentReviewedTimestamp) && !oldScore) return null;

        const col = g.column || {};
        const colName = col.effectiveColumnName ||
          (col.localizedColumnName && col.localizedColumnName.languageKey) ||
          col.columnName ||
          "Calificación";
        const possible = col.possible > 0 ? ` / ${fmtNum(col.possible)}` : "";
        const avg = g.averageScore > 0 ? `  (Media: ${fmtNum(g.averageScore)})` : "";
        const fbRaw = g.lastAttempt && g.lastAttempt.feedbackToUser &&
          (g.lastAttempt.feedbackToUser.rawText || g.lastAttempt.feedbackToUser.displayText);
        const fb = htmlToText(fbRaw, 300);

        const body = [
          `📊 Nota: ${nowScore}${possible}${avg}`,
          fb ? `💬 Comentario: ${fb}` : ""
        ].filter(Boolean).join("\n");

        const url = col.contentId
          ? `${ULTRA_URL}courses/${cid}/assessment/${col.contentId}/overview?courseId=${cid}`
          : `${ULTRA_URL}courses/${cid}/grades`;

        return {
          id: `grade:${cid}:${g.columnId}:${nowScore}`,
          type: "GRADE",
          courseName: course.shortName,
          title: `${oldScore ? "🎓 Nota actualizada: " : "🎓 Nueva nota: "}${colName}`,
          body,
          url,
          timestamp: Date.now()
        };
      }
    ));

    // 4) Contenidos (recorrido de árbol de carpetas; en Widget solo raíz ya obtenida para máxima ligereza)
    const isBaselineContent = !state.seen[`init:content:${cid}`];
    const collectedNodes = [];
    await walkCourseContent(
      api,
      cid,
      "ROOT",
      "",
      0,
      fullContentScan || isBaselineContent,
      state,
      collectedNodes,
      rootContentResp,
      config.runsInWidget ? 0 : 2
    );

    const contentNews = diff(
      state,
      `content:${cid}`,
      collectedNodes,
      n => `content:${n.item.id}`,
      n => String(n.item.modifiedDate || ""),
      (n, oldFp) => {
        if (oldFp !== undefined) return null;
        const it = n.item;
        const kind = contentTypeLabel(it.contentHandler || "");
        const desc = htmlToText(it.description || (it.body && (it.body.rawText || it.body.displayText)), 300);
        const body = [
          n.breadcrumb ? `📁 En: ${n.breadcrumb}` : "",
          desc
        ].filter(Boolean).join("\n") || `${kind} publicado en ${course.shortName}`;

        return {
          id: `content:${it.id}`,
          type: "CONTENT",
          courseName: course.shortName,
          title: `📄 ${kind}: ${it.title || "Nuevo material"}`,
          body,
          url: contentUrl(cid, it.id, it.contentHandler || ""),
          timestamp: Date.now()
        };
      }
    );

    if (contentNews.length > 3) {
      newNotifications.push({
        id: `content-batch:${cid}:${Date.now()}`,
        type: "CONTENT",
        courseName: course.shortName,
        title: `📄 ${contentNews.length} materiales nuevos en ${course.shortName}`,
        body: contentNews.slice(0, 5).map(n => `• ${n.title.replace("📄 ", "")}`).join("\n"),
        url: `${ULTRA_URL}courses/${cid}/outline`,
        timestamp: Date.now()
      });
    } else {
      newNotifications.push(...contentNews);
    }

    // 5) Mensajes por asignatura
    if (convCounts && typeof convCounts.unreadCount === "number") {
      const unread = convCounts.unreadCount;
      const msgKey = `conv:course:${cid}`;
      const baseMsgKey = `init:${msgKey}`;
      // Si ya no hay mensajes sin leer en esta asignatura, quitar el aviso del widget/historial
      if (unread === 0) {
        readPrefixes.push(`msg:${cid}:`);
      }
      if (!state.seen[baseMsgKey]) {
        state.seen[msgKey] = String(unread);
        state.seen[baseMsgKey] = "1";
      } else {
        const oldUnread = parseInt(state.seen[msgKey] || "0", 10) || 0;
        state.seen[msgKey] = String(unread);
        if (unread > oldUnread) {
          // Reemplazar aviso anterior de mensajes de esta misma asignatura por el nuevo
          readPrefixes.push(`msg:${cid}:`);
          const delta = unread - oldUnread;
          const title = delta === 1
            ? `✉️ 1 mensaje nuevo en ${course.shortName}`
            : `✉️ ${delta} mensajes nuevos en ${course.shortName}`;
          const body = unread === 1
            ? `Tienes 1 conversación sin leer en ${course.shortName}`
            : `Tienes ${unread} conversaciones sin leer en ${course.shortName}`;
          newNotifications.push({
            id: `msg:${cid}:${Date.now()}`,
            type: "MESSAGE",
            courseId: cid,
            courseName: course.shortName,
            title,
            body,
            url: `${ULTRA_URL}courses/${cid}/messages`,
            timestamp: Date.now()
          });
        }
      }
    }
  }

  // Enviar notificaciones nativas de iOS
  for (let i = 0; i < newNotifications.length; i++) {
    await sendNotification(newNotifications[i], i);
  }

  // Limpiar del historial/widget los mensajes, anuncios o notas que ya han sido leídos en Blackboard
  const cleanedHistory = (state.history || []).filter(item => {
    const id = String(item.id || "");
    if (readExactIds.has(id)) return false;
    for (const prefix of readPrefixes) {
      if (id.startsWith(prefix)) return false;
    }
    return true;
  });

  state.history = [...newNotifications, ...cleanedHistory].slice(0, 100);
  const now = Date.now();
  state.lastPoll = now;
  state.lastExpiredNotif = 0;
  state.diag = state.diag || {};
  state.diag.lastSource = source;
  state.diag.lastAuthMode = authMode;
  state.diag.lastCoursesCount = courses.length;
  state.diag.lastNewCount = newNotifications.length;
  state.diag.lastError = null;
  if (source === "manual") state.diag.lastManualPoll = now;
  if (source === "shortcut") state.diag.lastShortcutPoll = now;
  if (source === "widget") state.diag.lastWidgetPoll = now;
  saveState(state);

  return { coursesChecked: courses.length, newCount: newNotifications.length };
}

async function walkCourseContent(api, cid, parentId, breadcrumb, depth, full, state, out, preloadedResp = null, maxDepth = 2) {
  if (depth > maxDepth || out.length > 400) return;
  const resp = preloadedResp || await api.get(
    `/learn/api/v1/courses/${encodeURIComponent(cid)}/contents/${encodeURIComponent(parentId)}/children?@view=Summary&limit=200`
  );
  const children = (resp && resp.results) || [];
  const subFolders = [];
  for (const item of children) {
    out.push({ item, breadcrumb });
    if (isFolderItem(item) && item.id) {
      const nextCrumb = breadcrumb ? `${breadcrumb} › ${item.title || ""}` : (item.title || "");
      const oldFp = state.seen[`content:${item.id}`];
      const fp = String(item.modifiedDate || "");
      if (full || oldFp === undefined || oldFp !== fp) {
        subFolders.push({ id: item.id, crumb: nextCrumb });
      }
    }
  }
  if (subFolders.length > 0 && depth + 1 <= maxDepth) {
    const paths = subFolders.map(
      f => `/learn/api/v1/courses/${encodeURIComponent(cid)}/contents/${encodeURIComponent(f.id)}/children?@view=Summary&limit=200`
    );
    const batchResults = await api.batch(paths);
    for (let i = 0; i < subFolders.length; i++) {
      const folder = subFolders[i];
      const subResp = batchResults[i];
      const subChildren = (subResp && subResp.results) || [];
      for (const subItem of subChildren) {
        out.push({ item: subItem, breadcrumb: folder.crumb });
      }
    }
  }
}

function isFolderItem(item) {
  const h = item.contentHandler || "";
  if (h === "resource/x-bb-folder" || h === "resource/x-bb-lesson") return true;
  if (item.contentDetail) {
    return Object.values(item.contentDetail).some(v => v && v.isFolder === true);
  }
  return false;
}

function contentTypeLabel(handler) {
  if (handler.includes("asmt") || handler.includes("assignment")) return "Nueva tarea";
  if (handler.includes("x-bb-test") || handler.includes("assessment")) return "Cuestionario";
  if (handler === "resource/x-bb-document") return "Documento";
  if (handler === "resource/x-bb-file") return "Archivo";
  if (handler === "resource/x-bb-externallink") return "Enlace";
  if (handler === "resource/x-bb-folder") return "Carpeta";
  if (handler === "resource/x-bb-lesson") return "Módulo";
  return "Material";
}

function contentUrl(cid, contentId, handler) {
  if (handler.includes("asmt") || handler.includes("assignment") || handler.includes("x-bb-test")) {
    return `${ULTRA_URL}courses/${cid}/assessment/${contentId}/overview?courseId=${cid}`;
  }
  if (handler === "resource/x-bb-document") {
    return `${ULTRA_URL}courses/${cid}/outline/edit/document/${contentId}?courseId=${cid}&view=content`;
  }
  return `${ULTRA_URL}courses/${cid}/outline`;
}

// ───────────────────────── Interfaz principal en Scriptable ─────────────────────────

function buildDiagnosticReport(state) {
  const cookies = getSavedCookies();
  const user = getUserInfo();
  const d = (state && state.diag) || {};
  const fmt = ts => ts ? new Date(ts).toLocaleString("es-ES") : "nunca";
  return [
    `NotifAula iOS v${SCRIPT_VERSION} (Diagnóstico anónimo)`,
    `• Sesión guardada: ${user ? "sí" : "no"}`,
    `• Cookies Keychain: ${cookies ? "sí" : "no"} | XSRF: ${extractXsrfFromCookies(cookies) ? "sí" : "no"}`,
    `• Último motor HTTP: ${d.lastAuthMode || "ninguno"} (origen: ${d.lastSource || "-"})`,
    `• Asignaturas detectadas: ${d.lastCoursesCount ?? "-"}`,
    `• Última manual: ${fmt(d.lastManualPoll)}`,
    `• Última Atajos: ${fmt(d.lastShortcutPoll)}`,
    `• Última Widget: ${fmt(d.lastWidgetPoll)}`,
    `• Historial: ${(state.history || []).length} (${(state.history || []).filter(x => !x.isRead).length} sin leer)`,
    `• Último error: ${d.lastError ? `${d.lastError} (${fmt(d.lastErrorAt)})` : "ninguno"}`
  ].join("\n");
}

async function sendTestNotification() {
  const n = new Notification();
  n.identifier = "notifaula_test_" + Date.now();
  n.title = "🔔 Prueba de NotifAula (iOS)";
  n.subtitle = "Notificaciones funcionando";
  n.body = "Si ves este aviso, los permisos de iOS están bien configurados. Toca para abrir aulavirtual.ual.es en Safari.";
  n.openURL = ULTRA_URL;
  n.sound = "default";
  n.threadIdentifier = "notifaula";
  n.setTriggerDate(new Date(Date.now() + 3000));
  await n.schedule();
}

async function showAppMenu() {
  const state = loadState();
  let user = getUserInfo();

  // Si estaba guardado el ID interno (_xxxx_1) de una versión anterior, actualizar al nombre real
  if (user && (!user.displayName || user.displayName.startsWith("_") || user.displayName === user.userId)) {
    try {
      const wv = new WebView();
      await wv.loadURL(`${BASE_URL}/learn/api/v1/utilities/timeUntilBbSessionInactive?forceLogout=false`);
      const me = await evaluateApiInWebView(wv, "/learn/api/v1/users/me");
      if (me && me.id) {
        await captureCookiesFromWebView(wv);
        user = await resolveUserInfo(createApiClient(wv), me);
      }
    } catch (e) {
      // Ignorar si falla
    }
  }

  const alert = new Alert();
  alert.title = `🔔 NotifAula iOS (v${SCRIPT_VERSION})`;
  if (user) {
    const unreadList = (state.history || []).filter(x => !x.isRead);
    alert.message = `👤 ${user.displayName}\nÚltima comprobación: ${timeAgo(state.lastPoll)}\nAvisos sin leer: ${unreadList.length} (Total: ${(state.history || []).length})`;

    const actions = [];
    const add = (label, fn, destructive = false) => {
      if (destructive) alert.addDestructiveAction(label);
      else alert.addAction(label);
      actions.push(fn);
    };

    add("🔄 Comprobar novedades ahora", async () => {
      try {
        const res = await runSync("manual");
        const done = new Alert();
        done.title = "Comprobación completada";
        done.message = `Asignaturas revisadas: ${res.coursesChecked}\nNuevos avisos: ${res.newCount}`;
        done.addAction("OK");
        await done.present();
      } catch (e) {
        if (String(e.message).includes("SESSION_EXPIRED")) {
          await interactiveLogin();
        }
      }
    });

    add("📜 Ver últimos avisos", async () => {
      await showHistoryMenu(state);
    });

    add("🔔 Probar notificación (en 3 s)", async () => {
      await sendTestNotification();
      const info = new Alert();
      info.title = "Notificación programada";
      info.message = "Sal ahora a la pantalla de inicio de tu iPhone (desliza hacia arriba): en 3 segundos debería llegar el aviso con sonido.";
      info.addAction("Entendido");
      await info.present();
    });

    add("🩺 Copiar diagnóstico (anónimo)", async () => {
      const report = buildDiagnosticReport(loadState());
      Pasteboard.copy(report);
      const diagAlert = new Alert();
      diagAlert.title = "Diagnóstico copiado";
      diagAlert.message = `${report}\n\n(Ya está copiado en tu portapapeles para pegarlo por WhatsApp. No contiene ningún dato personal.)`;
      diagAlert.addAction("OK");
      await diagAlert.present();
    });

    if ((state.history || []).length > 0) {
      add("🧹 Limpiar avisos del historial", async () => {
        state.history = [];
        saveState(state);
        Notification.removeAllDelivered();
        const ok = new Alert();
        ok.title = "Historial limpiado";
        ok.message = "Se han quitado todos los avisos pendientes.";
        ok.addAction("OK");
        await ok.present();
      });
    }

    add("🔑 Volver a iniciar sesión", async () => {
      await interactiveLogin();
    });

    add("🗑️ Cerrar sesión y borrar datos", async () => {
      clearAllData();
    }, true);

    alert.addCancelAction("Cerrar");
    const choice = await alert.presentSheet();
    if (choice >= 0 && choice < actions.length) {
      await actions[choice]();
    }
  } else {
    alert.message = "Inicia sesión en la web oficial del Aula Virtual (aulavirtual.ual.es) para activar los avisos en tu iPhone.";
    alert.addAction("🔑 Iniciar sesión en aulavirtual.ual.es");
    alert.addCancelAction("Cancelar");
    const choice = await alert.presentSheet();
    if (choice === 0) {
      const logged = await interactiveLogin();
      if (logged) {
        await runSync("manual");
        const ok = new Alert();
        ok.title = "✅ ¡Listo!";
        ok.message = "Se ha registrado el estado actual de tus asignaturas. Configura una automatización en la app Atajos de iOS para comprobar en segundo plano.";
        ok.addAction("Perfecto");
        await ok.present();
      }
    }
  }
}

async function showHistoryMenu(state) {
  const history = state.history || [];
  if (!history.length) {
    const a = new Alert();
    a.title = "Sin avisos recientes";
    a.message = "Todavía no se han recibido notificaciones nuevas.";
    a.addAction("Volver");
    await a.present();
    return;
  }
  const table = new UITable();
  table.showSeparators = true;
  for (const item of history.slice(0, 40)) {
    const row = new UITableRow();
    row.height = 76;
    const prefix = item.isRead ? "" : "🔵 ";
    const cell = row.addText(
      `${prefix}${item.courseName ? `[${item.courseName}] ` : ""}${item.title}`,
      `${item.body || ""} · ${timeAgo(item.timestamp)}`
    );
    cell.titleFont = Font.boldSystemFont(15);
    cell.subtitleFont = Font.systemFont(13);
    cell.subtitleColor = Color.gray();
    row.onSelect = () => {
      item.isRead = true;
      saveState(state);
      Safari.open(item.url);
    };
    table.addRow(row);
  }
  await table.present(false);
}

// ───────────────────────── Widget de iOS y Punto de entrada ─────────────────────────

function buildWidget(state, user, sessionExpired) {
  const w = new ListWidget();
  w.backgroundColor = new Color("#0055A5");
  w.setPadding(14, 16, 14, 16);
  // Solicitar a iOS WidgetKit refresco tras 5 minutos
  w.refreshAfterDate = new Date(Date.now() + WIDGET_REFRESH_MS);

  const header = w.addText("🔔 NotifAula");
  header.font = Font.boldSystemFont(14);
  header.textColor = Color.white();
  w.addSpacer(6);

  // Al tocar el widget, ejecutamos NotifAula con ?fromWidget=1 para marcar como leído y abrir Safari (o sincronizar)
  w.url = "scriptable:///run/" + encodeURIComponent(Script.name()) + "?fromWidget=1";

  if (sessionExpired || !user) {
    const msg = w.addText("Toca para iniciar sesión en aulavirtual.ual.es");
    msg.font = Font.systemFont(13);
    msg.textColor = Color.white();
    return w;
  }

  // Mostrar en el widget únicamente el último aviso NO leído
  const latest = (state.history || []).find(x => !x.isRead);
  if (latest) {
    const courseTxt = w.addText(latest.courseName || "Aula Virtual");
    courseTxt.font = Font.boldSystemFont(11);
    courseTxt.textColor = new Color("#BFDBFE");
    const titleTxt = w.addText(latest.title || "");
    titleTxt.font = Font.boldSystemFont(13);
    titleTxt.textColor = Color.white();
    titleTxt.lineLimit = 2;
  } else {
    const okTxt = w.addText("Todo al día · Sin avisos nuevos");
    okTxt.font = Font.systemFont(13);
    okTxt.textColor = Color.white();
  }

  w.addSpacer();
  const timeStr = state.lastPoll
    ? new Date(state.lastPoll).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" })
    : "nunca";
  const foot = w.addText(`Actualizado a las ${timeStr}`);
  foot.font = Font.systemFont(10);
  foot.textColor = new Color("#DBEAFE");
  return w;
}

async function main() {
  const qp = (args && args.queryParameters) || {};
  if (qp.fromWidget === "1") {
    const state = loadState();
    const latest = (state.history || []).find(x => !x.isRead);
    if (latest && latest.url) {
      latest.isRead = true;
      saveState(state);
      Safari.open(latest.url);
    } else {
      try {
        await runSync("manual");
      } catch (e) {
        // Si caducó la sesión, el menú lo gestionará
      }
      await showAppMenu();
    }
  } else if (config.runsInApp) {
    await showAppMenu();
  } else if (config.runsInWidget) {
    // Ejecutado automáticamente por un Widget de Scriptable: sincronizar siempre que iOS refresque el widget
    let expired = false;
    try {
      const state = loadState();
      if (!state.lastPoll || Date.now() - state.lastPoll >= 15000) {
        await runSync("widget");
      }
    } catch (e) {
      if (String(e.message).includes("SESSION_EXPIRED")) {
        expired = true;
        await sendSessionExpiredNotification();
      }
    }
    Script.setWidget(buildWidget(loadState(), getUserInfo(), expired));
  } else {
    // Ejecutado en segundo plano desde Atajos de iOS (Shortcuts)
    // Si aún no ha iniciado sesión nunca, salir en silencio sin lanzar "Sesión caducada"
    if (!getUserInfo()) {
      Script.complete();
      return;
    }
    try {
      const state = loadState();
      if (!state.lastPoll || Date.now() - state.lastPoll >= SHORTCUT_DEBOUNCE_MS) {
        await runSync("shortcut");
      }
    } catch (e) {
      if (String(e.message).includes("SESSION_EXPIRED")) {
        await sendSessionExpiredNotification();
      }
    }
  }
  Script.complete();
}

await main();

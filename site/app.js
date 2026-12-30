// Світло зараз: логіка головної сторінки. Дані читає з Supabase, стан зберігає в localStorage цього браузера.
const SB = "https://jrureicdkzyhpdebjvhp.supabase.co",
  KEY = "sb_publishable_ZvDQRMTeX1jpebqrhQYn6w_OEeoAAGA",
  DEF_REGION = "kyiv-region",
  H = { apikey: KEY, Authorization: "Bearer " + KEY, "Content-Type": "application/json" },
  api = {
    get: async (e) => {
      const t = await fetch(SB + "/rest/v1/" + e, { headers: H });
      if (!t.ok) throw new Error(t.status);
      return t.json();
    },
    rpc: async (e, t) => {
      const s = await fetch(SB + "/rest/v1/rpc/" + e, { method: "POST", headers: H, body: JSON.stringify(t) });
      if (!s.ok) throw new Error(s.status);
      const o = await s.text();
      return o ? JSON.parse(o) : null;
    },
  },
  $ = (e) => document.getElementById(e),
  esc = (e) =>
    String(e ?? "").replace(/[&<>"']/g, (e) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[e]),
  store = {
    get(e, t) {
      try {
        const s = localStorage.getItem(e);
        return s ? JSON.parse(s) : t;
      } catch (e) {
        return t;
      }
    },
    set(e, t) {
      try {
        localStorage.setItem(e, JSON.stringify(t));
      } catch (e) {}
    },
  };
let st = store.get("svitlo-live", { city: "", street: "", house: "", gid: "", groups: [], places: [], act: -1, vote: null });
const R = () => st.region || DEF_REGION;
let schedRegion = null;
const cityRegion = { "м. Київ": "kyiv" };
let sched = {},
  meta = null,
  day = 0,
  houses = [],
  pollT = null;
function kyivNow() {
  const e = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Europe/Kyiv",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    }).formatToParts(new Date()),
    t = (t) => e.find((e) => e.type === t).value;
  return { date: `${t("year")}-${t("month")}-${t("day")}`, h: +t("hour") + +t("minute") / 60 + +t("second") / 3600 };
}
function addDays(e, t) {
  const s = new Date(e + "T12:00:00Z");
  return (s.setUTCDate(s.getUTCDate() + t), s.toISOString().slice(0, 10));
}
const HALF = { yes: [0, 0], no: [1, 1], maybe: [2, 2], first: [1, 0], second: [0, 1], mfirst: [2, 0], msecond: [0, 2] };
function halves(e, t) {
  const s = sched[e]?.[t];
  if (!s) return null;
  const o = [];
  return (s.hours.forEach((e) => o.push(...(HALF[e] || [0, 0]))), o);
}
function intervals(e) {
  const t = [];
  return (
    e.forEach((e, s) => {
      const o = t[t.length - 1];
      o && o.s === e ? (o.e = (s + 1) / 2) : t.push({ s: e, b: s / 2, e: (s + 1) / 2 });
    }),
    t
  );
}
const hh = (h) => {
    const m = Math.floor(h * 60 + 1e-6);
    return String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0");
  },
  dur = (e) => {
    const t = Math.round(60 * e);
    return Math.floor(t / 60) + " год" + (t % 60 ? " " + (t % 60) + " хв" : "");
  },
  LBL = ["є світло", "вимкнення", "можливе вимкнення"];
// Графік беремо з сервера, а копію тримаємо в браузері: без інтернету показуємо її.
let netErr = false,
  cachedAt = 0,
  scrapeState = null; // last run of the collector for this region: says when DTEK switched to emergency outages
const SCRAPE_KEY = { "kyiv-region": "scrape", kyiv: "scrape:kyiv" };
async function loadScrapeState(region) {
  try {
    const r = await api.get(`meta?key=eq.${encodeURIComponent(SCRAPE_KEY[region])}&select=value`);
    if (region === R()) scrapeState = r[0]?.value || null;
  } catch {
    // keep the last known state, but only for the same region
    if (region === R() && scrapeState && scrapeState.region !== region) scrapeState = null;
  }
}
async function loadSched() {
  const region = R(),
    today = kyivNow().date,
    key = "svitlo-sched:" + region;
  loadScrapeState(region).then(renderSide);
  let rows;
  try {
    rows = await api.get(
      `schedule_days?region=eq.${region}&day=gte.${today}&select=group_id,group_name,day,hours,source_update,updated_at&order=group_id`,
    );
    netErr = false;
    cachedAt = 0;
    if (rows.length) store.set(key, { at: Date.now(), rows });
  } catch (e) {
    const copy = store.get(key, null);
    netErr = true;
    cachedAt = copy?.at || 0;
    rows = (copy?.rows || []).filter((x) => x.day >= today);
  }
  if (region !== R()) return; // region changed while loading
  schedRegion = region;
  sched = {};
  rows.forEach((x) => {
    (sched[x.group_id] ??= { name: x.group_name })[x.day] = x;
  });
  meta = rows.reduce((m, x) => (!m || x.updated_at > m.updated_at ? x : m), null);
  const s = Object.keys(sched).sort((e, t) => sched[e].name.localeCompare(sched[t].name, "uk", { numeric: !0 }));
  (($("que").innerHTML =
    '<option value="">—</option>' + s.map((e) => `<option value="${esc(e)}">${esc(sched[e].name)}</option>`).join("")),
    ($("que").value = st.gid || ""));
}
function combo(e, t, s, o) {
  const n = $(e),
    r = $(e + "S");
  let a = [],
    i = -1,
    u = null,
    c = 0;
  const l = () => {
      ((r.hidden = !0), n.setAttribute("aria-expanded", "false"), n.removeAttribute("aria-activedescendant"));
    },
    d = () => {
      ((r.innerHTML = a.length
        ? a
            .map(
              (e, t) =>
                `<li role="presentation"><button type="button" tabindex="-1" role="option" id="${n.id}-o${t}" aria-selected="${t === i}" data-k="${t}" class="${t === i ? "on" : ""}">${esc(e)}</button></li>`,
            )
            .join("")
        : `<li class="none">${esc(o)}</li>`),
        (r.hidden = !1),
        n.setAttribute("aria-expanded", "true"));
      if (i >= 0) {
        n.setAttribute("aria-activedescendant", `${n.id}-o${i}`);
        r.querySelector(".on")?.scrollIntoView({ block: "nearest" });
      } else n.removeAttribute("aria-activedescendant");
    },
    h = async () => {
      const e = ++c;
      let s = [];
      try {
        s = await t(n.value.trim());
      } catch (e) {}
      e === c && document.activeElement === n && ((a = s), (i = 1 === a.length ? 0 : -1), d());
    };
  (n.addEventListener("input", () => {
    (clearTimeout(u), (u = setTimeout(h, 200)));
  }),
    n.addEventListener("focus", () => {
      (clearTimeout(u), (u = setTimeout(h, 50)));
    }),
    n.addEventListener("blur", () => setTimeout(l, 180)),
    n.addEventListener("keydown", (e) => {
      if ("ArrowDown" === e.key || "ArrowUp" === e.key) {
        if ((e.preventDefault(), !a.length)) return;
        ((i = (i + ("ArrowDown" === e.key ? 1 : -1) + a.length) % a.length), d());
      } else if ("Enter" === e.key) {
        e.preventDefault();
        const t =
          i >= 0 ? a[i] : a.find((e) => e.toLowerCase() === n.value.trim().toLowerCase()) || (1 === a.length ? a[0] : null);
        t && ((n.value = t), l(), s(t));
      } else "Escape" === e.key && l();
    }),
    r.addEventListener("mousedown", (e) => e.preventDefault()),
    r.addEventListener("click", (e) => {
      const t = e.target.closest("[data-k]");
      if (!t) return;
      const o = a[+t.dataset.k];
      ((n.value = o), l(), n.blur(), s(o));
    }));
}
const clearOutage = () => {
  st.outage = null;
  st.outageAt = null;
};
async function pickCity(e) {
  if (e === st.city) return;
  const t = cityRegion[e] || R();
  if (t !== R()) {
    ((st.region = t), (st.gid = ""), (st.groups = []), (st.outage = null), (st.act = -1));
    try {
      await loadSched();
    } catch (e) {}
    render();
  }
  clearOutage();
  ((st.city = e),
    (st.street = ""),
    (st.house = ""),
    (houses = []),
    ($("street").value = ""),
    ($("house").value = ""),
    ($("street").disabled = !1),
    ($("house").disabled = !0),
    save(),
    renderFound(),
    $("street").focus());
}
async function pickStreet(e) {
  !e ||
    (e === st.street && houses.length) ||
    (clearOutage(), (st.street = e), (st.house = ""), (houses = []), ($("house").value = ""), save(), await requestStreet());
}
async function requestStreet() {
  if ((clearTimeout(pollT), !st.city || !st.street)) return;
  let e;
  try {
    e = await api.rpc("request_street", { p_region: R(), p_city: st.city, p_street: st.street });
  } catch (e) {
    render(); // the saved copy of the schedule still works
    pollT = setTimeout(requestStreet, 60e3);
    return void ($("found").textContent = "Не вдалося перевірити адресу: немає зв'язку. Спробуємо ще раз за хвилину.");
  }
  if ("unknown" !== e) {
    if ("queued" === e)
      return (
        ($("found").textContent =
          "Шукаємо черги для будинків цієї вулиці на сайті ДТЕК. Зазвичай це до хвилини, сторінка оновиться сама. Поки можна обрати чергу вручну."),
        ($("house").disabled = !0),
        void (pollT = setTimeout(requestStreet, 1e4))
      );
    try {
      houses = (await api.rpc("street_houses", { p_region: R(), p_city: st.city, p_street: st.street })) || [];
    } catch (e) {
      render();
      pollT = setTimeout(requestStreet, 60e3);
      return void ($("found").textContent = "Не вдалося перевірити адресу: немає зв'язку. Спробуємо ще раз за хвилину.");
    }
    (houses.sort((e, t) => e.house.localeCompare(t.house, "uk", { numeric: !0 })),
      ($("house").disabled = !1),
      1 === houses.length && "-" === houses[0].house
        ? (($("house").value = "-"), pickHouse())
        : st.house
          ? (($("house").value = st.house), pickHouse())
          : (($("found").textContent = `Вулицю знайдено (${houses.length} будинків). Тепер вкажіть номер будинку.`),
            $("house").focus()),
      (pollT = setTimeout(requestStreet, "stale" === e ? 15e3 : 6e5)));
  } else $("found").textContent = "Такої вулиці немає в базі ДТЕК для цього населеного пункту. Оберіть варіант зі списку.";
}
(combo(
  "city",
  async (e) => {
    if (e.length < 2) return [];
    const t = e.replace(/^(м|с|смт|с-ще)\.?\s+/i, ""),
      [s, o] = await Promise.all(
        ["kyiv", "kyiv-region"].map((e) => api.rpc("search_cities", { p_region: e, p_q: t }).catch(() => [])),
      );
    return (
      s.forEach((e) => (cityRegion[e.city] = "kyiv")),
      o.forEach((e) => {
        cityRegion[e.city] ??= "kyiv-region";
      }),
      [...s.map((e) => e.city), ...o.map((e) => e.city)].slice(0, 40)
    );
  },
  pickCity,
  "Почніть вводити назву, наприклад «Біла Церква»",
),
  combo(
    "street",
    async (e) =>
      st.city ? (await api.rpc("search_streets", { p_region: R(), p_city: st.city, p_q: e })).map((e) => e.street) : [],
    pickStreet,
    "Не знайшли такої вулиці. Спробуйте одне слово з назви, наприклад «Волонтерська».",
  ),
  combo(
    "house",
    async (e) =>
      houses
        .filter((t) => !e || normH(t.house).startsWith(normH(e)))
        .slice(0, 60)
        .map((e) => e.house),
    (e) => {
      (($("house").value = e), pickHouse());
    },
    "Такого номера немає в базі ДТЕК для цієї вулиці.",
  ));
const normH = (e) => String(e).toLowerCase().replace(/\s+/g, "");
function pickHouse() {
  const e = $("house").value.trim(),
    t = houses.find((t) => normH(t.house) === normH(e));
  t
    ? ((st.house = t.house),
      (st.groups = t.groups),
      (st.outage = t.outage),
      (st.outageAt = t.fetched_at),
      (st.hstreet = t.street || st.street),
      st.groups.includes(st.gid) || (st.gid = st.groups[0] || ""),
      (st.act = st.places.findIndex((e) => e.key === placeKey())),
      st.act >= 0 && (st.places[st.act].gid = st.gid),
      save(),
      render())
    : ($("found").textContent = "Такого номера немає в списку ДТЕК для цієї вулиці. Оберіть із підказок.");
}
$("que").addEventListener("change", (e) => {
  ((st.gid = e.target.value),
    (st.groups = st.house && st.groups.includes(st.gid) ? st.groups : []),
    st.groups.length || ((st.house = ""), clearOutage()),
    (st.act = -1),
    save(),
    render());
});
const MAXP = 5;
let editI = null;
const placeKey = () => [st.city, st.street, st.house].join("|"),
  shortAddr = (t) => `${t.street.replace(/^(вул|просп|пров|бульв|пл)\.\s*/, "")}${"-" === t.house ? "" : " " + t.house}`;
function savePlace(t, e) {
  if (((e = (e || "").trim().slice(0, 30)), "new" === t)) {
    if (st.places.length >= 5 || !st.house) return;
    (st.places.push({
      key: placeKey(),
      n: e || (st.places.length ? "Адреса " + (st.places.length + 1) : "Дім"),
      city: st.city,
      street: st.street,
      hstreet: st.hstreet || st.street,
      house: st.house,
      gid: st.gid,
      region: R(),
    }),
      (st.act = st.places.length - 1));
  } else st.places[t] && e && ((st.places[t].n = e), st.places[t].notify && syncPush());
  ((editI = null), save(), renderPlaces());
}
const VAPID = "BDFr85ikyy7FsT2EEqaOKqa0yN4sfXsNCTb-l6P7-N82o5km0zANPJsFNyjnv84crbwz3uS9iu31lxGmBGdbugI",
  pushOK = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window,
  isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || ("MacIntel" === navigator.platform && navigator.maxTouchPoints > 1),
  standalone = () => matchMedia("(display-mode: standalone)").matches || !0 === navigator.standalone,
  IOS_HINT =
    "На iPhone сповіщення працюють, лише коли сайт додано на головний екран: «Поділитися» → «На початковий екран». Потім відкрийте сайт з іконки ⚡ і натисніть 🔔 ще раз.";
let swReg = null;
"serviceWorker" in navigator &&
  navigator.serviceWorker
    .register("/sw.js")
    .then((t) => {
      swReg = t;
    })
    .catch(() => {});
const b64 = (t) => {
  const e = atob((t + "=".repeat((4 - (t.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(e, (t) => t.charCodeAt(0));
};
async function getSub(t) {
  const e = swReg || (await navigator.serviceWorker.ready);
  let s = await e.pushManager.getSubscription();
  return (!s && t && (s = await e.pushManager.subscribe({ userVisibleOnly: !0, applicationServerKey: b64(VAPID) })), s);
}
function pushMsg(t) {
  $("pmsg").textContent = t;
}
// Надсилає на сервер адреси з увімкненими сповіщеннями. true — сервер їх зберіг.
async function syncPush() {
  try {
    if (!pushOK()) return false;
    const on = st.places.filter((p) => p.notify),
      sub = await getSub(false);
    if (!on.length) {
      if (!sub) return true;
      await api.rpc("push_unsubscribe", { p_endpoint: sub.endpoint });
      await sub.unsubscribe().catch(() => {});
      return true;
    }
    if (!sub) return false;
    const j = sub.toJSON();
    const saved = await api.rpc("push_subscribe", {
      p_endpoint: j.endpoint,
      p_p256dh: j.keys.p256dh,
      p_auth: j.keys.auth,
      p_watch: on.map((p) => ({
        region: p.region || DEF_REGION,
        city: p.city,
        street: p.hstreet || p.street,
        house: p.house,
        label: p.n,
      })),
    });
    return Number(saved) === on.length;
  } catch (e) {
    return false;
  }
}
async function setNotify(place, on) {
  place.notify = on;
  save();
  renderPlaces();
  const ok = await syncPush();
  if (!ok) {
    place.notify = !on;
    save();
    renderPlaces();
  }
  return ok;
}
let bellBusy = false;
async function toggleNotify(i) {
  const p = st.places[i];
  if (!p || bellBusy) return;
  bellBusy = true;
  try {
    if (p.notify)
      return pushMsg(
        (await setNotify(p, false))
          ? `Сповіщення для «${p.n}» вимкнено.`
          : "Не вдалося вимкнути сповіщення: немає зв'язку з сервером. Спробуйте ще раз.",
      );
    if (isIOS && !standalone()) return pushMsg(IOS_HINT);
    if (!pushOK()) return pushMsg("Цей браузер не підтримує сповіщення. Спробуйте Chrome, Edge або Safari.");
    let perm = Notification.permission;
    if (perm === "default") perm = await Notification.requestPermission();
    if (perm !== "granted")
      return pushMsg("Сповіщення для цього сайту заблоковані в налаштуваннях браузера. Дозвольте їх і натисніть 🔔 ще раз.");
    await getSub(true);
    pushMsg(
      (await setNotify(p, true))
        ? `Сповіщення для «${p.n}» увімкнено. Напишемо про вимкнення за графіком, зміну графіка, аварії, планові роботи та коли сусіди пишуть, що світла немає.`
        : "Сповіщення не увімкнено: сервер не зберіг підписку. Спробуйте ще раз трохи згодом.",
    );
  } catch (e) {
    pushMsg("Не вдалося увімкнути сповіщення. Спробуйте ще раз трохи згодом.");
  } finally {
    bellBusy = false;
  }
}
const PRESETS = ["Дім", "Робота", "Батьки", "Садочок", "Школа", "Дача", "Офіс"];
function nameForm(t, e) {
  return `<span class="pform"><span class="presets">${PRESETS.map((t) => `<button type="button" class="chip" data-preset="${t}">${t}</button>`).join("")}</span><input class="pname" id="pname" maxlength="30" value="${esc(e)}" placeholder="або своя назва" aria-label="Назва адреси"><button type="button" class="chip on" data-save="${t}">Зберегти</button><button type="button" class="chip" data-cancel="1">Скасувати</button></span>`;
}
function renderPlaces() {
  let t = st.places
    .map((t, e) =>
      editI === e
        ? nameForm(e, t.n)
        : `<span class="chip pl ${e === st.act ? "cur" : ""}"><button type="button" class="pgo" aria-pressed="${e === st.act}" data-i="${e}" title="${esc(t.city)}, ${esc(shortAddr(t))}"><b>${esc(t.n)}</b> · ${esc(shortAddr(t))}</button><button type="button" class="ic bell ${t.notify ? "on" : ""}" data-bell="${e}" aria-pressed="${!!t.notify}" aria-label="Сповіщення: ${esc(t.n)}">🔔</button><button type="button" class="ic" data-edit="${e}" aria-label="Перейменувати: ${esc(t.n)}">✎</button><button type="button" class="ic" data-del="${e}" aria-label="Видалити адресу: ${esc(t.n)}">×</button></span>`,
    )
    .join("");
  const e = st.places.some((t) => t.key === placeKey());
  if (
    ("new" === editI
      ? (t += nameForm("new", ""))
      : st.house &&
        !e &&
        (t +=
          st.places.length < 5
            ? '<button type="button" class="chip save" data-add="1">＋ Зберегти цю адресу</button>'
            : '<span class="plim">Можна зберегти до 5 адрес. Видаліть одну, щоб додати нову.</span>'),
    ($("places").innerHTML = t),
    null !== editI)
  ) {
    const t = $("pname");
    (t.focus(), t.select());
  }
  $("gchips").innerHTML =
    st.groups.length > 1
      ? '<span style="align-self:center;font-weight:600">Будинок у кількох чергах:</span>' +
        st.groups
          .map(
            (t) => `<button class="chip" data-g="${esc(t)}" aria-pressed="${t === st.gid}">${esc(sched[t]?.name || t)}</button>`,
          )
          .join("")
      : "";
}
function renderFound() {
  const t = sched[st.gid];
  (($("found").textContent =
    st.house && t
      ? `${st.city}, ${st.street}${"-" === st.house ? "" : ", " + st.house} → ${t.name}`
      : st.city && !st.street
        ? "Оберіть вулицю зі списку."
        : ""),
    ($("ttl").textContent = st.house
      ? `Світло: ${st.city.replace(/^(м|с|смт)\.\s*/, "")}, ${st.street.replace(/^(вул|просп|пров|бульв)\.\s*/, "")}${"-" === st.house ? "" : " " + st.house}`
      : t
        ? `Графік відключень: ${t.name}`
        : "Графік відключень світла за адресою"));
}
($("places").addEventListener("keydown", (t) => {
  "pname" === t.target.id &&
    ("Enter" === t.key
      ? (t.preventDefault(), savePlace(editI, t.target.value))
      : "Escape" === t.key && ((editI = null), renderPlaces()));
}),
  $("places").addEventListener("click", async (t) => {
    const e = t.target.closest("[data-del],[data-edit],[data-add],[data-save],[data-cancel],[data-preset],[data-bell],[data-i]");
    if (!e) return;
    if (void 0 !== e.dataset.bell) return void toggleNotify(+e.dataset.bell);
    if (void 0 !== e.dataset.preset) return void savePlace(editI, e.dataset.preset);
    if (void 0 !== e.dataset.del) {
      const t = +e.dataset.del;
      return (
        st.places.splice(t, 1),
        (st.act = st.places.findIndex((t) => t.key === placeKey())),
        (editI = null),
        save(),
        renderPlaces(),
        void syncPush()
      );
    }
    if (void 0 !== e.dataset.edit) return ((editI = +e.dataset.edit), void renderPlaces());
    if (void 0 !== e.dataset.add) return ((editI = "new"), void renderPlaces());
    if (void 0 !== e.dataset.save) return void savePlace("new" === e.dataset.save ? "new" : +e.dataset.save, $("pname").value);
    if (void 0 !== e.dataset.cancel) return ((editI = null), void renderPlaces());
    const s = e,
      a = st.places[+s.dataset.i],
      n = a.region || DEF_REGION;
    if (n !== schedRegion) {
      st.region = n;
      try {
        await loadSched();
      } catch (t) {}
    }
    clearOutage();
    st.groups = [];
    (Object.assign(st, { region: n, city: a.city, street: a.street, house: a.house, gid: a.gid, act: +s.dataset.i }),
      ($("city").value = a.city),
      ($("street").value = a.street),
      ($("street").disabled = !1),
      save(),
      (houses = []),
      render(),
      await requestStreet());
  }),
  $("gchips").addEventListener("click", (t) => {
    const e = t.target.closest("[data-g]");
    e && ((st.gid = e.dataset.g), st.act >= 0 && (st.places[st.act].gid = st.gid), save(), render());
  }));
function draw() {
  const t = $("dial"),
    e = t.clientWidth,
    s = t.clientHeight;
  if (!e) return;
  const n = e / 2,
    r = s / 2,
    a = Math.min(e, s) / 2 - 34,
    i = 0.72 * a,
    o = addDays(kyivNow().date, day),
    d = st.gid ? halves(st.gid, o) : null,
    c = (t) => (t / 24) * Math.PI * 2 - Math.PI / 2,
    l = (t, e) => [n + Math.cos(c(t)) * e, r + Math.sin(c(t)) * e],
    h = (t, e) => {
      const [s, n] = l(t, a),
        [r, o] = l(e, a),
        [d, c] = l(e, i),
        [$, h] = l(t, i),
        v = e - t > 12 ? 1 : 0;
      return `M${s},${n}A${a},${a} 0 ${v} 1 ${r},${o}L${d},${c}A${i},${i} 0 ${v} 0 ${$},${h}Z`;
    };
  let v =
    '<defs><pattern id="hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="8" height="8" fill="var(--sun)"/><rect width="4" height="8" fill="var(--off)"/></pattern></defs>';
  d
    ? intervals(d).forEach((t) => {
        v += `<path d="${h(t.b, Math.min(t.e, 23.999))}" fill="${["var(--sun)", "var(--off)", "url(#hatch)"][t.s]}"/>`;
      })
    : (v += `<path d="${h(0, 23.999)}" fill="var(--line)"/>`);
  for (let t = 0; t < 24; t++) {
    const [e, s] = l(t, a + 2),
      [n, r] = l(t, a + (t % 6 ? 8 : 14));
    v += `<line x1="${e}" y1="${s}" x2="${n}" y2="${r}" stroke="var(--mute)" stroke-width="${t % 6 ? 1 : 2}"/>`;
  }
  const u = e < 380 ? 6 : 3;
  for (let t = 0; t < 24; t += u) {
    const [e, s] = l(t, a + 24);
    v += `<text x="${e}" y="${s}" text-anchor="middle" dominant-baseline="middle" font-size="14" font-weight="700" fill="var(--mute)">${String(t).padStart(2, "0")}</text>`;
  }
  const y = kyivNow().h,
    f = Math.max(15, 0.13 * a);
  if (0 === day && d) {
    const [t, e] = l(y, a + 6),
      [s, o] = l(y, i - 10);
    v += `<line x1="${s}" y1="${o}" x2="${t}" y2="${e}" stroke="var(--ink)" stroke-width="4" stroke-linecap="round"/><circle cx="${t}" cy="${e}" r="7" fill="var(--ink)"/>`;
    const c = d[Math.min(47, Math.floor(2 * y))],
      live = liveOutage();
    ((v += `<circle cx="${n}" cy="${r - 0.9 * f}" r="${0.9 * f}" fill="${live ? "var(--red)" : 0 === c ? "var(--sun)" : 2 === c ? "url(#hatch)" : "var(--off)"}"/>`),
      (v += `<text x="${n}" y="${r + 0.9 * f}" text-anchor="middle" font-size="${f}" font-weight="800" fill="var(--ink)">${live ? "Немає світла" : ["Світло є", "Немає світла", "Можливо вимкнуть"][c]}</text>`),
      (v += `<text x="${n}" y="${r + 2.1 * f}" text-anchor="middle" font-size="14" fill="var(--mute)">${live ? (live.emergency ? "аварія" : "ремонтні роботи") : "за графіком"}, зараз ${hh(y)}</text>`));
    const $ = live ? null : crowdVerdict(c);
    $ &&
      (v += `<text x="${n}" y="${r + 3.1 * f}" text-anchor="middle" font-size="14" font-weight="800" fill="${"off" === $.k ? "var(--red2)" : "var(--sun2)"}">${"off" === $.k ? "⚠ сусіди: світла немає" : "сусіди: світло є"}</text>`);
  } else if (d) {
    const t = d.filter((t) => 1 === t).length / 2;
    v += `<text x="${n}" y="${r}" text-anchor="middle" font-size="${1.3 * f}" font-weight="800" fill="var(--ink)">${dur(t)}</text><text x="${n}" y="${r + 1.2 * f}" text-anchor="middle" font-size="14" fill="var(--mute)">без світла завтра</text>`;
  } else
    v += `<text x="${n}" y="${r}" text-anchor="middle" font-size="16" fill="var(--mute)">${st.gid ? "графік ще не опубліковано" : "оберіть адресу або чергу"}</text>`;
  t.innerHTML = v;
  t.setAttribute(
    "aria-label",
    d
      ? `${day ? "Завтра" : "Сьогодні"}: ` +
          intervals(d)
            .map((x) => `${hh(x.b)}–${hh(x.e)} ${LBL[x.s]}`)
            .join(", ")
      : "Графік доби: дані з'являться, коли оберете адресу або чергу",
  );
}
// Пише текст, лише коли він змінився: програми екранного доступу не перечитують його щосекунди.
function setText(id, text) {
  if ($(id).textContent !== text) $(id).textContent = text;
}
function setState(text, cls) {
  setText("state", text);
  $("state").className = "state " + (cls || "");
}
function emptyState() {
  const any = Object.keys(sched).length;
  if (!any && netErr) {
    setState("Немає зв'язку");
    return setText("next", "Перевірте інтернет. Графік з'явиться сам, щойно зв'язок відновиться.");
  }
  setState(any ? (st.gid ? "Графіка немає" : "Оберіть адресу") : collectorBlocked() ? "Графіка немає" : "Дані ще збираються");
  setText(
    "next",
    any
      ? st.gid
        ? "ДТЕК ще не опублікував графік на цей день."
        : "Вкажіть адресу вгорі або оберіть чергу вручну."
      : collectorBlocked()
        ? "Не вдалося отримати графік із сайту ДТЕК. Дивіться графік на сайті ДТЕК."
        : "Збирач оновлює графіки кожні 10 хвилин. Спробуйте трохи згодом.",
  );
}
// Попередження, що графік узято з копії або що збирач давно його не оновлював.
const STALE_MIN = 60;
// збирач зараз не може отримати графік із сайту ДТЕК (сайт відмовляє або на технічних роботах), тож нового графіка немає
const collectorBlocked = () =>
  !!scrapeState &&
  scrapeState.region === R() &&
  !scrapeState.ok &&
  scrapeState.mode !== "emergency" &&
  /blocked|waiting room/.test(scrapeState.error || "") &&
  Date.now() - Date.parse(scrapeState.finished || 0) < 3 * 3600e3;
function renderFresh() {
  const at = meta ? Date.parse(meta.updated_at) : 0,
    fmt = (t) =>
      new Date(t).toLocaleString("uk-UA", {
        timeZone: "Europe/Kyiv",
        day: "2-digit",
        month: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      });
  let text = "";
  const em = scrapeState?.region === R() && scrapeState?.mode === "emergency" && Date.now() - Date.parse(scrapeState.finished || 0) < 30 * 60e3;
  if (em)
    text = `ДТЕК повідомляє, що за наказом Укренерго діють екстрені відключення і графіки зараз не діють.${at ? ` Нижче останній графік, який ми отримали ${fmt(at)}.` : ""}`;
  else if (collectorBlocked())
    text = `Не вдалося отримати графік із сайту ДТЕК (остання спроба ${fmt(Date.parse(scrapeState.finished))}). ${at ? `Нижче графік станом на ${fmt(at)}, він міг змінитися.` : "Графіка на сьогодні в нас немає."} Актуальний графік дивіться на сайті ДТЕК.`;
  else if (at && netErr) text = `Немає зв'язку. Показуємо графік, збережений ${fmt(cachedAt)}. Він міг змінитися.`;
  else if (at && Date.now() - at > STALE_MIN * 60e3)
    text = `Графік міг застаріти: востаннє ми перевіряли його ${fmt(at)}. Звірте з офіційним сайтом ДТЕК.`;
  $("fresh").hidden = !text;
  setText("fresh", text);
}
function renderSide() {
  renderFresh();
  const t = addDays(kyivNow().date, day),
    e = st.gid ? halves(st.gid, t) : null,
    s = kyivNow().h;
  if ((($("d1").disabled = !(st.gid && halves(st.gid, addDays(kyivNow().date, 1)))), !e))
    return (
      ($("ivl").innerHTML = ""),
      ($("total").innerHTML = ""),
      renderAlert(),
      ($("count").textContent = ""),
      void emptyState()
    );
  const n = intervals(e);
  $("ivl").innerHTML = n
    .map(
      (t) =>
        `<li class="${0 === day && s >= t.b && s < t.e ? "now" : ""}"><span class="dot ${["on", "", "maybe"][t.s]}"></span><span class="t">${hh(t.b)}–${hh(t.e)}</span><span class="d">${LBL[t.s]} · ${dur(t.e - t.b)}</span></li>`,
    )
    .join("");
  const r = e.filter((t) => 1 === t).length / 2,
    a = e.filter((t) => 2 === t).length / 2;
  (($("total").innerHTML =
    `<span>Без світла: <b>${dur(r)}</b></span>${a ? `<span>Можливо: <b>${dur(a)}</b></span>` : ""}<span>Оновлено ДТЕК: <b>${esc(meta?.source_update || "—")}</b></span>`),
    renderAlert(),
    tick());
}
const dkey = (t) => {
    const e = /(\d{1,2}):(\d{2})\s+(\d{2})\.(\d{2})\.(\d{4})/.exec(t || "");
    return e ? `${e[5]}-${e[4]}-${e[3]} ${e[1].padStart(2, "0")}:${e[2]}` : null;
  },
  nowKey = () => {
    const t = kyivNow();
    return `${t.date} ${hh(t.h)}`;
  };
// Аварія чи ремонт за адресою, які тривають просто зараз за даними ДТЕК. Вони важливіші за графік.
function liveOutage() {
  const o = st.outage,
    now = nowKey();
  if (!o || !st.house || !st.outageAt || Date.now() - Date.parse(st.outageAt) > 3 * 3600e3) return null;
  const start = dkey(o.start),
    end = dkey(o.end),
    emergency = /екстрен|аварій/i.test(o.reason || "");
  if ((start && start > now) || (end && end <= now)) return null;
  if (!emergency && (!o.planned || /стабілізац/i.test(o.reason || ""))) return null;
  return { emergency, end: o.end || "" };
}
let crowd = { sy: 0, sn: 0, gy: 0, gn: 0 };
function crowdVerdict(t) {
  if (0 !== day || null == t) return null;
  const e = st.house && st.street;
  return e && 0 === t && crowd.sn >= 2 && crowd.sn > 2 * crowd.sy
    ? { k: "off", n: crowd.sn, where: "street" }
    : e && 1 === t && crowd.sy >= 2 && crowd.sy > 2 * crowd.sn
      ? { k: "on", n: crowd.sy, where: "street" }
      : 0 === t && crowd.gn >= 3 && crowd.gn > 2 * crowd.gy
        ? { k: "off", n: crowd.gn, where: "group" }
        : null;
}
function renderAlert() {
  const t = st.outage,
    e = st.outageAt ? Date.parse(st.outageAt) : 0,
    s = Date.now() - e,
    n = e ? new Date(e).toLocaleTimeString("uk-UA", { hour: "2-digit", minute: "2-digit" }) : "",
    r = dkey(t?.end),
    a = t && s < 108e5 && (!r || r > nowKey());
  let i = "";
  if (st.house && a) {
    const e = t.reason || "",
      s = /екстрен|аварій/i.test(e),
      r = /стабілізац/i.test(e);
    i = `<div class="alert ${s ? "" : "soft"}"><b>${s ? "Аварійне відключення за вашою адресою" : t.planned ? "Планові ремонтні роботи за вашою адресою" : r ? "Відключення за графіком" : "Відключення за вашою адресою"}</b>${s ? "<br>Зараз графік не діє: світло дадуть після усунення аварії." : ""}<br>${esc(e)}${t.start ? `<br>Початок: ${esc(t.start)}` : ""}${t.end ? `<br>Орієнтовне відновлення: <b>${esc(t.end)}</b>` : ""}<br><small>За даними ДТЕК, перевірено о ${n}</small></div>`;
  } else
    st.house &&
      e &&
      s < 36e5 &&
      "off" !== crowdVerdict(st.gid ? halves(st.gid, kyivNow().date)?.[Math.min(47, Math.floor(2 * kyivNow().h))] : null)?.k &&
      (i = `<div class="okline">Аварійних і планових відключень за вашою адресою ДТЕК не повідомляє (перевірено о ${n}).</div>`);
  const o = st.gid ? halves(st.gid, kyivNow().date) : null,
    d = crowdVerdict(o ? o[Math.min(47, Math.floor(2 * kyivNow().h))] : null),
    c = esc((st.street || "").replace(/^(вул|просп|пров|бульв|пл)\.\s*/, ""));
  (!d || "off" !== d.k || "street" !== d.where || (st.house && a)
    ? d && "off" === d.k && "group" === d.where
      ? (i += `<div class="alert soft"><b>Можливе аварійне відключення</b><br>За графіком світло має бути, але ${d.n} людей з вашої черги за останні 30 хв відмітили, що світла немає.</div>`)
      : d &&
        "on" === d.k &&
        (i += `<div class="alert soft"><b>Схоже, світло вже дали</b><br>За графіком зараз відключення, але ${d.n} ${d.n < 5 ? "сусіди" : "сусідів"} з вулиці ${c} відмітили, що світло є.</div>`)
    : (i += `<div class="alert"><b>Сусіди пишуть, що світла немає</b><br>Можлива аварія. За графіком світло має бути, але ${d.n} ${d.n < 5 ? "сусіди" : "сусідів"} з вулиці ${c} за останні 30 хв відмітили, що світла немає. ДТЕК поки цього не підтвердив.</div>`),
    ($("alert").innerHTML = i));
}
const NEXT = {
  "0>1": "до вимкнення",
  "0>2": "до можливого вимкнення",
  "1>0": "до ввімкнення",
  "1>2": "до можливого ввімкнення",
  "2>0": "до кінця можливого вимкнення",
  "2>1": "до вимкнення",
};
function tick() {
  if (day === 1 && st.gid) {
    setState("Завтра");
    setText("count", "");
    return setText("next", "Таймер працює на вкладці «Сьогодні».");
  }
  if (!st.gid) return;
  const now = kyivNow(),
    today = halves(st.gid, now.date);
  if (!today) return;
  const live = liveOutage();
  if (live) {
    setState("Світла немає", "off");
    setText("count", live.emergency ? "Аварія" : "Ремонт");
    return setText("next", live.end ? `за даними ДТЕК, орієнтовно до ${live.end}` : "за даними ДТЕК, час відновлення невідомий");
  }
  const tomorrow = halves(st.gid, addDays(now.date, 1)),
    all = tomorrow ? today.concat(tomorrow) : today,
    i = Math.min(47, Math.floor(2 * now.h)),
    cur = all[i];
  let j = i;
  while (j < all.length && all[j] === cur) j++;
  setState(["Світло є", "Світла немає", "Можливе вимкнення"][cur], ["on", "off", "maybe"][cur]);
  if (j >= all.length) {
    setText("count", "—");
    return setText("next", cur === 0 ? "вимкнень за графіком більше немає" : "кінець опублікованого графіка");
  }
  const left = Math.max(0, Math.round(3600 * (j / 2 - now.h))),
    two = (x) => String(x).padStart(2, "0");
  setText("count", `${Math.floor(left / 3600)}:${two(Math.floor((left % 3600) / 60))}:${two(left % 60)}`);
  setText("next", `${NEXT[cur + ">" + all[j]]} за графіком, о ${hh((j / 2) % 24)}${j >= 48 ? " завтра" : ""}`);
}
async function renderCrowd() {
  if (!st.gid || !sched[st.gid])
    return (
      ($("meter").innerHTML = '<div class="when">Оберіть адресу або чергу, щоб бачити відмітки.</div>'),
      void ($("vy").disabled = $("vn").disabled = !0)
    );
  $("vy").disabled = $("vn").disabled = !1;
  const t = !(!st.house || !st.street);
  let e = { street_yes: 0, street_no: 0, group_yes: 0, group_no: 0 };
  try {
    e =
      (
        await api.rpc("power_reports2", {
          p_region: R(),
          p_group: st.gid,
          p_city: t ? st.city : null,
          p_street: t ? st.street : null,
        })
      )[0] || e;
  } catch (t) {}
  ((crowd = { sy: +e.street_yes, sn: +e.street_no, gy: +e.group_yes, gn: +e.group_no }), renderAlert(), draw(), tick());
  const s = (t, e) => {
      const s = Math.max(1, t + e);
      return `<div class="row"><span>Є світло</span><div class="bar"><i style="width:${(t / s) * 100}%"></i></div><b>${t}</b></div><div class="row"><span>Немає</span><div class="bar no"><i style="width:${(e / s) * 100}%"></i></div><b>${e}</b></div>`;
    },
    n = esc(st.street.replace(/^(вул|просп|пров|бульв|пл)\.\s*/, ""));
  $("meter").innerHTML =
    (t ? `<div class="when"><b>Ваша вулиця: ${n}</b></div>` + s(crowd.sy, crowd.sn) : "") +
    `<div class="when"><b>Уся ${esc(sched[st.gid].name)}</b></div>` +
    s(crowd.gy, crowd.gn) +
    `<div class="when">Відмітки за останні 30 хв${crowd.gy + crowd.gn + crowd.sy + crowd.sn ? "" : " · поки ніхто не відмітив"}</div>`;
  const r = st.gid + "|" + (t ? st.city + "|" + st.street : ""),
    a = st.vote && (st.vote.k || st.vote.g) === r && Date.now() - st.vote.t < 18e5;
  (($("mine").textContent = a ? (st.vote.v ? "Ви відмітили: світло є. Дякуємо!" : "Ви відмітили: світла немає. Дякуємо!") : ""),
    a && ($("vy").disabled = $("vn").disabled = !0));
}
async function vote(t) {
  const e = !(!st.house || !st.street);
  try {
    (await api.rpc("report_power2", {
      p_region: R(),
      p_group: st.gid,
      p_city: e ? st.city : null,
      p_street: e ? st.street : null,
      p_has_power: t,
    }),
      (st.vote = { k: st.gid + "|" + (e ? st.city + "|" + st.street : ""), v: t, t: Date.now() }),
      save(),
      renderCrowd());
  } catch (t) {
    $("mine").textContent =
      t.message === "429"
        ? "Забагато відміток з вашого інтернет-з'єднання. Спробуйте за 10 хвилин."
        : "Не вдалося надіслати відмітку. Перевірте інтернет і спробуйте ще раз.";
  }
}
function save() {
  store.set("svitlo-live", st);
}
function render() {
  (($("que").value = st.gid || ""), renderPlaces(), renderFound(), renderSide(), draw(), renderCrowd());
}
function setDay(t) {
  ((day = t), $("d0").setAttribute("aria-pressed", 0 === t), $("d1").setAttribute("aria-pressed", 1 === t), renderSide(), draw());
}
($("vy").addEventListener("click", () => vote(!0)),
  $("vn").addEventListener("click", () => vote(!1)),
  $("d0").addEventListener("click", () => setDay(0)),
  $("d1").addEventListener("click", () => setDay(1)));
const ro = new ResizeObserver(draw);
// Посилання для чату будинку: відкриває ту саму вулицю, номер будинку сусід вкаже сам.
// Адреса стоїть після #, тому на сервер сайту вона не потрапляє.
function shareLink() {
  const q = st.city && st.street ? "#" + new URLSearchParams({ r: R(), c: st.city, s: st.street }) : "";
  return location.origin + "/" + q;
}
async function share() {
  const url = shareLink(),
    text = st.street
      ? `Графік відключень світла, ${st.street}. Відмітьте, чи є у вас світло: так сусіди швидше дізнаються про аварію.`
      : "Графік відключень світла за адресою: Київ і область.";
  if (navigator.share)
    try {
      await navigator.share({ title: "Світло зараз", text, url });
      return setText("sharemsg", "");
    } catch (e) {
      if (e.name === "AbortError") return;
    }
  try {
    await navigator.clipboard.writeText(text + " " + url);
    setText("sharemsg", "Посилання скопійовано. Вставте його в чат будинку.");
  } catch (e) {
    setText("sharemsg", "Скопіюйте посилання: " + url);
  }
}
function openShared() {
  const q = new URLSearchParams(location.hash.slice(1)),
    city = (q.get("c") || "").slice(0, 120),
    street = (q.get("s") || "").slice(0, 160),
    region = q.get("r") === "kyiv" ? "kyiv" : DEF_REGION;
  if (!city || !street) return;
  history.replaceState(null, "", location.pathname);
  if (city === st.city && street === st.street && region === R()) return;
  clearOutage();
  Object.assign(st, { region, city, street, house: "", gid: "", groups: [], act: -1 });
  save();
}
async function boot() {
  openShared();
  (($("city").value = st.city || ""),
    ($("street").value = st.street || ""),
    ($("house").value = "-" === st.house ? "" : st.house || ""),
    ($("street").disabled = !st.city),
    ($("house").disabled = !st.street));
  await loadSched();
  (render(), st.street && requestStreet(), st.places.some((t) => t.notify) && syncPush());
}
$("share").addEventListener("click", share);
$("pick").addEventListener("submit", (e) => e.preventDefault());
async function refresh() {
  await loadSched();
  render();
}
let shownAt = Date.now();
document.addEventListener("visibilitychange", () => {
  if (document.hidden || Date.now() - shownAt < 60e3) return;
  shownAt = Date.now();
  refresh();
  if (st.street) requestStreet();
});
addEventListener("online", refresh);
addEventListener("hashchange", () => location.hash && location.reload()); // відкрили посилання від сусіда у вже відкритій вкладці
ro.observe($("dial"));
boot();
setInterval(tick, 1e3);
setInterval(renderCrowd, 6e4);
setInterval(refresh, 3e5);

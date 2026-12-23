(() => {
  "use strict";

  const stage = document.currentScript?.dataset.funnelStage;
  const stages = new Set([
    "entrada", "video", "resultado", "recuperacao_entrada", "recuperacao_oferta",
  ]);
  if (!stages.has(stage) || !globalThis.crypto?.randomUUID || typeof fetch !== "function") return;

  const endpoint = "/api/tracker-events";
  const sessionKey = "funnel_tracker_session";
  const visitorKey = "funnel_tracker_visitor_id";
  const pendingKey = "funnel_tracker_pending_pages";
  const campaignKey = "funnel_tracker_campaign";
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const instance = crypto.randomUUID();
  const storage = name => {
    try { return window[name]; } catch (_) { return null; }
  };
  const visitorStorage = storage("localStorage");
  const tabStorage = storage("sessionStorage");
  const read = (storage, key) => {
    try { return storage.getItem(key); } catch (_) { return null; }
  };
  const save = (storage, key, value) => {
    try { storage.setItem(key, value); } catch (_) { /* Rastreamento é opcional. */ }
  };

  let visitorId = read(visitorStorage, visitorKey);
  if (!uuidPattern.test(visitorId || "")) {
    visitorId = crypto.randomUUID();
    save(visitorStorage, visitorKey, visitorId);
  }
  if (read(visitorStorage, visitorKey) !== visitorId) return; // Sem identidade estável, não inicia o tracker.

  let session;
  try { session = JSON.parse(read(tabStorage, sessionKey)); } catch (_) { /* Nova sessão. */ }
  if (!session || !uuidPattern.test(session.id) || !Number.isSafeInteger(session.sequence) || session.sequence < 0) {
    session = { id: crypto.randomUUID(), sequence: 0 };
  }

  let pending = [];
  try {
    const stored = JSON.parse(read(tabStorage, pendingKey));
    if (Array.isArray(stored)) {
      pending = stored.filter(event => event?.type === "page_view" && uuidPattern.test(event.id || "") &&
        event.visitor_id === visitorId && event.session_id === session.id).slice(-8);
    }
  } catch (_) { /* Fila vazia. */ }

  const cleanCampaignValue = value => {
    if (!value || value.length > 120 || !/^[a-zA-Z][a-zA-Z0-9._-]*$/.test(value) || /\d{6,}/.test(value)) return "";
    return value;
  };
  const params = new URLSearchParams(location.search);
  const providedCampaign = {
    source: cleanCampaignValue(params.get("utm_source") || params.get("src")),
    medium: cleanCampaignValue(params.get("utm_medium")),
    name: cleanCampaignValue(params.get("utm_campaign")),
  };
  let campaign = providedCampaign;
  if (!Object.values(providedCampaign).some(Boolean)) {
    try {
      const stored = JSON.parse(read(tabStorage, campaignKey));
      campaign = {
        source: cleanCampaignValue(stored?.source),
        medium: cleanCampaignValue(stored?.medium),
        name: cleanCampaignValue(stored?.name),
      };
    } catch (_) { /* Campanha ausente. */ }
  }
  save(tabStorage, campaignKey, JSON.stringify(campaign));

  const persist = (force = false) => {
    try {
      const stored = JSON.parse(read(tabStorage, sessionKey));
      if (!force && stored && (stored.id !== session.id || stored.sequence > session.sequence)) return;
    } catch (_) { /* Armazenamento indisponível ou sessão antiga inválida. */ }
    save(tabStorage, sessionKey, JSON.stringify(session));
    save(tabStorage, pendingKey, JSON.stringify(pending));
  };
  let channel;
  let settled = false;
  let pageId;
  let pageSequence;
  let timer;
  let started = false;

  function rotateSession() {
    session = { id: crypto.randomUUID(), sequence: 0 };
    pending = []; // Uma aba duplicada não herda eventos pendentes da aba original.
    persist(true);
  }

  if (typeof BroadcastChannel === "function") {
    try {
      channel = new BroadcastChannel("funnel_tracker_tabs");
      channel.onmessage = ({ data }) => {
        if (!data || data.sessionId !== session.id || data.instance === instance) return;
        if (data.type === "probe") {
          channel.postMessage({ type: "active", sessionId: session.id, instance, settled });
        } else if (data.type === "active" && !settled && (data.settled || instance > data.instance)) {
          rotateSession();
        }
      };
      channel.postMessage({ type: "probe", sessionId: session.id, instance });
    } catch (_) { channel = null; }
  }
  if (!channel) rotateSession(); // Sem detecção de abas duplicadas, cada página tem sessão própria.

  function eventFor(type, visible) {
    return {
      id: crypto.randomUUID(), visitor_id: visitorId, session_id: session.id,
      page_id: pageId, sequence: pageSequence, funnel: "start", stage, type,
      visible, campaign,
    };
  }

  async function send(event) {
    const views = pending.slice();
    const events = event ? [...views, event] : views;
    if (!events.length) return;
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ events }),
        credentials: "same-origin",
        cache: "no-store",
        keepalive: true,
      });
      if (response.status === 202) {
        const sent = new Set(views.map(view => view.id));
        pending = pending.filter(view => !sent.has(view.id));
        persist();
      }
    } catch (_) { /* Falhas de rede nunca interferem na página. */ }
  }

  function heartbeat() {
    if (started && !document.hidden) void send(eventFor("heartbeat", true));
  }

  function beginPage() {
    if (session.sequence >= Number.MAX_SAFE_INTEGER) rotateSession();
    try {
      const stored = JSON.parse(read(tabStorage, sessionKey));
      if (stored?.id === session.id && Number.isSafeInteger(stored.sequence)) {
        session.sequence = Math.max(session.sequence, stored.sequence);
      }
    } catch (_) { /* Mantém a sequência atual. */ }
    session.sequence += 1;
    pageSequence = session.sequence;
    pageId = crypto.randomUUID();
    pending.push(eventFor("page_view", !document.hidden));
    pending = pending.slice(-8);
    persist();
    started = true;
    void send();
    clearInterval(timer);
    timer = setInterval(heartbeat, 20000);
  }

  document.addEventListener("click", event => {
    const link = event.target?.closest?.("a[data-funnel-checkout], a[data-funnel-result]");
    if (started && link && !event.defaultPrevented) {
      const type = link.hasAttribute("data-funnel-result") ? "result_click" : "checkout_click";
      void send(eventFor(type, !document.hidden));
    }
  }, true);

  document.addEventListener("visibilitychange", () => {
    if (started) void send(eventFor("heartbeat", !document.hidden));
  });
  window.addEventListener("pagehide", () => {
    clearInterval(timer);
    if (started) void send(eventFor("heartbeat", false));
  });
  window.addEventListener("pageshow", event => {
    if (event.persisted && settled) beginPage();
  });

  setTimeout(() => {
    if (channel) {
      try {
        const stored = JSON.parse(read(tabStorage, sessionKey));
        if (stored?.id !== session.id) rotateSession();
      } catch (_) { /* Mantém a sessão iniciada. */ }
    }
    settled = true;
    beginPage();
  }, channel ? 120 : 0);
})();

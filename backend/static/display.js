(() => {
  const $ = (id) => document.getElementById(id);
  const numEl = $("current-number");
  const fioEl = $("current-fio");
  const grpEl = $("current-group");
  const nextEl = $("next-list");
  const ttsToggle = $("tts-toggle");
  const connDot = $("conn-dot");
  const connText = $("conn-text");
  const clockEl = $("clock");

  // ---------- TTS ----------
  // Web Speech API; голос подбираем для ru-RU, fallback — дефолтный.
  let ruVoice = null;
  function pickVoice() {
    const voices = window.speechSynthesis.getVoices();
    ruVoice = voices.find((v) => v.lang && v.lang.toLowerCase().startsWith("ru")) || null;
  }
  if ("speechSynthesis" in window) {
    pickVoice();
    window.speechSynthesis.onvoiceschanged = pickVoice;
  } else {
    ttsToggle.checked = false;
    ttsToggle.disabled = true;
  }

  function speak(text) {
    if (!ttsToggle.checked || !("speechSynthesis" in window)) return;
    try {
      window.speechSynthesis.cancel();
      const utt = new SpeechSynthesisUtterance(text);
      utt.lang = "ru-RU";
      if (ruVoice) utt.voice = ruVoice;
      utt.rate = 0.95;
      utt.pitch = 1.0;
      utt.volume = 1.0;
      window.speechSynthesis.speak(utt);
    } catch (e) {
      console.warn("TTS error", e);
    }
  }

  function announce(ticket) {
    if (!ticket) return;
    // «Талон номер 7, …» — окно не уточняем, т.к. дисплей и так висит у нужного.
    const num = ticket.number;
    speak(`Талон номер ${num}. Подойдите к окну.`);
  }

  // ---------- Render ----------
  let lastSpokenKey = null;

  function render(state) {
    if (state.current) {
      numEl.classList.remove("empty");
      numEl.textContent = String(state.current.number).padStart(3, "0");
      fioEl.textContent = state.current.fio || "";
      grpEl.textContent = state.current.group ? `Группа ${state.current.group}` : "";
    } else {
      numEl.classList.add("empty");
      numEl.textContent = "—";
      fioEl.textContent = "";
      grpEl.textContent = "Ожидание…";
    }

    if (!state.next || state.next.length === 0) {
      nextEl.innerHTML = '<div class="next-empty">Очередь пуста</div>';
    } else {
      nextEl.innerHTML = state.next
        .map(
          (t) => `
        <div class="next-item">
          <div class="next-num">${String(t.number).padStart(3, "0")}</div>
          <div class="next-meta">
            <div class="next-meta-fio">${escapeHtml(shortFio(t.fio))}</div>
            <div class="next-meta-group">${escapeHtml(t.group || "")}</div>
          </div>
        </div>`
        )
        .join("");
    }
  }

  function shortFio(fio) {
    // Иванов И. И. — чтобы не светить ФИО целиком на публичный экран
    if (!fio) return "";
    const parts = fio.trim().split(/\s+/);
    if (parts.length === 1) return parts[0];
    const surname = parts[0];
    const initials = parts.slice(1).map((p) => p[0].toUpperCase() + ".").join(" ");
    return `${surname} ${initials}`;
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[c]));
  }

  // ---------- WS ----------
  let ws;
  let backoff = 1000;

  function connect() {
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    ws = new WebSocket(`${proto}//${location.host}/api/ws`);

    ws.onopen = () => {
      backoff = 1000;
      connDot.classList.remove("offline");
      connText.textContent = "В сети";
    };

    ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.event === "pong") return;
      render(msg);

      // Озвучиваем при init (с текущим), next, recall
      if (msg.current) {
        // ключ: number + called_at (called_at меняется при каждом next)
        const key = `${msg.current.number}|${msg.current.called_at || ""}`;
        const shouldAnnounce =
          msg.event === "next" ||
          msg.event === "recall" ||
          (msg.event !== "init" && key !== lastSpokenKey);
        if (shouldAnnounce) {
          announce(msg.current);
          lastSpokenKey = key;
        } else if (msg.event === "init") {
          lastSpokenKey = key; // первое подключение не озвучиваем
        }
      }
    };

    ws.onclose = () => {
      connDot.classList.add("offline");
      connText.textContent = "Нет связи — переподключение…";
      setTimeout(connect, backoff);
      backoff = Math.min(backoff * 2, 10000);
    };

    ws.onerror = () => ws.close();
  }

  // ping каждые 30с, чтобы прокси не ронял соединение по idle-таймауту
  setInterval(() => {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send("ping");
  }, 30000);

  // ---------- Clock ----------
  function tickClock() {
    const d = new Date();
    const fmt = (n) => String(n).padStart(2, "0");
    clockEl.textContent = `${fmt(d.getHours())}:${fmt(d.getMinutes())}:${fmt(d.getSeconds())}`;
  }
  setInterval(tickClock, 1000);
  tickClock();

  // ---------- Unlock TTS on user gesture ----------
  // Chrome/Safari требуют user-interaction для запуска speechSynthesis
  document.addEventListener("click", function unlock() {
    if (!("speechSynthesis" in window)) return;
    const u = new SpeechSynthesisUtterance(" ");
    u.volume = 0;
    window.speechSynthesis.speak(u);
    document.removeEventListener("click", unlock);
  }, { once: true });

  connect();
})();

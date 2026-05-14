(() => {
  const $ = (id) => document.getElementById(id);
  const loginScreen = $("login-screen");
  const adminPanel = $("admin-panel");
  const loginForm = $("login-form");
  const loginBtn = $("login-btn");
  const loginError = $("login-error");
  const passwordInput = $("password");

  const statCurrent = $("stat-current");
  const statWaiting = $("stat-waiting");
  const currentBox = $("current-box");
  const currentNum = $("current-num");
  const currentInfo = $("current-info");
  const nextList = $("next-list");
  const connDot = $("conn-dot");
  const connText = $("conn-text");
  const errEl = $("err");

  // ---------- helpers ----------
  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[c]));
  }

  function showError(msg) {
    errEl.textContent = msg;
    errEl.style.display = "block";
    setTimeout(() => (errEl.style.display = "none"), 4000);
  }

  function showLoginError(msg) {
    loginError.textContent = msg;
    loginError.style.display = "block";
  }

  function clearLoginError() {
    loginError.style.display = "none";
    loginError.textContent = "";
  }

  // ---------- auth ----------
  async function checkAuth() {
    try {
      const r = await fetch("/api/admin/whoami", { credentials: "same-origin" });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const data = await r.json();
      if (!data.auth_required || data.authenticated) {
        showAdmin();
      } else {
        showLogin();
      }
    } catch (e) {
      console.error(e);
      // на всякий случай — показываем форму
      showLogin();
    }
  }

  function showLogin() {
    adminPanel.style.display = "none";
    loginScreen.style.display = "block";
    setTimeout(() => passwordInput.focus(), 50);
  }

  function showAdmin() {
    loginScreen.style.display = "none";
    adminPanel.style.display = "block";
    connect();
  }

  loginForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    clearLoginError();
    const password = passwordInput.value;
    if (!password) return showLoginError("Введите пароль.");

    loginBtn.disabled = true;
    loginBtn.textContent = "Входим…";
    try {
      const r = await fetch("/api/admin/login", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      if (r.status === 401) {
        showLoginError("Неверный пароль.");
        return;
      }
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      passwordInput.value = "";
      showAdmin();
    } catch (e) {
      showLoginError("Ошибка входа. Попробуйте ещё раз.");
      console.error(e);
    } finally {
      loginBtn.disabled = false;
      loginBtn.textContent = "Войти";
    }
  });

  $("logout-link").addEventListener("click", async (e) => {
    e.preventDefault();
    try { await fetch("/api/admin/logout", { method: "POST", credentials: "same-origin" }); } catch {}
    if (ws) ws.close();
    showLogin();
  });

  // ---------- render ----------
  function render(state) {
    if (state.current) {
      statCurrent.textContent = String(state.current.number).padStart(3, "0");
      currentBox.style.display = "block";
      currentNum.textContent = String(state.current.number).padStart(3, "0");
      currentInfo.innerHTML = `<strong>${escapeHtml(state.current.fio)}</strong><br>
        <span class="muted">Группа ${escapeHtml(state.current.group)}</span>`;
    } else {
      statCurrent.textContent = "—";
      currentBox.style.display = "none";
    }

    statWaiting.textContent = String(state.waiting_count ?? 0);

    if (!state.next || state.next.length === 0) {
      nextList.innerHTML = '<div class="next-empty">Очередь пуста</div>';
    } else {
      nextList.innerHTML = state.next
        .map(
          (t) => `
        <div class="next-item">
          <div class="next-num">${String(t.number).padStart(3, "0")}</div>
          <div class="next-meta">
            <div class="next-meta-fio">${escapeHtml(t.fio)}</div>
            <div class="next-meta-group">Группа ${escapeHtml(t.group)}</div>
          </div>
        </div>`
        )
        .join("");
    }
  }

  // ---------- admin actions ----------
  async function call(endpoint, confirmMsg) {
    if (confirmMsg && !confirm(confirmMsg)) return;
    try {
      const r = await fetch(endpoint, { method: "POST", credentials: "same-origin" });
      if (r.status === 401) {
        showLogin();
        return;
      }
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
    } catch (e) {
      showError("Не удалось выполнить действие.");
      console.error(e);
    }
  }

  $("btn-next").addEventListener("click", () => call("/api/next"));
  $("btn-recall").addEventListener("click", () => call("/api/recall"));
  $("btn-skip").addEventListener("click", () =>
    call("/api/skip", "Отметить текущий талон как «не явился»?"));
  $("btn-reset").addEventListener("click", () =>
    call("/api/reset", "Полностью сбросить очередь? Это удалит ВСЕ талоны."));

  // ---------- WS ----------
  let ws = null;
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
    };
    ws.onclose = () => {
      connDot.classList.add("offline");
      connText.textContent = "Нет связи";
      // переподключение только если открыта админ-панель
      if (adminPanel.style.display !== "none") {
        setTimeout(connect, backoff);
        backoff = Math.min(backoff * 2, 10000);
      }
    };
    ws.onerror = () => ws.close();
  }

  setInterval(() => {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send("ping");
  }, 30000);

  // boot
  checkAuth();
})();

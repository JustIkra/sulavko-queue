(() => {
  const form = document.getElementById("register-form");
  const formCard = document.getElementById("form-card");
  const resultCard = document.getElementById("result-card");
  const errEl = document.getElementById("error");
  const submitBtn = document.getElementById("submit-btn");
  const againBtn = document.getElementById("again-btn");

  const showError = (msg) => {
    errEl.textContent = msg;
    errEl.style.display = "block";
  };
  const clearError = () => {
    errEl.style.display = "none";
    errEl.textContent = "";
  };

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    clearError();

    const fio = form.fio.value.trim();
    const group = form.group.value.trim();
    if (fio.length < 2) return showError("Укажите ФИО полностью.");
    if (group.length < 1) return showError("Укажите группу.");

    submitBtn.disabled = true;
    submitBtn.textContent = "Регистрируем…";

    try {
      const res = await fetch("/api/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fio, group }),
      });
      if (!res.ok) {
        const t = await res.text();
        throw new Error(t || `HTTP ${res.status}`);
      }
      const data = await res.json();
      showResult(data);
    } catch (err) {
      showError("Не получилось зарегистрироваться. Попробуйте ещё раз.");
      console.error(err);
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = "Получить талон";
    }
  });

  async function showResult(data) {
    document.getElementById("ticket-number").textContent = String(data.number).padStart(3, "0");
    document.getElementById("ticket-fio").textContent = data.fio;
    document.getElementById("ticket-group").textContent = data.group;

    // приблизительная позиция в очереди = number - last_called
    try {
      const r = await fetch("/api/state");
      if (r.ok) {
        const s = await r.json();
        const currentNum = s.current ? s.current.number : 0;
        const ahead = Math.max(0, data.number - currentNum - 1);
        const posEl = document.getElementById("ticket-position");
        if (ahead === 0) {
          posEl.textContent = "Вы следующий — ожидайте вызова.";
        } else {
          posEl.textContent = `Перед вами ${ahead} ${plural(ahead, "человек", "человека", "человек")}.`;
        }
      }
    } catch (_) {
      /* не критично */
    }

    formCard.style.display = "none";
    resultCard.style.display = "block";
  }

  function plural(n, one, few, many) {
    const mod10 = n % 10;
    const mod100 = n % 100;
    if (mod10 === 1 && mod100 !== 11) return one;
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
    return many;
  }

  againBtn.addEventListener("click", () => {
    form.reset();
    resultCard.style.display = "none";
    formCard.style.display = "block";
    form.fio.focus();
  });
})();

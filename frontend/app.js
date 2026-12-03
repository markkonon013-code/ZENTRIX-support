const API = window.ZENTRIX_API_URL || "";
const $ = (id) => document.getElementById(id);
let token = localStorage.getItem("zentrix_access_token") || "";
let isRegister = false;
let toastTimer;

function notify(message) {
  const toast = $("toast");
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), 3200);
}

async function request(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (options.body && !(options.body instanceof FormData) && !(options.body instanceof URLSearchParams) && !headers["Content-Type"]) headers["Content-Type"] = "application/json";
  const response = await fetch(`${API}${path}`, { ...options, headers });
  const data = response.status === 204 ? null : await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data?.detail || "Не удалось выполнить запрос");
  return data;
}

function setAuthenticated(value, user) {
  $("authPanel").classList.toggle("hidden", value);
  $("ticketsPanel").classList.toggle("hidden", !value);
  $("logoutButton").classList.toggle("hidden", !value);
  if (value && user) $("welcomeTitle").textContent = user.role === "staff" || user.role === "admin" ? "Рабочее пространство" : "Мои обращения";
}

function escapeText(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);
}

function statusLabel(status) {
  return ({ open: "Открыт", in_progress: "В работе", resolved: "Решён", closed: "Закрыт" })[status] || status;
}

function renderTickets(tickets) {
  $("ticketCount").textContent = String(tickets.length);
  const list = $("ticketList");
  if (!tickets.length) {
    list.innerHTML = '<p class="empty-state">Обращений пока нет. Создайте первое выше.</p>';
    return;
  }
  list.innerHTML = tickets.map((ticket) => `
    <article class="ticket-card">
      <div class="ticket-card-top"><h4>#${ticket.id} · ${escapeText(ticket.subject)}</h4><span class="tag ${escapeText(ticket.status)}">${escapeText(statusLabel(ticket.status))}</span></div>
      <p>${escapeText(ticket.message)}</p>
      <div class="ticket-meta"><span>Приоритет: ${escapeText(ticket.priority)}</span><span>·</span><span>${new Date(ticket.created_at).toLocaleString("ru-RU")}</span></div>
    </article>`).join("");
}

async function loadTickets() {
  const tickets = await request("/api/tickets");
  renderTickets(tickets);
}

async function restoreSession() {
  if (!token) return;
  try {
    const user = await request("/api/auth/me");
    setAuthenticated(true, user);
    await loadTickets();
  } catch {
    token = "";
    localStorage.removeItem("zentrix_access_token");
  }
}

$("switchAuth").addEventListener("click", () => {
  isRegister = !isRegister;
  $("authTitle").textContent = isRegister ? "Создать аккаунт" : "Вход в систему";
  $("authSubmit").innerHTML = isRegister ? 'Зарегистрироваться <span>→</span>' : 'Войти <span>→</span>';
  $("nameField").classList.toggle("hidden", !isRegister);
  $("displayName").required = isRegister;
  $("password").autocomplete = isRegister ? "new-password" : "current-password";
  $("switchText").textContent = isRegister ? "Уже есть аккаунт?" : "Нет аккаунта?";
  $("switchAuth").textContent = isRegister ? "Войти" : "Зарегистрироваться";
});

$("authForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = $("authSubmit");
  button.disabled = true;
  try {
    const email = $("email").value.trim();
    const password = $("password").value;
    if (isRegister) {
      await request("/api/auth/register", {
        method: "POST",
        body: JSON.stringify({ email, password, display_name: $("displayName").value.trim() })
      });
      notify("Аккаунт создан. Теперь войдите.");
      isRegister = false;
      $("switchAuth").click();
      $("password").value = "";
      return;
    }
    const form = new URLSearchParams({ username: email, password });
    const result = await request("/api/auth/token", { method: "POST", body: form, headers: { "Content-Type": "application/x-www-form-urlencoded" } });
    token = result.access_token;
    localStorage.setItem("zentrix_access_token", token);
    const user = await request("/api/auth/me");
    setAuthenticated(true, user);
    await loadTickets();
    notify("Вы вошли в систему");
  } catch (error) {
    notify(error.message);
  } finally {
    button.disabled = false;
  }
});

$("ticketForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = event.submitter;
  button.disabled = true;
  try {
    await request("/api/tickets", {
      method: "POST",
      body: JSON.stringify({
        subject: $("ticketSubject").value.trim(),
        message: $("ticketMessage").value.trim(),
        priority: $("ticketPriority").value
      })
    });
    $("ticketForm").reset();
    await loadTickets();
    notify("Обращение создано");
  } catch (error) {
    notify(error.message);
  } finally {
    button.disabled = false;
  }
});

$("refreshButton").addEventListener("click", async () => {
  try { await loadTickets(); notify("Список обновлён"); }
  catch (error) { notify(error.message); }
});

$("logoutButton").addEventListener("click", () => {
  token = "";
  localStorage.removeItem("zentrix_access_token");
  setAuthenticated(false);
  notify("Вы вышли из системы");
});

restoreSession();

(() => {
  const TOKEN_KEY = "fc_pwa_token_v2";
  const CACHE_KEY = "fc_pwa_offline_cache_v2";
  const MONTHS = ["January","February","March","April","May","June","July","August","September","October","November","December"];
  const MONTHS_SHORT = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
  const VAULT_CATS = ["All Packages","Monthly Package","Real Estate","Hospitality","Wedding","Digital Solution","Other"];

  const appEl = document.getElementById("app");
  const toastEl = document.getElementById("toast-stack");

  const state = {
    token: localStorage.getItem(TOKEN_KEY) || "",
    loginTab: "editor",
    user: null,
    tab: "home",
    showSalary: false,
    hideAmounts: true,
    cmdOpen: false,
    cmdQuery: "",
    drawer: null, // null | 'alerts' | 'focus_ai' | 'backup'
    syncLive: false,
    deferredPrompt: null,
    clients: [],
    leads: [],
    folders: [],
    folder_works: [],
    security_vault: [],
    lead_template: "Hi {name}, Focus Cinema here! We help real estate brands in {area} with cinematic drone walkthroughs & high-converting property reels. Would love to share our portfolio & monthly packages!",
    vault: [],
    users: [],
    editors: [],
    tasks: [],
    alerts: [],
    salaries: [],
    aiLog: [{ role: "ai", text: "Namaste! I'm Focus AI. Try: 'Add client Luxe Jewels fee 65000 shoot 29/12/2026', 'Assign edit Launch Reel to Rohan for Luxe Jewels', or 'Open vault Wedding'." }],
    aiLang: "en-IN",
    filters: {
      selectedEditorId: "All",
      editMonth: "All",
      editYear: "2026",
      editStatus: "All",
      editQuery: "",
      clientMonth: "All",
      clientYear: "All",
      clientPay: "All",
      clientQuery: "",
      leadQuery: "",
      leadStatus: "All",
      selectedFolderId: null,
      folderMonth: "All",
      folderYear: "All",
      securityCat: "All",
      securityQuery: "",
      calMonth: new Date().getMonth() + 1,
      calYear: new Date().getFullYear(),
      vaultCat: "All Packages",
      vaultQuery: "",
      cmpA: "11-2026",
      cmpB: "12-2026",
      copyTargetId: null,
    },
  };

  let evtSource = null;

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    state.deferredPrompt = e;
    render();
  });

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function inr(num) {
    return "₹" + Number(num || 0).toLocaleString("en-IN");
  }

  function privInr(num) {
    const formatted = inr(num);
    if (!state.hideAmounts || state.user?.role !== "main_admin") return formatted;
    return `<span class="amt-mask" title="Hover to reveal"><span class="amt-fake">₹••••</span><span class="amt-real">${formatted}</span></span>`;
  }

  function formatINDate(iso) {
    if (!iso) return "-";
    const parts = String(iso).slice(0, 10).split("-");
    if (parts.length !== 3) return iso;
    return `${parts[2]}/${parts[1]}/${parts[0]}`;
  }

  function parseINDateToISO(str) {
    const m = String(str || "").match(/(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
    if (!m) return "";
    return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  }

  function playAlertChime() {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(660, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.14);
      gain.gain.setValueAtTime(0.08, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.26);
    } catch (_) {}
  }

  function showToast(msg, withChime = false) {
    const div = document.createElement("div");
    div.className = "toast";
    div.textContent = msg;
    toastEl.appendChild(div);
    if (withChime) playAlertChime();
    setTimeout(() => div.remove(), 4500);
  }

  function saveOfflineCache() {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({
        user: state.user,
        clients: state.clients,
        leads: state.leads,
        lead_template: state.lead_template,
        vault: state.vault,
        users: state.users,
        editors: state.editors,
        tasks: state.tasks,
        alerts: state.alerts,
        salaries: state.salaries,
      }));
    } catch (_) {}
  }

  async function api(path, opts = {}) {
    const headers = { ...(opts.headers || {}) };
    if (state.token) headers["Authorization"] = `Bearer ${state.token}`;
    if (opts.body && typeof opts.body === "object" && !(opts.body instanceof FormData)) {
      headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(opts.body);
    }
    const res = await fetch(path, { ...opts, headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 401 && state.token) logout(true);
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
  }

  function connectSSE() {
    if (evtSource) { evtSource.close(); evtSource = null; }
    if (!state.token) return;
    evtSource = new EventSource(`/api/events?token=${encodeURIComponent(state.token)}`);
    evtSource.addEventListener("connected", () => { state.syncLive = true; updateSyncPill(); });
    evtSource.onerror = () => { state.syncLive = false; updateSyncPill(); };

    const onEv = (type, fn) => {
      evtSource.addEventListener(type, (ev) => {
        try {
          fn(JSON.parse(ev.data).payload || {});
          saveOfflineCache();
          render();
        } catch (_) {}
      });
    };

    onEv("task_created", ({ task }) => {
      if (task && !state.tasks.some((t) => t.id === task.id)) {
        state.tasks.unshift(task);
        showToast(`New edit assigned: ${task.work_title}`, true);
      }
    });
    onEv("task_updated", ({ task }) => {
      if (!task) return;
      const i = state.tasks.findIndex((t) => t.id === task.id);
      if (i >= 0) state.tasks[i] = task; else state.tasks.unshift(task);
    });
    onEv("task_deleted", ({ id }) => { state.tasks = state.tasks.filter((t) => t.id !== id); });
    onEv("alert_created", ({ alert }) => {
      if (alert && !state.alerts.some((a) => a.id === alert.id)) {
        state.alerts.unshift(alert);
        showToast(alert.message, true);
      }
    });
    onEv("alerts_read", () => { state.alerts = state.alerts.map((a) => ({ ...a, is_read: 1 })); });
    onEv("salary_updated", ({ salary }) => {
      if (!salary) return;
      const i = state.salaries.findIndex((s) => s.id === salary.id);
      if (i >= 0) state.salaries[i] = salary; else state.salaries.unshift(salary);
    });
    onEv("salary_deleted", ({ id }) => { state.salaries = state.salaries.filter((s) => s.id !== id); });
    onEv("editor_updated", ({ editor }) => {
      if (!editor) return;
      const i = state.editors.findIndex((e) => e.id === editor.id);
      if (i >= 0) state.editors[i] = editor; else state.editors.push(editor);
    });
    onEv("client_updated", ({ action, client, id }) => {
      if (action === "delete") state.clients = state.clients.filter((c) => c.id !== id);
      else if (client) {
        const i = state.clients.findIndex((c) => c.id === client.id);
        if (i >= 0) state.clients[i] = client; else state.clients.unshift(client);
      }
    });
    onEv("lead_updated", ({ action, lead, id }) => {
      if (action === "delete") state.leads = state.leads.filter((l) => l.id !== id);
      else if (lead) {
        const i = state.leads.findIndex((l) => l.id === lead.id);
        if (i >= 0) state.leads[i] = lead; else state.leads.push(lead);
      }
    });
    onEv("lead_template_updated", ({ template }) => {
      if (typeof template === "string") state.lead_template = template;
    });
    onEv("folder_updated", ({ action, folder, id }) => {
      if (action === "delete") state.folders = state.folders.filter((f) => f.id !== id);
      else if (folder) {
        const i = state.folders.findIndex((f) => f.id === folder.id);
        if (i >= 0) state.folders[i] = folder; else state.folders.push(folder);
      }
    });
    onEv("folder_work_updated", ({ action, work, id }) => {
      if (action === "delete") state.folder_works = state.folder_works.filter((w) => w.id !== id);
      else if (work) {
        const i = state.folder_works.findIndex((w) => w.id === work.id);
        if (i >= 0) state.folder_works[i] = work; else state.folder_works.unshift(work);
      }
    });
    onEv("security_updated", ({ action, item, id }) => {
      if (action === "delete") state.security_vault = state.security_vault.filter((s) => s.id !== id);
      else if (item) {
        const i = state.security_vault.findIndex((s) => s.id === item.id);
        if (i >= 0) state.security_vault[i] = item; else state.security_vault.unshift(item);
      }
    });
    onEv("vault_updated", ({ action, item, id }) => {
      if (action === "delete") state.vault = state.vault.filter((v) => v.id !== id);
      else if (item) state.vault.unshift(item);
    });
    onEv("credentials_updated", ({ action, user, id }) => {
      if (action === "delete") state.users = state.users.filter((u) => u.id !== id);
      else if (user) {
        const i = state.users.findIndex((u) => u.id === user.id);
        if (i >= 0) state.users[i] = user; else state.users.push(user);
      }
    });
  }

  function updateSyncPill() {
    const dot = document.querySelector(".sync-dot");
    const label = document.querySelector(".sync-label");
    if (dot && label) {
      dot.classList.toggle("live", state.syncLive);
      label.textContent = state.syncLive ? "Live Cloud Sync" : "Offline / Reconnecting";
    }
  }

  async function bootstrap() {
    if (!state.token) { render(); return; }
    try {
      const data = await api("/api/bootstrap");
      state.user = data.user;
      state.clients = data.clients || [];
      state.leads = data.leads || [];
      if (data.lead_template) state.lead_template = data.lead_template;
      state.folders = data.folders || [];
      state.folder_works = data.folder_works || [];
      state.security_vault = data.security_vault || [];
      if (state.folders.length && !state.filters.selectedFolderId) state.filters.selectedFolderId = state.folders[0].id;
      state.vault = data.vault || [];
      state.users = data.users || [];
      state.editors = data.editors || [];
      state.tasks = data.tasks || [];
      state.alerts = data.alerts || [];
      state.salaries = data.salaries || [];
      state.showSalary = false;
      state.tab = state.user.role === "main_admin" ? "home" : "editors_work";
      saveOfflineCache();
      connectSSE();
      render();
    } catch (err) {
      if (!state.token) {
        render();
        return;
      }
      const cached = localStorage.getItem(CACHE_KEY);
      if (cached) {
        try {
          const c = JSON.parse(cached);
          if (c.user) {
            Object.assign(state, c);
            state.syncLive = false;
            render();
            setTimeout(() => { if (state.token && !state.syncLive) bootstrap(); }, 5000);
            return;
          }
        } catch (_) {}
      }
      state.token = "";
      localStorage.removeItem(TOKEN_KEY);
      render();
    }
  }

  async function logout(silent = false) {
    if (!silent && state.token) {
      try { await api("/api/logout", { method: "POST" }); } catch (_) {}
    }
    if (evtSource) evtSource.close();
    evtSource = null;
    state.token = "";
    state.user = null;
    state.syncLive = false;
    state.drawer = null;
    localStorage.removeItem(TOKEN_KEY);
    render();
  }

  function pill(status) {
    const cls = {
      "Assigned": "pill-assigned",
      "Editing Now": "pill-editing",
      "In Review": "pill-review",
      "Completed": "pill-completed",
      "Delivered": "pill-delivered",
      "Paid": "pill-paid",
      "Advance": "pill-advance",
      "Pending": "pill-pending",
      "Received": "pill-received",
      "Scheduled": "pill-scheduled",
      "Shot Done": "pill-shot",
      "In Edit": "pill-inedit",
    }[status] || "pill-pending";
    return `<span class="pill ${cls}">${esc(status)}</span>`;
  }

  function renderLogin() {
    const tabMeta = {
      editor: { title: "Editor Login", hint: "Sign in with your assigned Editor ID & Password." },
      admin_manager: { title: "Manager Login", hint: "Restricted Editor Control Panel — Super Admin-issued Manager credentials only." },
      main_admin: { title: "Super Admin", hint: "Full studio control: Client Sheet, PDF Vault, Editors, Salaries & Focus AI." },
    }[state.loginTab];

    appEl.innerHTML = `
      <div class="gate-wrap">
        <div class="gate-card">
          <div class="brand-row">
            <img src="/icon.svg" alt="Focus Cinema">
            <div>
              <h2 class="display">Focus Cinema</h2>
              <div class="muted mono" style="font-size:11px;">STUDIO SOFTWARE &bull; STANDALONE PWA</div>
            </div>
          </div>
          <div class="login-tabs">
            <button class="login-tab ${state.loginTab === "editor" ? "active" : ""}" data-ltab="editor">Editor Login</button>
            <button class="login-tab ${state.loginTab === "admin_manager" ? "active" : ""}" data-ltab="admin_manager">Manager Login</button>
            <button class="login-tab ${state.loginTab === "main_admin" ? "active" : ""}" data-ltab="main_admin">Super Admin</button>
          </div>
          <p class="muted" style="margin-bottom:14px;">${tabMeta.hint}</p>
          <form id="login-form">
            <div class="field"><label>Login ID</label><input id="login-id" placeholder="Enter ID" required></div>
            <div class="field"><label>Password</label><input id="login-pass" type="password" placeholder="Enter password" required></div>
            <div id="login-err" class="muted" style="color:var(--bad);margin-bottom:10px;"></div>
            <button type="submit" class="btn btn-primary" style="width:100%;">Sign In (${tabMeta.title})</button>
          </form>
        </div>
      </div>
    `;

    document.querySelectorAll("[data-ltab]").forEach((b) => {
      b.onclick = () => { state.loginTab = b.dataset.ltab; render(); };
    });
    document.getElementById("login-form").onsubmit = async (e) => {
      e.preventDefault();
      const errEl = document.getElementById("login-err");
      errEl.textContent = "";
      try {
        const res = await api("/api/login", {
          method: "POST",
          body: {
            id: document.getElementById("login-id").value.trim(),
            passcode: document.getElementById("login-pass").value.trim(),
            login_tab: state.loginTab,
          },
        });
        state.token = res.token;
        localStorage.setItem(TOKEN_KEY, res.token);
        await bootstrap();
      } catch (err) {
        errEl.textContent = err.message;
      }
    };
  }

  function renderTopBar() {
    const role = state.user.role;
    const roleLabel = role === "main_admin" ? "Super Admin" : role === "admin_manager" ? "Admin Manager" : "Video Editor";
    const unread = state.alerts.filter((a) => !a.is_read).length;

    return `
      <header class="topbar">
        <div class="topbar-left">
          ${role === "main_admin" ? `<button id="open-menu-btn" class="btn btn-ghost btn-sm" title="Menu &amp; Security Vault" style="padding:8px 10px;"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg></button>` : ""}
          <img src="/icon.svg" alt="Focus Cinema" style="width:36px;height:36px;border-radius:10px;">
          <div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <h2 class="display">Focus Cinema</h2>
              <span class="role-badge ${esc(role)}">${roleLabel}</span>
            </div>
            <div class="muted mono" style="font-size:11px;">${esc(state.user.name)} &bull; ${esc(state.user.id)}</div>
          </div>
        </div>
        <div class="topbar-right">
          <button id="sync-reconnect-btn" class="sync-pill" style="cursor:pointer;" title="Click to reconnect live sync"><span class="sync-dot ${state.syncLive ? "live" : ""}"></span><span class="sync-label">${state.syncLive ? "Live Cloud Sync" : "Offline Cache (Tap to Sync)"}</span></button>
          <button id="open-cmd-btn" class="btn btn-ghost btn-sm mono" title="Quick Command Palette (Cmd+K)">⌘K</button>
          <button id="toggle-salary-btn" class="btn ${state.showSalary ? "btn-dark" : "btn-ghost"} btn-sm">Salary</button>
          ${role !== "editor" ? `<button id="open-alerts-btn" class="btn btn-ghost btn-sm">Alerts (${unread})</button>` : ""}
          ${role === "main_admin" ? `<button id="open-ai-btn" class="btn btn-primary btn-sm">Focus AI</button>` : ""}
          ${role === "main_admin" ? `<button id="open-backup-btn" class="btn btn-ghost btn-sm">Backup / Restore</button>` : ""}
          ${state.deferredPrompt ? `<button id="install-pwa-btn" class="btn btn-dark btn-sm">Install App</button>` : ""}
          <button id="logout-btn" class="btn btn-ghost btn-sm">Sign Out</button>
        </div>
      </header>
    `;
  }

  function renderMainTabs() {
    if (state.showSalary) return "";
    if (state.user.role === "main_admin") {
      const items = [
        ["home", "Home"],
        ["clients", "Client & Shoots Sheet"],
        ["calendar", "Studio Calendar"],
        ["folders", "Client Folders"],
        ["leads", "Client Leads & Outreach"],
        ["vault", "Packages & Quotations PDF Vault"],
        ["editors_work", "Editors & Assignments"],
        ["credentials", "Logins & Credentials"],
      ];
      return `<nav class="tabs">${items.map(([id, lbl]) => `<button class="tab-btn ${state.tab === id ? "active" : ""}" data-tab="${id}">${lbl}</button>`).join("")}</nav>`;
    }
    if (state.user.role === "admin_manager" || state.user.role === "editor") {
      return `
        <nav class="tabs">
          <button class="tab-btn ${state.tab === "editors_work" ? "active" : ""}" data-tab="editors_work">${state.user.role === "editor" ? "My Assigned Work" : "Editors & Assignments"}</button>
          <button class="tab-btn ${state.tab === "calendar" ? "active" : ""}" data-tab="calendar">Studio Calendar</button>
        </nav>
      `;
    }
    return "";
  }

  function renderSalaryView() {
    const isAdminOrMgr = state.user.role !== "editor";
    const rows = state.salaries;
    return `
      <div class="card">
        <div class="card-head">
          <div>
            <h3>Monthly Salary Payouts</h3>
            <div class="muted">Per-month salary ledger &bull; Indian Rupee (₹) &bull; DD/MM/YYYY</div>
          </div>
          <button id="back-from-salary" class="btn btn-ghost btn-sm">&larr; Back to Dashboard</button>
        </div>
        ${isAdminOrMgr ? `
          <form id="add-salary-form" style="margin-bottom:18px;padding-bottom:16px;border-bottom:1px solid var(--border);">
            <div class="form-grid">
              <div class="field"><label>Editor</label>
                <select id="sal-ed">${state.editors.map((e) => `<option value="${esc(e.id)}">${esc(e.name)} (${esc(e.id)})</option>`).join("")}</select>
              </div>
              <div class="field"><label>Month</label>
                <select id="sal-m">${MONTHS.map((m, i) => `<option value="${i + 1}" ${i + 1 === 12 ? "selected" : ""}>${m}</option>`).join("")}</select>
              </div>
              <div class="field"><label>Year</label><input id="sal-y" type="number" value="2026"></div>
              <div class="field"><label>Monthly Salary (₹)</label><input id="sal-amt" type="number" value="25000" required></div>
              <div class="field"><label>Status</label><select id="sal-st"><option>Pending</option><option>Received</option></select></div>
              <div class="field"><label>Payment Received Date</label><input id="sal-dt" type="date"></div>
            </div>
            <button type="submit" class="btn btn-primary btn-sm">Add / Update Monthly Payout</button>
          </form>
        ` : ""}
        <div class="table-wrap">
          <table>
            <thead><tr><th>#</th><th>Editor</th><th>Month / Year</th><th>Monthly Salary (₹)</th><th>Status</th><th>Payment Received Date (DD/MM/YYYY)</th>${isAdminOrMgr ? "<th>Action</th>" : ""}</tr></thead>
            <tbody>
              ${rows.length ? rows.map((s, idx) => {
                const ed = state.editors.find((e) => e.id === s.editor_id);
                return `
                  <tr>
                    <td>${idx + 1}</td>
                    <td><b>${esc(ed ? ed.name : s.editor_id)}</b></td>
                    <td class="mono">${MONTHS_SHORT[(s.month_num || 1) - 1]} ${s.year_num}</td>
                    <td>${isAdminOrMgr ? `<input class="sal-inline-amt" data-id="${s.id}" type="number" value="${s.monthly_salary}" style="width:110px;padding:5px 8px;">` : `<b>${inr(s.monthly_salary)}</b>`}</td>
                    <td>${isAdminOrMgr ? `
                      <select class="sal-inline-st" data-id="${s.id}" style="width:auto;padding:5px 8px;">
                        <option ${s.status === "Pending" ? "selected" : ""}>Pending</option>
                        <option ${s.status === "Received" ? "selected" : ""}>Received</option>
                      </select>` : pill(s.status)}
                    </td>
                    <td class="mono">${isAdminOrMgr ? `<input class="sal-inline-dt" data-id="${s.id}" type="date" value="${esc(s.received_date || "")}" style="width:145px;padding:5px 8px;">` : formatINDate(s.received_date)}</td>
                    ${isAdminOrMgr ? `<td><button class="btn btn-danger btn-sm del-sal-btn" data-id="${s.id}">Delete</button></td>` : ""}
                  </tr>
                `;
              }).join("") : `<tr><td colspan="7" class="muted">No salary entries found.</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>

      <div class="card no-print">
        <div class="card-head">
          <h3>Monthly Revenue vs. Collected Overview</h3>
          <span class="muted">Visual Studio Cashflow (${state.hideAmounts ? "Privacy Blur Active" : "Live ₹"})</span>
        </div>
        <div style="${state.hideAmounts ? "filter:blur(7px);transition:filter .2s;" : ""}" onmouseover="this.style.filter='none'" onmouseout="this.style.filter='${state.hideAmounts ? "blur(7px)" : "none"}'">
          ${(() => {
            const keys = [...new Set(state.clients.map((c) => `${c.shoot_year}-${String(c.shoot_month).padStart(2, "0")}`))].sort();
            const bars = keys.map((k) => {
              const [y, m] = k.split("-").map(Number);
              const list = state.clients.filter((c) => c.shoot_year === y && c.shoot_month === m);
              return {
                label: `${MONTHS_SHORT[m - 1]} ${y}`,
                bill: list.reduce((s, c) => s + Number(c.fee || 0), 0),
                coll: list.reduce((s, c) => s + rowCollected(c), 0),
              };
            });
            const maxVal = Math.max(1, ...bars.map((b) => b.bill));
            return `
              <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:12px;align-items:end;padding-top:10px;">
                ${bars.map((b) => `
                  <div style="background:#FAF8F5;border:1px solid var(--border);border-radius:14px;padding:12px;">
                    <div style="display:flex;align-items:flex-end;gap:6px;height:90px;margin-bottom:8px;">
                      <div title="Billing: ${inr(b.bill)}" style="flex:1;background:#141210;border-radius:6px 6px 0 0;height:${Math.max(8, Math.round((b.bill / maxVal) * 86))}px;"></div>
                      <div title="Collected: ${inr(b.coll)}" style="flex:1;background:#16A34A;border-radius:6px 6px 0 0;height:${Math.max(4, Math.round((b.coll / maxVal) * 86))}px;"></div>
                    </div>
                    <div class="mono" style="font-size:11px;font-weight:700;">${b.label}</div>
                    <div class="muted" style="font-size:11px;">Bill: ${inr(b.bill)}</div>
                    <div style="font-size:11px;color:var(--ok);font-weight:600;">Coll: ${inr(b.coll)}</div>
                  </div>
                `).join("")}
              </div>
            `;
          })()}
        </div>
      </div>

      ${advBookingsHtml}

      <div class="card no-print">
        <div class="card-head">
          <h3>2-Month Income Comparison Calculator</h3>
          <button id="cmp-reset" class="btn btn-ghost btn-sm">Reset</button>
        </div>
        <div class="form-grid">
          <div class="field"><label>Month 1 + Year 1</label><select id="cmp-a">${years.flatMap((y) => MONTHS.map((m, i) => `<option value="${i + 1}-${y}" ${state.filters.cmpA === `${i + 1}-${y}` ? "selected" : ""}>${m} ${y}</option>`)).join("")}</select></div>
          <div class="field"><label>Month 2 + Year 2</label><select id="cmp-b">${years.flatMap((y) => MONTHS.map((m, i) => `<option value="${i + 1}-${y}" ${state.filters.cmpB === `${i + 1}-${y}` ? "selected" : ""}>${m} ${y}</option>`)).join("")}</select></div>
        </div>
        <div class="kpis" style="margin-top:10px;margin-bottom:0;">
          <div class="kpi-card"><small>${lblA} (Billing / Coll / Pend)</small><b style="font-size:17px;">${privInr(stA.billing)}</b><div class="muted">${privInr(stA.collected)} coll &bull; ${privInr(stA.pending)} pend</div></div>
          <div class="kpi-card"><small>${lblB} (Billing / Coll / Pend)</small><b style="font-size:17px;">${privInr(stB.billing)}</b><div class="muted">${privInr(stB.collected)} coll &bull; ${privInr(stB.pending)} pend</div></div>
          <div class="kpi-card"><small>Combined 2-Month Total</small><b style="font-size:19px;color:var(--ok);">${privInr(stA.billing + stB.billing)}</b><div class="muted">${privInr(stA.collected + stB.collected)} coll &bull; ${privInr(stA.pending + stB.pending)} pend</div></div>
        </div>
      </div>
    `;
  }

  function renderEditorWorkspace() {
    const isAdminOrMgr = state.user.role !== "editor";
    const activeEd = isAdminOrMgr ? state.filters.selectedEditorId : state.user.id;
    const scopedTasks = state.tasks.filter((t) => activeEd === "All" || t.editor_id === activeEd);

    const assignedToDo = scopedTasks.filter((t) => ["Assigned", "Editing Now", "In Review"].includes(t.status)).length;
    const totalEdited = scopedTasks.filter((t) => ["Completed", "Delivered"].includes(t.status)).length;
    const nowD = new Date();
    const todayISO = `${nowD.getFullYear()}-${String(nowD.getMonth() + 1).padStart(2, "0")}-${String(nowD.getDate()).padStart(2, "0")}`;
    const thisMonthPrefix = todayISO.slice(0, 7);
    const prevD = new Date(nowD.getFullYear(), nowD.getMonth() - 1, 1);
    const lastMonthPrefix = `${prevD.getFullYear()}-${String(prevD.getMonth() + 1).padStart(2, "0")}`;
    const thisMonthCount = scopedTasks.filter((t) => String(t.work_date).startsWith(thisMonthPrefix)).length;
    const lastMonthCount = scopedTasks.filter((t) => String(t.work_date).startsWith(lastMonthPrefix)).length;

    const activeCards = scopedTasks.filter((t) => ["Assigned", "Editing Now", "In Review"].includes(t.status));
    const logRows = scopedTasks.filter((t) => {
      const m = Number(String(t.work_date).slice(5, 7));
      const y = String(t.work_date).slice(0, 4);
      if (state.filters.editMonth !== "All" && m !== Number(state.filters.editMonth)) return false;
      if (state.filters.editYear !== "All" && y !== state.filters.editYear) return false;
      if (state.filters.editStatus !== "All" && t.status !== state.filters.editStatus) return false;
      if (state.filters.editQuery && !`${t.client_name} ${t.work_title} ${t.notes}`.toLowerCase().includes(state.filters.editQuery.toLowerCase())) return false;
      return true;
    });

    return `
      ${isAdminOrMgr ? `
        <div class="profiles-bar">
          <span class="mono muted" style="font-size:11px;font-weight:700;">EDITOR PROFILES:</span>
          <button class="profile-chip ${activeEd === "All" ? "active" : ""}" data-ed-chip="All">All Editors</button>
          ${state.editors.map((e) => `<button class="profile-chip ${activeEd === e.id ? "active" : ""}" data-ed-chip="${esc(e.id)}">${esc(e.name)} (${esc(e.id)})</button>`).join("")}
        </div>
      ` : ""}

      <div class="kpis">
        <div class="kpi-card"><small>Assigned To Do</small><b style="color:var(--accent);">${assignedToDo}</b></div>
        <div class="kpi-card"><small>Total Edited So Far</small><b style="color:var(--ok);">${totalEdited}</b></div>
        <div class="kpi-card"><small>This Month (${MONTHS_SHORT[nowD.getMonth()]})</small><b>${thisMonthCount}</b></div>
        <div class="kpi-card"><small>Last Month (${MONTHS_SHORT[prevD.getMonth()]})</small><b>${lastMonthCount}</b></div>
      </div>

      ${isAdminOrMgr ? `
        <div class="grid-2">
          <div class="card">
            <div class="card-head"><h3>Assign Video Edit</h3></div>
            <form id="assign-edit-form">
              <div class="form-grid">
                <div class="field"><label>Editor</label>
                  <select id="ae-ed">${state.editors.map((e) => `<option value="${esc(e.id)}" ${activeEd === e.id ? "selected" : ""}>${esc(e.name)}</option>`).join("")}</select>
                </div>
                <div class="field"><label>Client Name</label><input id="ae-client" placeholder="e.g. Zoya Atelier" required></div>
                <div class="field"><label>Work / Video Name</label><input id="ae-work" placeholder="e.g. Launch Reel 9:16" required></div>
                <div class="field"><label>Date</label><input id="ae-date" type="date" value="${todayISO}"></div>
              </div>
              <div class="field"><label>Notes / Instructions</label><input id="ae-notes" placeholder="LUT, music beat, aspect ratio..."></div>
              <button type="submit" class="btn btn-primary btn-sm">Assign Edit &amp; Sync</button>
            </form>
          </div>
          <div class="card">
            <div class="card-head"><h3>Create Video Editor Login</h3></div>
            <form id="quick-editor-form">
              <div class="form-grid">
                <div class="field"><label>Editor Name</label><input id="qe-name" placeholder="e.g. Kabir Sharma" required></div>
                <div class="field"><label>Specialty</label><input id="qe-spec" placeholder="Reels & Color"></div>
                <div class="field"><label>Password (auto if blank)</label><input id="qe-pass" placeholder="Auto-generated if blank"></div>
              </div>
              <button type="submit" class="btn btn-dark btn-sm">Create Editor ID</button>
              <div id="qe-out" class="muted" style="margin-top:8px;"></div>
            </form>
          </div>
        </div>
      ` : ""}

      <div class="card">
        <div class="card-head"><h3>Section 1 — Assigned Video Edits (To Do &amp; Active)</h3></div>
        <div class="task-list">
          ${activeCards.length ? activeCards.map((t) => {
            const ed = state.editors.find((e) => e.id === t.editor_id);
            return `
              <div class="task-item">
                <div class="task-top">
                  <div>
                    <div style="font-weight:700;font-size:15px;">${esc(t.work_title)}</div>
                    <div class="muted">${esc(t.client_name)} &bull; ${isAdminOrMgr ? `Editor: <b>${esc(ed ? ed.name : t.editor_id)}</b> &bull; ` : ""}Date: ${formatINDate(t.work_date)}</div>
                  </div>
                  ${pill(t.status)}
                </div>
                ${t.notes ? `<div class="muted">${esc(t.notes)}</div>` : ""}
                <div style="display:flex;gap:8px;flex-wrap:wrap;">
                  <button class="btn btn-sm ${t.status === "Editing Now" ? "btn-dark" : "btn-ghost"} wf-btn" data-id="${t.id}" data-st="Editing Now">Start Editing</button>
                  <button class="btn btn-sm ${t.status === "In Review" ? "btn-dark" : "btn-ghost"} wf-btn" data-id="${t.id}" data-st="In Review">Send to Review</button>
                  <button class="btn btn-sm btn-primary wf-btn" data-id="${t.id}" data-st="Completed">Mark Completed</button>
                  ${isAdminOrMgr ? `<button class="btn btn-sm btn-dark wf-btn" data-id="${t.id}" data-st="Delivered">Mark Delivered</button>` : ""}
                </div>
              </div>
            `;
          }).join("") : `<div class="muted">All assigned edits are completed!</div>`}
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <h3>Section 2 — All Edits &amp; Completed Work Log</h3>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <input id="f-ed-q" placeholder="Search..." value="${esc(state.filters.editQuery)}" style="width:150px;">
            <select id="f-ed-m" style="width:auto;"><option value="All">All Months</option>${MONTHS_SHORT.map((m, i) => `<option value="${i + 1}" ${Number(state.filters.editMonth) === i + 1 ? "selected" : ""}>${m}</option>`).join("")}</select>
            <select id="f-ed-y" style="width:auto;"><option value="All">All Years</option><option ${state.filters.editYear === "2026" ? "selected" : ""}>2026</option><option ${state.filters.editYear === "2025" ? "selected" : ""}>2025</option></select>
            <select id="f-ed-s" style="width:auto;"><option value="All">All Statuses</option>${["Assigned", "Editing Now", "In Review", "Completed", "Delivered"].map((s) => `<option ${state.filters.editStatus === s ? "selected" : ""}>${s}</option>`).join("")}</select>
            <button id="export-edits-csv" class="btn btn-dark btn-sm">Export CSV</button>
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>#</th>${isAdminOrMgr ? "<th>Editor</th>" : ""}<th>Client Name</th><th>Work / Video Name</th><th>Date (DD/MM/YYYY)</th><th>Edit Status</th><th>Notes / Instructions</th><th>Action</th></tr></thead>
            <tbody>
              ${logRows.map((t, i) => {
                const ed = state.editors.find((e) => e.id === t.editor_id);
                return `
                  <tr>
                    <td>${i + 1}</td>
                    ${isAdminOrMgr ? `<td><b>${esc(ed ? ed.name : t.editor_id)}</b></td>` : ""}
                    <td>${esc(t.client_name)}</td>
                    <td><b>${esc(t.work_title)}</b></td>
                    <td class="mono">${formatINDate(t.work_date)}</td>
                    <td>${isAdminOrMgr ? `
                      <select class="mgr-edit-st pill ${t.status === "Assigned" ? "pill-assigned" : t.status === "Editing Now" ? "pill-editing" : t.status === "In Review" ? "pill-review" : "pill-completed"}" data-id="${t.id}" style="width:auto;padding:5px 8px;">
                        ${["Assigned", "Editing Now", "In Review", "Completed", "Delivered"].map((s) => `<option ${t.status === s ? "selected" : ""}>${s}</option>`).join("")}
                      </select>` : pill(t.status)}
                    </td>
                    <td>${esc(t.notes)}</td>
                    <td>
                      ${isAdminOrMgr ? `<button class="btn btn-danger btn-sm del-edit-btn" data-id="${t.id}">Delete</button>` : (["Completed", "Delivered"].includes(t.status) ? `<span class="pill pill-completed">Done</span>` : `<button class="btn btn-ghost btn-sm wf-btn" data-id="${t.id}" data-st="Completed">Complete</button>`)}
                    </td>
                  </tr>
                `;
              }).join("")}
            </tbody>
          </table>
        </div>
      </div>

      <div class="card no-print">
        <div class="card-head">
          <h3>Monthly Revenue vs. Collected Overview</h3>
          <span class="muted">Visual Studio Cashflow (${state.hideAmounts ? "Privacy Blur Active" : "Live ₹"})</span>
        </div>
        <div style="${state.hideAmounts ? "filter:blur(7px);transition:filter .2s;" : ""}" onmouseover="this.style.filter='none'" onmouseout="this.style.filter='${state.hideAmounts ? "blur(7px)" : "none"}'">
          ${(() => {
            const keys = [...new Set(state.clients.map((c) => `${c.shoot_year}-${String(c.shoot_month).padStart(2, "0")}`))].sort();
            const bars = keys.map((k) => {
              const [y, m] = k.split("-").map(Number);
              const list = state.clients.filter((c) => c.shoot_year === y && c.shoot_month === m);
              return {
                label: `${MONTHS_SHORT[m - 1]} ${y}`,
                bill: list.reduce((s, c) => s + Number(c.fee || 0), 0),
                coll: list.reduce((s, c) => s + rowCollected(c), 0),
              };
            });
            const maxVal = Math.max(1, ...bars.map((b) => b.bill));
            return `
              <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:12px;align-items:end;padding-top:10px;">
                ${bars.map((b) => `
                  <div style="background:#FAF8F5;border:1px solid var(--border);border-radius:14px;padding:12px;">
                    <div style="display:flex;align-items:flex-end;gap:6px;height:90px;margin-bottom:8px;">
                      <div title="Billing: ${inr(b.bill)}" style="flex:1;background:#141210;border-radius:6px 6px 0 0;height:${Math.max(8, Math.round((b.bill / maxVal) * 86))}px;"></div>
                      <div title="Collected: ${inr(b.coll)}" style="flex:1;background:#16A34A;border-radius:6px 6px 0 0;height:${Math.max(4, Math.round((b.coll / maxVal) * 86))}px;"></div>
                    </div>
                    <div class="mono" style="font-size:11px;font-weight:700;">${b.label}</div>
                    <div class="muted" style="font-size:11px;">Bill: ${inr(b.bill)}</div>
                    <div style="font-size:11px;color:var(--ok);font-weight:600;">Coll: ${inr(b.coll)}</div>
                  </div>
                `).join("")}
              </div>
            `;
          })()}
        </div>
      </div>

      ${advBookingsHtml}

      <div class="card no-print">
        <div class="card-head">
          <h3>2-Month Income Comparison Calculator</h3>
          <button id="cmp-reset" class="btn btn-ghost btn-sm">Reset</button>
        </div>
        <div class="form-grid">
          <div class="field"><label>Month 1 + Year 1</label><select id="cmp-a">${years.flatMap((y) => MONTHS.map((m, i) => `<option value="${i + 1}-${y}" ${state.filters.cmpA === `${i + 1}-${y}` ? "selected" : ""}>${m} ${y}</option>`)).join("")}</select></div>
          <div class="field"><label>Month 2 + Year 2</label><select id="cmp-b">${years.flatMap((y) => MONTHS.map((m, i) => `<option value="${i + 1}-${y}" ${state.filters.cmpB === `${i + 1}-${y}` ? "selected" : ""}>${m} ${y}</option>`)).join("")}</select></div>
        </div>
        <div class="kpis" style="margin-top:10px;margin-bottom:0;">
          <div class="kpi-card"><small>${lblA} (Billing / Coll / Pend)</small><b style="font-size:17px;">${privInr(stA.billing)}</b><div class="muted">${privInr(stA.collected)} coll &bull; ${privInr(stA.pending)} pend</div></div>
          <div class="kpi-card"><small>${lblB} (Billing / Coll / Pend)</small><b style="font-size:17px;">${privInr(stB.billing)}</b><div class="muted">${privInr(stB.collected)} coll &bull; ${privInr(stB.pending)} pend</div></div>
          <div class="kpi-card"><small>Combined 2-Month Total</small><b style="font-size:19px;color:var(--ok);">${privInr(stA.billing + stB.billing)}</b><div class="muted">${privInr(stA.collected + stB.collected)} coll &bull; ${privInr(stA.pending + stB.pending)} pend</div></div>
        </div>
      </div>
    `;
  }

  function renderHome() {
    const nowD = new Date();
    const curM = nowD.getMonth() + 1;
    const curY = nowD.getFullYear();
    const curPrefix = `${curY}-${String(curM).padStart(2, "0")}`;
    const todayISO = `${curPrefix}-${String(nowD.getDate()).padStart(2, "0")}`;

    const monthClients = state.clients.filter((c) => c.shoot_month === curM && c.shoot_year === curY);
    const monthEdits = state.tasks.filter((t) => String(t.work_date).startsWith(curPrefix));
    const completedEdits = state.tasks.filter((t) => ["Completed", "Delivered"].includes(t.status));
    const upcomingShoots = state.clients
      .filter((c) => c.shoot_status === "Scheduled")
      .sort((a, b) => String(a.shoot_date || "9999-12-31").localeCompare(String(b.shoot_date || "9999-12-31")));

    const daysBadge = (iso) => {
      if (!iso) return "Date TBD";
      const diff = Math.round((new Date(iso + "T00:00:00") - new Date(todayISO + "T00:00:00")) / 86400000);
      if (diff === 0) return "TODAY";
      if (diff > 0) return `In ${diff} day${diff === 1 ? "" : "s"}`;
      return `${Math.abs(diff)}d ago`;
    };

    return `
      <div class="home-hero">
        <div>
          <div class="mono" style="font-size:11px;letter-spacing:.1em;color:#F87171;margin-bottom:6px;">FOCUS CINEMA &bull; STUDIO COMMAND CENTER &bull; ${formatINDate(todayISO)}</div>
          <h1 class="display" style="font-size:28px;font-weight:800;">Welcome back, ${esc(state.user.name.split(" (")[0])}</h1>
          <div style="color:#C5BEB6;font-size:13.5px;margin-top:6px;">
            ${upcomingShoots.length} upcoming shoots scheduled &bull; ${monthEdits.length} edits this month &bull; ${completedEdits.length} total completed
          </div>
        </div>
        <div class="home-hero-actions">
          <button class="btn btn-primary btn-sm" data-tab="clients">Client Sheet</button>
          <button class="btn btn-ghost btn-sm" data-tab="folders">Client Folders</button>
          <button class="btn btn-ghost btn-sm" data-tab="leads">Leads (${state.leads.length})</button>
          <button class="btn btn-ghost btn-sm" data-tab="security">Security Vault</button>
        </div>
      </div>

      <div class="kpis">
        <div class="kpi-card" style="border-top:3px solid var(--accent);"><small>Clients / Shoots (${MONTHS_SHORT[curM - 1]})</small><b>${monthClients.length}</b></div>
        <div class="kpi-card" style="border-top:3px solid var(--info);"><small>Video Edits (${MONTHS_SHORT[curM - 1]})</small><b>${monthEdits.length}</b></div>
        <div class="kpi-card" style="border-top:3px solid var(--ok);"><small>Completed / Delivered</small><b style="color:var(--ok);">${completedEdits.length} / ${state.tasks.length}</b></div>
        <div class="kpi-card" style="border-top:3px solid #F59E0B;"><small>Upcoming Scheduled</small><b style="color:var(--accent);">${upcomingShoots.length}</b></div>
      </div>

      <div class="grid-2">
        <div class="card">
          <div class="card-head">
            <h3>Editor Updates &amp; Live Progress</h3>
            <button class="btn btn-ghost btn-sm" data-tab="editors_work">Open Editors &rarr;</button>
          </div>
          <div class="task-list">
            ${state.alerts.slice(0, 3).map((a) => `
              <div class="alert-item ${a.is_read ? "" : "unread"}">
                <div style="font-weight:600;">${esc(a.message)}</div>
                <div class="mono muted" style="font-size:11px;margin-top:3px;">${formatINDate(a.created_at)}</div>
              </div>
            `).join("")}
            ${state.tasks.slice(0, 5).map((t) => {
              const ed = state.editors.find((e) => e.id === t.editor_id);
              const edName = ed ? ed.name : t.editor_id;
              const ini = edName.split(" ").map((p) => p[0]).join("").slice(0, 2).toUpperCase();
              return `
                <div style="padding:11px 13px;border-radius:15px;background:#fff;border:1px solid var(--border);display:flex;justify-content:space-between;align-items:center;gap:10px;">
                  <div style="display:flex;align-items:center;gap:10px;">
                    <div class="avatar-dot">${esc(ini)}</div>
                    <div>
                      <div style="font-weight:600;font-size:13.5px;">${esc(t.work_title)}</div>
                      <div class="muted">${esc(edName)} &bull; ${esc(t.client_name)} &bull; ${formatINDate(t.work_date)}</div>
                    </div>
                  </div>
                  ${pill(t.status)}
                </div>
              `;
            }).join("")}
          </div>
        </div>

        <div class="card">
          <div class="card-head">
            <h3>Upcoming Shoots &amp; Advance Bookings</h3>
            <button class="btn btn-ghost btn-sm" data-tab="clients">Open Client Sheet &rarr;</button>
          </div>
          <div class="task-list">
            ${upcomingShoots.length ? upcomingShoots.map((c) => `
              <div style="padding:12px 14px;border-radius:15px;background:${c.payment_status === "Advance" ? "linear-gradient(135deg,#FFFBEB,#FEF3C7)" : "#fff"};border:1px solid ${c.payment_status === "Advance" ? "#F59E0B" : "var(--border)"};display:flex;justify-content:space-between;align-items:center;gap:10px;">
                <div>
                  <div style="font-weight:700;font-size:14px;">${esc(c.client_name)}</div>
                  <div class="muted">${esc(c.project_shoot)} &bull; ${esc(c.location || "TBD")}</div>
                  <div class="mono" style="font-size:11.5px;color:#B91C1C;margin-top:2px;">${formatINDate(c.shoot_date)}</div>
                </div>
                <div style="display:flex;flex-direction:column;align-items:flex-end;gap:4px;">
                  <span class="pill ${c.payment_status === "Advance" ? "pill-advance" : "pill-scheduled"}">${daysBadge(c.shoot_date)}</span>
                  <span class="muted" style="font-size:11px;">${c.payment_status === "Advance" ? "Advance Booked" : esc(c.shoot_status)}</span>
                </div>
              </div>
            `).join("") : `<div class="muted">No upcoming scheduled shoots.</div>`}
          </div>
        </div>
      </div>
    `;
  }

  function rowCollected(c) {
    const fee = Number(c.fee || 0);
    const adv = Number(c.advance || 0);
    return c.payment_status === "Paid" ? fee : Math.min(fee, adv);
  }

  function rowPending(c) {
    const fee = Number(c.fee || 0);
    const adv = Number(c.advance || 0);
    return c.payment_status === "Paid" ? 0 : Math.max(0, fee - adv);
  }

  function renderClientSheet() {
    const years = [...new Set(["2026", "2027", ...state.clients.map((c) => String(c.shoot_year))])].sort();
    const rows = state.clients.filter((c) => {
      if (state.filters.clientMonth !== "All" && c.shoot_month !== Number(state.filters.clientMonth)) return false;
      if (state.filters.clientYear !== "All" && String(c.shoot_year) !== state.filters.clientYear) return false;
      if (state.filters.clientPay !== "All" && c.payment_status !== state.filters.clientPay) return false;
      if (state.filters.clientQuery && !`${c.client_name} ${c.project_shoot} ${c.location} ${c.deliverables} ${c.notes}`.toLowerCase().includes(state.filters.clientQuery.toLowerCase())) return false;
      return true;
    });

    const totalBilling = rows.reduce((s, c) => s + Number(c.fee || 0), 0);
    const totalCollected = rows.reduce((s, c) => s + rowCollected(c), 0);
    const totalPending = rows.reduce((s, c) => s + rowPending(c), 0);
    const delivered = rows.filter((c) => c.shoot_status === "Delivered").length;

    const statsFor = (my) => {
      const [m, y] = my.split("-").map(Number);
      const list = state.clients.filter((c) => c.shoot_month === m && c.shoot_year === y);
      return {
        billing: list.reduce((s, c) => s + Number(c.fee || 0), 0),
        collected: list.reduce((s, c) => s + rowCollected(c), 0),
        pending: list.reduce((s, c) => s + rowPending(c), 0),
      };
    };
    const labelFor = (my) => {
      const [m, y] = my.split("-").map(Number);
      return `${MONTHS[(m || 1) - 1]} ${y}`;
    };
    const stA = statsFor(state.filters.cmpA);
    const stB = statsFor(state.filters.cmpB);
    const lblA = labelFor(state.filters.cmpA);
    const lblB = labelFor(state.filters.cmpB);

    const yearSummary = years.map((y) => {
      const yrRows = state.clients.filter((c) => String(c.shoot_year) === y);
      const yrBill = yrRows.reduce((s, c) => s + Number(c.fee || 0), 0);
      return { y, count: yrRows.length, bill: yrBill };
    });

    const todayISO = new Date().toISOString().slice(0, 10);
    const advBookings = state.clients
      .filter((c) => c.shoot_status === "Scheduled" && (c.payment_status === "Advance" || Number(c.advance || 0) > 0))
      .sort((a, b) => String(a.shoot_date || "9999-12-31").localeCompare(String(b.shoot_date || "9999-12-31")));

    const daysBadge = (iso) => {
      if (!iso) return "Date TBD";
      const diff = Math.round((new Date(iso + "T00:00:00") - new Date(todayISO + "T00:00:00")) / 86400000);
      if (diff === 0) return "TODAY";
      if (diff > 0) return `In ${diff} day${diff === 1 ? "" : "s"}`;
      return `${Math.abs(diff)}d ago`;
    };

    const advBookingsHtml = `
      <div class="card no-print" style="background:linear-gradient(135deg, rgba(255,251,235,0.92), rgba(254,243,199,0.72));border:1.5px solid #F59E0B;">
        <div class="card-head" style="margin-bottom:12px;">
          <div>
            <h3 style="color:#92400E;">Upcoming Advance Bookings (${advBookings.length})</h3>
            <div class="muted" style="color:#78350F;">Shoots with advance payment received &amp; status still Scheduled</div>
          </div>
          <span class="pill pill-advance">${privInr(advBookings.reduce((s, c) => s + Number(c.advance || 0), 0))} Advance Received</span>
        </div>
        <div class="form-grid" style="grid-template-columns:repeat(auto-fit,minmax(240px,1fr));">
          ${advBookings.length ? advBookings.map((c) => `
            <div style="padding:14px;border-radius:16px;background:rgba(255,255,255,0.9);border:1px solid rgba(245,158,11,0.45);display:flex;flex-direction:column;gap:6px;">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                <span class="mono" style="font-weight:700;font-size:12px;color:#B91C1C;">${formatINDate(c.shoot_date)}</span>
                <span class="pill pill-advance">${daysBadge(c.shoot_date)}</span>
              </div>
              <div style="font-weight:700;font-size:14.5px;">${esc(c.client_name)}</div>
              <div class="muted">${esc(c.project_shoot)} &bull; ${esc(c.location || "TBD")}</div>
              <div style="display:flex;justify-content:space-between;font-size:12.5px;margin-top:2px;">
                <span>Adv: <b style="color:var(--ok);">${privInr(c.advance)}</b></span>
                <span>Bal: <b style="color:var(--accent);">${privInr(rowPending(c))}</b></span>
              </div>
              <button class="btn btn-dark btn-sm mark-shot-done-btn" data-id="${c.id}" style="margin-top:4px;">Mark Shot Done</button>
            </div>
          `).join("") : `<div class="muted">No pending advance bookings right now.</div>`}
        </div>
      </div>
    `;

    return `
      <div class="kpis">
        <div class="kpi-card"><small>Shoots Count (${state.filters.clientYear === "All" ? "All Time" : state.filters.clientYear})</small><b>${rows.length}</b></div>
        <div class="kpi-card"><small>Total Billing</small><b>${privInr(totalBilling)}</b></div>
        <div class="kpi-card"><small>Advance / Collected</small><b style="color:var(--ok);">${privInr(totalCollected)}</b></div>
        <div class="kpi-card"><small>Pending Balance</small><b style="color:var(--accent);">${privInr(totalPending)}</b></div>
        <div class="kpi-card"><small>Delivered</small><b>${delivered} / ${rows.length}</b></div>
      </div>

      <div class="profiles-bar no-print" style="justify-content:space-between;">
        <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;">
          <span class="mono muted" style="font-size:11px;font-weight:700;">YEAR SEGREGATION:</span>
          <button class="profile-chip ${state.filters.clientYear === "All" ? "active" : ""}" data-cyear="All">All Years (${state.clients.length} &bull; ${privInr(state.clients.reduce((s, c) => s + Number(c.fee || 0), 0))})</button>
          ${yearSummary.map((ys) => `<button class="profile-chip ${state.filters.clientYear === ys.y ? "active" : ""}" data-cyear="${ys.y}">${ys.y} (${ys.count} shoots &bull; ${privInr(ys.bill)})</button>`).join("")}
        </div>
        <button id="toggle-amt-eye-btn" class="btn ${state.hideAmounts ? "btn-ghost" : "btn-dark"} btn-sm" title="${state.hideAmounts ? "Show All Amounts" : "Hide All Amounts"}">${state.hideAmounts ? `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>` : `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>`}</button>
      </div>

      <div class="card">
        <div class="card-head">
          <h3>Client &amp; Shoots Control Panel</h3>
          <div class="no-print" style="display:flex;gap:8px;flex-wrap:wrap;">
            <input id="fc-q" placeholder="Search client, project, location..." value="${esc(state.filters.clientQuery)}" style="width:200px;">
            <select id="fc-y" style="width:auto;"><option value="All" ${state.filters.clientYear === "All" ? "selected" : ""}>All Years</option>${years.map((y) => `<option ${state.filters.clientYear === y ? "selected" : ""}>${y}</option>`).join("")}</select>
            <select id="fc-p" style="width:auto;"><option value="All">All Payments</option><option ${state.filters.clientPay === "Paid" ? "selected" : ""}>Paid</option><option ${state.filters.clientPay === "Advance" ? "selected" : ""}>Advance</option><option ${state.filters.clientPay === "Pending" ? "selected" : ""}>Pending</option></select>
            <button id="add-shoot-btn" class="btn btn-primary btn-sm">+ Add Shoot</button>
            <button id="export-clients-csv" class="btn btn-dark btn-sm">Export CSV</button>
            <button id="print-clients-btn" class="btn btn-ghost btn-sm">Print Report</button>
          </div>
        </div>
        <div class="tabs no-print" style="margin-bottom:14px;">
          <button class="tab-btn ${state.filters.clientMonth === "All" ? "active" : ""}" data-cmonth="All">All</button>
          ${MONTHS_SHORT.map((m, i) => `<button class="tab-btn ${Number(state.filters.clientMonth) === i + 1 ? "active" : ""}" data-cmonth="${i + 1}">${m}</button>`).join("")}
        </div>
        ${state.filters.copyTargetId ? `
          <div class="card no-print" style="background:#FFFBEB;border:1px solid #F59E0B;padding:14px;margin-bottom:14px;">
            <div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between;">
              <b>Copy Client to Target Month &amp; Year:</b>
              <div style="display:flex;gap:8px;align-items:center;">
                <select id="copy-tgt-m" style="width:auto;">${MONTHS.map((m, i) => `<option value="${i + 1}">${m}</option>`).join("")}</select>
                <select id="copy-tgt-y" style="width:auto;">${years.map((y) => `<option>${y}</option>`).join("")}</select>
                <button id="confirm-paste-btn" class="btn btn-primary btn-sm">Paste Client</button>
                <button id="cancel-paste-btn" class="btn btn-ghost btn-sm">Cancel</button>
              </div>
            </div>
          </div>
        ` : ""}
        <div class="table-wrap">
          <table>
            <thead><tr><th>#</th><th>Month / Year</th><th>Client Name</th><th>Project / Shoot</th><th>Shoot Date</th><th>Booking Date</th><th>Location</th><th>Deliverables</th><th>Fee (₹)</th><th>Advance (₹)</th><th>Pending (₹)</th><th>Payment Status</th><th>Work Status</th><th>Client Bill PDF</th><th>Notes</th><th class="no-print">Actions</th></tr></thead>
            <tbody>
              ${rows.map((c, idx) => `
                <tr>
                  <td>${idx + 1}</td>
                  <td style="white-space:nowrap;">
                    <select class="c-inl" data-id="${c.id}" data-f="shoot_month" style="width:auto;padding:4px 6px;font-size:11.5px;">${MONTHS_SHORT.map((m, i) => `<option value="${i + 1}" ${c.shoot_month === i + 1 ? "selected" : ""}>${m}</option>`).join("")}</select>
                    <input class="c-inl mono" data-id="${c.id}" data-f="shoot_year" type="number" value="${c.shoot_year}" style="width:64px;padding:4px 6px;font-size:11.5px;">
                  </td>
                  <td><input class="c-inl" data-id="${c.id}" data-f="client_name" value="${esc(c.client_name)}" style="min-width:140px;padding:5px 7px;"></td>
                  <td><input class="c-inl" data-id="${c.id}" data-f="project_shoot" value="${esc(c.project_shoot)}" style="min-width:130px;padding:5px 7px;"></td>
                  <td><input class="c-inl mono" data-id="${c.id}" data-f="shoot_date" type="date" value="${esc(c.shoot_date || "")}" style="width:130px;padding:4px 6px;"></td>
                  <td><input class="c-inl mono" data-id="${c.id}" data-f="booking_date" type="date" value="${esc(c.booking_date || "")}" style="width:130px;padding:4px 6px;"></td>
                  <td><input class="c-inl" data-id="${c.id}" data-f="location" value="${esc(c.location)}" style="min-width:110px;padding:5px 7px;"></td>
                  <td><input class="c-inl" data-id="${c.id}" data-f="deliverables" value="${esc(c.deliverables)}" style="min-width:120px;padding:5px 7px;"></td>
                  <td><input class="c-inl ${state.hideAmounts ? "amt-blur-inp" : ""}" data-id="${c.id}" data-f="fee" type="number" value="${c.fee}" style="width:85px;padding:5px 7px;"></td>
                  <td><input class="c-inl ${state.hideAmounts ? "amt-blur-inp" : ""}" data-id="${c.id}" data-f="advance" type="number" value="${c.advance}" style="width:85px;padding:5px 7px;"></td>
                  <td><b>${privInr(rowPending(c))}</b></td>
                  <td>
                    <select class="c-inl pill ${c.payment_status === "Paid" ? "pill-paid" : c.payment_status === "Advance" ? "pill-advance" : "pill-pending"}" data-id="${c.id}" data-f="payment_status" style="width:auto;padding:5px 8px;">
                      ${["Paid", "Advance", "Pending"].map((s) => `<option ${c.payment_status === s ? "selected" : ""}>${s}</option>`).join("")}
                    </select>
                  </td>
                  <td>
                    <select class="c-inl" data-id="${c.id}" data-f="shoot_status" style="width:auto;padding:5px 8px;">
                      ${["Scheduled", "Shot Done", "In Edit", "Delivered"].map((s) => `<option ${c.shoot_status === s ? "selected" : ""}>${s}</option>`).join("")}
                    </select>
                  </td>
                  <td>
                    ${c.bill_pdf_stored ? `<a class="btn btn-dark btn-sm" href="/api/clients/${c.id}/bill?token=${encodeURIComponent(state.token)}" target="_blank">View PDF</a>` : ""}
                    <label class="btn btn-ghost btn-sm no-print" style="cursor:pointer;">Attach<input type="file" accept="application/pdf,.pdf" class="bill-upload-inp hidden" data-id="${c.id}"></label>
                  </td>
                  <td><input class="c-inl" data-id="${c.id}" data-f="notes" value="${esc(c.notes)}" style="min-width:120px;padding:5px 7px;"></td>
                  <td class="no-print" style="white-space:nowrap;">
                    ${c.payment_status !== "Paid" ? `<button class="btn btn-sm wa-remind-btn" data-id="${c.id}" style="background:#16A34A;color:#fff;">WA Remind</button>` : ""}
                    <button class="btn btn-ghost btn-sm copy-next-btn" data-id="${c.id}">Copy</button>
                    <button class="btn btn-danger btn-sm del-client-btn" data-id="${c.id}">Del</button>
                  </td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
      </div>

      <div class="card no-print">
        <div class="card-head">
          <h3>Monthly Revenue vs. Collected Overview</h3>
          <span class="muted">Visual Studio Cashflow (${state.hideAmounts ? "Privacy Blur Active" : "Live ₹"})</span>
        </div>
        <div style="${state.hideAmounts ? "filter:blur(7px);transition:filter .2s;" : ""}" onmouseover="this.style.filter='none'" onmouseout="this.style.filter='${state.hideAmounts ? "blur(7px)" : "none"}'">
          ${(() => {
            const keys = [...new Set(state.clients.map((c) => `${c.shoot_year}-${String(c.shoot_month).padStart(2, "0")}`))].sort();
            const bars = keys.map((k) => {
              const [y, m] = k.split("-").map(Number);
              const list = state.clients.filter((c) => c.shoot_year === y && c.shoot_month === m);
              return {
                label: `${MONTHS_SHORT[m - 1]} ${y}`,
                bill: list.reduce((s, c) => s + Number(c.fee || 0), 0),
                coll: list.reduce((s, c) => s + rowCollected(c), 0),
              };
            });
            const maxVal = Math.max(1, ...bars.map((b) => b.bill));
            return `
              <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:12px;align-items:end;padding-top:10px;">
                ${bars.map((b) => `
                  <div style="background:#FAF8F5;border:1px solid var(--border);border-radius:14px;padding:12px;">
                    <div style="display:flex;align-items:flex-end;gap:6px;height:90px;margin-bottom:8px;">
                      <div title="Billing: ${inr(b.bill)}" style="flex:1;background:#141210;border-radius:6px 6px 0 0;height:${Math.max(8, Math.round((b.bill / maxVal) * 86))}px;"></div>
                      <div title="Collected: ${inr(b.coll)}" style="flex:1;background:#16A34A;border-radius:6px 6px 0 0;height:${Math.max(4, Math.round((b.coll / maxVal) * 86))}px;"></div>
                    </div>
                    <div class="mono" style="font-size:11px;font-weight:700;">${b.label}</div>
                    <div class="muted" style="font-size:11px;">Bill: ${inr(b.bill)}</div>
                    <div style="font-size:11px;color:var(--ok);font-weight:600;">Coll: ${inr(b.coll)}</div>
                  </div>
                `).join("")}
              </div>
            `;
          })()}
        </div>
      </div>

      ${advBookingsHtml}

      <div class="card no-print">
        <div class="card-head">
          <h3>2-Month Income Comparison Calculator</h3>
          <button id="cmp-reset" class="btn btn-ghost btn-sm">Reset</button>
        </div>
        <div class="form-grid">
          <div class="field"><label>Month 1 + Year 1</label><select id="cmp-a">${years.flatMap((y) => MONTHS.map((m, i) => `<option value="${i + 1}-${y}" ${state.filters.cmpA === `${i + 1}-${y}` ? "selected" : ""}>${m} ${y}</option>`)).join("")}</select></div>
          <div class="field"><label>Month 2 + Year 2</label><select id="cmp-b">${years.flatMap((y) => MONTHS.map((m, i) => `<option value="${i + 1}-${y}" ${state.filters.cmpB === `${i + 1}-${y}` ? "selected" : ""}>${m} ${y}</option>`)).join("")}</select></div>
        </div>
        <div class="kpis" style="margin-top:10px;margin-bottom:0;">
          <div class="kpi-card"><small>${lblA} (Billing / Coll / Pend)</small><b style="font-size:17px;">${privInr(stA.billing)}</b><div class="muted">${privInr(stA.collected)} coll &bull; ${privInr(stA.pending)} pend</div></div>
          <div class="kpi-card"><small>${lblB} (Billing / Coll / Pend)</small><b style="font-size:17px;">${privInr(stB.billing)}</b><div class="muted">${privInr(stB.collected)} coll &bull; ${privInr(stB.pending)} pend</div></div>
          <div class="kpi-card"><small>Combined 2-Month Total</small><b style="font-size:19px;color:var(--ok);">${privInr(stA.billing + stB.billing)}</b><div class="muted">${privInr(stA.collected + stB.collected)} coll &bull; ${privInr(stA.pending + stB.pending)} pend</div></div>
        </div>
      </div>
    `;
  }

  function buildWaUrl(lead) {
    const digits = String(lead.whatsapp || "").replace(/\D/g, "");
    const clean = digits.length === 10 ? `91${digits}` : digits;
    const person = (lead.contact_person || "").trim() || (lead.firm_name || "Sir/Madam").trim();
    const msg = String(state.lead_template || "")
      .replace(/\{name\}/gi, person)
      .replace(/\{firm\}/gi, lead.firm_name || "")
      .replace(/\{area\}/gi, lead.area || "your area");
    return clean ? `https://wa.me/${clean}?text=${encodeURIComponent(msg)}` : "#";
  }

  function renderClientFolders() {
    const folders = state.folders;
    const activeId = state.filters.selectedFolderId || (folders[0] && folders[0].id);
    const activeFolder = folders.find((f) => f.id === activeId);
    const works = state.folder_works.filter((w) => {
      if (w.folder_id !== activeId) return false;
      if (state.filters.folderMonth !== "All" && w.work_month !== Number(state.filters.folderMonth)) return false;
      if (state.filters.folderYear !== "All" && String(w.work_year) !== state.filters.folderYear) return false;
      return true;
    });
    const todayISO = new Date().toISOString().slice(0, 10);

    return `
      <div class="card no-print">
        <div class="card-head">
          <div>
            <h3>Client Folders &amp; Work Profiles (${folders.length})</h3>
            <div class="muted">Select a client or category folder to manage monthly work samples &amp; export client-ready sheets</div>
          </div>
          <form id="new-folder-form" style="display:flex;gap:8px;flex-wrap:wrap;">
            <input id="nf-name" placeholder="New folder name..." required style="width:190px;">
            <input id="nf-sub" placeholder="Subtitle (optional)" style="width:160px;">
            <button type="submit" class="btn btn-primary btn-sm">+ New Folder</button>
          </form>
        </div>
        <div class="form-grid" style="grid-template-columns:repeat(auto-fit,minmax(210px,1fr));">
          ${folders.map((f) => {
            const cnt = state.folder_works.filter((w) => w.folder_id === f.id).length;
            const isSel = f.id === activeId;
            return `
              <div class="folder-card" data-fid="${f.id}" style="cursor:pointer;padding:14px 16px;border-radius:16px;border:${isSel ? "2px solid var(--accent)" : "1px solid var(--border)"};background:${isSel ? "#FFF5F5" : "#fff"};">
                <div style="display:flex;justify-content:space-between;align-items:center;">
                  <b style="font-size:14px;">${esc(f.name)}</b>
                  <span class="pill ${isSel ? "pill-assigned" : "pill-editing"}">${cnt}</span>
                </div>
                <div class="muted" style="margin-top:4px;">${esc(f.subtitle || "Client Work Sheet")}</div>
              </div>
            `;
          }).join("")}
        </div>
      </div>

      ${activeFolder ? `
        <div class="card">
          <div class="card-head">
            <div>
              <h3>${esc(activeFolder.name)} — Monthly Work Sheet</h3>
              <div class="muted">${esc(activeFolder.subtitle || "")} &bull; ${works.length} work entries</div>
            </div>
            <div class="no-print" style="display:flex;gap:8px;flex-wrap:wrap;">
              <select id="ff-m" style="width:auto;"><option value="All">All Months</option>${MONTHS.map((m, i) => `<option value="${i + 1}" ${Number(state.filters.folderMonth) === i + 1 ? "selected" : ""}>${m}</option>`).join("")}</select>
              <select id="ff-y" style="width:auto;"><option value="All">All Years</option><option ${state.filters.folderYear === "2026" ? "selected" : ""}>2026</option><option ${state.filters.folderYear === "2027" ? "selected" : ""}>2027</option></select>
              <button id="export-folder-csv" class="btn btn-dark btn-sm">Download Sheet (CSV)</button>
              <button id="print-folder-btn" class="btn btn-ghost btn-sm">Print / PDF</button>
            </div>
          </div>

          <form id="add-folder-work-form" class="no-print" style="margin-bottom:16px;padding-bottom:14px;border-bottom:1px solid var(--border);">
            <div class="form-grid">
              <div class="field"><label>Date</label><input id="fw-date" type="date" value="${todayISO}" required></div>
              <div class="field"><label>Work / Video Title</label><input id="fw-title" placeholder="e.g. Site Walkthrough Reel 1" required></div>
              <div class="field"><label>Deliverable</label><input id="fw-deliv" placeholder="e.g. 4K Reel + Stills"></div>
              <div class="field"><label>Work Sample / Drive Link</label><input id="fw-url" placeholder="https://drive.google.com/..."></div>
              <div class="field"><label>Status</label><select id="fw-st"><option>In Progress</option><option>Pending</option><option>Completed</option><option>Delivered</option></select></div>
              <div class="field"><label>Notes</label><input id="fw-notes" placeholder="Optional note"></div>
            </div>
            <button type="submit" class="btn btn-primary btn-sm">+ Add Work Sample</button>
          </form>

          <div class="table-wrap">
            <table>
              <thead><tr><th>#</th><th>Date (DD/MM/YYYY)</th><th>Work / Video Title</th><th>Deliverable</th><th>Work Sample Link</th><th>Status</th><th>Notes</th><th class="no-print">Action</th></tr></thead>
              <tbody>
                ${works.length ? works.map((w, idx) => `
                  <tr>
                    <td>${idx + 1}</td>
                    <td><input class="fw-inl mono" data-id="${w.id}" data-f="work_date" type="date" value="${esc(w.work_date)}" style="width:130px;padding:4px 6px;"></td>
                    <td><input class="fw-inl" data-id="${w.id}" data-f="title" value="${esc(w.title)}" style="min-width:170px;padding:5px 7px;font-weight:600;"></td>
                    <td><input class="fw-inl" data-id="${w.id}" data-f="deliverable" value="${esc(w.deliverable)}" style="min-width:120px;padding:5px 7px;"></td>
                    <td style="white-space:nowrap;">
                      <div style="display:flex;gap:6px;align-items:center;">
                        <input class="fw-inl" data-id="${w.id}" data-f="sample_url" value="${esc(w.sample_url)}" placeholder="https://..." style="width:140px;padding:5px 7px;">
                        ${w.sample_url ? `<a class="btn btn-dark btn-sm" href="${esc(w.sample_url)}" target="_blank" rel="noopener">Open</a>` : ""}
                      </div>
                    </td>
                    <td>
                      <select class="fw-inl" data-id="${w.id}" data-f="status" style="width:auto;padding:5px 8px;">
                        ${["Pending", "In Progress", "Completed", "Delivered"].map((s) => `<option ${w.status === s ? "selected" : ""}>${s}</option>`).join("")}
                      </select>
                    </td>
                    <td><input class="fw-inl" data-id="${w.id}" data-f="notes" value="${esc(w.notes)}" style="min-width:120px;padding:5px 7px;"></td>
                    <td class="no-print"><button class="btn btn-danger btn-sm del-fw-btn" data-id="${w.id}">Del</button></td>
                  </tr>
                `).join("") : `<tr><td colspan="8" class="muted">No work entries in this folder yet.</td></tr>`}
              </tbody>
            </table>
          </div>
        </div>
      ` : ""}
    `;
  }

  function renderLeads() {
    const q = state.filters.leadQuery.toLowerCase();
    const rows = state.leads.filter((l) => {
      if (state.filters.leadStatus !== "All" && l.status !== state.filters.leadStatus) return false;
      if (q && !`${l.firm_name} ${l.contact_person} ${l.area} ${l.whatsapp} ${l.instagram} ${l.website_details} ${l.notes}`.toLowerCase().includes(q)) return false;
      return true;
    });
    const contacted = state.leads.filter((l) => l.status === "Contacted").length;
    const interested = state.leads.filter((l) => l.status === "Interested" || l.status === "Converted").length;

    return `
      <div class="kpis">
        <div class="kpi-card"><small>Total Leads</small><b>${state.leads.length}</b></div>
        <div class="kpi-card"><small>New Leads</small><b>${state.leads.filter((l) => l.status === "New Lead").length}</b></div>
        <div class="kpi-card"><small>Contacted</small><b style="color:var(--info);">${contacted}</b></div>
        <div class="kpi-card"><small>Interested / Converted</small><b style="color:var(--ok);">${interested}</b></div>
      </div>

      <div class="card">
        <div class="card-head">
          <div>
            <h3>Auto-Message WhatsApp Pitch Template</h3>
            <div class="muted">Use <code>{name}</code>, <code>{firm}</code>, <code>{area}</code> — pre-fills automatically when you click any WhatsApp button</div>
          </div>
          <button id="save-lead-tpl-btn" class="btn btn-primary btn-sm">Save Template</button>
        </div>
        <textarea id="lead-tpl-inp" rows="2">${esc(state.lead_template)}</textarea>
      </div>

      <div class="card">
        <div class="card-head">
          <h3>Client Leads &amp; Outreach (${rows.length})</h3>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <input id="fl-q" placeholder="Search firm, area, number..." value="${esc(state.filters.leadQuery)}" style="width:200px;">
            <select id="fl-s" style="width:auto;">
              <option value="All">All Statuses</option>
              ${["New Lead", "Contacted", "Interested", "Follow Up", "Converted"].map((s) => `<option ${state.filters.leadStatus === s ? "selected" : ""}>${s}</option>`).join("")}
            </select>
            <button id="add-lead-btn" class="btn btn-primary btn-sm">+ Add Lead</button>
            <button id="export-leads-csv" class="btn btn-dark btn-sm">Export CSV</button>
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>#</th><th>Firm / Agency Name</th><th>Contact Person</th><th>Area / Address</th><th>WhatsApp (Click to Chat)</th><th>Instagram</th><th>Website / Details</th><th>Status</th><th>Notes</th><th>Action</th></tr></thead>
            <tbody>
              ${rows.map((l, idx) => {
                const waUrl = buildWaUrl(l);
                const igVal = (l.instagram || "").trim();
                const igHref = igVal ? (igVal.startsWith("http") ? igVal : `https://instagram.com/${igVal.replace(/^@/, "")}`) : "";
                return `
                  <tr>
                    <td>${idx + 1}</td>
                    <td><input class="l-inl" data-id="${l.id}" data-f="firm_name" value="${esc(l.firm_name)}" style="min-width:165px;padding:5px 7px;font-weight:600;"></td>
                    <td><input class="l-inl" data-id="${l.id}" data-f="contact_person" value="${esc(l.contact_person)}" placeholder="—" style="min-width:120px;padding:5px 7px;"></td>
                    <td><input class="l-inl" data-id="${l.id}" data-f="area" value="${esc(l.area)}" style="min-width:125px;padding:5px 7px;"></td>
                    <td style="white-space:nowrap;">
                      <div style="display:flex;gap:6px;align-items:center;">
                        <input class="l-inl mono" data-id="${l.id}" data-f="whatsapp" value="${esc(l.whatsapp)}" style="width:135px;padding:5px 7px;">
                        ${waUrl !== "#" ? `<a class="btn btn-sm" style="background:#16A34A;color:#fff;" href="${waUrl}" target="_blank" rel="noopener">WhatsApp</a>` : ""}
                      </div>
                    </td>
                    <td style="white-space:nowrap;">
                      <div style="display:flex;gap:6px;align-items:center;">
                        <input class="l-inl" data-id="${l.id}" data-f="instagram" value="${esc(l.instagram)}" placeholder="@handle" style="width:115px;padding:5px 7px;">
                        ${igHref ? `<a class="btn btn-ghost btn-sm" href="${esc(igHref)}" target="_blank" rel="noopener">IG</a>` : ""}
                      </div>
                    </td>
                    <td><input class="l-inl" data-id="${l.id}" data-f="website_details" value="${esc(l.website_details)}" placeholder="—" style="min-width:140px;padding:5px 7px;"></td>
                    <td>
                      <select class="l-inl" data-id="${l.id}" data-f="status" style="width:auto;padding:5px 8px;">
                        ${["New Lead", "Contacted", "Interested", "Follow Up", "Converted"].map((s) => `<option ${l.status === s ? "selected" : ""}>${s}</option>`).join("")}
                      </select>
                    </td>
                    <td><input class="l-inl" data-id="${l.id}" data-f="notes" value="${esc(l.notes)}" placeholder="Follow-up note" style="min-width:120px;padding:5px 7px;"></td>
                    <td style="white-space:nowrap;">
                      <button class="btn btn-dark btn-sm convert-lead-btn" data-id="${l.id}">Convert</button>
                      <button class="btn btn-danger btn-sm del-lead-btn" data-id="${l.id}">Del</button>
                    </td>
                  </tr>
                `;
              }).join("")}
            </tbody>
          </table>
        </div>
      </div>

      <div class="card no-print">
        <div class="card-head">
          <h3>Monthly Revenue vs. Collected Overview</h3>
          <span class="muted">Visual Studio Cashflow (${state.hideAmounts ? "Privacy Blur Active" : "Live ₹"})</span>
        </div>
        <div style="${state.hideAmounts ? "filter:blur(7px);transition:filter .2s;" : ""}" onmouseover="this.style.filter='none'" onmouseout="this.style.filter='${state.hideAmounts ? "blur(7px)" : "none"}'">
          ${(() => {
            const keys = [...new Set(state.clients.map((c) => `${c.shoot_year}-${String(c.shoot_month).padStart(2, "0")}`))].sort();
            const bars = keys.map((k) => {
              const [y, m] = k.split("-").map(Number);
              const list = state.clients.filter((c) => c.shoot_year === y && c.shoot_month === m);
              return {
                label: `${MONTHS_SHORT[m - 1]} ${y}`,
                bill: list.reduce((s, c) => s + Number(c.fee || 0), 0),
                coll: list.reduce((s, c) => s + rowCollected(c), 0),
              };
            });
            const maxVal = Math.max(1, ...bars.map((b) => b.bill));
            return `
              <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:12px;align-items:end;padding-top:10px;">
                ${bars.map((b) => `
                  <div style="background:#FAF8F5;border:1px solid var(--border);border-radius:14px;padding:12px;">
                    <div style="display:flex;align-items:flex-end;gap:6px;height:90px;margin-bottom:8px;">
                      <div title="Billing: ${inr(b.bill)}" style="flex:1;background:#141210;border-radius:6px 6px 0 0;height:${Math.max(8, Math.round((b.bill / maxVal) * 86))}px;"></div>
                      <div title="Collected: ${inr(b.coll)}" style="flex:1;background:#16A34A;border-radius:6px 6px 0 0;height:${Math.max(4, Math.round((b.coll / maxVal) * 86))}px;"></div>
                    </div>
                    <div class="mono" style="font-size:11px;font-weight:700;">${b.label}</div>
                    <div class="muted" style="font-size:11px;">Bill: ${inr(b.bill)}</div>
                    <div style="font-size:11px;color:var(--ok);font-weight:600;">Coll: ${inr(b.coll)}</div>
                  </div>
                `).join("")}
              </div>
            `;
          })()}
        </div>
      </div>

      ${advBookingsHtml}

      <div class="card no-print">
        <div class="card-head">
          <h3>2-Month Income Comparison Calculator</h3>
          <button id="cmp-reset" class="btn btn-ghost btn-sm">Reset</button>
        </div>
        <div class="form-grid">
          <div class="field"><label>Month 1 + Year 1</label><select id="cmp-a">${years.flatMap((y) => MONTHS.map((m, i) => `<option value="${i + 1}-${y}" ${state.filters.cmpA === `${i + 1}-${y}` ? "selected" : ""}>${m} ${y}</option>`)).join("")}</select></div>
          <div class="field"><label>Month 2 + Year 2</label><select id="cmp-b">${years.flatMap((y) => MONTHS.map((m, i) => `<option value="${i + 1}-${y}" ${state.filters.cmpB === `${i + 1}-${y}` ? "selected" : ""}>${m} ${y}</option>`)).join("")}</select></div>
        </div>
        <div class="kpis" style="margin-top:10px;margin-bottom:0;">
          <div class="kpi-card"><small>${lblA} (Billing / Coll / Pend)</small><b style="font-size:17px;">${privInr(stA.billing)}</b><div class="muted">${privInr(stA.collected)} coll &bull; ${privInr(stA.pending)} pend</div></div>
          <div class="kpi-card"><small>${lblB} (Billing / Coll / Pend)</small><b style="font-size:17px;">${privInr(stB.billing)}</b><div class="muted">${privInr(stB.collected)} coll &bull; ${privInr(stB.pending)} pend</div></div>
          <div class="kpi-card"><small>Combined 2-Month Total</small><b style="font-size:19px;color:var(--ok);">${privInr(stA.billing + stB.billing)}</b><div class="muted">${privInr(stA.collected + stB.collected)} coll &bull; ${privInr(stA.pending + stB.pending)} pend</div></div>
        </div>
      </div>
    `;
  }

  function renderVault() {
    const items = state.vault.filter((v) => {
      if (state.filters.vaultCat !== "All Packages" && v.category !== state.filters.vaultCat) return false;
      if (state.filters.vaultQuery && !`${v.title} ${v.filename} ${v.category}`.toLowerCase().includes(state.filters.vaultQuery.toLowerCase())) return false;
      return true;
    });
    return `
      <div class="card">
        <div class="card-head"><h3>Upload Package / Quotation PDF</h3></div>
        <form id="vault-upload-form">
          <div class="form-grid">
            <div class="field"><label>Title</label><input id="v-title" placeholder="e.g. Gold Monthly Retainer 2027" required></div>
            <div class="field"><label>Category</label><select id="v-cat">${VAULT_CATS.slice(1).map((c) => `<option>${c}</option>`).join("")}</select></div>
            <div class="field"><label>PDF File</label><input id="v-file" type="file" accept="application/pdf,.pdf" required></div>
          </div>
          <button type="submit" class="btn btn-primary btn-sm">Upload to PDF Vault</button>
        </form>
      </div>
      <div class="card">
        <div class="card-head">
          <h3>Packages &amp; Quotations PDF Vault (${items.length})</h3>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <input id="fv-q" placeholder="Search PDFs..." value="${esc(state.filters.vaultQuery)}" style="width:180px;">
            <select id="fv-cat" style="width:auto;">${VAULT_CATS.map((c) => `<option ${state.filters.vaultCat === c ? "selected" : ""}>${c}</option>`).join("")}</select>
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Title</th><th>Category</th><th>Filename</th><th>Size</th><th>Date</th><th>Actions</th></tr></thead>
            <tbody>
              ${items.length ? items.map((v) => `
                <tr>
                  <td><b>${esc(v.title)}</b></td>
                  <td><span class="pill pill-editing">${esc(v.category)}</span></td>
                  <td class="mono">${esc(v.filename)}</td>
                  <td class="mono">${(Number(v.size_bytes) / 1024).toFixed(1)} KB</td>
                  <td class="mono">${formatINDate(v.created_at)}</td>
                  <td>
                    <a class="btn btn-dark btn-sm" href="/api/vault/${v.id}/download?token=${encodeURIComponent(state.token)}" target="_blank">Download / View</a>
                    <button class="btn btn-danger btn-sm del-vault-btn" data-id="${v.id}">Delete</button>
                  </td>
                </tr>
              `).join("") : `<tr><td colspan="6" class="muted">No PDFs in this category yet.</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>

      <div class="card no-print">
        <div class="card-head">
          <h3>Monthly Revenue vs. Collected Overview</h3>
          <span class="muted">Visual Studio Cashflow (${state.hideAmounts ? "Privacy Blur Active" : "Live ₹"})</span>
        </div>
        <div style="${state.hideAmounts ? "filter:blur(7px);transition:filter .2s;" : ""}" onmouseover="this.style.filter='none'" onmouseout="this.style.filter='${state.hideAmounts ? "blur(7px)" : "none"}'">
          ${(() => {
            const keys = [...new Set(state.clients.map((c) => `${c.shoot_year}-${String(c.shoot_month).padStart(2, "0")}`))].sort();
            const bars = keys.map((k) => {
              const [y, m] = k.split("-").map(Number);
              const list = state.clients.filter((c) => c.shoot_year === y && c.shoot_month === m);
              return {
                label: `${MONTHS_SHORT[m - 1]} ${y}`,
                bill: list.reduce((s, c) => s + Number(c.fee || 0), 0),
                coll: list.reduce((s, c) => s + rowCollected(c), 0),
              };
            });
            const maxVal = Math.max(1, ...bars.map((b) => b.bill));
            return `
              <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:12px;align-items:end;padding-top:10px;">
                ${bars.map((b) => `
                  <div style="background:#FAF8F5;border:1px solid var(--border);border-radius:14px;padding:12px;">
                    <div style="display:flex;align-items:flex-end;gap:6px;height:90px;margin-bottom:8px;">
                      <div title="Billing: ${inr(b.bill)}" style="flex:1;background:#141210;border-radius:6px 6px 0 0;height:${Math.max(8, Math.round((b.bill / maxVal) * 86))}px;"></div>
                      <div title="Collected: ${inr(b.coll)}" style="flex:1;background:#16A34A;border-radius:6px 6px 0 0;height:${Math.max(4, Math.round((b.coll / maxVal) * 86))}px;"></div>
                    </div>
                    <div class="mono" style="font-size:11px;font-weight:700;">${b.label}</div>
                    <div class="muted" style="font-size:11px;">Bill: ${inr(b.bill)}</div>
                    <div style="font-size:11px;color:var(--ok);font-weight:600;">Coll: ${inr(b.coll)}</div>
                  </div>
                `).join("")}
              </div>
            `;
          })()}
        </div>
      </div>

      ${advBookingsHtml}

      <div class="card no-print">
        <div class="card-head">
          <h3>2-Month Income Comparison Calculator</h3>
          <button id="cmp-reset" class="btn btn-ghost btn-sm">Reset</button>
        </div>
        <div class="form-grid">
          <div class="field"><label>Month 1 + Year 1</label><select id="cmp-a">${years.flatMap((y) => MONTHS.map((m, i) => `<option value="${i + 1}-${y}" ${state.filters.cmpA === `${i + 1}-${y}` ? "selected" : ""}>${m} ${y}</option>`)).join("")}</select></div>
          <div class="field"><label>Month 2 + Year 2</label><select id="cmp-b">${years.flatMap((y) => MONTHS.map((m, i) => `<option value="${i + 1}-${y}" ${state.filters.cmpB === `${i + 1}-${y}` ? "selected" : ""}>${m} ${y}</option>`)).join("")}</select></div>
        </div>
        <div class="kpis" style="margin-top:10px;margin-bottom:0;">
          <div class="kpi-card"><small>${lblA} (Billing / Coll / Pend)</small><b style="font-size:17px;">${privInr(stA.billing)}</b><div class="muted">${privInr(stA.collected)} coll &bull; ${privInr(stA.pending)} pend</div></div>
          <div class="kpi-card"><small>${lblB} (Billing / Coll / Pend)</small><b style="font-size:17px;">${privInr(stB.billing)}</b><div class="muted">${privInr(stB.collected)} coll &bull; ${privInr(stB.pending)} pend</div></div>
          <div class="kpi-card"><small>Combined 2-Month Total</small><b style="font-size:19px;color:var(--ok);">${privInr(stA.billing + stB.billing)}</b><div class="muted">${privInr(stA.collected + stB.collected)} coll &bull; ${privInr(stA.pending + stB.pending)} pend</div></div>
        </div>
      </div>
    `;
  }

  function renderCredentials() {
    return `
      <div class="card">
        <div class="card-head"><h3>Issue Editor or Admin Manager Login</h3></div>
        <form id="cred-form">
          <div class="form-grid">
            <div class="field"><label>Full Name</label><input id="cr-name" required></div>
            <div class="field"><label>Role</label><select id="cr-role"><option value="editor">Video Editor</option><option value="admin_manager">Admin Manager</option></select></div>
            <div class="field"><label>Specialty / Title</label><input id="cr-spec"></div>
            <div class="field"><label>Password (auto if blank)</label><input id="cr-pass"></div>
          </div>
          <button type="submit" class="btn btn-primary btn-sm">Issue Credentials</button>
          <div id="cr-out" class="muted" style="margin-top:8px;"></div>
        </form>
      </div>
      <div class="card">
        <div class="card-head"><h3>All Studio Accounts</h3></div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>ID</th><th>Name</th><th>Password</th><th>Role</th><th>Specialty</th><th>Status</th><th>Actions</th></tr></thead>
            <tbody>
              ${state.users.map((u) => `
                <tr>
                  <td class="mono"><b>${esc(u.id)}</b></td>
                  <td><b>${esc(u.name)}</b></td>
                  <td class="mono"><b>${esc(u.display_passcode || "—")}</b></td>
                  <td><span class="role-badge ${esc(u.role)}">${esc(u.role)}</span></td>
                  <td>${esc(u.specialty)}</td>
                  <td>${u.active ? pill("Received").replace("Received", "Active") : pill("Pending").replace("Pending", "Suspended")}</td>
                  <td>
                    ${u.id !== state.user.id ? `
                      <button class="btn btn-ghost btn-sm toggle-cred-btn" data-id="${esc(u.id)}" data-active="${u.active}">${u.active ? "Suspend" : "Activate"}</button>
                      <button class="btn btn-ghost btn-sm reset-cred-btn" data-id="${esc(u.id)}">Reset Password</button>
                      <button class="btn btn-danger btn-sm del-cred-btn" data-id="${esc(u.id)}">Remove</button>
                    ` : `<span class="muted">You</span>`}
                  </td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
      </div>

      <div class="card no-print">
        <div class="card-head">
          <h3>Monthly Revenue vs. Collected Overview</h3>
          <span class="muted">Visual Studio Cashflow (${state.hideAmounts ? "Privacy Blur Active" : "Live ₹"})</span>
        </div>
        <div style="${state.hideAmounts ? "filter:blur(7px);transition:filter .2s;" : ""}" onmouseover="this.style.filter='none'" onmouseout="this.style.filter='${state.hideAmounts ? "blur(7px)" : "none"}'">
          ${(() => {
            const keys = [...new Set(state.clients.map((c) => `${c.shoot_year}-${String(c.shoot_month).padStart(2, "0")}`))].sort();
            const bars = keys.map((k) => {
              const [y, m] = k.split("-").map(Number);
              const list = state.clients.filter((c) => c.shoot_year === y && c.shoot_month === m);
              return {
                label: `${MONTHS_SHORT[m - 1]} ${y}`,
                bill: list.reduce((s, c) => s + Number(c.fee || 0), 0),
                coll: list.reduce((s, c) => s + rowCollected(c), 0),
              };
            });
            const maxVal = Math.max(1, ...bars.map((b) => b.bill));
            return `
              <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:12px;align-items:end;padding-top:10px;">
                ${bars.map((b) => `
                  <div style="background:#FAF8F5;border:1px solid var(--border);border-radius:14px;padding:12px;">
                    <div style="display:flex;align-items:flex-end;gap:6px;height:90px;margin-bottom:8px;">
                      <div title="Billing: ${inr(b.bill)}" style="flex:1;background:#141210;border-radius:6px 6px 0 0;height:${Math.max(8, Math.round((b.bill / maxVal) * 86))}px;"></div>
                      <div title="Collected: ${inr(b.coll)}" style="flex:1;background:#16A34A;border-radius:6px 6px 0 0;height:${Math.max(4, Math.round((b.coll / maxVal) * 86))}px;"></div>
                    </div>
                    <div class="mono" style="font-size:11px;font-weight:700;">${b.label}</div>
                    <div class="muted" style="font-size:11px;">Bill: ${inr(b.bill)}</div>
                    <div style="font-size:11px;color:var(--ok);font-weight:600;">Coll: ${inr(b.coll)}</div>
                  </div>
                `).join("")}
              </div>
            `;
          })()}
        </div>
      </div>

      ${advBookingsHtml}

      <div class="card no-print">
        <div class="card-head">
          <h3>2-Month Income Comparison Calculator</h3>
          <button id="cmp-reset" class="btn btn-ghost btn-sm">Reset</button>
        </div>
        <div class="form-grid">
          <div class="field"><label>Month 1 + Year 1</label><select id="cmp-a">${years.flatMap((y) => MONTHS.map((m, i) => `<option value="${i + 1}-${y}" ${state.filters.cmpA === `${i + 1}-${y}` ? "selected" : ""}>${m} ${y}</option>`)).join("")}</select></div>
          <div class="field"><label>Month 2 + Year 2</label><select id="cmp-b">${years.flatMap((y) => MONTHS.map((m, i) => `<option value="${i + 1}-${y}" ${state.filters.cmpB === `${i + 1}-${y}` ? "selected" : ""}>${m} ${y}</option>`)).join("")}</select></div>
        </div>
        <div class="kpis" style="margin-top:10px;margin-bottom:0;">
          <div class="kpi-card"><small>${lblA} (Billing / Coll / Pend)</small><b style="font-size:17px;">${privInr(stA.billing)}</b><div class="muted">${privInr(stA.collected)} coll &bull; ${privInr(stA.pending)} pend</div></div>
          <div class="kpi-card"><small>${lblB} (Billing / Coll / Pend)</small><b style="font-size:17px;">${privInr(stB.billing)}</b><div class="muted">${privInr(stB.collected)} coll &bull; ${privInr(stB.pending)} pend</div></div>
          <div class="kpi-card"><small>Combined 2-Month Total</small><b style="font-size:19px;color:var(--ok);">${privInr(stA.billing + stB.billing)}</b><div class="muted">${privInr(stA.collected + stB.collected)} coll &bull; ${privInr(stA.pending + stB.pending)} pend</div></div>
        </div>
      </div>
    `;
  }

  function renderCalendar() {
    const m = state.filters.calMonth;
    const y = state.filters.calYear;
    const firstDay = new Date(y, m - 1, 1).getDay();
    const daysInMonth = new Date(y, m, 0).getDate();
    const todayISO = new Date().toISOString().slice(0, 10);
    const isAdmin = state.user.role === "main_admin";

    const cells = [];
    for (let i = 0; i < firstDay; i++) cells.push(`<div></div>`);
    for (let d = 1; d <= daysInMonth; d++) {
      const iso = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      const dayShoots = isAdmin ? state.clients.filter((c) => c.shoot_date === iso) : [];
      const dayEdits = state.tasks.filter((t) => t.work_date === iso);
      cells.push(`
        <div class="cal-cell ${iso === todayISO ? "today" : ""}">
          <div class="cal-day">${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}</div>
          ${dayShoots.map((c) => `<div class="cal-ev ${c.payment_status === "Advance" ? "adv" : "shoot"}" title="${esc(c.client_name)} — ${esc(c.project_shoot)}">🎬 ${esc(c.client_name)}</div>`).join("")}
          ${dayEdits.map((t) => `<div class="cal-ev edit" title="${esc(t.work_title)} (${esc(t.status)})">✂️ ${esc(t.work_title)}</div>`).join("")}
        </div>
      `);
    }

    return `
      <div class="card">
        <div class="card-head">
          <div>
            <h3>Studio Production Calendar — ${MONTHS[m - 1]} ${y}</h3>
            <div class="muted">Live view of scheduled shoots (red/amber) and video edit deadlines (blue)</div>
          </div>
          <div style="display:flex;gap:8px;">
            <button id="cal-prev-btn" class="btn btn-ghost btn-sm">&larr; Prev</button>
            <button id="cal-today-btn" class="btn btn-dark btn-sm">Today</button>
            <button id="cal-next-btn" class="btn btn-ghost btn-sm">Next &rarr;</button>
          </div>
        </div>
        <div style="overflow-x:auto;">
          <div class="cal-grid" style="min-width:780px;">
            ${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => `<div class="cal-head">${d}</div>`).join("")}
            ${cells.join("")}
          </div>
        </div>
      </div>
    `;
  }

  function renderCmdPalette() {
    if (!state.cmdOpen) return "";
    const isAdmin = state.user.role === "main_admin";
    const cmds = [
      ...(isAdmin ? [
        { label: "Go to Home Dashboard", k: "Home", run: () => { state.tab = "home"; state.showSalary = false; } },
        { label: "Go to Client & Shoots Sheet", k: "Clients", run: () => { state.tab = "clients"; state.showSalary = false; } },
        { label: "Go to Client Folders", k: "Folders", run: () => { state.tab = "folders"; state.showSalary = false; } },
        { label: "Go to Client Leads & Outreach", k: "Leads", run: () => { state.tab = "leads"; state.showSalary = false; } },
        { label: "Go to Security & Passwords Vault", k: "Security", run: () => { state.tab = "security"; state.showSalary = false; } },
        { label: "Go to Packages & Quotations PDF Vault", k: "PDF Vault", run: () => { state.tab = "vault"; state.showSalary = false; } },
        { label: "Go to Logins & Credentials", k: "Logins", run: () => { state.tab = "credentials"; state.showSalary = false; } },
        { label: state.hideAmounts ? "Reveal All Amounts (Privacy Off)" : "Hide All Amounts (Privacy On)", k: "Eye Toggle", run: () => { state.hideAmounts = !state.hideAmounts; } },
        { label: "Open Focus AI Assistant", k: "AI", run: () => { state.drawer = "focus_ai"; } },
        { label: "Open Backup / Restore JSON", k: "Backup", run: () => { state.drawer = "backup"; } },
      ] : []),
      { label: "Go to Studio Calendar", k: "Calendar", run: () => { state.tab = "calendar"; state.showSalary = false; } },
      { label: "Go to Editors & Assignments", k: "Edits", run: () => { state.tab = "editors_work"; state.showSalary = false; } },
      { label: "Open Monthly Salary Payouts", k: "Salary", run: () => { state.showSalary = true; } },
    ];
    const q = state.cmdQuery.toLowerCase();
    const filtered = cmds.filter((c) => !q || `${c.label} ${c.k}`.toLowerCase().includes(q));
    return `
      <div class="cmd-backdrop" id="cmd-bg">
        <div class="cmd-box">
          <input id="cmd-inp" placeholder="Type a command or jump to any section..." value="${esc(state.cmdQuery)}" autofocus>
          <div class="cmd-list">
            ${filtered.map((c, idx) => `<div class="cmd-item" data-cidx="${idx}"><span>${esc(c.label)}</span><span class="mono muted">${esc(c.k)}</span></div>`).join("")}
          </div>
        </div>
      </div>
    `;
  }

  function renderSecurityVault() {
    const cats = ["All", "Website", "Software", "Domain & Email", "Client Info", "AI & Tools", "Other"];
    const q = state.filters.securityQuery.toLowerCase();
    const rows = state.security_vault.filter((s) => {
      if (state.filters.securityCat !== "All" && s.category !== state.filters.securityCat) return false;
      if (q && !`${s.title} ${s.category} ${s.email_username} ${s.phone_number} ${s.domain_tool} ${s.notes}`.toLowerCase().includes(q)) return false;
      return true;
    });
    return `
      <div class="card">
        <div class="card-head">
          <div>
            <h3>Security &amp; Passwords Vault (Super Admin Only)</h3>
            <div class="muted">Store website passwords, domain emails, phone numbers, AI tools used &amp; confidential client info</div>
          </div>
        </div>
        <form id="sec-add-form">
          <div class="form-grid">
            <div class="field"><label>Title / Service</label><input id="sec-title" placeholder="e.g. GoDaddy Domain / Focus Website" required></div>
            <div class="field"><label>Category</label><select id="sec-cat">${cats.slice(1).map((c) => `<option>${c}</option>`).join("")}</select></div>
            <div class="field"><label>Email / Username</label><input id="sec-email" placeholder="focuscinema@gmail.com"></div>
            <div class="field"><label>Password / Secret</label><input id="sec-pass" placeholder="Secret password"></div>
            <div class="field"><label>Call / Phone Number</label><input id="sec-phone" placeholder="+91 ..."></div>
            <div class="field"><label>Domain / URL / AI Used</label><input id="sec-dom" placeholder="e.g. focuscinemaa.com / Gemini"></div>
          </div>
          <div class="field"><label>Notes</label><input id="sec-notes" placeholder="Recovery details, hosting notes..."></div>
          <button type="submit" class="btn btn-primary btn-sm">+ Save to Security Vault</button>
        </form>
      </div>

      <div class="card">
        <div class="card-head">
          <h3>Saved Credentials &amp; Domain Records (${rows.length})</h3>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <input id="fs-q" placeholder="Search secrets..." value="${esc(state.filters.securityQuery)}" style="width:180px;">
            <select id="fs-cat" style="width:auto;">${cats.map((c) => `<option ${state.filters.securityCat === c ? "selected" : ""}>${c}</option>`).join("")}</select>
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>#</th><th>Title</th><th>Category</th><th>Email / ID</th><th>Password (Hover to Reveal)</th><th>Phone</th><th>Domain / AI Used</th><th>Notes</th><th>Actions</th></tr></thead>
            <tbody>
              ${rows.length ? rows.map((s, idx) => `
                <tr>
                  <td>${idx + 1}</td>
                  <td><b>${esc(s.title)}</b></td>
                  <td><span class="pill pill-editing">${esc(s.category)}</span></td>
                  <td class="mono">${esc(s.email_username || "—")}</td>
                  <td class="mono">
                    <span class="amt-mask" title="Hover to reveal"><span class="amt-fake">••••••••</span><span class="amt-real"><b>${esc(s.secret_password || "—")}</b></span></span>
                  </td>
                  <td class="mono">${esc(s.phone_number || "—")}</td>
                  <td>${esc(s.domain_tool || "—")}</td>
                  <td>${esc(s.notes || "—")}</td>
                  <td style="white-space:nowrap;">
                    <button class="btn btn-ghost btn-sm copy-sec-btn" data-pw="${esc(s.secret_password || "")}">Copy PW</button>
                    <button class="btn btn-danger btn-sm del-sec-btn" data-id="${s.id}">Del</button>
                  </td>
                </tr>
              `).join("") : `<tr><td colspan="9" class="muted">No saved credentials yet. Add your domain, website, or client secrets above.</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  function renderDrawer() {
    if (!state.drawer) return "";
    if (state.drawer === "menu") {
      const navItems = [
        ["home", "Home Dashboard"],
        ["security", "Security & Passwords"],
        ["clients", "Client & Shoots Sheet"],
        ["folders", "Client Folders"],
        ["leads", "Client Leads & Outreach"],
        ["vault", "Packages & Quotations PDF Vault"],
        ["editors_work", "Editors & Assignments"],
        ["credentials", "Logins & Credentials"],
      ];
      return `
        <div class="drawer-backdrop" id="drawer-bg" style="justify-content:flex-start;">
          <div class="drawer-panel" style="max-width:340px;">
            <div class="card-head">
              <h3>Studio Menu</h3>
              <button class="btn btn-ghost btn-sm" id="close-drawer">Close</button>
            </div>
            <div style="display:grid;gap:8px;">
              ${navItems.map(([id, lbl]) => `
                <button class="btn ${state.tab === id && !state.showSalary ? "btn-dark" : "btn-ghost"} menu-nav-btn" data-mtab="${id}" style="justify-content:flex-start;">
                  ${id === "security" ? "🔒 " : ""}${lbl}
                </button>
              `).join("")}
              <button class="btn ${state.showSalary ? "btn-dark" : "btn-ghost"}" id="menu-salary-btn" style="justify-content:flex-start;">Monthly Salary Payouts</button>
              <button class="btn btn-ghost" id="menu-ai-btn" style="justify-content:flex-start;">Focus AI (Full Control)</button>
              <button class="btn btn-ghost" id="menu-backup-btn" style="justify-content:flex-start;">Backup / Restore JSON</button>
            </div>
          </div>
        </div>
      `;
    }
    if (state.drawer === "alerts") {
      return `
        <div class="drawer-backdrop" id="drawer-bg">
          <div class="drawer-panel">
            <div class="card-head">
              <h3>Editor Completion Alerts</h3>
              <button class="btn btn-ghost btn-sm" id="close-drawer">Close</button>
            </div>
            <button id="mark-all-read-btn" class="btn btn-dark btn-sm">Mark All Read</button>
            ${state.alerts.length ? state.alerts.map((a) => `
              <div class="alert-item ${a.is_read ? "" : "unread"}">
                <div style="font-weight:600;">${esc(a.message)}</div>
                <div class="mono muted" style="font-size:11px;margin-top:4px;">${formatINDate(a.created_at)}</div>
              </div>
            `).join("") : `<div class="muted">No alerts yet.</div>`}
          </div>
        </div>
      `;
    }
    if (state.drawer === "focus_ai") {
      return `
        <div class="drawer-backdrop" id="drawer-bg">
          <div class="drawer-panel">
            <div class="card-head">
              <h3>Focus AI Assistant</h3>
              <button class="btn btn-ghost btn-sm" id="close-drawer">Close</button>
            </div>
            <div style="display:flex;gap:8px;align-items:center;">
              <select id="ai-lang" style="width:auto;">
                <option value="en-IN" ${state.aiLang === "en-IN" ? "selected" : ""}>EN-IN (English India)</option>
                <option value="hi-IN" ${state.aiLang === "hi-IN" ? "selected" : ""}>HI-IN (Hindi)</option>
              </select>
              <button id="ai-mic-btn" class="btn btn-primary btn-sm">Speak-to-Work</button>
            </div>
            <div style="flex:1;overflow-y:auto;display:grid;gap:8px;">
              ${state.aiLog.map((m) => `<div class="alert-item" style="background:${m.role === "user" ? "#141210" : "#fff"};color:${m.role === "user" ? "#fff" : "#141210"};">${esc(m.text)}</div>`).join("")}
            </div>
            <form id="ai-cmd-form" style="display:flex;gap:8px;">
              <input id="ai-cmd-inp" placeholder="Type command (e.g. Add client...)" required>
              <button type="submit" class="btn btn-dark btn-sm">Run</button>
            </form>
          </div>
        </div>
      `;
    }
    if (state.drawer === "backup") {
      return `
        <div class="drawer-backdrop" id="drawer-bg">
          <div class="drawer-panel">
            <div class="card-head">
              <h3>JSON Backup &amp; Restore</h3>
              <button class="btn btn-ghost btn-sm" id="close-drawer">Close</button>
            </div>
            <button id="download-backup-btn" class="btn btn-primary">Download JSON Backup</button>
            <div class="field" style="margin-top:14px;">
              <label>Restore from JSON Backup File</label>
              <input id="restore-json-inp" type="file" accept="application/json,.json">
            </div>
          </div>
        </div>
      `;
    }
    return "";
  }

  async function runFocusAI(cmd) {
    state.aiLog.push({ role: "user", text: cmd });
    const lower = cmd.toLowerCase().trim();
    const todayISO = new Date().toISOString().slice(0, 10);
    try {
      if (lower.includes("hide amount")) {
        state.hideAmounts = true;
        state.aiLog.push({ role: "ai", text: "Amounts hidden (hover or click Eye icon to reveal)." });
      } else if (lower.includes("show amount")) {
        state.hideAmounts = false;
        state.aiLog.push({ role: "ai", text: "All amounts are now visible." });
      } else if (lower.startsWith("open home")) {
        state.tab = "home"; state.showSalary = false;
        state.aiLog.push({ role: "ai", text: "Opened Home Dashboard." });
      } else if (lower.startsWith("open security") || lower.startsWith("open password")) {
        state.tab = "security"; state.showSalary = false;
        state.aiLog.push({ role: "ai", text: "Opened Security & Passwords Vault." });
      } else if (lower.startsWith("open folder")) {
        state.tab = "folders"; state.showSalary = false;
        state.aiLog.push({ role: "ai", text: "Opened Client Folders." });
      } else if (lower.startsWith("open lead")) {
        state.tab = "leads"; state.showSalary = false;
        state.aiLog.push({ role: "ai", text: "Opened Client Leads & Outreach." });
      } else if (lower.startsWith("open editor")) {
        state.tab = "editors_work"; state.showSalary = false;
        state.aiLog.push({ role: "ai", text: "Opened Editors & Assignments." });
      } else if (lower.startsWith("open credential") || lower.startsWith("open login")) {
        state.tab = "credentials"; state.showSalary = false;
        state.aiLog.push({ role: "ai", text: "Opened Logins & Credentials." });
      } else if (lower.startsWith("open salary")) {
        state.showSalary = true;
        state.aiLog.push({ role: "ai", text: "Opened Monthly Salary Payouts." });
      } else if (lower.startsWith("open vault")) {
        const cat = VAULT_CATS.find((c) => lower.includes(c.toLowerCase())) || "All Packages";
        state.tab = "vault"; state.showSalary = false; state.filters.vaultCat = cat;
        state.aiLog.push({ role: "ai", text: `Opened Packages & Quotations PDF Vault (${cat}).` });
      } else if (lower.includes("open client")) {
        state.tab = "clients"; state.showSalary = false;
        state.aiLog.push({ role: "ai", text: "Opened Client & Shoots Sheet." });
      } else if (lower.startsWith("add client")) {
        const feeM = cmd.match(/fee\s+(\d+)/i);
        const dateM = cmd.match(/(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{4})/);
        const namePart = cmd.replace(/add client/i, "").replace(/fee\s+\d+/i, "").replace(/shoot\s+\S+/i, "").trim() || "New Client";
        const iso = dateM ? parseINDateToISO(dateM[1]) : todayISO;
        const m = Number(iso.slice(5, 7)) || 12;
        const y = Number(iso.slice(0, 4)) || 2026;
        const res = await api("/api/clients", {
          method: "POST",
          body: { client_name: namePart, fee: feeM ? Number(feeM[1]) : 0, shoot_date: iso, shoot_month: m, shoot_year: y, payment_status: "Pending", shoot_status: "Scheduled" },
        });
        state.clients.unshift(res.client);
        state.aiLog.push({ role: "ai", text: `Added client '${res.client.client_name}' (${inr(res.client.fee)}) on ${formatINDate(iso)}.` });
      } else if (lower.startsWith("update client")) {
        const m = cmd.match(/update client\s+(.+?)\s+(status|payment|fee|advance)\s+(.+)$/i);
        if (!m) throw new Error("Format: Update client <Name> <status|payment|fee|advance> <Value>");
        const target = state.clients.find((c) => c.client_name.toLowerCase().includes(m[1].trim().toLowerCase()));
        if (!target) throw new Error(`Client '${m[1]}' not found.`);
        const fieldMap = { status: "shoot_status", payment: "payment_status", fee: "fee", advance: "advance" };
        const f = fieldMap[m[2].toLowerCase()];
        const val = (f === "fee" || f === "advance") ? Number(m[3].trim()) : m[3].trim();
        const res = await api(`/api/clients/${target.id}`, { method: "PATCH", body: { [f]: val } });
        const idx = state.clients.findIndex((c) => c.id === res.client.id);
        if (idx >= 0) state.clients[idx] = res.client;
        state.aiLog.push({ role: "ai", text: `Updated '${target.client_name}' ${f} -> ${val}.` });
      } else if (lower.startsWith("create folder")) {
        const name = cmd.replace(/create folder/i, "").trim();
        const res = await api("/api/folders", { method: "POST", body: { name } });
        state.folders.push(res.folder);
        state.filters.selectedFolderId = res.folder.id;
        state.aiLog.push({ role: "ai", text: `Created folder '${res.folder.name}'.` });
      } else if (lower.startsWith("add work")) {
        const m = cmd.match(/add work\s+(.+?)\s+to folder\s+(.+)$/i);
        if (!m) throw new Error("Format: Add work <Title> to folder <Folder Name>");
        const folder = state.folders.find((f) => f.name.toLowerCase().includes(m[2].trim().toLowerCase()));
        if (!folder) throw new Error(`Folder '${m[2]}' not found.`);
        const res = await api(`/api/folders/${folder.id}/works`, { method: "POST", body: { title: m[1].trim(), work_date: todayISO } });
        state.folder_works.unshift(res.work);
        state.aiLog.push({ role: "ai", text: `Added '${res.work.title}' to folder '${folder.name}'.` });
      } else if (lower.startsWith("add lead")) {
        const phoneM = cmd.match(/phone\s+([+\d\s-]+)/i);
        const areaM = cmd.match(/area\s+(.+)$/i);
        const firm = cmd.replace(/add lead/i, "").replace(/phone\s+[+\d\s-]+/i, "").replace(/area\s+.+$/i, "").trim() || "New Lead";
        const res = await api("/api/leads", { method: "POST", body: { firm_name: firm, whatsapp: phoneM ? phoneM[1].trim() : "", area: areaM ? areaM[1].trim() : "Vasai" } });
        state.leads.push(res.lead);
        state.aiLog.push({ role: "ai", text: `Added lead '${res.lead.firm_name}'.` });
      } else if (lower.startsWith("set pitch")) {
        const tpl = cmd.replace(/set pitch/i, "").trim();
        const res = await api("/api/leads/template", { method: "PUT", body: { template: tpl } });
        state.lead_template = res.lead_template;
        state.aiLog.push({ role: "ai", text: "Updated WhatsApp Auto-Message pitch template." });
      } else if (lower.startsWith("assign edit")) {
        const m = cmd.match(/assign edit\s+(.+?)\s+to\s+([A-Za-z0-9.\-]+)(?:\s+for\s+(.+))?$/i);
        if (!m) throw new Error("Format: Assign edit <Title> to <Editor Name/ID> for <Client>");
        const work = m[1].trim();
        const edQuery = m[2].trim().toLowerCase();
        const client = (m[3] || "Studio Project").trim();
        const ed = state.editors.find((e) => e.id.toLowerCase() === edQuery || e.name.toLowerCase().includes(edQuery));
        if (!ed) throw new Error(`Editor '${m[2]}' not found.`);
        const res = await api("/api/tasks", { method: "POST", body: { editor_id: ed.id, work_title: work, client_name: client, work_date: todayISO } });
        state.tasks.unshift(res.task);
        state.aiLog.push({ role: "ai", text: `Assigned '${work}' to ${ed.name}.` });
      } else if (lower.startsWith("create editor") || lower.startsWith("create manager")) {
        const isMgr = lower.startsWith("create manager");
        const name = cmd.replace(/create (editor|manager)/i, "").trim();
        const res = await api("/api/credentials", { method: "POST", body: { name, role: isMgr ? "admin_manager" : "editor" } });
        state.users.push(res.user);
        if (!isMgr) state.editors.push(res.user);
        state.aiLog.push({ role: "ai", text: `Created ${res.user.role} ${res.user.id} (${res.user.name}) | Password: ${res.issued_passcode}` });
      } else {
        state.aiLog.push({ role: "ai", text: "Full Admin Commands: 'Open home/security/folders/leads/vault', 'Hide amounts' / 'Show amounts', 'Add client <Name> fee 50000 shoot 30/12/2026', 'Update client <Name> payment Paid', 'Create folder <Name>', 'Add work <Title> to folder <Name>', 'Add lead <Firm> phone +91... area Vasai', 'Assign edit <Title> to <Editor> for <Client>', 'Create editor/manager <Name>'." });
      }
    } catch (err) {
      state.aiLog.push({ role: "ai", text: `Error: ${err.message}` });
    }
    render();
  }

  function render() {
    if (!state.token || !state.user) { renderLogin(); return; }
    let body = "";
    try {
      if (state.showSalary) body = renderSalaryView();
      else if (state.tab === "calendar") body = renderCalendar();
      else if (state.user.role === "editor" || state.tab === "editors_work") body = renderEditorWorkspace();
      else if (state.tab === "home" && state.user.role === "main_admin") body = renderHome();
      else if (state.tab === "security" && state.user.role === "main_admin") body = renderSecurityVault();
      else if (state.tab === "clients" && state.user.role === "main_admin") body = renderClientSheet();
      else if (state.tab === "folders" && state.user.role === "main_admin") body = renderClientFolders();
      else if (state.tab === "leads" && state.user.role === "main_admin") body = renderLeads();
      else if (state.tab === "vault" && state.user.role === "main_admin") body = renderVault();
      else if (state.tab === "credentials" && state.user.role === "main_admin") body = renderCredentials();
    } catch (err) {
      body = `<div class="card"><h3>View Error</h3><p class="muted">${esc(err.message)}</p></div>`;
    }

    appEl.innerHTML = `<div class="app-shell">${renderTopBar()}${renderMainTabs()}${body}</div>${renderDrawer()}${renderCmdPalette()}`;
    bindEvents();
  }

  function bindEvents() {
    const el = (id) => document.getElementById(id);
    if (el("logout-btn")) el("logout-btn").onclick = () => logout(false);
    if (el("sync-reconnect-btn")) el("sync-reconnect-btn").onclick = () => { showToast("Reconnecting live sync..."); bootstrap(); };
    if (el("open-cmd-btn")) el("open-cmd-btn").onclick = () => { state.cmdOpen = true; state.cmdQuery = ""; render(); setTimeout(() => el("cmd-inp")?.focus(), 20); };
    if (el("cmd-bg")) el("cmd-bg").onclick = (e) => { if (e.target.id === "cmd-bg") { state.cmdOpen = false; render(); } };
    if (el("cmd-inp")) el("cmd-inp").oninput = (e) => { state.cmdQuery = e.target.value; render(); setTimeout(() => { const i = el("cmd-inp"); if (i) { i.focus(); i.setSelectionRange(i.value.length, i.value.length); } }, 0); };
    document.querySelectorAll("[data-cidx]").forEach((item) => {
      item.onclick = () => {
        const isAdmin = state.user.role === "main_admin";
        const cmds = [
          ...(isAdmin ? [
            () => { state.tab = "home"; state.showSalary = false; },
            () => { state.tab = "clients"; state.showSalary = false; },
            () => { state.tab = "folders"; state.showSalary = false; },
            () => { state.tab = "leads"; state.showSalary = false; },
            () => { state.tab = "security"; state.showSalary = false; },
            () => { state.tab = "vault"; state.showSalary = false; },
            () => { state.tab = "credentials"; state.showSalary = false; },
            () => { state.hideAmounts = !state.hideAmounts; },
            () => { state.drawer = "focus_ai"; },
            () => { state.drawer = "backup"; },
          ] : []),
          () => { state.tab = "calendar"; state.showSalary = false; },
          () => { state.tab = "editors_work"; state.showSalary = false; },
          () => { state.showSalary = true; },
        ];
        const q = state.cmdQuery.toLowerCase();
        const labels = [
          ...(isAdmin ? ["go to home dashboard home","go to client & shoots sheet clients","go to client folders folders","go to client leads & outreach leads","go to security & passwords vault security","go to packages & quotations pdf vault pdf vault","go to logins & credentials logins","reveal hide all amounts eye toggle","open focus ai assistant ai","open backup / restore json backup"] : []),
          "go to studio calendar calendar", "go to editors & assignments edits", "open monthly salary payouts salary"
        ];
        const matching = cmds.filter((_, idx) => !q || labels[idx].includes(q));
        const fn = matching[Number(item.dataset.cidx)];
        state.cmdOpen = false;
        if (fn) fn();
        render();
      };
    });
    if (el("cal-prev-btn")) el("cal-prev-btn").onclick = () => { state.filters.calMonth--; if (state.filters.calMonth < 1) { state.filters.calMonth = 12; state.filters.calYear--; } render(); };
    if (el("cal-next-btn")) el("cal-next-btn").onclick = () => { state.filters.calMonth++; if (state.filters.calMonth > 12) { state.filters.calMonth = 1; state.filters.calYear++; } render(); };
    if (el("cal-today-btn")) el("cal-today-btn").onclick = () => { const d = new Date(); state.filters.calMonth = d.getMonth() + 1; state.filters.calYear = d.getFullYear(); render(); };

    document.querySelectorAll(".wa-remind-btn").forEach((b) => {
      b.onclick = () => {
        const c = state.clients.find((x) => x.id === Number(b.dataset.id));
        if (!c) return;
        const phone = prompt(`Enter WhatsApp number for ${c.client_name} (with country code or 10-digit):`, "91");
        if (!phone) return;
        const digits = phone.replace(/\D/g, "");
        const clean = digits.length === 10 ? `91${digits}` : digits;
        const msg = `Hi ${c.client_name}, Focus Cinema here! Friendly reminder regarding your pending balance of ${inr(rowPending(c))} for ${c.project_shoot || "our shoot"}. Thank you!`;
        window.open(`https://wa.me/${clean}?text=${encodeURIComponent(msg)}`, "_blank", "noopener");
      };
    });
    document.querySelectorAll(".convert-lead-btn").forEach((b) => {
      b.onclick = async () => {
        const l = state.leads.find((x) => x.id === Number(b.dataset.id));
        if (!l) return;
        try {
          const d = new Date();
          const iso = d.toISOString().slice(0, 10);
          const resC = await api("/api/clients", {
            method: "POST",
            body: { shoot_month: d.getMonth() + 1, shoot_year: d.getFullYear(), client_name: l.firm_name, project_shoot: "Real Estate Shoot", shoot_date: iso, booking_date: iso, location: l.area, fee: 0, advance: 0, payment_status: "Pending", shoot_status: "Scheduled", notes: `Converted from Lead (${l.contact_person || l.whatsapp})` },
          });
          state.clients.unshift(resC.client);
          const resL = await api(`/api/leads/${l.id}`, { method: "PATCH", body: { status: "Converted" } });
          const li = state.leads.findIndex((x) => x.id === l.id);
          if (li >= 0) state.leads[li] = resL.lead;
          showToast(`Converted '${l.firm_name}' to Client Sheet!`);
          render();
        } catch (err) { showToast(err.message); }
      };
    });

    if (el("toggle-salary-btn")) el("toggle-salary-btn").onclick = () => { state.showSalary = !state.showSalary; render(); };
    if (el("toggle-amt-eye-btn")) el("toggle-amt-eye-btn").onclick = () => { state.hideAmounts = !state.hideAmounts; render(); };
    if (el("open-menu-btn")) el("open-menu-btn").onclick = () => { state.drawer = "menu"; render(); };
    document.querySelectorAll(".menu-nav-btn").forEach((b) => {
      b.onclick = () => { state.tab = b.dataset.mtab; state.showSalary = false; state.drawer = null; render(); };
    });
    if (el("menu-salary-btn")) el("menu-salary-btn").onclick = () => { state.showSalary = true; state.drawer = null; render(); };
    if (el("menu-ai-btn")) el("menu-ai-btn").onclick = () => { state.drawer = "focus_ai"; render(); };
    if (el("menu-backup-btn")) el("menu-backup-btn").onclick = () => { state.drawer = "backup"; render(); };

    // Security & Passwords Vault
    if (el("sec-add-form")) {
      el("sec-add-form").onsubmit = async (e) => {
        e.preventDefault();
        try {
          const res = await api("/api/security", {
            method: "POST",
            body: {
              title: el("sec-title").value,
              category: el("sec-cat").value,
              email_username: el("sec-email").value,
              secret_password: el("sec-pass").value,
              phone_number: el("sec-phone").value,
              domain_tool: el("sec-dom").value,
              notes: el("sec-notes").value,
            },
          });
          state.security_vault.unshift(res.item);
          showToast("Saved to Security & Passwords Vault");
          render();
        } catch (err) { showToast(err.message); }
      };
    }
    if (el("fs-q")) el("fs-q").oninput = (e) => { state.filters.securityQuery = e.target.value; render(); };
    if (el("fs-cat")) el("fs-cat").onchange = (e) => { state.filters.securityCat = e.target.value; render(); };
    document.querySelectorAll(".copy-sec-btn").forEach((b) => {
      b.onclick = () => { navigator.clipboard.writeText(b.dataset.pw || ""); showToast("Password copied"); };
    });
    document.querySelectorAll(".del-sec-btn").forEach((b) => {
      b.onclick = async () => {
        try {
          await api(`/api/security/${b.dataset.id}`, { method: "DELETE" });
          state.security_vault = state.security_vault.filter((s) => s.id !== Number(b.dataset.id));
          render();
        } catch (err) { showToast(err.message); }
      };
    });
    if (el("back-from-salary")) el("back-from-salary").onclick = () => { state.showSalary = false; render(); };
    if (el("open-alerts-btn")) el("open-alerts-btn").onclick = () => { state.drawer = "alerts"; render(); };
    if (el("open-ai-btn")) el("open-ai-btn").onclick = () => { state.drawer = "focus_ai"; render(); };
    if (el("open-backup-btn")) el("open-backup-btn").onclick = () => { state.drawer = "backup"; render(); };
    if (el("close-drawer")) el("close-drawer").onclick = () => { state.drawer = null; render(); };
    if (el("drawer-bg")) el("drawer-bg").onclick = (e) => { if (e.target.id === "drawer-bg") { state.drawer = null; render(); } };

    if (el("install-pwa-btn") && state.deferredPrompt) {
      el("install-pwa-btn").onclick = async () => { state.deferredPrompt.prompt(); await state.deferredPrompt.userChoice; state.deferredPrompt = null; render(); };
    }

    document.querySelectorAll("[data-tab]").forEach((b) => { b.onclick = () => { state.tab = b.dataset.tab; render(); }; });
    document.querySelectorAll("[data-ed-chip]").forEach((b) => { b.onclick = () => { state.filters.selectedEditorId = b.dataset.edChip; render(); }; });

    document.querySelectorAll(".wf-btn").forEach((b) => {
      b.onclick = async () => {
        const res = await api(`/api/tasks/${b.dataset.id}/status`, { method: "PATCH", body: { status: b.dataset.st } });
        const i = state.tasks.findIndex((t) => t.id === res.task.id);
        if (i >= 0) state.tasks[i] = res.task;
        showToast(`Status updated to ${b.dataset.st}`);
        render();
      };
    });

    if (el("assign-edit-form")) {
      el("assign-edit-form").onsubmit = async (e) => {
        e.preventDefault();
        const res = await api("/api/tasks", {
          method: "POST",
          body: { editor_id: el("ae-ed").value, client_name: el("ae-client").value, work_title: el("ae-work").value, work_date: el("ae-date").value, notes: el("ae-notes").value },
        });
        if (!state.tasks.some((t) => t.id === res.task.id)) state.tasks.unshift(res.task);
        showToast("Video edit assigned & synced");
        render();
      };
    }

    if (el("quick-editor-form")) {
      el("quick-editor-form").onsubmit = async (e) => {
        e.preventDefault();
        const res = await api("/api/editors", { method: "POST", body: { name: el("qe-name").value, specialty: el("qe-spec").value, passcode: el("qe-pass").value } });
        state.editors.push(res.editor);
        showToast(`Created ${res.editor.id} (Password: ${res.issued_passcode})`);
        render();
        if (el("qe-out")) el("qe-out").innerHTML = `Created: <b>${esc(res.editor.id)}</b> / Password: <b>${esc(res.issued_passcode)}</b>`;
      };
    }

    document.querySelectorAll(".mgr-edit-st").forEach((sel) => {
      sel.onchange = async () => {
        const res = await api(`/api/tasks/${sel.dataset.id}/status`, { method: "PATCH", body: { status: sel.value } });
        const i = state.tasks.findIndex((t) => t.id === res.task.id);
        if (i >= 0) state.tasks[i] = res.task;
        showToast(`Status changed to ${sel.value}`);
        render();
      };
    });
    document.querySelectorAll(".del-edit-btn").forEach((b) => {
      b.onclick = async () => { await api(`/api/tasks/${b.dataset.id}`, { method: "DELETE" }); state.tasks = state.tasks.filter((t) => t.id !== Number(b.dataset.id)); render(); };
    });

    if (el("f-ed-q")) el("f-ed-q").oninput = (e) => { state.filters.editQuery = e.target.value; render(); };
    if (el("f-ed-m")) el("f-ed-m").onchange = (e) => { state.filters.editMonth = e.target.value; render(); };
    if (el("f-ed-y")) el("f-ed-y").onchange = (e) => { state.filters.editYear = e.target.value; render(); };
    if (el("f-ed-s")) el("f-ed-s").onchange = (e) => { state.filters.editStatus = e.target.value; render(); };

    if (el("export-edits-csv")) {
      el("export-edits-csv").onclick = () => {
        const lines = ["Editor,Client,Work,Date,Status,Notes"].concat(
          state.tasks.map((t) => [t.editor_id, t.client_name, t.work_title, formatINDate(t.work_date), t.status, t.notes].map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(","))
        );
        const a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" }));
        a.download = "focus-cinema-edits.csv";
        a.click();
      };
    }

    // Salary inline & form
    if (el("add-salary-form")) {
      el("add-salary-form").onsubmit = async (e) => {
        e.preventDefault();
        const res = await api("/api/salaries", {
          method: "POST",
          body: { editor_id: el("sal-ed").value, month_num: Number(el("sal-m").value), year_num: Number(el("sal-y").value), monthly_salary: Number(el("sal-amt").value), status: el("sal-st").value, received_date: el("sal-dt").value },
        });
        const i = state.salaries.findIndex((s) => s.id === res.salary.id);
        if (i >= 0) state.salaries[i] = res.salary; else state.salaries.unshift(res.salary);
        showToast("Salary payout saved");
        render();
      };
    }
    document.querySelectorAll(".sal-inline-amt").forEach((inp) => {
      inp.onchange = async () => { await api(`/api/salaries/${inp.dataset.id}`, { method: "PATCH", body: { monthly_salary: Number(inp.value) } }); showToast("Salary updated"); };
    });
    document.querySelectorAll(".sal-inline-st").forEach((sel) => {
      sel.onchange = async () => { await api(`/api/salaries/${sel.dataset.id}`, { method: "PATCH", body: { status: sel.value } }); showToast("Salary status updated"); };
    });
    document.querySelectorAll(".sal-inline-dt").forEach((inp) => {
      inp.onchange = async () => { await api(`/api/salaries/${inp.dataset.id}`, { method: "PATCH", body: { received_date: inp.value } }); showToast("Date updated"); };
    });
    document.querySelectorAll(".del-sal-btn").forEach((b) => {
      b.onclick = async () => { await api(`/api/salaries/${b.dataset.id}`, { method: "DELETE" }); state.salaries = state.salaries.filter((s) => s.id !== Number(b.dataset.id)); render(); };
    });

    // Clients
    if (el("add-shoot-btn")) {
      el("add-shoot-btn").onclick = async () => {
        const m = state.filters.clientMonth === "All" ? 12 : Number(state.filters.clientMonth);
        const y = state.filters.clientYear === "All" ? 2026 : Number(state.filters.clientYear);
        const res = await api("/api/clients", {
          method: "POST",
          body: { shoot_month: m, shoot_year: y, client_name: "New Client", project_shoot: "Video Shoot", shoot_date: new Date().toISOString().slice(0, 10), booking_date: new Date().toISOString().slice(0, 10), location: "Mumbai", deliverables: "", fee: 0, advance: 0, payment_status: "Pending", shoot_status: "Scheduled", notes: "" },
        });
        state.clients.unshift(res.client);
        showToast("Added new shoot row");
        render();
      };
    }
    document.querySelectorAll(".mark-shot-done-btn").forEach((b) => {
      b.onclick = async () => {
        const res = await api(`/api/clients/${b.dataset.id}`, { method: "PATCH", body: { shoot_status: "Shot Done" } });
        const i = state.clients.findIndex((c) => c.id === res.client.id);
        if (i >= 0) state.clients[i] = res.client;
        showToast("Marked Shot Done");
        render();
      };
    });
    document.querySelectorAll("[data-cyear]").forEach((b) => {
      b.onclick = () => { state.filters.clientYear = b.dataset.cyear; render(); };
    });
    document.querySelectorAll("[data-cmonth]").forEach((b) => {
      b.onclick = () => { state.filters.clientMonth = b.dataset.cmonth; render(); };
    });
    document.querySelectorAll(".c-inl").forEach((inp) => {
      inp.onchange = async () => {
        const id = inp.dataset.id;
        const f = inp.dataset.f;
        const val = ["shoot_month", "shoot_year", "fee", "advance"].includes(f) ? Number(inp.value || 0) : inp.value;
        const res = await api(`/api/clients/${id}`, { method: "PATCH", body: { [f]: val } });
        const i = state.clients.findIndex((c) => c.id === res.client.id);
        if (i >= 0) state.clients[i] = res.client;
        render();
      };
    });
    if (el("cmp-a")) el("cmp-a").onchange = (e) => { state.filters.cmpA = e.target.value; render(); };
    if (el("cmp-b")) el("cmp-b").onchange = (e) => { state.filters.cmpB = e.target.value; render(); };
    if (el("cmp-reset")) el("cmp-reset").onclick = () => { state.filters.cmpA = "11-2026"; state.filters.cmpB = "12-2026"; render(); };
    if (el("fc-q")) el("fc-q").oninput = (e) => { state.filters.clientQuery = e.target.value; render(); };
    if (el("fc-y")) el("fc-y").onchange = (e) => { state.filters.clientYear = e.target.value; render(); };
    if (el("fc-p")) el("fc-p").onchange = (e) => { state.filters.clientPay = e.target.value; render(); };
    if (el("print-clients-btn")) el("print-clients-btn").onclick = () => window.print();
    if (el("export-clients-csv")) {
      el("export-clients-csv").onclick = () => {
        const lines = ["Month,Year,Client,Project,ShootDate,BookingDate,Location,Deliverables,Fee,Advance,Pending,Payment,Status,Notes"].concat(
          state.clients.map((c) => [MONTHS_SHORT[(c.shoot_month || 1) - 1], c.shoot_year, c.client_name, c.project_shoot, formatINDate(c.shoot_date), formatINDate(c.booking_date), c.location, c.deliverables, c.fee, c.advance, rowPending(c), c.payment_status, c.shoot_status, c.notes].map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(","))
        );
        const a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" }));
        a.download = "focus-cinema-clients.csv";
        a.click();
      };
    }
    document.querySelectorAll(".copy-next-btn").forEach((b) => {
      b.onclick = () => { state.filters.copyTargetId = b.dataset.id; render(); };
    });
    if (el("cancel-paste-btn")) el("cancel-paste-btn").onclick = () => { state.filters.copyTargetId = null; render(); };
    if (el("confirm-paste-btn")) {
      el("confirm-paste-btn").onclick = async () => {
        const res = await api(`/api/clients/${state.filters.copyTargetId}/copy-next`, {
          method: "POST",
          body: { shoot_month: Number(el("copy-tgt-m").value), shoot_year: Number(el("copy-tgt-y").value) },
        });
        state.clients.unshift(res.client);
        state.filters.copyTargetId = null;
        showToast("Copied client to target month");
        render();
      };
    }
    document.querySelectorAll(".del-client-btn").forEach((b) => {
      b.onclick = async () => { await api(`/api/clients/${b.dataset.id}`, { method: "DELETE" }); state.clients = state.clients.filter((c) => c.id !== Number(b.dataset.id)); render(); };
    });
    document.querySelectorAll(".bill-upload-inp").forEach((inp) => {
      inp.onchange = () => {
        const file = inp.files[0]; if (!file) return;
        const r = new FileReader();
        r.onload = async () => {
          const res = await api(`/api/clients/${inp.dataset.id}/bill`, { method: "POST", body: { filename: file.name, content_base64: r.result } });
          const i = state.clients.findIndex((c) => c.id === res.client.id);
          if (i >= 0) state.clients[i] = res.client;
          showToast("Client Bill PDF attached");
          render();
        };
        r.readAsDataURL(file);
      };
    });

    // Client Folders & Work Logs
    document.querySelectorAll(".folder-card").forEach((c) => {
      c.onclick = () => { state.filters.selectedFolderId = Number(c.dataset.fid); render(); };
    });
    if (el("new-folder-form")) {
      el("new-folder-form").onsubmit = async (e) => {
        e.preventDefault();
        try {
          const res = await api("/api/folders", { method: "POST", body: { name: el("nf-name").value, subtitle: el("nf-sub").value } });
          state.folders.push(res.folder);
          state.filters.selectedFolderId = res.folder.id;
          showToast("Folder created");
          render();
        } catch (err) { showToast(err.message); }
      };
    }
    if (el("add-folder-work-form")) {
      el("add-folder-work-form").onsubmit = async (e) => {
        e.preventDefault();
        try {
          const fid = state.filters.selectedFolderId || (state.folders[0] && state.folders[0].id);
          const res = await api(`/api/folders/${fid}/works`, {
            method: "POST",
            body: { work_date: el("fw-date").value, title: el("fw-title").value, deliverable: el("fw-deliv").value, sample_url: el("fw-url").value, status: el("fw-st").value, notes: el("fw-notes").value },
          });
          state.folder_works.unshift(res.work);
          showToast("Work entry added");
          render();
        } catch (err) { showToast(err.message); }
      };
    }
    document.querySelectorAll(".fw-inl").forEach((inp) => {
      inp.onchange = async () => {
        try {
          const res = await api(`/api/folder-works/${inp.dataset.id}`, { method: "PATCH", body: { [inp.dataset.f]: inp.value } });
          const i = state.folder_works.findIndex((w) => w.id === res.work.id);
          if (i >= 0) state.folder_works[i] = res.work;
          render();
        } catch (err) { showToast(err.message); }
      };
    });
    document.querySelectorAll(".del-fw-btn").forEach((b) => {
      b.onclick = async () => {
        try {
          await api(`/api/folder-works/${b.dataset.id}`, { method: "DELETE" });
          state.folder_works = state.folder_works.filter((w) => w.id !== Number(b.dataset.id));
          render();
        } catch (err) { showToast(err.message); }
      };
    });
    if (el("ff-m")) el("ff-m").onchange = (e) => { state.filters.folderMonth = e.target.value; render(); };
    if (el("ff-y")) el("ff-y").onchange = (e) => { state.filters.folderYear = e.target.value; render(); };
    if (el("print-folder-btn")) el("print-folder-btn").onclick = () => window.print();
    if (el("export-folder-csv")) {
      el("export-folder-csv").onclick = () => {
        const activeId = state.filters.selectedFolderId || (state.folders[0] && state.folders[0].id);
        const f = state.folders.find((x) => x.id === activeId);
        const works = state.folder_works.filter((w) => {
          if (w.folder_id !== activeId) return false;
          if (state.filters.folderMonth !== "All" && w.work_month !== Number(state.filters.folderMonth)) return false;
          if (state.filters.folderYear !== "All" && String(w.work_year) !== state.filters.folderYear) return false;
          return true;
        });
        const lines = ["#,Date,Work Title,Deliverable,Sample Link,Status,Notes"].concat(
          works.map((w, i) => [i + 1, formatINDate(w.work_date), w.title, w.deliverable, w.sample_url, w.status, w.notes].map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(","))
        );
        const slug = String(f ? f.name : "client").toLowerCase().replace(/[^a-z0-9]+/g, "-");
        const a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" }));
        a.download = `focus-cinema-${slug}-sheet.csv`;
        a.click();
      };
    }

    // Leads & Outreach
    if (el("save-lead-tpl-btn")) {
      el("save-lead-tpl-btn").onclick = async () => {
        try {
          const tpl = el("lead-tpl-inp").value;
          const res = await api("/api/leads/template", { method: "PUT", body: { template: tpl } });
          state.lead_template = res.lead_template;
          showToast("Auto-message template saved");
          render();
        } catch (err) { showToast(err.message); }
      };
    }
    if (el("add-lead-btn")) {
      el("add-lead-btn").onclick = async () => {
        try {
          const res = await api("/api/leads", { method: "POST", body: { firm_name: "New Agency", area: "Vasai", status: "New Lead" } });
          state.leads.push(res.lead);
          showToast("Lead added");
          render();
        } catch (err) { showToast(err.message); }
      };
    }
    if (el("fl-q")) el("fl-q").oninput = (e) => { state.filters.leadQuery = e.target.value; render(); };
    if (el("fl-s")) el("fl-s").onchange = (e) => { state.filters.leadStatus = e.target.value; render(); };
    document.querySelectorAll(".l-inl").forEach((inp) => {
      inp.onchange = async () => {
        try {
          const res = await api(`/api/leads/${inp.dataset.id}`, { method: "PATCH", body: { [inp.dataset.f]: inp.value } });
          const i = state.leads.findIndex((l) => l.id === res.lead.id);
          if (i >= 0) state.leads[i] = res.lead;
          render();
        } catch (err) { showToast(err.message); }
      };
    });
    document.querySelectorAll(".del-lead-btn").forEach((b) => {
      b.onclick = async () => {
        try {
          await api(`/api/leads/${b.dataset.id}`, { method: "DELETE" });
          state.leads = state.leads.filter((l) => l.id !== Number(b.dataset.id));
          render();
        } catch (err) { showToast(err.message); }
      };
    });
    if (el("export-leads-csv")) {
      el("export-leads-csv").onclick = () => {
        const lines = ["Firm,Contact,Area,WhatsApp,Instagram,Website,Status,Notes"].concat(
          state.leads.map((l) => [l.firm_name, l.contact_person, l.area, l.whatsapp, l.instagram, l.website_details, l.status, l.notes].map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(","))
        );
        const a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" }));
        a.download = "focus-cinema-leads.csv";
        a.click();
      };
    }

    // Vault
    if (el("vault-upload-form")) {
      el("vault-upload-form").onsubmit = (e) => {
        e.preventDefault();
        const file = el("v-file").files[0]; if (!file) return;
        const r = new FileReader();
        r.onload = async () => {
          const res = await api("/api/vault", { method: "POST", body: { title: el("v-title").value, category: el("v-cat").value, filename: file.name, content_base64: r.result } });
          state.vault.unshift(res.item);
          showToast("PDF uploaded to vault");
          render();
        };
        r.readAsDataURL(file);
      };
    }
    if (el("fv-q")) el("fv-q").oninput = (e) => { state.filters.vaultQuery = e.target.value; render(); };
    if (el("fv-cat")) el("fv-cat").onchange = (e) => { state.filters.vaultCat = e.target.value; render(); };
    document.querySelectorAll(".del-vault-btn").forEach((b) => {
      b.onclick = async () => { await api(`/api/vault/${b.dataset.id}`, { method: "DELETE" }); state.vault = state.vault.filter((v) => v.id !== Number(b.dataset.id)); render(); };
    });

    // Credentials
    if (el("cred-form")) {
      el("cred-form").onsubmit = async (e) => {
        e.preventDefault();
        try {
          const res = await api("/api/credentials", { method: "POST", body: { name: el("cr-name").value, role: el("cr-role").value, specialty: el("cr-spec").value, passcode: el("cr-pass").value } });
          state.users.push(res.user);
          if (res.user.role === "editor" && !state.editors.some((x) => x.id === res.user.id)) state.editors.push(res.user);
          showToast(`Issued ${res.user.id} / ${res.issued_passcode}`);
          render();
          if (el("cr-out")) el("cr-out").innerHTML = `Issued: <b>${esc(res.user.id)}</b> &bull; Password: <b>${esc(res.issued_passcode)}</b>`;
        } catch (err) {
          showToast(err.message);
        }
      };
    }
    document.querySelectorAll(".toggle-cred-btn").forEach((b) => {
      b.onclick = async () => {
        try {
          const nextActive = b.dataset.active === "1" ? 0 : 1;
          const res = await api(`/api/credentials/${b.dataset.id}`, { method: "PATCH", body: { active: nextActive } });
          const ui = state.users.findIndex((u) => u.id === res.user.id);
          if (ui >= 0) state.users[ui] = res.user;
          const ei = state.editors.findIndex((e) => e.id === res.user.id);
          if (ei >= 0) state.editors[ei] = res.user;
          showToast(`${res.user.id} ${nextActive ? "activated" : "suspended"}`);
          render();
        } catch (err) { showToast(err.message); }
      };
    });
    document.querySelectorAll(".reset-cred-btn").forEach((b) => {
      b.onclick = async () => {
        const np = prompt(`Enter new password for ${b.dataset.id}:`);
        if (!np) return;
        try {
          const res = await api(`/api/credentials/${b.dataset.id}`, { method: "PATCH", body: { passcode: np } });
          const ui = state.users.findIndex((u) => u.id === res.user.id);
          if (ui >= 0) state.users[ui] = res.user;
          showToast(`Password updated for ${b.dataset.id}`);
          render();
        } catch (err) { showToast(err.message); }
      };
    });
    document.querySelectorAll(".del-cred-btn").forEach((b) => {
      b.onclick = async () => {
        try {
          await api(`/api/credentials/${b.dataset.id}`, { method: "DELETE" });
          state.users = state.users.filter((u) => u.id !== b.dataset.id);
          state.editors = state.editors.filter((e) => e.id !== b.dataset.id);
          render();
        } catch (err) { showToast(err.message); }
      };
    });

    // Alerts drawer
    if (el("mark-all-read-btn")) {
      el("mark-all-read-btn").onclick = async () => { await api("/api/alerts/read", { method: "POST" }); state.alerts = state.alerts.map((a) => ({ ...a, is_read: 1 })); render(); };
    }

    // Focus AI drawer
    if (el("ai-lang")) el("ai-lang").onchange = (e) => { state.aiLang = e.target.value; };
    if (el("ai-cmd-form")) {
      el("ai-cmd-form").onsubmit = (e) => { e.preventDefault(); const v = el("ai-cmd-inp").value.trim(); if (v) runFocusAI(v); };
    }
    if (el("ai-mic-btn")) {
      el("ai-mic-btn").onclick = () => {
        const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!SR) { showToast("Web Speech API not supported in this browser"); return; }
        const rec = new SR();
        rec.lang = state.aiLang;
        rec.onresult = (ev) => { const txt = ev.results[0][0].transcript; runFocusAI(txt); };
        rec.start();
        showToast(`Listening (${state.aiLang})...`);
      };
    }

    // Backup & Restore drawer
    if (el("download-backup-btn")) {
      el("download-backup-btn").onclick = async () => {
        const snap = await api("/api/backup");
        const a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob([JSON.stringify(snap, null, 2)], { type: "application/json" }));
        a.download = "focus-cinema-backup.json";
        a.click();
      };
    }
    if (el("restore-json-inp")) {
      el("restore-json-inp").onchange = (e) => {
        const file = e.target.files[0]; if (!file) return;
        const r = new FileReader();
        r.onload = async () => {
          await api("/api/restore", { method: "POST", body: JSON.parse(r.result) });
          showToast("Backup restored! Reloading...");
          await bootstrap();
        };
        r.readAsText(file);
      };
    }
  }

  window.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k" && state.token && state.user) {
      e.preventDefault();
      state.cmdOpen = !state.cmdOpen;
      state.cmdQuery = "";
      render();
      if (state.cmdOpen) setTimeout(() => document.getElementById("cmd-inp")?.focus(), 20);
    } else if (e.key === "Escape" && (state.cmdOpen || state.drawer)) {
      state.cmdOpen = false;
      state.drawer = null;
      render();
    }
  });

  bootstrap();
})();

/**
 * ADAMZENGGINE WORKER - FULL BUILD WITH 1-BY-1 DEVICE INSPECTOR
 */
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Bot-Secret",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS"
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...CORS }
  });
}

function html(body) {
  return new Response(body, {
    headers: { "Content-Type": "text/html; charset=utf-8" }
  });
}

function getBearer(request) {
  const value = request.headers.get("Authorization") || "";
  return value.replace(/^Bearer\s+/i, "").trim();
}

function safeEqual(a, b) {
  const left = String(a || "");
  const right = String(b || "");
  if (left.length === 0 || right.length === 0) return false;
  if (left.length !== right.length) return false;
  let result = 0;
  for (let i = 0; i < left.length; i += 1) {
    result |= left.charCodeAt(i) ^ right.charCodeAt(i);
  }
  return result === 0;
}

function randomHex(bytes = 16) {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)))
    .map(x => x.toString(16).padStart(2, "0")).join("");
}

function makeKey() {
  return "ADAMZ-" + randomHex(16).toUpperCase();
}

async function passwordHash(password, saltHex) {
  const salt = saltHex
    ? new Uint8Array(saltHex.match(/.{2}/g).map(x => parseInt(x, 16)))
    : crypto.getRandomValues(new Uint8Array(16));

  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: 150000, hash: "SHA-256" },
    key, 256
  );
  const hash = Array.from(new Uint8Array(bits))
    .map(x => x.toString(16).padStart(2, "0")).join("");

  return {
    salt: Array.from(salt).map(x => x.toString(16).padStart(2, "0")).join(""),
    hash
  };
}

const DURATIONS = {
  "1h": 3600,
  "3h": 10800,
  "6h": 21600,
  "12h": 43200,
  "1d": 86400,
  "3d": 259200,
  "7d": 604800,
  "14d": 1209600,
  "30d": 2592000,
  "permanent": 0
};

async function setup(db) {
  await db.prepare(
    "CREATE TABLE IF NOT EXISTS license_keys (" +
    "id INTEGER PRIMARY KEY AUTOINCREMENT, " +
    "license_key TEXT UNIQUE NOT NULL, " +
    "status TEXT NOT NULL DEFAULT 'unused', " +
    "duration_days INTEGER NOT NULL DEFAULT 1, " +
    "duration_seconds INTEGER NOT NULL DEFAULT 86400, " +
    "is_permanent INTEGER NOT NULL DEFAULT 0, " +
    "device_limit INTEGER NOT NULL DEFAULT 1, " +
    "device_id TEXT, " +
    "claimed_by TEXT, " +
    "created_at TEXT DEFAULT CURRENT_TIMESTAMP, " +
    "expires_at TEXT)"
  ).run();

  await db.prepare(
    "CREATE TABLE IF NOT EXISTS reseller_accounts (" +
    "id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE NOT NULL, " +
    "password_hash TEXT NOT NULL, password_salt TEXT NOT NULL, " +
    "key_quota INTEGER NOT NULL DEFAULT 50, keys_created INTEGER NOT NULL DEFAULT 0, " +
    "max_devices INTEGER NOT NULL DEFAULT 1, active INTEGER NOT NULL DEFAULT 1, " +
    "created_at TEXT DEFAULT CURRENT_TIMESTAMP)"
  ).run();

  await db.prepare(
    "CREATE TABLE IF NOT EXISTS license_audit (" +
    "id INTEGER PRIMARY KEY AUTOINCREMENT, license_key TEXT, action TEXT, " +
    "actor TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP)"
  ).run();

  await db.prepare(
    "CREATE TABLE IF NOT EXISTS tg_referral_users (" +
    "telegram_id TEXT PRIMARY KEY, username TEXT, first_name TEXT, " +
    "referral_code TEXT UNIQUE NOT NULL, referred_by TEXT, " +
    "created_at TEXT DEFAULT CURRENT_TIMESTAMP)"
  ).run();

  await db.prepare(
    "CREATE TABLE IF NOT EXISTS tg_referral_events (" +
    "id INTEGER PRIMARY KEY AUTOINCREMENT, inviter_id TEXT NOT NULL, " +
    "invited_id TEXT NOT NULL UNIQUE, created_at TEXT DEFAULT CURRENT_TIMESTAMP)"
  ).run();

  try {
    await db.prepare(
      "ALTER TABLE license_keys ADD COLUMN duration_seconds INTEGER NOT NULL DEFAULT 86400"
    ).run();
  } catch (e) {}
  try {
    await db.prepare(
      "ALTER TABLE license_keys ADD COLUMN is_permanent INTEGER NOT NULL DEFAULT 0"
    ).run();
  } catch (e) {}
}

async function createLicense(db, options, actor) {
  const duration = options.duration;
  if (!Object.prototype.hasOwnProperty.call(DURATIONS, duration)) {
    throw new Error("Pilihan durasi tidak valid.");
  }

  const deviceLimit = Number(options.devices);
  if (!Number.isInteger(deviceLimit) || deviceLimit < 1 || deviceLimit > 100000) {
    throw new Error("Batas device tidak valid.");
  }

  const rawCustom = String(options.custom_key || "").trim().toUpperCase();
  let key = makeKey();

  if (rawCustom) {
    if (!/^[A-Z0-9_-]{4,64}$/.test(rawCustom)) {
      throw new Error("Custom key hanya boleh huruf A-Z, angka 0-9, strip (-), atau underscore (_) sepanjang 4-64 karakter.");
    }
    const existing = await db.prepare(
      "SELECT license_key FROM license_keys WHERE license_key = ?"
    ).bind(rawCustom).first();
    if (existing) {
      throw new Error("Custom key sudah terdaftar, gunakan key lain.");
    }
    key = rawCustom;
  }

  const seconds = DURATIONS[duration];
  const days = seconds === 0 ? 0 : Math.ceil(seconds / 86400);
  const permanent = duration === "permanent" ? 1 : 0;

  await db.prepare(
    "INSERT INTO license_keys " +
    "(license_key, status, duration_days, device_limit, claimed_by, duration_seconds, is_permanent) " +
    "VALUES (?, 'unused', ?, ?, ?, ?, ?)"
  ).bind(key, days, deviceLimit, actor, seconds, permanent).run();

  await db.prepare(
    "INSERT INTO license_audit (license_key, action, actor) VALUES (?, 'generated', ?)"
  ).bind(key, actor).run();

  return {
    key,
    duration,
    device_limit: deviceLimit >= 100000 ? "unlimited" : deviceLimit,
    status: "unused"
  };
}

function adminPage() {
  return html(`<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>ADAMZ ENGGINE • License Manager</title>
  <style>
    :root {
      --bg-main: #090a14;
      --bg-grad-a: rgba(124, 58, 237, 0.22);
      --bg-grad-b: rgba(59, 130, 246, 0.14);
      --sidebar-bg: #0c0e1c;
      --card-bg: #121528;
      --card-soft: #171b33;
      --border: rgba(148, 163, 255, 0.13);
      --border-purple: rgba(139, 92, 246, 0.45);
      --text: #f3f4f8;
      --muted: #8f98b8;
      --purple: #7c3aed;
      --purple-bright: #8b5cf6;
      --green: #22c55e;
      --blue: #38bdf8;
      --amber: #f59e0b;
      --red: #ef4444;
    }

    [hidden] {
      display: none !important;
    }

    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, Arial, sans-serif;
    }

    body {
      min-height: 100vh;
      color: var(--text);
      background:
        radial-gradient(circle at 20% 10%, var(--bg-grad-a), transparent 42%),
        radial-gradient(circle at 85% 85%, var(--bg-grad-b), transparent 45%),
        var(--bg-main);
    }

    .login-shell {
      min-height: 100vh;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: 24px 16px;
    }

    .login-logo {
      width: 44px;
      height: 44px;
      border-radius: 12px;
      background: linear-gradient(135deg, var(--purple-bright), #5b21b6);
      display: flex;
      align-items: center;
      justify-content: center;
      font-weight: 800;
      font-size: 18px;
      color: #fff;
      margin-bottom: 14px;
      box-shadow: 0 10px 25px rgba(124, 58, 237, 0.38);
    }

    .login-title {
      font-size: 22px;
      font-weight: 700;
      margin-bottom: 4px;
    }

    .login-sub {
      font-size: 13px;
      color: var(--muted);
      margin-bottom: 20px;
    }

    .login-card {
      width: 100%;
      max-width: 390px;
      background: var(--card-bg);
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 22px;
      box-shadow: 0 20px 50px rgba(0, 0, 0, 0.55);
    }

    .field-group {
      margin-bottom: 14px;
    }

    .field-label {
      display: block;
      font-size: 12px;
      color: var(--muted);
      margin-bottom: 6px;
    }

    input,
    select {
      width: 100%;
      padding: 11px 13px;
      border-radius: 9px;
      border: 1px solid rgba(148, 163, 255, 0.18);
      background: var(--card-soft);
      color: var(--text);
      font-size: 13.5px;
      outline: none;
    }

    input.light-input {
      background: #e9edf7;
      color: #111827;
      border-color: transparent;
      font-weight: 500;
    }

    input:focus,
    select:focus {
      border-color: var(--purple-bright);
    }

    .btn-primary {
      width: 100%;
      padding: 11px 16px;
      border: 0;
      border-radius: 9px;
      background: linear-gradient(135deg, var(--purple-bright), var(--purple));
      color: #fff;
      font-size: 13.5px;
      font-weight: 700;
      cursor: pointer;
      box-shadow: 0 8px 20px rgba(124, 58, 237, 0.35);
    }

    .btn-primary:hover {
      filter: brightness(1.08);
    }

    .status-note {
      margin-top: 10px;
      font-size: 12.5px;
      color: var(--muted);
      min-height: 18px;
      overflow-wrap: anywhere;
    }

    .login-footer {
      margin-top: 16px;
      font-size: 11.5px;
      color: #6b7394;
      text-align: center;
      line-height: 1.6;
    }

    .app-shell {
      display: flex;
      min-height: 100vh;
    }

    .sidebar {
      width: 220px;
      flex-shrink: 0;
      background: var(--sidebar-bg);
      border-right: 1px solid var(--border);
      padding: 16px 12px;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
    }

    .brand-box {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 6px 8px 18px;
      border-bottom: 1px solid var(--border);
      margin-bottom: 14px;
    }

    .brand-avatar {
      width: 34px;
      height: 34px;
      border-radius: 9px;
      background: linear-gradient(135deg, var(--purple-bright), #4c1d95);
      display: flex;
      align-items: center;
      justify-content: center;
      font-weight: 800;
      font-size: 14px;
    }

    .brand-name {
      font-size: 13.5px;
      font-weight: 700;
    }

    .brand-role {
      font-size: 11px;
      color: var(--muted);
    }

    .nav-section {
      font-size: 10px;
      font-weight: 700;
      letter-spacing: 0.08em;
      color: #646d8e;
      padding: 10px 10px 6px;
      text-transform: uppercase;
    }

    .nav-btn {
      width: 100%;
      display: flex;
      align-items: center;
      gap: 9px;
      padding: 9px 11px;
      margin-bottom: 4px;
      border: 0;
      border-radius: 8px;
      background: transparent;
      color: var(--muted);
      font-size: 12.5px;
      font-weight: 600;
      text-align: left;
      cursor: pointer;
    }

    .nav-btn:hover,
    .nav-btn.active {
      background: rgba(124, 58, 237, 0.18);
      color: #fff;
    }

    .sidebar-foot {
      border-top: 1px solid var(--border);
      padding-top: 12px;
    }

    .user-chip {
      padding: 8px 10px;
      font-size: 12px;
      color: var(--text);
      margin-bottom: 8px;
    }

    .btn-logout {
      width: 100%;
      padding: 8px 10px;
      border-radius: 8px;
      border: 1px solid rgba(239, 68, 68, 0.35);
      background: rgba(239, 68, 68, 0.14);
      color: #fca5a5;
      font-size: 11.5px;
      font-weight: 700;
      cursor: pointer;
    }

    .main-area {
      flex: 1;
      padding: 20px 24px 48px;
      overflow-x: hidden;
    }

    .top-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 20px;
    }

    .page-title {
      font-size: 20px;
      font-weight: 700;
    }

    .page-sub {
      font-size: 12px;
      color: var(--muted);
      margin-top: 2px;
    }

    .balance-pill {
      background: var(--card-bg);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 8px 14px;
      text-align: right;
    }

    .balance-label {
      font-size: 10px;
      color: var(--muted);
      text-transform: uppercase;
      letter-spacing: 0.06em;
    }

    .balance-val {
      font-size: 13px;
      font-weight: 700;
      color: var(--green);
      margin-top: 2px;
    }

    .stats-grid {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 14px;
      margin-bottom: 18px;
    }

    .stat-card {
      background: var(--card-bg);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 15px 16px;
    }

    .stat-card.cta-purple {
      background: linear-gradient(135deg, #6d28d9 0%, #4c1d95 100%);
      border-color: var(--border-purple);
      cursor: pointer;
    }

    .stat-head {
      font-size: 10.5px;
      font-weight: 700;
      letter-spacing: 0.06em;
      color: var(--muted);
      text-transform: uppercase;
      margin-bottom: 8px;
    }

    .stat-card.cta-purple .stat-head,
    .stat-card.cta-purple .stat-meta {
      color: rgba(255, 255, 255, 0.85);
    }

    .stat-num {
      font-size: 24px;
      font-weight: 800;
      margin-bottom: 6px;
    }

    .stat-meta {
      font-size: 11px;
      color: var(--muted);
    }

    .content-grid {
      display: grid;
      grid-template-columns: 1.85fr 1fr;
      gap: 16px;
      margin-bottom: 18px;
    }

    .panel-card {
      background: var(--card-bg);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 16px 18px;
      margin-bottom: 16px;
    }

    .panel-title {
      font-size: 13.5px;
      font-weight: 700;
      margin-bottom: 12px;
      display: flex;
      align-items: center;
      justify-content: space-between;
    }

    .perf-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 11px 12px;
      border-radius: 10px;
      background: var(--card-soft);
      border: 1px solid rgba(148, 163, 255, 0.08);
      margin-bottom: 9px;
    }

    .perf-left {
      display: flex;
      align-items: center;
      gap: 10px;
    }

    .perf-badge {
      width: 28px;
      height: 28px;
      border-radius: 8px;
      background: rgba(124, 58, 237, 0.25);
      color: #ddd6fe;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 12px;
      font-weight: 700;
    }

    .tag-role {
      font-size: 10px;
      padding: 2px 7px;
      border-radius: 999px;
      background: rgba(124, 58, 237, 0.22);
      color: #c4b5fd;
      margin-left: 6px;
    }

    .quick-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 10px;
    }

    .quick-btn {
      padding: 14px 10px;
      border-radius: 10px;
      border: 1px solid var(--border);
      background: var(--card-soft);
      color: var(--text);
      font-size: 11px;
      font-weight: 700;
      text-transform: uppercase;
      cursor: pointer;
    }

    .quick-btn:hover {
      border-color: var(--purple-bright);
    }

    .info-line {
      display: flex;
      justify-content: space-between;
      padding: 8px 0;
      border-bottom: 1px solid rgba(148, 163, 255, 0.08);
      font-size: 12px;
    }

    .info-line:last-child {
      border-bottom: 0;
    }

    .form-2col {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 10px;
    }

    .btn-mini {
      padding: 6px 10px;
      border-radius: 7px;
      border: 1px solid var(--border);
      background: var(--card-soft);
      color: var(--text);
      font-size: 11px;
      font-weight: 700;
      cursor: pointer;
    }

    .btn-action-copy {
      padding: 5px 8px;
      border-radius: 6px;
      border: 1px solid rgba(34, 197, 94, 0.4);
      background: rgba(34, 197, 94, 0.14);
      color: #86efac;
      font-size: 10.5px;
      font-weight: 700;
      cursor: pointer;
      margin-right: 4px;
      margin-bottom: 3px;
    }

    .btn-action-view {
      padding: 5px 8px;
      border-radius: 6px;
      border: 1px solid rgba(139, 92, 246, 0.48);
      background: rgba(139, 92, 246, 0.18);
      color: #ddd6fe;
      font-size: 10.5px;
      font-weight: 700;
      cursor: pointer;
      margin-right: 4px;
      margin-bottom: 3px;
    }

    .btn-action-reset {
      padding: 5px 8px;
      border-radius: 6px;
      border: 1px solid rgba(56, 189, 248, 0.4);
      background: rgba(56, 189, 248, 0.14);
      color: #7dd3fc;
      font-size: 10.5px;
      font-weight: 700;
      cursor: pointer;
      margin-right: 4px;
      margin-bottom: 3px;
    }

    .btn-action-revoke {
      padding: 5px 8px;
      border-radius: 6px;
      border: 1px solid rgba(239, 68, 68, 0.4);
      background: rgba(239, 68, 68, 0.16);
      color: #fca5a5;
      font-size: 10.5px;
      font-weight: 700;
      cursor: pointer;
      margin-bottom: 3px;
    }

    .dev-pill {
      display: inline-block;
      padding: 3px 8px;
      border-radius: 999px;
      background: rgba(56, 189, 248, 0.14);
      border: 1px solid rgba(56, 189, 248, 0.35);
      color: #7dd3fc;
      font-size: 11px;
      font-weight: 700;
    }

    .result-box {
      margin-top: 10px;
      padding: 10px 12px;
      border-radius: 9px;
      background: #0b0e1c;
      border: 1px dashed rgba(139, 92, 246, 0.45);
      color: #86efac;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 12px;
      overflow-wrap: anywhere;
    }

    .result-box:empty {
      display: none;
    }

    .table-scroll {
      width: 100%;
      overflow-x: auto;
    }

    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 12px;
    }

    th,
    td {
      padding: 9px 10px;
      border-bottom: 1px solid rgba(148, 163, 255, 0.1);
      text-align: left;
      overflow-wrap: anywhere;
    }

    th {
      color: var(--muted);
      font-size: 11px;
      text-transform: uppercase;
    }

    /* MODAL DEVICE 1 PER 1 */
    .modal-backdrop {
      position: fixed;
      inset: 0;
      background: rgba(4, 6, 14, 0.78);
      backdrop-filter: blur(4px);
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 16px;
      z-index: 999;
    }

    .modal-card {
      width: 100%;
      max-width: 560px;
      background: var(--card-bg);
      border: 1px solid var(--border-purple);
      border-radius: 14px;
      padding: 18px;
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.7);
    }

    .modal-head {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 12px;
    }

    .modal-title {
      font-size: 15px;
      font-weight: 700;
    }

    .modal-sub {
      font-size: 11.5px;
      color: var(--muted);
      margin-top: 3px;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      overflow-wrap: anywhere;
    }

    .device-list-box {
      max-height: 340px;
      overflow-y: auto;
      margin-top: 10px;
      border: 1px solid var(--border);
      border-radius: 10px;
      background: #0b0e1c;
    }

    .device-item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 10px 12px;
      border-bottom: 1px solid rgba(148, 163, 255, 0.08);
    }

    .device-item:last-child {
      border-bottom: 0;
    }

    .device-left {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
      flex: 1;
    }

    .device-num {
      flex-shrink: 0;
      min-width: 30px;
      height: 24px;
      padding: 0 6px;
      border-radius: 6px;
      background: rgba(124, 58, 237, 0.25);
      color: #ddd6fe;
      font-size: 11px;
      font-weight: 700;
      display: flex;
      align-items: center;
      justify-content: center;
    }

    .device-id-text {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 12px;
      color: #f3f4f8;
      overflow-wrap: anywhere;
    }

    .device-actions {
      display: flex;
      align-items: center;
      flex-shrink: 0;
    }

    .modal-foot {
      margin-top: 14px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
    }

    @media (max-width: 900px) {
      .stats-grid {
        grid-template-columns: 1fr 1fr;
      }
      .content-grid {
        grid-template-columns: 1fr;
      }
    }

    @media (max-width: 680px) {
      .app-shell {
        flex-direction: column;
      }
      .sidebar {
        width: 100%;
      }
      .form-2col {
        grid-template-columns: 1fr;
      }
    }
  </style>
</head>
<body>
  <div id="loginScreen" class="login-shell">
    <div class="login-logo">A</div>
    <div class="login-title">Welcome Back</div>
    <div class="login-sub">Sign in to AdamzEnggine License Panel</div>

    <div class="login-card">
      <div class="field-group">
        <label class="field-label" for="adminUserDisplay">Admin Alias</label>
        <input id="adminUserDisplay" class="light-input" type="text" value="Adam" />
      </div>
      <div class="field-group">
        <label class="field-label" for="adminSecret">Admin Secret</label>
        <input id="adminSecret" class="light-input" type="password" placeholder="Masukkan ADMIN_SECRET" onkeydown="if(event.key==='Enter')loginAdmin()" />
      </div>
      <button type="button" class="btn-primary" onclick="loginAdmin()">Sign In</button>
      <div id="loginMessage" class="status-note"></div>
    </div>

    <div class="login-footer">
      ADAMZ ENGGINE • Cloudflare Worker Control Panel<br />
      © 2026 AdamzEnggine
    </div>
  </div>

  <div id="dashboard" class="app-shell" hidden>
    <aside class="sidebar">
      <div>
        <div class="brand-box">
          <div class="brand-avatar">A</div>
          <div>
            <div class="brand-name" id="sidebarName">Adam</div>
            <div class="brand-role">License Manager</div>
          </div>
        </div>

        <div class="nav-section">Main</div>
        <button type="button" class="nav-btn active" onclick="jumpTo('secOverview')">Overview</button>
        <button type="button" class="nav-btn" onclick="jumpTo('secGenerate')">Generate Keys</button>
        <button type="button" class="nav-btn" onclick="jumpTo('secLicenses')">License Manager</button>

        <div class="nav-section">Configuration</div>
        <button type="button" class="nav-btn" onclick="jumpTo('secReseller')">Create New User</button>
        <button type="button" class="nav-btn" onclick="jumpTo('secResellerList')">Manage Users</button>
      </div>

      <div class="sidebar-foot">
        <div class="user-chip" id="chipUser">Adam • Owner</div>
        <button type="button" class="btn-logout" onclick="logoutAdmin()">Logout Session</button>
      </div>
    </aside>

    <main class="main-area" id="secOverview">
      <div class="top-bar">
        <div>
          <div class="page-title">Overview</div>
          <div class="page-sub" id="welcomeSub">Welcome back, Adam</div>
        </div>
        <div class="balance-pill">
          <div class="balance-label">Quota Pool</div>
          <div class="balance-val" id="quotaSummary">ACTIVE</div>
        </div>
      </div>

      <div class="stats-grid">
        <div class="stat-card">
          <div class="stat-head">Total Licenses</div>
          <div class="stat-num" id="statTotal">0</div>
          <div class="stat-meta">All time generated</div>
        </div>
        <div class="stat-card">
          <div class="stat-head">Active Keys</div>
          <div class="stat-num" id="statActive">0</div>
          <div class="stat-meta" style="color:#4ade80;">Currently running</div>
        </div>
        <div class="stat-card">
          <div class="stat-head">Unused Stock</div>
          <div class="stat-num" id="statUnused">0</div>
          <div class="stat-meta">Keys ready to claim</div>
        </div>
        <div class="stat-card cta-purple" onclick="jumpTo('secGenerate')">
          <div class="stat-head">Generate Keys</div>
          <div class="stat-num" style="font-size:16px;">Create Key</div>
          <div class="stat-meta">Generate new license instantly</div>
        </div>
      </div>

      <div class="content-grid">
        <div>
          <div class="panel-card">
            <div class="panel-title">
              <span>Top Performance</span>
              <button type="button" class="btn-mini" onclick="loadResellers()">REFRESH</button>
            </div>
            <div id="topPerformanceBox">
              <div class="perf-row">
                <div class="perf-left">
                  <div class="perf-badge">A</div>
                  <div>
                    <strong id="perfOwnerName">Adam</strong><span class="tag-role">OWNER</span>
                  </div>
                </div>
                <div style="text-align:right;">
                  <strong id="perfKeysCount">0</strong>
                  <div style="font-size:10px;color:#8f98b8;">KEYS</div>
                </div>
              </div>
            </div>
          </div>

          <div class="panel-card" id="secGenerate">
            <div class="panel-title"><span>Generate License Key</span></div>
            <div class="form-2col">
              <select id="duration">
                <option value="1h">1 Jam</option>
                <option value="3h">3 Jam</option>
                <option value="6h">6 Jam</option>
                <option value="12h">12 Jam</option>
                <option value="1d">1 Hari</option>
                <option value="3d">3 Hari</option>
                <option value="7d">7 Hari</option>
                <option value="14d">14 Hari</option>
                <option value="30d">30 Hari</option>
                <option value="permanent">Permanent</option>
              </select>
              <select id="devices">
                <option value="1">1 Device</option>
                <option value="2">2 Device</option>
                <option value="3">3 Device</option>
                <option value="5">5 Device</option>
                <option value="10">10 Device</option>
                <option value="100000">Unlimited Device</option>
              </select>
            </div>
            <input id="customKey" type="text" style="margin-top:10px;" placeholder="Custom Key opsional (contoh: ADAMZ-VIP-001)" />
            <button type="button" class="btn-primary" style="margin-top:10px;" onclick="generateKey()">GENERATE KEY</button>
            <div id="keyResult" class="result-box"></div>
          </div>
        </div>

        <div>
          <div class="panel-card">
            <div class="panel-title"><span>Quick Access</span></div>
            <div class="quick-grid">
              <button type="button" class="quick-btn" onclick="jumpTo('secGenerate')">+ Generate</button>
              <button type="button" class="quick-btn" onclick="jumpTo('secLicenses')">Licenses</button>
              <button type="button" class="quick-btn" style="grid-column:1 / -1;" onclick="jumpTo('secReseller')">+ Create Reseller</button>
            </div>
          </div>

          <div class="panel-card">
            <div class="panel-title"><span>Account Info</span></div>
            <div class="info-line"><span style="color:#8f98b8;">Username</span><strong id="infoUser">Adam</strong></div>
            <div class="info-line"><span style="color:#8f98b8;">Role</span><span class="tag-role" style="margin:0;">OWNER</span></div>
            <div class="info-line"><span style="color:#8f98b8;">Resellers</span><strong id="infoResellers">0</strong></div>
          </div>
        </div>
      </div>

      <div class="panel-card" id="secReseller">
        <div class="panel-title"><span>Buat Akun Reseller</span></div>
        <div class="form-2col">
          <input id="resellerUser" placeholder="Username (3-32 karakter)" />
          <input id="resellerPass" type="password" placeholder="Password minimal 12 karakter" />
          <input id="resellerQuota" type="number" min="1" value="50" placeholder="Kuota pembuatan key" />
          <select id="resellerDevices">
            <option value="1">Maksimal 1 device per key</option>
            <option value="2">Maksimal 2 device per key</option>
            <option value="3">Maksimal 3 device per key</option>
            <option value="5">Maksimal 5 device per key</option>
            <option value="10">Maksimal 10 device per key</option>
            <option value="100000">Unlimited device</option>
          </select>
        </div>
        <button type="button" class="btn-primary" style="margin-top:10px;" onclick="createReseller()">BUAT RESELLER</button>
        <div id="resellerResult" class="status-note"></div>
      </div>

      <div class="panel-card" id="secLicenses">
        <div class="panel-title">
          <span>Recent Activity & License Manager</span>
          <button type="button" class="btn-mini" onclick="loadKeys()">REFRESH</button>
        </div>
        <div id="keyActionNotice" class="status-note" style="margin-bottom:8px;"></div>
        <div id="keysList" class="table-scroll"></div>
      </div>

      <div class="panel-card" id="secResellerList">
        <div class="panel-title">
          <span>Daftar Reseller</span>
          <button type="button" class="btn-mini" onclick="loadResellers()">REFRESH</button>
        </div>
        <div id="resellerList" class="table-scroll"></div>
      </div>
    </main>
  </div>

  <!-- MODAL CEK DEVICE 1 PER 1 -->
  <div id="deviceModal" class="modal-backdrop" hidden onclick="if(event.target===this)closeDeviceModal()">
    <div class="modal-card">
      <div class="modal-head">
        <div>
          <div class="modal-title">Daftar Device Terhubung (1 per 1)</div>
          <div class="modal-sub" id="modalKeySubtitle">-</div>
        </div>
        <button type="button" class="btn-mini" onclick="closeDeviceModal()">TUTUP</button>
      </div>

      <input id="deviceSearchInput" type="text" placeholder="Cari Device ID / HWID..." oninput="renderModalDeviceList()" />

      <div id="modalDeviceList" class="device-list-box"></div>

      <div class="modal-foot">
        <span id="modalDeviceSummary" style="font-size:12px;color:#8f98b8;">0 device</span>
        <div>
          <button type="button" class="btn-action-reset" onclick="resetCurrentModalDevices()">Reset Semua Device</button>
          <button type="button" class="btn-mini" onclick="closeDeviceModal()">Selesai</button>
        </div>
      </div>
    </div>
  </div>

  <script>
    var adminToken = "";
    var cachedKeys = [];
    var activeModalKey = "";

    function escHtml(str) {
      return String(str == null ? "" : str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
    }

    function parseDeviceArray(raw) {
      return String(raw == null ? "" : raw)
        .split(",")
        .map(function(s) { return s.trim(); })
        .filter(Boolean);
    }

    function copyText(val, el) {
      if (navigator.clipboard) {
        navigator.clipboard.writeText(val);
      }
      if (el) {
        var old = el.textContent;
        el.textContent = "Copied";
        setTimeout(function() { el.textContent = old; }, 1200);
      }
    }

    function jumpTo(id) {
      var el = document.getElementById(id);
      if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
    }

    function logoutAdmin() {
      adminToken = "";
      cachedKeys = [];
      closeDeviceModal();
      document.getElementById("adminSecret").value = "";
      document.getElementById("dashboard").hidden = true;
      document.getElementById("loginScreen").style.display = "flex";
      document.getElementById("loginMessage").textContent = "Session cleared.";
    }

    async function api(path, data) {
      var response = await fetch(path, {
        method: data ? "POST" : "GET",
        headers: {
          "Authorization": "Bearer " + adminToken,
          "Content-Type": "application/json"
        },
        body: data ? JSON.stringify(data) : undefined
      });
      var result = await response.json();
      if (!response.ok) throw new Error(result.error || "Permintaan gagal");
      return result;
    }

    async function loginAdmin() {
      adminToken = document.getElementById("adminSecret").value.trim();
      var alias = document.getElementById("adminUserDisplay").value.trim() || "Adam";
      try {
        await api("/api/admin/stats");
        document.getElementById("sidebarName").textContent = alias;
        document.getElementById("welcomeSub").textContent = "Welcome back, " + alias;
        document.getElementById("infoUser").textContent = alias;
        document.getElementById("perfOwnerName").textContent = alias;
        document.getElementById("chipUser").textContent = alias + " • Owner";
        document.getElementById("loginScreen").style.display = "none";
        document.getElementById("dashboard").hidden = false;
        document.getElementById("loginMessage").textContent = "Login berhasil.";
        loadKeys();
        loadResellers();
      } catch (e) {
        document.getElementById("loginMessage").textContent = e.message;
        adminToken = "";
      }
    }

    async function generateKey() {
      var box = document.getElementById("keyResult");
      try {
        var customEl = document.getElementById("customKey");
        var customVal = customEl ? customEl.value.trim() : "";
        var result = await api("/api/admin/generate", {
          duration: document.getElementById("duration").value,
          devices: Number(document.getElementById("devices").value),
          custom_key: customVal || undefined
        });
        box.textContent = "KEY: " + result.key + " | Durasi: " + result.duration + " | Device: " + result.device_limit;
        if (customEl) customEl.value = "";
        loadKeys();
      } catch (e) {
        box.textContent = e.message;
      }
    }

    async function createReseller() {
      var box = document.getElementById("resellerResult");
      try {
        var result = await api("/api/admin/resellers", {
          username: document.getElementById("resellerUser").value.trim(),
          password: document.getElementById("resellerPass").value,
          key_quota: Number(document.getElementById("resellerQuota").value),
          max_devices: Number(document.getElementById("resellerDevices").value)
        });
        box.textContent = "Reseller berhasil dibuat: " + result.username;
        document.getElementById("resellerUser").value = "";
        document.getElementById("resellerPass").value = "";
        loadResellers();
      } catch (e) {
        box.textContent = e.message;
      }
    }

    function openDeviceModal(keyValue) {
      activeModalKey = keyValue;
      document.getElementById("deviceSearchInput").value = "";
      document.getElementById("deviceModal").hidden = false;
      renderModalDeviceList();
    }

    function closeDeviceModal() {
      activeModalKey = "";
      document.getElementById("deviceModal").hidden = true;
    }

    function renderModalDeviceList() {
      if (!activeModalKey) return;
      var item = cachedKeys.find(function(k) { return k.license_key === activeModalKey; });
      var listBox = document.getElementById("modalDeviceList");
      var subBox = document.getElementById("modalKeySubtitle");
      var sumBox = document.getElementById("modalDeviceSummary");

      if (!item) {
        listBox.innerHTML = "<div style='padding:14px;color:#8f98b8;font-size:12px;'>Key tidak ditemukan.</div>";
        return;
      }

      var devices = parseDeviceArray(item.device_id);
      var limitLabel = item.device_limit >= 100000 ? "Unlimited" : String(item.device_limit);
      subBox.textContent = item.license_key + " • Kapasitas: " + devices.length + " / " + limitLabel;
      sumBox.textContent = "Total terhubung: " + devices.length + " device";

      var keyword = document.getElementById("deviceSearchInput").value.trim().toLowerCase();
      var indexed = devices.map(function(dev, idx) {
        return { num: idx + 1, id: dev };
      }).filter(function(entry) {
        return !keyword || entry.id.toLowerCase().indexOf(keyword) !== -1;
      });

      if (indexed.length === 0) {
        listBox.innerHTML = "<div style='padding:16px;text-align:center;color:#8f98b8;font-size:12px;'>" +
          (devices.length === 0 ? "Belum ada device yang login menggunakan key ini." : "Tidak ada device yang cocok dengan pencarian.") +
          "</div>";
        return;
      }

      var htmlRows = "";
      indexed.forEach(function(entry) {
        var safeDev = encodeURIComponent(entry.id);
        htmlRows += "<div class='device-item'>" +
          "<div class='device-left'>" +
            "<span class='device-num'>#" + entry.num + "</span>" +
            "<span class='device-id-text'>" + escHtml(entry.id) + "</span>" +
          "</div>" +
          "<div class='device-actions'>" +
            "<button type='button' class='btn-action-copy' data-d='" + safeDev + "' onclick='copyText(decodeURIComponent(this.dataset.d), this)'>Copy</button>" +
            "<button type='button' class='btn-action-revoke' data-d='" + safeDev + "' onclick='removeSingleDevice(decodeURIComponent(this.dataset.d))'>Hapus</button>" +
          "</div>" +
        "</div>";
      });
      listBox.innerHTML = htmlRows;
    }

    async function removeSingleDevice(deviceId) {
      if (!activeModalKey || !deviceId) return;
      var notice = document.getElementById("keyActionNotice");
      try {
        await api("/api/admin/remove-device", {
          license_key: activeModalKey,
          device_id: deviceId
        });
        notice.textContent = "Device " + deviceId + " dihapus dari key " + activeModalKey;
        await loadKeys();
        renderModalDeviceList();
      } catch (e) {
        notice.textContent = e.message;
      }
    }

    async function resetCurrentModalDevices() {
      if (!activeModalKey) return;
      await resetDeviceKey(activeModalKey);
      renderModalDeviceList();
    }

    async function resetDeviceKey(keyValue) {
      var notice = document.getElementById("keyActionNotice");
      try {
        var result = await api("/api/admin/reset-device", { license_key: keyValue });
        notice.textContent = "Semua device di-reset untuk key: " + result.license_key;
        await loadKeys();
      } catch (e) {
        notice.textContent = e.message;
      }
    }

    async function revokeKey(keyValue) {
      var notice = document.getElementById("keyActionNotice");
      try {
        var result = await api("/api/admin/revoke", { license_key: keyValue });
        notice.textContent = "Key berhasil di-revoke: " + result.license_key;
        await loadKeys();
      } catch (e) {
        notice.textContent = e.message;
      }
    }

    async function loadKeys() {
      try {
        var result = await api("/api/admin/keys");
        var keys = result.keys || [];
        cachedKeys = keys;
        var activeCount = 0;
        var unusedCount = 0;

        var out = "<table><tr><th>Key</th><th>Status</th><th>Durasi</th><th>Device</th><th>Aksi</th></tr>";
        keys.forEach(function(x) {
          if (x.status === "active") activeCount += 1;
          if (x.status === "unused") unusedCount += 1;
          var devArr = parseDeviceArray(x.device_id);
          var limitText = x.device_limit >= 100000 ? "Unlimited" : String(x.device_limit);
          var safeKey = encodeURIComponent(x.license_key);

          var copyBtn = "<button type='button' class='btn-action-copy' data-k='" + safeKey + "' onclick='copyText(decodeURIComponent(this.dataset.k), this)'>Copy</button>";
          var viewDevBtn = "<button type='button' class='btn-action-view' data-k='" + safeKey + "' onclick='openDeviceModal(decodeURIComponent(this.dataset.k))'>Cek Device (" + devArr.length + ")</button>";
          var resetBtn = "<button type='button' class='btn-action-reset' data-k='" + safeKey + "' onclick='resetDeviceKey(decodeURIComponent(this.dataset.k))'>Reset Dev</button>";
          var revokeBtn = x.status === "revoked"
            ? "<span style='color:#8f98b8;'>Revoked</span>"
            : "<button type='button' class='btn-action-revoke' data-k='" + safeKey + "' onclick='revokeKey(decodeURIComponent(this.dataset.k))'>Revoke</button>";

          out += "<tr>" +
            "<td>" + escHtml(x.license_key) + "</td>" +
            "<td>" + escHtml(x.status) + "</td>" +
            "<td>" + (x.is_permanent ? "Permanent" : escHtml(x.duration_seconds) + " detik") + "</td>" +
            "<td><span class='dev-pill'>" + devArr.length + " / " + escHtml(limitText) + "</span></td>" +
            "<td>" + copyBtn + viewDevBtn + resetBtn + revokeBtn + "</td>" +
          "</tr>";
        });

        document.getElementById("keysList").innerHTML = out + "</table>";
        document.getElementById("statTotal").textContent = String(keys.length);
        document.getElementById("statActive").textContent = String(activeCount);
        document.getElementById("statUnused").textContent = String(unusedCount);
        document.getElementById("perfKeysCount").textContent = String(keys.length);
      } catch (e) {
        document.getElementById("keysList").textContent = e.message;
      }
    }

    async function loadResellers() {
      try {
        var result = await api("/api/admin/resellers");
        var list = result.resellers || [];
        document.getElementById("infoResellers").textContent = String(list.length);

        var out = "<table><tr><th>Username</th><th>Kuota</th><th>Terpakai</th><th>Device</th></tr>";
        list.forEach(function(x) {
          out += "<tr><td>" + escHtml(x.username) + "</td><td>" + escHtml(x.key_quota) +
            "</td><td>" + escHtml(x.keys_created) + "</td><td>" +
            (x.max_devices >= 100000 ? "Unlimited" : escHtml(x.max_devices)) + "</td></tr>";
        });
        document.getElementById("resellerList").innerHTML = out + "</table>";
      } catch (e) {
        document.getElementById("resellerList").textContent = e.message;
      }
    }
  </script>
</body>
</html>`);
}

async function telegramSend(env, chatId, text) {
  if (!env.TELEGRAM_BOT_TOKEN) return;
  await fetch("https://api.telegram.org/bot" + env.TELEGRAM_BOT_TOKEN + "/sendMessage", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text })
  });
}

async function handleTelegram(request, env) {
  if (!env.TELEGRAM_BOT_TOKEN) return json({ error: "TELEGRAM_BOT_TOKEN belum diatur" }, 500);
  if (env.TELEGRAM_WEBHOOK_SECRET) {
    const supplied = request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "";
    if (!safeEqual(supplied, env.TELEGRAM_WEBHOOK_SECRET)) return json({ error: "Unauthorized" }, 401);
  }

  let update;
  try {
    update = await request.json();
  } catch (e) {
    return json({ ok: true });
  }

  const message = update.message;
  if (!message || !message.chat || !message.from || !message.text) return json({ ok: true });

  const chatId = String(message.chat.id);
  const telegramId = String(message.from.id);
  const text = message.text.trim();

  if (text.startsWith("/start")) {
    const parts = text.split(/\s+/);
    const referralCode = parts.length > 1 ? parts[1] : null;
    let user = await env.DB.prepare(
      "SELECT * FROM tg_referral_users WHERE telegram_id=?"
    ).bind(telegramId).first();

    if (!user) {
      const ownCode = randomHex(5).toUpperCase();
      let referredBy = null;
      if (referralCode) {
        const inviter = await env.DB.prepare(
          "SELECT telegram_id FROM tg_referral_users WHERE referral_code=?"
        ).bind(referralCode).first();
        if (inviter && inviter.telegram_id !== telegramId) referredBy = inviter.telegram_id;
      }

      await env.DB.prepare(
        "INSERT INTO tg_referral_users (telegram_id,username,first_name,referral_code,referred_by) VALUES (?,?,?,?,?)"
      ).bind(telegramId, message.from.username || "", message.from.first_name || "", ownCode, referredBy).run();

      if (referredBy) {
        await env.DB.prepare(
          "INSERT OR IGNORE INTO tg_referral_events (inviter_id,invited_id) VALUES (?,?)"
        ).bind(referredBy, telegramId).run();
      }
      user = { referral_code: ownCode };
    }

    const botName = env.TELEGRAM_BOT_USERNAME || "USERNAME_BOT";
    const link = "https://t.me/" + botName + "?start=" + user.referral_code;
    await telegramSend(
      env,
      chatId,
      "Selamat datang di AdamzEnggine!\nKode referral kamu: " + user.referral_code +
      "\nLink referral: " + link +
      "\nJumlah referral tercatat: " +
      await countReferrals(env.DB, telegramId) +
      "\nCatatan: reward referral akan diatur oleh admin."
    );
  } else if (text === "/referral") {
    const user = await env.DB.prepare(
      "SELECT referral_code FROM tg_referral_users WHERE telegram_id=?"
    ).bind(telegramId).first();
    if (!user) {
      await telegramSend(env, chatId, "Ketik /start terlebih dahulu.");
    } else {
      const botName = env.TELEGRAM_BOT_USERNAME || "USERNAME_BOT";
      const count = await countReferrals(env.DB, telegramId);
      await telegramSend(
        env,
        chatId,
        "Link referral: https://t.me/" + botName +
        "?start=" + user.referral_code + "\nReferral tercatat: " + count
      );
    }
  } else {
    await telegramSend(env, chatId, "Perintah tersedia: /start dan /referral");
  }

  return json({ ok: true });
}

async function countReferrals(db, id) {
  const row = await db.prepare(
    "SELECT COUNT(*) AS total FROM tg_referral_events WHERE inviter_id=?"
  ).bind(id).first();
  return row ? row.total : 0;
}

export default {
  async fetch(request, env) {
    try {
      if (request.method === "OPTIONS") return new Response(null, { headers: CORS });
      if (!env.DB) return json({ error: "D1 binding bernama DB belum dipasang." }, 500);

      await setup(env.DB);
      const url = new URL(request.url);
      const path = url.pathname;

      if (path === "/api/validate" && request.method === "POST") {
        let body = {};
        try {
          body = await request.json();
        } catch (err) {
          return json({ valid: false, reason: "Format request tidak valid." }, 400);
        }

        try {
          const key = String(body.key || body.license_key || "").trim();
          const deviceId = String(body.device_id || body.deviceId || body.hwid || "").trim();

          if (!key) {
            return json({ valid: false, reason: "Key lisensi kosong." }, 400);
          }

          let row = await env.DB.prepare(
            "SELECT rowid, * FROM license_keys WHERE license_key = ?"
          ).bind(key).first();

          if (!row) {
            const res = await env.DB.prepare("SELECT rowid, * FROM license_keys").all();
            const rows = res?.results || [];
            row = rows.find((r) => {
              const kVal = r.license_key ?? r.key_code ?? r.key ?? "";
              return String(kVal).trim() === key;
            });
          }

          if (!row) {
            return json({ valid: false, reason: "Key tidak valid atau tidak terdaftar." }, 200);
          }

          const status = String(row.status || "").toLowerCase();
          if (status === "revoked" || status === "expired") {
            return json({ valid: false, reason: "Key telah " + status + "." }, 200);
          }

          const hasCol = (col) => Object.prototype.hasOwnProperty.call(row, col);
          const idCol = row.rowid !== undefined && row.rowid !== null
            ? "rowid"
            : (row.id !== undefined && row.id !== null
              ? "id"
              : (hasCol("license_key") ? "license_key" : (hasCol("key_code") ? "key_code" : "key")));
          const idVal = row[idCol] ?? null;

          const devCol = hasCol("device_id") ? "device_id" : (hasCol("hwid") ? "hwid" : null);
          const hasStatusCol = hasCol("status");
          const hasExpiresCol = hasCol("expires_at");

          const now = Date.now();
          const isPermanent = Number(row.is_permanent ?? 0) === 1;
          const deviceLimit = Number(row.device_limit ?? 1) || 1;
          const rawDevStr = devCol && row[devCol] != null ? String(row[devCol]) : "";
          let devices = rawDevStr.split(",").map((s) => s.trim()).filter(Boolean);
          let expiresAt = hasExpiresCol && row.expires_at ? String(row.expires_at) : null;

          if (status === "unused") {
            const durSec = Number(row.duration_seconds ?? 86400) || 86400;
            expiresAt = isPermanent ? null : new Date(now + durSec * 1000).toISOString();
            if (deviceId && !devices.includes(deviceId)) {
              devices.push(deviceId);
            }

            if (idVal !== null) {
              const sets = [];
              const binds = [];
              if (hasStatusCol) {
                sets.push("status = ?");
                binds.push("active");
              }
              if (devCol) {
                sets.push(`${devCol} = ?`);
                binds.push(devices.length > 0 ? devices.join(",") : null);
              }
              if (hasExpiresCol) {
                sets.push("expires_at = ?");
                binds.push(expiresAt ?? null);
              }
              if (sets.length > 0) {
                binds.push(idVal);
                await env.DB.prepare(
                  `UPDATE license_keys SET ${sets.join(", ")} WHERE ${idCol} = ?`
                ).bind(...binds).run();
              }
            }
          } else {
            if (!isPermanent && expiresAt && !Number.isNaN(Date.parse(expiresAt)) && Date.parse(expiresAt) <= now) {
              if (idVal !== null && hasStatusCol) {
                await env.DB.prepare(
                  `UPDATE license_keys SET status = 'expired' WHERE ${idCol} = ?`
                ).bind(idVal).run();
              }
              return json({ valid: false, reason: "Masa aktif lisensi telah habis." }, 200);
            }

            if (deviceId && !devices.includes(deviceId)) {
              if (deviceLimit < 100000 && devices.length >= deviceLimit) {
                return json({ valid: false, reason: "Batas maksimal device tercapai." }, 200);
              }
              devices.push(deviceId);
              if (idVal !== null && devCol) {
                await env.DB.prepare(
                  `UPDATE license_keys SET ${devCol} = ? WHERE ${idCol} = ?`
                ).bind(devices.join(","), idVal).run();
              }
            }
          }

          let remainingText = "Permanent";
          if (!isPermanent && expiresAt && !Number.isNaN(Date.parse(expiresAt))) {
            const diffMs = Math.max(0, Date.parse(expiresAt) - now);
            const totalHours = Math.floor(diffMs / 3600000);
            const days = Math.floor(totalHours / 24);
            const hours = totalHours % 24;
            remainingText = days + "d " + hours + "h";
          }

          return json({
            valid: true,
            reason: "Lisensi aktif.",
            seller: "AdamzStore",
            device_id: deviceId || devices[0] || "",
            expires_at: expiresAt,
            permanent: isPermanent,
            remaining: remainingText
          }, 200);
        } catch (err) {
          return json({
            valid: false,
            reason: "Error server: " + String(err?.message || err)
          }, 500);
        }
      }

      if (path === "/api/bot/claim" && request.method === "POST") {
        const supplied = request.headers.get("X-Bot-Secret") || "";

        if (!env.BOT_API_SECRET || !safeEqual(supplied, env.BOT_API_SECRET)) {
          return json({ error: "Unauthorized" }, 401);
        }

        const data = await request.json();
        const telegramId = String(data.telegram_id || "");

        if (!/^\d{1,20}$/.test(telegramId)) {
          return json({ error: "Telegram ID tidak valid" }, 400);
        }

        try {
          const license = await createLicense(
            env.DB,
            { duration: "1d", devices: 1 },
            "telegram:" + telegramId
          );

          return json({
            ok: true,
            key: license.key,
            duration: "1d",
            device_limit: 1
          });
        } catch (e) {
          console.error("BOT CLAIM ERROR:", e);
          return json({
            error: e.message,
            detail: e.cause?.message || null
          }, 500);
        }
      }

      if (path === "/" || path === "/panel" || path === "/admin") return adminPage();
      if (path === "/telegram" && request.method === "POST") return handleTelegram(request, env);

      if (path.startsWith("/api/admin/")) {
        if (!env.ADMIN_SECRET || !safeEqual(getBearer(request), env.ADMIN_SECRET)) {
          return json({ error: "Unauthorized. Periksa ADMIN_SECRET." }, 401);
        }

        if (path === "/api/admin/stats") {
          const keys = await env.DB.prepare("SELECT COUNT(*) AS n FROM license_keys").first();
          const resellers = await env.DB.prepare("SELECT COUNT(*) AS n FROM reseller_accounts").first();
          return json({ keys: keys.n, resellers: resellers.n });
        }

        if (path === "/api/admin/generate" && request.method === "POST") {
          const data = await request.json();
          try {
            return json({ ok: true, ...await createLicense(env.DB, data, "owner") });
          } catch (e) {
            return json({ error: e.message }, 400);
          }
        }

        if (path === "/api/admin/remove-device" && request.method === "POST") {
          const data = await request.json();
          const licenseKey = String(data.license_key || data.key || "").trim();
          const targetDevice = String(data.device_id || "").trim();
          if (!licenseKey || !targetDevice) {
            return json({ error: "License key dan device_id wajib diisi." }, 400);
          }

          const existing = await env.DB.prepare(
            "SELECT license_key, device_id FROM license_keys WHERE license_key = ?"
          ).bind(licenseKey).first();
          if (!existing) return json({ error: "Key tidak ditemukan." }, 404);

          const updatedList = String(existing.device_id || "")
            .split(",")
            .map(s => s.trim())
            .filter(Boolean)
            .filter(d => d !== targetDevice);

          await env.DB.prepare(
            "UPDATE license_keys SET device_id = ? WHERE license_key = ?"
          ).bind(updatedList.length > 0 ? updatedList.join(",") : null, licenseKey).run();

          await env.DB.prepare(
            "INSERT INTO license_audit (license_key, action, actor) VALUES (?, ?, 'owner')"
          ).bind(licenseKey, "remove_device:" + targetDevice).run();

          return json({ ok: true, license_key: licenseKey, devices: updatedList });
        }

        if (path === "/api/admin/reset-device" && request.method === "POST") {
          const data = await request.json();
          const licenseKey = String(data.license_key || data.key || "").trim();
          if (!licenseKey) return json({ error: "License key wajib diisi." }, 400);

          const existing = await env.DB.prepare(
            "SELECT license_key FROM license_keys WHERE license_key = ?"
          ).bind(licenseKey).first();
          if (!existing) return json({ error: "Key tidak ditemukan." }, 404);

          await env.DB.prepare(
            "UPDATE license_keys SET device_id = NULL WHERE license_key = ?"
          ).bind(licenseKey).run();

          await env.DB.prepare(
            "INSERT INTO license_audit (license_key, action, actor) VALUES (?, 'reset_device', 'owner')"
          ).bind(licenseKey).run();

          return json({ ok: true, license_key: licenseKey });
        }

        if (path === "/api/admin/revoke" && request.method === "POST") {
          const data = await request.json();
          const licenseKey = String(data.license_key || data.key || "").trim();
          if (!licenseKey) return json({ error: "License key wajib diisi." }, 400);

          const existing = await env.DB.prepare(
            "SELECT license_key FROM license_keys WHERE license_key = ?"
          ).bind(licenseKey).first();
          if (!existing) return json({ error: "Key tidak ditemukan." }, 404);

          await env.DB.prepare(
            "UPDATE license_keys SET status = 'revoked' WHERE license_key = ?"
          ).bind(licenseKey).run();

          await env.DB.prepare(
            "INSERT INTO license_audit (license_key, action, actor) VALUES (?, 'revoked', 'owner')"
          ).bind(licenseKey).run();

          return json({ ok: true, license_key: licenseKey });
        }

        if (path === "/api/admin/keys") {
          const result = await env.DB.prepare(
            "SELECT license_key,status,duration_seconds,is_permanent,device_limit,device_id,created_at,expires_at " +
            "FROM license_keys ORDER BY rowid DESC LIMIT 100"
          ).all();
          return json({ keys: result.results });
        }

        if (path === "/api/admin/resellers" && request.method === "POST") {
          const data = await request.json();
          const username = String(data.username || "").trim();
          const password = String(data.password || "");
          const quota = Number(data.key_quota);
          const maxDevices = Number(data.max_devices);

          if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(username) ||
              password.length < 12 || !Number.isInteger(quota) || quota < 1 ||
              !Number.isInteger(maxDevices) || maxDevices < 1 || maxDevices > 100000) {
            return json({ error: "Username tidak valid, password minimal 12 karakter, kuota/device harus valid." }, 400);
          }

          const hashed = await passwordHash(password);
          try {
            await env.DB.prepare(
              "INSERT INTO reseller_accounts (username,password_hash,password_salt,key_quota,max_devices) VALUES (?,?,?,?,?)"
            ).bind(username, hashed.hash, hashed.salt, quota, maxDevices).run();
            return json({ ok: true, username });
          } catch (e) {
            return json({ error: "Username reseller sudah digunakan." }, 409);
          }
        }

        if (path === "/api/admin/resellers") {
          const result = await env.DB.prepare(
            "SELECT username,key_quota,keys_created,max_devices,active FROM reseller_accounts ORDER BY id DESC"
          ).all();
          return json({ resellers: result.results });
        }

        return json({ error: "Endpoint admin tidak ditemukan." }, 404);
      }

      if (path === "/api/reseller/generate" && request.method === "POST") {
        const data = await request.json();
        const username = String(data.username || "").trim();
        const password = String(data.password || "");
        const reseller = await env.DB.prepare(
          "SELECT * FROM reseller_accounts WHERE username=? AND active=1"
        ).bind(username).first();

        if (!reseller) return json({ error: "Login reseller gagal." }, 401);
        const check = await passwordHash(password, reseller.password_salt);
        if (!safeEqual(check.hash, reseller.password_hash)) return json({ error: "Login reseller gagal." }, 401);
        if (reseller.keys_created >= reseller.key_quota) return json({ error: "Kuota reseller habis." }, 403);

        const devices = Number(data.devices);
        if (!Number.isInteger(devices) || devices < 1 || devices > reseller.max_devices) {
          return json({ error: "Batas device melebihi izin reseller." }, 403);
        }

        try {
          const license = await createLicense(env.DB, data, "reseller:" + username);
          await env.DB.prepare(
            "UPDATE reseller_accounts SET keys_created=keys_created+1 WHERE id=?"
          ).bind(reseller.id).run();
          return json({ ok: true, ...license });
        } catch (e) {
          return json({ error: e.message }, 400);
        }
      }

      if (path === "/api/license/validate" && request.method === "POST") {
        const data = await request.json();
        const key = String(data.key || "").trim();
        const deviceId = String(data.device_id || "").trim();

        if (!key || !deviceId) return json({ valid: false, reason: "missing_fields" }, 400);

        const license = await env.DB.prepare(
          "SELECT rowid, * FROM license_keys WHERE license_key=?"
        ).bind(key).first();

        if (!license) return json({ valid: false, reason: "not_found" });
        if (license.status === "revoked" || license.status === "expired") {
          return json({ valid: false, reason: license.status });
        }

        const now = Date.now();
        let devices = (license.device_id || "").split(",").map(s => s.trim()).filter(Boolean);

        if (license.status === "unused") {
          const expiresAt = license.is_permanent
            ? null
            : new Date(now + Number(license.duration_seconds || 86400) * 1000).toISOString();

          await env.DB.prepare(
            "UPDATE license_keys SET status='active',device_id=?,expires_at=? WHERE rowid=?"
          ).bind(deviceId, expiresAt, license.rowid).run();

          return json({ valid: true, expires_at: expiresAt, permanent: !!license.is_permanent });
        }

        if (!license.is_permanent && license.expires_at &&
            Date.parse(license.expires_at) <= now) {
          await env.DB.prepare("UPDATE license_keys SET status='expired' WHERE rowid=?")
            .bind(license.rowid).run();
          return json({ valid: false, reason: "expired" });
        }

        if (!devices.includes(deviceId)) {
          if (Number(license.device_limit) < 100000 &&
              devices.length >= Number(license.device_limit)) {
            return json({ valid: false, reason: "device_limit" });
          }
          devices.push(deviceId);
          await env.DB.prepare("UPDATE license_keys SET device_id=? WHERE rowid=?")
            .bind(devices.join(","), license.rowid).run();
        }

        return json({
          valid: true,
          expires_at: license.expires_at,
          permanent: !!license.is_permanent
        });
      }

      return json({ error: "Route tidak ditemukan." }, 404);
    } catch (error) {
      return json({ error: "Terjadi kesalahan server.", detail: error.message }, 500);
    }
  }
};

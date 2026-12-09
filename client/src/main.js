import "./style.css";
import { supabase, supabaseReady } from "./supabase.js";

const app = document.querySelector("#app");
app.innerHTML = `
  <main class="shell">
    <header class="topbar">
      <div class="brand"><span class="brand-mark">RO</span><div><strong>Ragnarok Online</strong><small>Browser Edition · Pre-Renewal</small></div></div>
      <span class="status"><i></i> SUPABASE AUTH</span>
    </header>
    <section class="hero">
      <p class="eyebrow">CLASSIC MMORPG · PRE-RENEWAL TARGET</p>
      <h1>Adventure begins<br /><em>in your browser.</em></h1>
      <p class="intro">Ragnarok Online สำหรับเล่นผ่านเว็บบนมือถือและคอมพิวเตอร์</p>
    </section>
    <section class="auth-panel">
      <div class="auth-copy"><p class="eyebrow">PLAYER ACCOUNT</p><h2>บัญชีผู้เล่น</h2><p>สมัครสมาชิกหรือเข้าสู่ระบบด้วยอีเมลผ่าน Supabase Auth</p></div>
      <form id="auth-form">
        <label>อีเมล<input id="email" type="email" autocomplete="email" required placeholder="player@example.com" /></label>
        <label>รหัสผ่าน<input id="password" type="password" autocomplete="current-password" minlength="8" required placeholder="อย่างน้อย 8 ตัวอักษร" /></label>
        <div class="actions"><button type="submit" id="login">เข้าสู่ระบบ</button><button type="button" class="secondary" id="signup">สมัครสมาชิก</button></div>
        <p id="auth-message" role="status">กำลังตรวจสอบการตั้งค่าระบบ...</p>
      </form>
    </section>
    <section class="account-panel" id="account-panel" hidden>
      <div><p class="eyebrow">SIGNED IN</p><h2 id="player-email"></h2><p id="link-status"></p></div>
      <button type="button" class="secondary" id="logout">ออกจากระบบ</button>
      <div class="account-data"><h3>ประกาศจาก GM</h3><div id="announcements">กำลังโหลด...</div><h3>บัญชีเกม</h3><pre id="profile-data">กำลังโหลด...</pre></div>
    </section>
    <section class="status-grid" aria-label="Project components">
      <article><span>01</span><strong>Supabase Auth</strong><small>บัญชีและ session ผู้เล่น</small></article>
      <article><span>02</span><strong>rAthena</strong><small>Gameplay authoritative · ยังไม่เชื่อม DB</small></article>
      <article><span>03</span><strong>WebSocket Proxy</strong><small>ต้องตั้งค่าตาม packet/client version</small></article>
      <article><span>04</span><strong>Game Assets</strong><small>นำเข้า GRF/SPR/ACT/MAP ที่ได้รับอนุญาต</small></article>
    </section>
    <footer>Ragnarok Browser Online · Development build</footer>
  </main>
`;

const message = (value, error = false) => {
  const node = document.querySelector("#auth-message");
  node.textContent = value;
  node.dataset.error = error ? "true" : "false";
};
const authForm = document.querySelector("#auth-form");
const email = document.querySelector("#email");
const password = document.querySelector("#password");

async function loadAccount(session) {
  document.querySelector("#auth-form").hidden = true;
  document.querySelector("#account-panel").hidden = false;
  document.querySelector("#player-email").textContent = session.user.email || "Player";
  const headers = { Authorization: `Bearer ${session.access_token}` };
  const [me, announcements] = await Promise.all([
    fetch("/api/me", { headers }).then(r => r.json()),
    fetch("/api/announcements").then(r => r.json())
  ]);
  document.querySelector("#link-status").textContent = me.rathenaLinked
    ? `เชื่อม rAthena Account ID: ${me.profile.rathena_account_id}`
    : "บัญชี Supabase พร้อมแล้ว แต่ยังไม่ได้เชื่อมบัญชี rAthena";
  document.querySelector("#profile-data").textContent = JSON.stringify(me.profile || { status: "รอการเชื่อมบัญชี rAthena" }, null, 2);
  const list = document.querySelector("#announcements");
  list.replaceChildren();
  for (const item of (announcements.announcements || [])) {
    const card = document.createElement("article");
    const title = document.createElement("strong");
    const body = document.createElement("p");
    title.textContent = item.title;
    body.textContent = item.body;
    card.append(title, body);
    list.append(card);
  }
  if (!list.childElementCount) list.textContent = "ยังไม่มีประกาศ";
}
async function refresh() {
  if (!supabaseReady) {
    message("ยังไม่ได้ตั้งค่า VITE_SUPABASE_URL และ VITE_SUPABASE_PUBLISHABLE_KEY ใน Environment Variables", true);
    document.querySelector("#login").disabled = true;
    document.querySelector("#signup").disabled = true;
    return;
  }
  const { data: { session } } = await supabase.auth.getSession();
  if (session) {
    try { await loadAccount(session); }
    catch { message("เข้าสู่ระบบแล้ว แต่โหลดข้อมูล backend ไม่สำเร็จ", true); }
  }
}
authForm.addEventListener("submit", async event => {
  event.preventDefault();
  if (!supabase) return;
  message("กำลังเข้าสู่ระบบ...");
  const { error } = await supabase.auth.signInWithPassword({ email: email.value, password: password.value });
  if (error) return message(error.message, true);
  const { data: { session } } = await supabase.auth.getSession();
  if (session) await loadAccount(session);
});
document.querySelector("#signup").addEventListener("click", async () => {
  if (!supabase) return;
  message("กำลังสมัครสมาชิก...");
  const { data, error } = await supabase.auth.signUp({ email: email.value, password: password.value });
  if (error) return message(error.message, true);
  message(data.session ? "สมัครสมาชิกสำเร็จ" : "สมัครสำเร็จ กรุณาตรวจอีเมลเพื่อยืนยันบัญชี");
  if (data.session) await loadAccount(data.session);
});
document.querySelector("#logout").addEventListener("click", async () => {
  await supabase?.auth.signOut();
  document.querySelector("#account-panel").hidden = true;
  document.querySelector("#auth-form").hidden = false;
  message("ออกจากระบบแล้ว");
});
supabase?.auth.onAuthStateChange((_event, session) => {
  if (session) loadAccount(session).catch(() => {});
});
refresh();

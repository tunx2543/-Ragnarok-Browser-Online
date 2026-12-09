import "./style.css";

document.querySelector("#app").innerHTML = `
  <main class="shell">
    <header class="topbar">
      <div class="brand"><span class="brand-mark">RO</span><div><strong>Ragnarok Online</strong><small>Browser Edition</small></div></div>
      <span class="status"><i></i> PROJECT SHELL</span>
    </header>
    <section class="hero">
      <p class="eyebrow">CLASSIC MMORPG · PRE-RENEWAL TARGET</p>
      <h1>Adventure begins<br /><em>in your browser.</em></h1>
      <p class="intro">โครงการ Ragnarok Online สำหรับเล่นผ่านเว็บบนมือถือและคอมพิวเตอร์</p>
      <div class="notice">
        <strong>ยังอยู่ระหว่างเตรียมระบบ</strong>
        <p>หน้านี้เป็นโครงหน้าเริ่มต้น ยังไม่ได้เชื่อมต่อเซิร์ฟเวอร์ rAthena, ระบบล็อกอิน หรือไฟล์แผนที่และตัวละครจริง</p>
      </div>
    </section>
    <section class="status-grid" aria-label="Project components">
      <article><span>01</span><strong>Browser Client</strong><small>กำลังเตรียม roBrowserLegacy</small></article>
      <article><span>02</span><strong>Game Server</strong><small>rAthena · Pre-Renewal</small></article>
      <article><span>03</span><strong>Network Bridge</strong><small>WebSocket Proxy</small></article>
      <article><span>04</span><strong>Game Assets</strong><small>นำเข้าไฟล์ที่ได้รับอนุญาต</small></article>
    </section>
    <footer>Ragnarok Browser Online · Development build</footer>
  </main>
`;

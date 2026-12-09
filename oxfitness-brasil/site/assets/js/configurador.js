/* Configurador de cores MAXPUMP: troca a cor da estrutura, das partes móveis e do estofado na foto, na hora.
   Cada máquina tem a foto (config/<cod>.webp) e uma máscara (config/<cod>-mask.png):
   R = partes móveis, G = estrutura, B = estofado; o que não está em nenhuma (cromado, placas, pegadores) não muda. */
(() => {
  "use strict";
  const WHATS = "5541974007299";
  const CHAVE_LISTA = "oxbr-lista";
  const MAQUINAS = [
    { codigo: "A7066", nome: "Glute Isolator Pro", linha: "Evolution · Peso guiado" },
    { codigo: "A7075", nome: "Max Lunge Pro", linha: "Classic · Plate loaded" },
    { codigo: "A7086", nome: "Iso Incline Chest Press", linha: "Classic · Plate loaded" },
  ];
  const PARTES = [
    { id: "estrutura", nome: "Estrutura", canal: 1, paleta: "tinta", original: "Preto (original)" },
    { id: "moveis", nome: "Partes móveis", canal: 0, paleta: "tinta", original: "Vermelho (original)" },
    { id: "estofado", nome: "Estofado", canal: 2, paleta: "estofado", original: "Preto (original)" },
  ];
  const ORDEM_GRUPOS = ["Pretos", "Cinzas", "Pratas", "Brancos", "Vermelhos", "Azuis", "Amarelos, verdes e laranjas", "Dourados, rosas e roxos"];

  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const titulo = (n) => n.toLowerCase().replace(/(^|[\s-])(\p{L})/gu, (_m, a, b) => a + b.toUpperCase());

  let paleta = { tinta: [], estofado: [] };
  let maq = MAQUINAS[0];
  let parteAtiva = "estrutura";
  const escolha = { estrutura: null, moveis: null, estofado: null }; // null = cor original
  let base = null; // { w, h, px, regioes: [{ idx, L, p5, p50, p95 }] }
  const canvas = $("[data-canvas]");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });

  let tAviso;
  function avisar(msg) {
    const el = $("[data-aviso]"); el.textContent = msg; el.classList.add("on");
    clearTimeout(tAviso); tAviso = setTimeout(() => el.classList.remove("on"), 2600);
  }

  // ── imagem + máscara → regiões com a luminância de cada pixel ──
  const carregar = (src) => new Promise((ok, erro) => { const i = new Image(); i.onload = () => ok(i); i.onerror = erro; i.src = src; });
  async function prepararMaquina(m) {
    const [foto, masc] = await Promise.all([carregar(`/assets/config/${m.codigo}.webp`), carregar(`/assets/config/${m.codigo}-mask.png`)]);
    const w = foto.naturalWidth, h = foto.naturalHeight;
    const off = document.createElement("canvas"); off.width = w; off.height = h;
    const o = off.getContext("2d", { willReadFrequently: true });
    o.drawImage(foto, 0, 0); const px = o.getImageData(0, 0, w, h);
    o.clearRect(0, 0, w, h); o.drawImage(masc, 0, 0, w, h); const mk = o.getImageData(0, 0, w, h).data;
    const regioes = [0, 1, 2].map((canal) => {
      const lista = [];
      for (let i = 0; i < w * h; i++) if (mk[i * 4 + canal] > 127) lista.push(i);
      const idx = Uint32Array.from(lista);
      const L = new Float32Array(idx.length);
      for (let k = 0; k < idx.length; k++) { const p = idx[k] * 4; L[k] = (0.2126 * px.data[p] + 0.7152 * px.data[p + 1] + 0.0722 * px.data[p + 2]) / 255; }
      const ord = Float32Array.from(L).sort();
      const q = (f) => ord.length ? ord[Math.min(ord.length - 1, Math.floor(f * ord.length))] : 0;
      return { idx, L, p5: q(0.03), p50: q(0.5), p95: q(0.985) };
    });
    canvas.width = w; canvas.height = h;
    return { w, h, px, regioes };
  }

  const hexRgb = (hex) => { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => v / 255); };

  // pinta a região mantendo a luz da foto: abaixo da mediana escurece a cor, acima clareia (brilho)
  function pintar() {
    if (!base) return;
    const out = new ImageData(new Uint8ClampedArray(base.px.data), base.w, base.h);
    const d = out.data;
    for (const parte of PARTES) {
      const cor = escolha[parte.id];
      if (!cor) continue;
      const [cr, cg, cb] = hexRgb(cor.hex);
      const r = base.regioes[parte.canal];
      const faixa = Math.max(1e-3, r.p95 - r.p5);
      const tm = Math.min(0.85, Math.max(0.15, (r.p50 - r.p5) / faixa));
      const lumCor = 0.2126 * cr + 0.7152 * cg + 0.0722 * cb;
      const brilho = 0.5 - lumCor * 0.25; // cores claras ganham menos brilho, senão estouram
      for (let k = 0; k < r.idx.length; k++) {
        const t = Math.min(1, Math.max(0, (r.L[k] - r.p5) / faixa));
        let R, G, B;
        if (t < tm) { const f = 0.3 + 0.7 * (t / tm); R = cr * f; G = cg * f; B = cb * f; }
        else { const f = brilho * Math.pow((t - tm) / (1 - tm), 1.6); R = cr + (1 - cr) * f; G = cg + (1 - cg) * f; B = cb + (1 - cb) * f; }
        const p = r.idx[k] * 4;
        d[p] = R * 255; d[p + 1] = G * 255; d[p + 2] = B * 255;
      }
    }
    ctx.putImageData(out, 0, 0);
  }

  // ── interface ──
  function renderMaquinas() {
    $("[data-maquinas]").innerHTML = MAQUINAS.map((m) => `
      <button class="cfg-maq" type="button" role="tab" aria-selected="${m.codigo === maq.codigo}" data-maq="${m.codigo}">
        <img src="/assets/config/${m.codigo}.webp" alt="" width="120" height="120">
        <span><small>${esc(m.codigo)}</small>${esc(m.nome)}</span>
      </button>`).join("");
  }
  function renderPartes() {
    $("[data-partes]").innerHTML = PARTES.map((p) => {
      const c = escolha[p.id];
      return `<button class="cfg-parte" type="button" role="tab" aria-selected="${p.id === parteAtiva}" data-parte="${p.id}">
        <i style="background:${c ? c.hex : p.id === "moveis" ? "#b3141b" : "#151517"}"></i>
        <b>${esc(p.nome)}</b><small>${esc(c ? titulo(c.nome) : p.original)}</small></button>`;
    }).join("");
  }
  function renderCores() {
    const parte = PARTES.find((p) => p.id === parteAtiva);
    const atual = escolha[parte.id];
    $("[data-escolha]").innerHTML = `<span>${esc(parte.nome)}</span><b>${esc(atual ? titulo(atual.nome) : parte.original)}</b>`;
    const cores = paleta[parte.paleta];
    const botao = (c) => `<button class="cfg-cor${atual && atual.nome === c.nome ? " on" : ""}" type="button" data-cor="${esc(c.nome)}" title="${esc(titulo(c.nome))}" aria-label="${esc(titulo(c.nome))}" aria-pressed="${atual && atual.nome === c.nome ? "true" : "false"}">
        ${c.img ? `<img src="${esc(c.img)}" alt="" loading="lazy">` : `<i style="background:${c.hex}"></i>`}<span>${esc(titulo(c.nome))}</span></button>`;
    const original = `<button class="cfg-cor cfg-cor-orig${atual ? "" : " on"}" type="button" data-cor="" aria-pressed="${atual ? "false" : "true"}"><i style="background:${parte.id === "moveis" ? "#b3141b" : "#151517"}"></i><span>${esc(parte.original)}</span></button>`;
    if (parte.paleta === "estofado") {
      $("[data-cores]").innerHTML = `<div class="cfg-grupo"><div class="cfg-grade cfg-grade-grande">${original}${cores.filter((c) => c.nome !== "Preto").map(botao).join("")}</div></div>`;
      return;
    }
    const grupos = ORDEM_GRUPOS.filter((g) => cores.some((c) => c.grupo === g));
    $("[data-cores]").innerHTML = `<div class="cfg-grupo"><div class="cfg-grade">${original}</div></div>` + grupos.map((g) =>
      `<div class="cfg-grupo"><h3>${esc(g)}</h3><div class="cfg-grade">${cores.filter((c) => c.grupo === g).map(botao).join("")}</div></div>`).join("");
  }
  function renderResumo() {
    $("[data-resumo]").innerHTML = `<span class="card-cod">MAXPUMP · ${esc(maq.codigo)}</span><h2>${esc(maq.nome)}</h2><p>${esc(maq.linha)}</p>`;
  }
  function descricaoCores() {
    return PARTES.map((p) => `${p.nome}: ${escolha[p.id] ? titulo(escolha[p.id].nome) : p.original.replace(" (original)", "")}`).join(" · ");
  }

  async function trocarMaquina(cod) {
    maq = MAQUINAS.find((m) => m.codigo === cod) || MAQUINAS[0];
    renderMaquinas(); renderResumo();
    $("[data-carregando]").hidden = false;
    base = await prepararMaquina(maq);
    $("[data-carregando]").hidden = true;
    pintar();
    history.replaceState(null, "", `?m=${maq.codigo}`);
  }

  // lista de orçamento compartilhada com a página principal (localStorage)
  function lerLista() { try { return JSON.parse(localStorage.getItem(CHAVE_LISTA) || "[]"); } catch { return []; } }
  function contarLista() { $$("[data-lista-n]").forEach((el) => (el.textContent = lerLista().reduce((s, x) => s + (x.qtd || 0), 0))); }

  document.addEventListener("click", (e) => {
    const t = e.target.closest("button");
    if (!t) return;
    if (t.dataset.maq) { trocarMaquina(t.dataset.maq); return; }
    if (t.dataset.parte) { parteAtiva = t.dataset.parte; renderPartes(); renderCores(); return; }
    if (t.dataset.cor !== undefined) {
      const parte = PARTES.find((p) => p.id === parteAtiva);
      escolha[parte.id] = t.dataset.cor ? paleta[parte.paleta].find((c) => c.nome === t.dataset.cor) : null;
      renderPartes(); renderCores(); pintar(); return;
    }
    if (t.hasAttribute("data-restaurar")) { PARTES.forEach((p) => (escolha[p.id] = null)); renderPartes(); renderCores(); pintar(); return; }
    if (t.hasAttribute("data-add-config")) {
      const lista = lerLista();
      const cores = descricaoCores();
      const igual = lista.find((x) => x.codigo === maq.codigo && (x.cores || "") === cores);
      if (igual) igual.qtd += 1; else lista.push({ codigo: maq.codigo, qtd: 1, cores, nome: maq.nome });
      localStorage.setItem(CHAVE_LISTA, JSON.stringify(lista));
      contarLista();
      avisar(`${maq.nome} com essas cores entrou na lista`);
      return;
    }
    if (t.hasAttribute("data-whats-config")) {
      const msg = `Olá! Quero um orçamento da MAXPUMP ${maq.codigo} · ${maq.nome} personalizada:\n${descricaoCores().split(" · ").join("\n")}`;
      window.open(`https://wa.me/${WHATS}?text=${encodeURIComponent(msg)}`, "_blank", "noopener");
    }
  });

  // ── início ──
  contarLista();
  renderPartes();
  fetch("/assets/config/paleta.json").then((r) => r.json()).then((p) => {
    paleta = p;
    renderCores();
    const pedida = new URLSearchParams(location.search).get("m");
    trocarMaquina(pedida && MAQUINAS.some((m) => m.codigo === pedida) ? pedida : MAQUINAS[0].codigo);
  });
})();

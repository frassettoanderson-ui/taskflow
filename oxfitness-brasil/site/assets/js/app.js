/* OXFITNESS BRASIL — catálogo MAXPUMP ao vivo (OX Cloud) + lista de orçamento pelo WhatsApp */
(() => {
  "use strict";

  // ── configuração ──
  const API = "/api/loja/equipamentos?marca=MAXPUMP";
  const WHATS = "5541974007299"; // WhatsApp do comercial, (41) 97400-7299
  const POR_PAGINA = 24;
  const CHAVE_LISTA = "oxbr-lista";

  // linhas do site (montadas sobre linha/series do cadastro OXPRO)
  const PESOS = ["Barras", "Barras com peso fixo", "Halteres", "Anilhas", "Kettlebells", "Acessórios"];
  const LINHAS = [
    { id: "evolution", nome: "Evolution", sub: "Peso guiado", desc: "Máquinas com torre de placas, para treino guiado e seguro.", capa: ["A7105", "A7066"], ok: (p) => p.series.includes("Evolution") },
    { id: "classic", nome: "Classic", sub: "Plate loaded", desc: "Carregadas com anilhas, para cargas altas e movimento livre de atrito.", capa: ["A7086", "A7044"], ok: (p) => p.series.includes("P-Loaded") },
    { id: "elite", nome: "Elite", sub: "Plate loaded", desc: "A série de alavancas pesadas para quem treina no limite.", capa: [], ok: (p) => p.series.includes("Elite") },
    { id: "glutemax", nome: "GluteMax", sub: "Glúteos", desc: "Uma linha inteira dedicada a glúteos e posteriores.", capa: ["A7059", "A7067"], ok: (p) => p.series.includes("GluteMax") },
    { id: "racks", nome: "Bancos e racks", sub: "Estrutura", desc: "Bancos, racks e estações para o treino livre.", capa: [], ok: (p) => p.series.includes("Bench & Racks") || p.linha === "Bancos e racks" },
    { id: "livres", nome: "Pesos livres", sub: "e acessórios", desc: "Halteres, anilhas, barras, kettlebells e acessórios.", capa: ["DU001", "PL001"], ok: (p) => PESOS.includes(p.linha) },
  ];
  const linhaDe = (p) => LINHAS.find((l) => l.ok(p));

  // descrição do fabricante (inglês) → músculos e recursos em português
  const MUSCULOS = [
    [/glute|hip thrust|kickback|hip extension/, "Glúteos"],
    [/quadricep|leg press|leg extension|squat|hack|lunge/, "Quadríceps"],
    [/hamstring|leg curl/, "Posteriores de coxa"],
    [/abductor/, "Abdutores"], [/adductor/, "Adutores"],
    [/calf|calves|gastrocnem|soleus/, "Panturrilhas"],
    [/pector|chest|pec dec|\bfly\b/, "Peitoral"],
    [/deltoid|shoulder press|lateral raise|rear delt/, "Ombros"],
    [/latissimus|\bback\b|\brow\b|pulldown|pullover|high row|low row/, "Costas"],
    [/trapez|shrug/, "Trapézio"],
    [/bicep/, "Bíceps"], [/tricep|\bdip\b/, "Tríceps"],
    [/abdomin|\babs\b|crunch|oblique/, "Abdômen"],
    [/lower back|sacrospin|reverse hyper|back extension/, "Lombar"],
    [/forearm|brachioradialis|wrist/, "Antebraço"],
  ];
  const RECURSOS = [
    [/biomechanic/, "Biomecânica avançada"],
    [/heavy[- ]weight|heavy training|heavy load|ultra-heavy/, "Suporta cargas altas"],
    [/unilateral|independent lever/, "Uni ou bilateral"],
    [/adjustable seat|seat (height|position|angle)|seat can be adjusted|seat and backrest/, "Banco regulável"],
    [/backrest/, "Encosto regulável"],
    [/range of motion/, "Amplitude completa"],
    [/multi-?grip|multiple hand|multiple handle|handle grip|grip design|rotating handle/, "Várias pegadas"],
    [/starting angle|angle design|adjustable angle|fully adjustable angles|handle angle/, "Ângulos reguláveis"],
    [/footplate|foot plate|pedal|footrest|foot rest/, "Plataforma para os pés"],
    [/load curve|consistent resistance/, "Curva de carga natural"],
    [/safety|safe handle/, "Itens de segurança"],
    [/ergonomic/, "Design ergonômico"],
    [/salt spray|chrome|nickel/, "Acabamento anticorrosão"],
    [/polyurethane/, "Revestimento em poliuretano"],
    [/knurl/, "Recartilhado na pegada"],
  ];
  const achar = (regras, txt) => [...new Set(regras.filter(([r]) => r.test(txt)).map(([, t]) => t))];

  // ── utilidades ──
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const num = (n) => Number(n).toLocaleString("pt-BR", { maximumFractionDigits: 1 });
  const semAcento = (s) => String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

  function medidas(p) {
    if (p.comprimentoMm && p.larguraMm && p.alturaMm) return `${num(p.comprimentoMm)} × ${num(p.larguraMm)} × ${num(p.alturaMm)} mm`;
    const m = (p.dimensoes || "").match(/(\d{3,5})\s*[*x×]\s*(\d{3,5})(?:\s*[*x×]\s*(\d{3,5}))?/i);
    if (!m) return null;
    return m.slice(1).filter(Boolean).map(num).join(" × ") + " mm";
  }
  function faixaKg(kgs) {
    if (!kgs?.length) return null;
    return kgs.length === 1 ? `${num(kgs[0])} kg` : `${num(kgs[0])} a ${num(kgs[kgs.length - 1])} kg`;
  }
  function specCurta(p) {
    const t = [];
    if (p.pesoPlacasKg) t.push(`Placas ${p.pesoPlacasKg} kg`);
    if (p.tamanhosKg?.length) t.push(faixaKg(p.tamanhosKg));
    if (p.pesoKg && !p.tamanhosKg?.length) t.push(`Peso ${num(p.pesoKg)} kg`);
    return t.join(" · ");
  }

  let aviso;
  function avisar(msg) {
    const el = $("[data-aviso]");
    el.textContent = msg; el.classList.add("on");
    clearTimeout(aviso); aviso = setTimeout(() => el.classList.remove("on"), 2600);
  }

  function abrirWhats(texto) {
    if (!WHATS) { avisar("O número do WhatsApp comercial ainda não foi configurado."); return; }
    window.open(`https://wa.me/${WHATS}?text=${encodeURIComponent(texto)}`, "_blank", "noopener");
  }

  // ── estado ──
  let itens = [];
  const porCodigo = new Map();
  const filtro = { linha: "todas", q: "", pronta: false, mostrar: POR_PAGINA };
  let lista = [];
  try { lista = JSON.parse(localStorage.getItem(CHAVE_LISTA) || "[]").filter((x) => x && x.codigo && x.qtd > 0); } catch { lista = []; }

  // ── lista de orçamento ──
  const naLista = (c) => lista.find((x) => x.codigo === c && !x.cores); // item sem personalização
  function salvarLista() {
    localStorage.setItem(CHAVE_LISTA, JSON.stringify(lista));
    const total = lista.reduce((s, x) => s + x.qtd, 0);
    $$("[data-lista-n]").forEach((el) => (el.textContent = total));
    $$("[data-add]").forEach((b) => marcarBotao(b));
  }
  function marcarBotao(b) {
    const dentro = !!naLista(b.dataset.add);
    b.classList.toggle("na-lista", dentro);
    b.textContent = dentro ? "Na lista ✓" : "+ Orçamento";
    b.setAttribute("aria-pressed", String(dentro));
  }
  function alternar(codigo) {
    const i = lista.findIndex((x) => x.codigo === codigo && !x.cores);
    if (i >= 0) { lista.splice(i, 1); avisar("Removido da lista"); }
    else {
      lista.push({ codigo, qtd: 1 });
      const p = porCodigo.get(codigo);
      avisar(`${p ? p.nome : codigo} entrou na lista`);
      const b = $(".btn-lista"); b.classList.remove("pulsa"); void b.offsetWidth; b.classList.add("pulsa");
    }
    salvarLista();
  }
  function renderLista() {
    const box = $("[data-lista-itens]");
    if (!lista.length) {
      box.innerHTML = `<p class="lista-vazia">Sua lista está vazia. Escolha as máquinas no catálogo e toque em <b>+ Orçamento</b>.</p>`;
      return;
    }
    box.innerHTML = lista.map((x, i) => {
      const p = porCodigo.get(x.codigo) || { nome: x.nome || x.codigo, codigo: x.codigo };
      return `<div class="li">
        ${p.imagem ? `<img src="${esc(p.imagem)}" alt="" loading="lazy">` : "<span></span>"}
        <div class="li-nome">${esc(p.nome)}<small>${esc(p.codigo)}</small>${x.cores ? `<small class="li-cores">${esc(x.cores)}</small>` : ""}</div>
        <div class="qtd" role="group" aria-label="Quantidade de ${esc(p.nome)}">
          <button type="button" data-menos="${i}" aria-label="Diminuir">−</button><span>${x.qtd}</span><button type="button" data-mais1="${i}" aria-label="Aumentar">+</button>
        </div></div>`;
    }).join("");
  }
  function abrirLista() { renderLista(); $("[data-lista]").showModal(); }

  // ── catálogo ──
  function filtrados() {
    const q = semAcento(filtro.q.trim());
    const l = LINHAS.find((x) => x.id === filtro.linha);
    return itens.filter((p) => (!l || l.ok(p)) && (!filtro.pronta || p.prontaEntrega) && (!q || semAcento(`${p.nome} ${p.codigo} ${p.linha}`).includes(q)));
  }
  function card(p) {
    const l = linhaDe(p);
    return `<article class="card">
      ${p.prontaEntrega ? `<span class="card-pronta">Pronta entrega</span>` : ""}
      <button class="card-foto" type="button" data-ver="${esc(p.codigo)}" aria-label="Ver ficha de ${esc(p.nome)}">
        ${p.imagem ? `<img src="${esc(p.imagem)}" alt="${esc(p.nome)}" loading="lazy" width="600" height="600">` : ""}
      </button>
      <div class="card-corpo">
        <span class="card-cod">${esc(p.codigo)}</span>
        <h3><button type="button" data-ver="${esc(p.codigo)}">${esc(p.nome)}</button></h3>
        <span class="card-linha">${l ? `${esc(l.nome)} · ${esc(l.sub)}` : esc(p.linha)}</span>
        ${specCurta(p) ? `<span class="card-spec">${esc(specCurta(p))}</span>` : ""}
        <div class="card-add"><button class="add" type="button" data-add="${esc(p.codigo)}">+ Orçamento</button></div>
      </div>
    </article>`;
  }
  function renderCatalogo() {
    const lst = filtrados();
    const vis = lst.slice(0, filtro.mostrar);
    $("[data-grade]").innerHTML = vis.length ? vis.map(card).join("") : `<p class="cat-vazio">Nenhum equipamento encontrado com esses filtros.</p>`;
    $$("[data-add]").forEach(marcarBotao);
    const prontas = lst.filter((p) => p.prontaEntrega).length;
    $("[data-cat-info]").textContent = `${lst.length} ${lst.length === 1 ? "equipamento" : "equipamentos"}${prontas ? ` · ${prontas} em pronta entrega` : ""}`;
    $("[data-mais]").hidden = lst.length <= filtro.mostrar;
  }
  function renderChips() {
    const cont = (l) => itens.filter(l.ok).length;
    const chips = [{ id: "todas", nome: "Todas", n: itens.length }, ...LINHAS.map((l) => ({ id: l.id, nome: l.nome, n: cont(l) }))].filter((c) => c.n);
    $("[data-filtro-linhas]").innerHTML = chips.map((c) =>
      `<button class="chip" type="button" role="tab" data-linha="${c.id}" aria-selected="${c.id === filtro.linha}">${esc(c.nome)}<small>${c.n}</small></button>`).join("");
  }
  function capaDe(l) {
    const daLinha = itens.filter(l.ok);
    return l.capa.map((c) => porCodigo.get(c)).find((p) => p && l.ok(p) && p.imagem) || daLinha.find((p) => p.imagem && p.prontaEntrega) || daLinha.find((p) => p.imagem);
  }
  function renderLinhas() {
    $("[data-linhas]").innerHTML = LINHAS.map((l) => {
      const n = itens.filter(l.ok).length;
      if (!n) return "";
      const capa = capaDe(l);
      return `<a class="linha" href="#equipamentos" data-ir-linha="${l.id}">
        ${capa ? `<img src="${esc(capa.imagem)}" alt="" loading="lazy" width="600" height="600">` : ""}
        <h3>${esc(l.nome)}</h3><p>${esc(l.desc)}</p>
        <span class="n">${esc(l.sub)} · ${n} ${n === 1 ? "item" : "itens"}</span></a>`;
    }).join("");
  }
  function escolherLinha(id) {
    filtro.linha = id; filtro.mostrar = POR_PAGINA;
    $$("[data-linha]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.linha === id)));
    renderCatalogo();
  }

  // ── ficha ──
  function abrirFicha(codigo, mexerHash = true) {
    const p = porCodigo.get(codigo);
    if (!p) return;
    const l = linhaDe(p);
    const txt = `${p.nome} ${p.descricao || ""}`.toLowerCase();
    const musc = PESOS.includes(p.linha) ? [] : achar(MUSCULOS, txt);
    const rec = achar(RECURSOS, (p.descricao || "").toLowerCase());
    const linhas = [
      ["Código", p.codigo],
      ["Linha", l ? `${l.nome} · ${l.sub}` : p.linha],
      ["Medidas (C × L × A)", medidas(p)],
      ["Peso das placas", p.pesoPlacasKg ? `${p.pesoPlacasKg} kg` : null],
      [p.tamanhosKg?.length ? "Tamanhos" : "Peso do equipamento", p.tamanhosKg?.length ? p.tamanhosKg.map(num).join(", ") + " kg" : p.pesoKg ? `${num(p.pesoKg)} kg` : null],
    ].filter(([, v]) => v);
    $("[data-ficha-corpo]").innerHTML = `
      <div class="ficha-foto">${p.imagem ? `<img src="${esc(p.imagem)}" alt="${esc(p.nome)}">` : ""}</div>
      <div class="ficha-info">
        <span class="card-cod">MAXPUMP · ${esc(p.codigo)}</span>
        <h2 id="ficha-nome">${esc(p.nome)}</h2>
        <div class="ficha-sel">${p.prontaEntrega ? `<span class="pronta">Pronta entrega</span>` : `<span>Sob encomenda</span>`}${p.series.includes("GluteMax") && l?.id !== "glutemax" ? "<span>GluteMax</span>" : ""}</div>
        <table class="spec"><tbody>${linhas.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join("")}</tbody></table>
        ${musc.length ? `<div class="ficha-bloco"><h4>Músculos trabalhados</h4><div class="tags">${musc.map((m) => `<span>${esc(m)}</span>`).join("")}</div></div>` : ""}
        ${rec.length ? `<div class="ficha-bloco"><h4>Recursos</h4><div class="tags">${rec.map((m) => `<span>${esc(m)}</span>`).join("")}</div></div>` : ""}
        <div class="ficha-add"><button class="add" type="button" data-add="${esc(p.codigo)}">+ Orçamento</button></div>
        <button class="btn btn-linha-esc btn-cheio" type="button" data-whats="Olá! Quero saber mais sobre o equipamento MAXPUMP ${esc(p.codigo)} · ${esc(p.nome)}."><span>Perguntar no WhatsApp</span></button>
        <p class="ficha-nota">Imagem ilustrativa. Cores e acabamento podem ser personalizados no pedido.</p>
      </div>`;
    $$("[data-ficha] [data-add]").forEach(marcarBotao);
    const d = $("[data-ficha]");
    if (!d.open) d.showModal();
    if (mexerHash) history.replaceState(null, "", `#equipamento/${encodeURIComponent(codigo)}`);
  }
  function hashFicha() {
    const m = location.hash.match(/^#equipamento\/(.+)$/);
    if (m) abrirFicha(decodeURIComponent(m[1]), false);
  }

  // ── mensagem do WhatsApp ──
  function mensagem(form) {
    const f = Object.fromEntries(new FormData(form));
    const lin = lista.map((x) => {
      const p = porCodigo.get(x.codigo);
      return `• ${x.qtd}× ${x.codigo}${p ? ` · ${p.nome}` : ""}${x.cores ? `
   ${x.cores}` : ""}`;
    });
    return [
      "Olá! Quero um orçamento de equipamentos MAXPUMP (site OXFITNESS BRASIL).",
      "",
      `Nome: ${f.nome}`,
      f.empresa ? `Academia/empresa: ${f.empresa}` : null,
      `Cidade: ${f.cidade}`,
      "",
      "Equipamentos:",
      ...lin,
      f.obs ? `\nObservações: ${f.obs}` : null,
    ].filter((x) => x !== null).join("\n");
  }

  // ── eventos ──
  document.addEventListener("click", (e) => {
    const t = e.target.closest("button, a");
    if (!t) {
      // clique fora do conteúdo do diálogo fecha
      if (e.target.tagName === "DIALOG") e.target.close();
      return;
    }
    if (t.dataset.add) { alternar(t.dataset.add); return; }
    if (t.dataset.ver) { abrirFicha(t.dataset.ver); return; }
    if (t.hasAttribute("data-abrir-lista")) { $("[data-ficha]").close(); abrirLista(); return; }
    if (t.hasAttribute("data-fechar")) { t.closest("dialog").close(); return; }
    if (t.dataset.whats) { abrirWhats(t.dataset.whats); return; }
    if (t.dataset.linha) { escolherLinha(t.dataset.linha); return; }
    if (t.dataset.irLinha) { escolherLinha(t.dataset.irLinha); return; }
    if (t.hasAttribute("data-mais")) { filtro.mostrar += POR_PAGINA; renderCatalogo(); return; }
    if (t.dataset.menos !== undefined || t.dataset.mais1 !== undefined) {
      const x = lista[Number(t.dataset.menos ?? t.dataset.mais1)];
      if (!x) return;
      x.qtd += t.dataset.mais1 !== undefined ? 1 : -1;
      if (x.qtd <= 0) lista = lista.filter((y) => y !== x);
      salvarLista(); renderLista();
    }
  });
  $("[data-ficha]").addEventListener("close", () => {
    if (location.hash.startsWith("#equipamento/")) history.replaceState(null, "", location.pathname + location.search);
  });
  let tBusca;
  $("[data-busca]").addEventListener("input", (e) => {
    clearTimeout(tBusca);
    tBusca = setTimeout(() => { filtro.q = e.target.value; filtro.mostrar = POR_PAGINA; renderCatalogo(); }, 150);
  });
  $("[data-so-pronta]").addEventListener("change", (e) => { filtro.pronta = e.target.checked; filtro.mostrar = POR_PAGINA; renderCatalogo(); });
  $("[data-lista-form]").addEventListener("submit", (e) => {
    e.preventDefault();
    if (!lista.length) { avisar("Adicione pelo menos um equipamento à lista."); return; }
    abrirWhats(mensagem(e.target));
  });
  window.addEventListener("hashchange", hashFicha);

  // ── carga ──
  salvarLista();
  fetch(API, { headers: { Accept: "application/json" } })
    .then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); })
    .then((d) => {
      itens = (d.itens || []).map((p) => ({ ...p, series: p.series || [], tamanhosKg: p.tamanhosKg || [] }))
        .sort((a, b) => Number(b.prontaEntrega) - Number(a.prontaEntrega) || a.codigo.localeCompare(b.codigo, "pt-BR", { numeric: true }));
      itens.forEach((p) => porCodigo.set(p.codigo, p));
      // itens que saíram do catálogo deixam a lista
      lista = lista.filter((x) => porCodigo.has(x.codigo)); salvarLista();
      renderLinhas(); renderChips(); renderCatalogo(); hashFicha();
      if (location.hash === "#lista") { history.replaceState(null, "", location.pathname); abrirLista(); }
    })
    .catch(() => { $("[data-cat-info]").textContent = "Não foi possível carregar o catálogo agora. Tente de novo em instantes ou fale com a gente no WhatsApp."; });
})();

// ════════════════════════════════════════════════
//  Minha área — o que o voluntário vê
//  Início (próximo evento + minhas escalas) · Trocas · Meu cadastro
// ════════════════════════════════════════════════
(function () {
  TITULOS.minha = 'Início';
  TITULOS['minha-trocas'] = 'Trocas';
  TITULOS['minha-perfil'] = 'Meu cadastro';
  const DIAS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
  const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
  const quando = (iso, hora) => {
    const [a, m, d] = iso.split('-').map(Number);
    const dt = new Date(a, m - 1, d);
    return { dia: d, mes: MESES[m - 1], semana: DIAS[dt.getDay()], hora: hora ? String(hora).slice(0, 5) : '' };
  };
  const nomeMes = (ym) => { const [a, m] = ym.split('-').map(Number); return MESES[m - 1] + (a !== new Date().getFullYear() ? ' de ' + a : ''); };
  const COR = (c) => esc(c || '#c9a24a');

  async function carregar() {
    app.innerHTML = '<div class="painel"><p class="vazio">Carregando...</p></div>';
    const r = await api('minha');
    const d = await r.json();
    if (!r.ok) { app.innerHTML = `<div class="painel"><p class="vazio">${esc(d.erro)}</p></div>`; return null; }
    return d;
  }

  // cartão de um evento em que a pessoa está escalada (hora grande, data em destaque)
  function cartao(e, destaque) {
    const q = quando(e.data, e.hora);
    return `<div class="ev-card${destaque ? ' destaque' : ''}" style="--cor:${COR(e.cor)}">
      <div class="ev-topo">
        <div class="ev-tit"><b>${esc(e.titulo)}</b><span class="ev-data">${q.semana}, ${q.dia} de ${q.mes}</span></div>
        ${q.hora ? `<div class="ev-hora">${q.hora}</div>` : ''}
      </div>
      <div class="ev-min"><i></i>${esc(e.ministerio)}${e.funcao ? ' · ' + esc(e.funcao) : ''}</div>
      ${e.equipe ? `<div class="ev-eq">Com ${esc(e.equipe)}</div>` : ''}
      <div class="ev-acoes">${e.troca
        ? `<span class="ev-status">⇄ Troca pedida, esperando alguém assumir</span><button class="ghost pequeno" data-cancelar="${e.troca.id}">Desistir</button>`
        : `<button class="ev-btn-troca" data-trocar="${e.id}">⇄ Pedir troca</button>`}</div>
    </div>`;
  }

  function oferta(t) {
    const q = quando(t.data, t.hora);
    return `<div class="ev-card oferta" style="--cor:${COR(t.cor)}">
      <div class="ev-topo">
        <div class="ev-tit"><b>${esc(t.solicitante)} precisa de alguém</b><span class="ev-data">${esc(t.titulo)} · ${q.semana}, ${q.dia} de ${q.mes}</span></div>
        ${q.hora ? `<div class="ev-hora">${q.hora}</div>` : ''}
      </div>
      <div class="ev-min"><i></i>${esc(t.ministerio)}${t.funcao ? ' · ' + esc(t.funcao) : ''}</div>
      ${t.motivo ? `<div class="ev-eq">"${esc(t.motivo)}"</div>` : ''}
      ${t.casal ? '<div class="ev-eq">Função de casal: você e seu cônjuge assumem juntos.</div>' : ''}
      <div class="ev-acoes"><button class="ev-btn-ok" data-assumir="${t.id}">Eu assumo</button></div>
    </div>`;
  }

  function ligarAcoes(d, recarregar) {
    app.querySelectorAll('[data-trocar]').forEach((b) => b.addEventListener('click', () => {
      const e = d.escalas.find((x) => String(x.id) === b.dataset.trocar);
      const q = quando(e.data, e.hora);
      const m = abrirModal('Pedir troca', `
        <p class="desc" style="margin:0 0 12px"><b>${esc(e.titulo)}</b>, ${q.semana} ${q.dia} de ${q.mes}${q.hora ? ' às ' + q.hora : ''}, ${esc(e.ministerio)}${e.funcao ? ' · ' + esc(e.funcao) : ''}.<br>
        Quem faz a mesma função e está livre nesse dia vai ver o seu pedido. A troca vale quando alguém assumir.
        Até lá, você continua escalado.</p>
        <form id="ft" class="form-grid" style="max-width:none">
          <label>Motivo (opcional)<input type="text" id="t-motivo" maxlength="200" placeholder="Ex.: vou viajar"></label>
          <button type="submit">Pedir troca</button><p id="t-msg" class="erro"></p>
        </form>`);
      m.el.querySelector('#ft').addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const r2 = await api('minha/trocas', { method: 'POST', body: JSON.stringify({ escala_id: e.id, motivo: m.el.querySelector('#t-motivo').value }) });
        const d2 = await r2.json();
        if (!r2.ok) { m.el.querySelector('#t-msg').textContent = d2.erro; return; }
        m.fechar(); recarregar();
      });
    }));
    app.querySelectorAll('[data-cancelar]').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm('Desistir do pedido de troca? Você continua escalado.')) return;
      await api('minha/trocas/' + b.dataset.cancelar, { method: 'DELETE' }); recarregar();
    }));
    app.querySelectorAll('[data-assumir]').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm('Assumir esta escala no lugar do seu colega?')) return;
      const r2 = await api('minha/trocas/' + b.dataset.assumir + '/assumir', { method: 'POST' });
      const d2 = await r2.json();
      if (!r2.ok) { alert(d2.erro); }
      recarregar();
    }));
  }

  // ─── Início ───
  VIEWS.minha = async () => {
    const d = await carregar(); if (!d) return;
    if (!d.membro.cadastro_ok) { navegar('minha-perfil'); return; }
    const linkDias = 'disponibilidade.html?app=1&t=' + encodeURIComponent(d.membro.escala_token);
    const primeiro = d.membro.nome.trim().split(/\s+/)[0];
    const primeiroNome = primeiro.charAt(0).toUpperCase() + primeiro.slice(1).toLowerCase();

    // botão em destaque: só enquanto a pessoa não escolheu as datas do mês aberto
    const avisos = d.meses.filter((m) => !m.respondeu).map((m) => `
      <a class="btn-datas" href="${linkDias}">
        <span class="btn-datas-ic">📅</span>
        <span><b>Selecionar datas disponíveis</b><small>Escala de ${esc(nomeMes(m.mes))}: marque os dias em que você pode servir</small></span>
        <span class="mm-seta">›</span>
      </a>`).join('');

    const [prox, ...depois] = d.escalas;
    const nOfertas = d.trocas_para_mim.length;
    app.innerHTML = `
      <div class="mi-ola">
        <h2>Olá, ${esc(primeiroNome)}!</h2>
        <div class="mi-chips">${d.ministerios.map((m) => `<span class="mi-chip" style="--cor:${COR(m.cor)}">${m.lider ? '★ ' : ''}${esc(m.nome)}</span>`).join('') || '<span class="desc">Você ainda não está em nenhum ministério.</span>'}</div>
      </div>
      ${avisos}
      ${nOfertas ? `<button class="mi-aviso troca" data-ir-trocas><span class="mi-aviso-ic">⇄</span><span><b>${nOfertas === 1 ? '1 pessoa precisa' : nOfertas + ' pessoas precisam'} de troca</b><br>Veja se você pode assumir.</span></button>` : ''}
      <h3 class="mi-secao">Seu próximo evento</h3>
      ${prox ? cartao(prox, true) : '<div class="painel"><p class="vazio">Você não está escalado nos próximos dias.</p></div>'}
      ${depois.length ? `<h3 class="mi-secao">Depois</h3>${depois.map((e) => cartao(e)).join('')}` : ''}`;

    const it = app.querySelector('[data-ir-trocas]');
    if (it) it.addEventListener('click', () => navegar('minha-trocas'));
    ligarAcoes(d, VIEWS.minha);
  };

  // ─── Trocas ───
  VIEWS['minha-trocas'] = async () => {
    const d = await carregar(); if (!d) return;
    const minhas = d.escalas.filter((e) => e.troca);
    app.innerHTML = `
      <h3 class="mi-secao">Você pode assumir</h3>
      ${d.trocas_para_mim.length ? d.trocas_para_mim.map(oferta).join('') : '<div class="painel"><p class="vazio">Ninguém da sua função pediu troca agora.</p></div>'}
      <h3 class="mi-secao">Seus pedidos</h3>
      ${minhas.length ? minhas.map((e) => cartao(e)).join('') : '<div class="painel"><p class="vazio">Você não pediu nenhuma troca. Para pedir, toque em "Pedir troca" na escala, no Início.</p></div>'}`;
    ligarAcoes(d, VIEWS['minha-trocas']);
  };

  // ─── Meu cadastro (no 1º acesso a pessoa finaliza aqui) ───
  VIEWS['minha-perfil'] = async () => {
    const d = await carregar(); if (!d) return;
    const m = d.membro, pendente = !m.cadastro_ok;
    const linkDias = 'disponibilidade.html?app=1&t=' + encodeURIComponent(m.escala_token);
    const nomeBom = m.nome === m.nome.toUpperCase() ? m.nome.toLowerCase().replace(/(^|\s)(\S)/g, (x, a, b) => a + b.toUpperCase()).replace(/ (Da|De|Do|Das|Dos|E) /g, (x) => x.toLowerCase()) : m.nome;
    titulo.textContent = 'Meu cadastro';
    app.innerHTML = `
      ${pendente ? `<div class="mi-ola"><h2>Bem-vindo(a)!</h2><p class="desc" style="margin:0">Antes de começar, confira e complete seus dados.</p></div>` : ''}
      <div class="painel">
        <form id="fc" class="form-grid" style="max-width:none">
          <label>Nome completo *<input type="text" id="c-nome" value="${esc(nomeBom)}" required></label>
          <label>Telefone<input type="text" value="${esc(m.telefone || '')}" disabled><small class="sub-txt">É o seu login. Para trocar, fale com o seu líder.</small></label>
          <div class="linha">
            <label class="cresce">Nascimento *<input type="date" id="c-nasc" value="${esc(m.nasc || '')}" required></label>
            <label class="cresce">Sexo *<select id="c-sexo" required><option value="">—</option><option value="M" ${m.sexo === 'M' ? 'selected' : ''}>Masculino</option><option value="F" ${m.sexo === 'F' ? 'selected' : ''}>Feminino</option></select></label>
          </div>
          <label>Bairro<input type="text" id="c-end" value="${esc(m.endereco || '')}"></label>
          <div class="mi-cad"><div><span>Cônjuge</span><b>${esc(m.conjuge || '—')}</b></div>
            <div><span>Ministérios</span><b>${d.ministerios.map((x) => esc(x.nome)).join(', ') || '—'}</b></div></div>
          <label class="check-linha"><input type="checkbox" id="c-ok" ${pendente ? '' : 'checked'} required> <span>Li e aceito a <a href="privacidade.html" target="_blank" style="color:inherit;text-decoration:underline">Política de Privacidade</a></span></label>
          <button type="submit">${pendente ? 'Finalizar cadastro' : 'Salvar'}</button>
          <p id="c-msg" class="erro"></p>
        </form>
      </div>
      ${pendente ? '' : `<a class="mi-aviso troca" href="${linkDias}"><span class="mi-aviso-ic">📅</span><span><b>Meus dias</b><br>Mudar os dias em que posso servir.</span></a>`}`;
    document.getElementById('fc').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const r = await api('minha/cadastro', { method: 'PUT', body: JSON.stringify({
        nome: document.getElementById('c-nome').value,
        data_nascimento: document.getElementById('c-nasc').value,
        sexo: document.getElementById('c-sexo').value,
        endereco: document.getElementById('c-end').value,
        consentimento: document.getElementById('c-ok').checked,
      }) });
      const x = await r.json();
      if (!r.ok) { document.getElementById('c-msg').textContent = x.erro; return; }
      if (USUARIO) USUARIO.cadastro_ok = true;
      navegar('minha'); window.scrollTo(0, 0);
    });
  };
})();

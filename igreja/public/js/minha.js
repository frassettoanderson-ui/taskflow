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
      <div class="ev-acoes">${e.nao_vai
        ? `<span class="ev-status nao">${ic('fechar')} Você avisou que não vai${e.troca ? '. Um colega pode assumir.' : ''}</span><button class="ghost pequeno" data-desfazer-nao="${e.id}">Desfazer</button>`
        : e.troca
        ? `<span class="ev-status">${ic('troca')} Troca pedida, esperando alguém assumir</span><button class="ghost pequeno" data-cancelar="${e.troca.id}">Desistir</button>`
        : `${e.confirmado
            ? `<span class="ev-status ok">${ic('check')} Presença confirmada</span>`
            : `<button class="ev-btn-confirmar" data-confirmar="${e.id}">${ic('check')} Confirmar presença</button>`}
           <button class="ev-btn-mais" data-mais="${e.id}" aria-label="Mais opções">${ic('pontos')} Mais</button>`}</div>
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
    const pegar = (id) => d.escalas.find((x) => String(x.id) === String(id));
    const enviar = async (url, metodo, corpo) => {
      const r = await api(url, { method: metodo, body: corpo ? JSON.stringify(corpo) : undefined });
      if (!r.ok) { const x = await r.json().catch(() => ({})); alert(x.erro || 'Não foi possível.'); }
      recarregar();
    };
    app.querySelectorAll('[data-confirmar]').forEach((b) => b.addEventListener('click', () =>
      enviar(`minha/escalas/${b.dataset.confirmar}/confirmar`, 'POST')));
    app.querySelectorAll('[data-desfazer-nao]').forEach((b) => b.addEventListener('click', () =>
      enviar(`minha/escalas/${b.dataset.desfazerNao}/nao-vou`, 'DELETE')));
    // ⋯ Mais: pedir troca · não vou poder ir · (desfazer confirmação)
    app.querySelectorAll('[data-mais]').forEach((b) => b.addEventListener('click', () => {
      const e = pegar(b.dataset.mais), q = quando(e.data, e.hora);
      const item = (op, icn, tx, sub, cls) => `<button class="op-item ${cls || ''}" data-op="${op}"><span class="op-ic">${icn}</span><span class="op-tx"><b>${tx}</b><small>${sub}</small></span><span class="mm-seta">${ic('chevron')}</span></button>`;
      const m = abrirModal(esc(e.titulo), `
        <p class="desc" style="margin:0 0 10px">${q.semana}, ${q.dia} de ${q.mes}${q.hora ? ' às ' + q.hora : ''} · ${esc(e.ministerio)}${e.funcao ? ' · ' + esc(e.funcao) : ''}</p>
        <div class="op-lista">
          ${item('troca', ic('troca'), 'Pedir troca', 'Você continua escalado até um colega assumir')}
          ${item('nao', ic('proibido'), 'Não vou poder ir', 'Avisa o líder e libera a vaga para um colega', 'perigo')}
          ${e.confirmado ? item('desconf', ic('desfazer'), 'Desfazer confirmação', 'Volta para "a confirmar"') : ''}
        </div>`);
      m.el.querySelectorAll('[data-op]').forEach((o) => o.addEventListener('click', () => {
        m.fechar();
        if (o.dataset.op === 'troca') pedirTroca(e);
        else if (o.dataset.op === 'desconf') enviar(`minha/escalas/${e.id}/confirmar`, 'DELETE');
        else {
          const n = abrirModal('Não vou poder ir', `
            <p class="desc" style="margin:0 0 12px">O líder fica sabendo, e quem faz a mesma função e está livre pode assumir a sua vaga.</p>
            <form id="fn" class="form-grid" style="max-width:none">
              <label>Motivo (opcional)<input type="text" id="n-motivo" maxlength="200" placeholder="Ex.: estou doente"></label>
              <button type="submit">Avisar que não vou</button>
            </form>`);
          n.el.querySelector('#fn').addEventListener('submit', (ev) => {
            ev.preventDefault(); const motivo = n.el.querySelector('#n-motivo').value; n.fechar();
            enviar(`minha/escalas/${e.id}/nao-vou`, 'POST', { motivo });
          });
        }
      }));
    }));
    function pedirTroca(e) {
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
    }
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
        <span class="btn-datas-ic">${ic('calendario')}</span>
        <span><b>${m.modo === 'nao_pode' ? 'Marcar os dias que não posso servir' : 'Selecionar datas disponíveis'}</b><small>Escala de ${esc(nomeMes(m.mes))}: ${m.modo === 'nao_pode' ? 'marque' : 'escolha'} até 25/${String(((+m.mes.slice(5)) + 10) % 12 + 1).padStart(2, '0')}. ${m.modo === 'nao_pode' ? 'Os dias que você não marcar ficam disponíveis.' : 'Depois disso você fica disponível em todos os dias.'}</small></span>
        <span class="mm-seta">${ic('chevron')}</span>
      </a>`).join('')
    // já escolheu: o cartão mostra o que ficou e abre a mesma tela para mudar (enquanto a escala não sai)
      + d.meses.filter((m) => m.escolheu).map((m) => `
      <a class="mi-aviso troca mi-datas-ok" href="${linkDias}">
        <span class="mi-aviso-ic">${ic('calendario')}</span>
        <span><b>${m.modo === 'nao_pode'
          ? (m.dias ? `${esc(nomeMes(m.mes).split(' ')[0])}: você não pode em ${m.dias} ${m.dias === 1 ? 'dia' : 'dias'}` : `${esc(nomeMes(m.mes).split(' ')[0])}: você pode em todos os dias`)
          : m.dias ? `Suas datas de ${esc(nomeMes(m.mes).split(' ')[0])}: ${m.dias} ${m.dias === 1 ? 'dia' : 'dias'}` : `Você avisou que não pode servir em ${esc(nomeMes(m.mes).split(' ')[0])}`}</b><br>Toque para mudar as datas.</span>
        <span class="mm-seta">${ic('chevron')}</span>
      </a>`).join('');

    const cultos = await api('minha/culto').then((r) => (r.ok ? r.json() : [])).catch(() => []);
    const cultoAgora = cultos.map((c) => {
      const its = c.grupos.flatMap((g) => g.itens), f = its.filter((i) => i.feito_por).length;
      return `<button class="btn-datas cu-banner" data-ir-culto>
        <span class="btn-datas-ic">${ic('check')}</span>
        <span><b>${c.antes ? 'Hoje às ' + esc(String(c.hora).slice(0, 5)) : 'Culto em andamento'} · ${esc(c.ministerio)}</b><small>Checklist: ${f} de ${its.length} feitos. Toque para abrir.</small></span>
        <span class="mm-seta">${ic('chevron')}</span></button>`;
    }).join('');
    const [prox, ...depois] = d.escalas;
    const nOfertas = d.trocas_para_mim.length;
    app.innerHTML = `
      <div class="mi-ola">
        <h2>Olá, ${esc(primeiroNome)}!</h2>
        <div class="mi-chips">${d.ministerios.map((m) => `<span class="mi-chip" style="--cor:${COR(m.cor)}">${m.lider ? ic('lider') + ' ' : ''}${esc(m.nome)}</span>`).join('') || '<span class="desc">Você ainda não está em nenhum ministério.</span>'}</div>
      </div>
      ${cultoAgora}
      ${avisos}
      ${nOfertas ? `<button class="mi-aviso troca" data-ir-trocas><span class="mi-aviso-ic">${ic('troca')}</span><span><b>${nOfertas === 1 ? '1 pessoa precisa' : nOfertas + ' pessoas precisam'} de troca</b><br>Veja se você pode assumir.</span></button>` : ''}
      <h3 class="mi-secao">Seu próximo evento</h3>
      ${prox ? cartao(prox, true) : '<div class="painel"><p class="vazio">Você não está escalado nos próximos dias.</p></div>'}
      ${depois.length ? `<h3 class="mi-secao">Depois</h3>${depois.map((e) => cartao(e)).join('')}` : ''}`;

    const it = app.querySelector('[data-ir-trocas]');
    if (it) it.addEventListener('click', () => navegar('minha-trocas'));
    app.querySelectorAll('[data-ir-culto]').forEach((x) => x.addEventListener('click', () => navegar('culto')));
    ligarAcoes(d, VIEWS.minha);
  };

  // ─── Modo culto: checklist compartilhado (de 1h antes até o fim do culto) ───
  const MOMENTOS = { chegada: 'Ao chegar na igreja', apos: 'Após o culto' };
  let cultoTimer = null;
  function htmlCulto(c) {
    const itens = c.grupos.flatMap((g) => g.itens);
    const feitos = itens.filter((i) => i.feito_por).length;
    const pct = itens.length ? Math.round((feitos / itens.length) * 100) : 0;
    let corpo = '';
    ['chegada', 'apos'].forEach((mo) => {
      const gs = c.grupos.filter((g) => g.momento === mo && g.itens.length);
      if (!gs.length) return;
      // responsáveis iguais em todos os grupos do momento: mostra uma vez, embaixo do título do momento
      const resp = [...new Set(gs.map((g) => g.responsaveis || ''))];
      const respUnico = resp.length === 1 && resp[0] ? resp[0] : '';
      corpo += `<h3 class="cu-momento">${MOMENTOS[mo]}</h3>${respUnico ? `<p class="cu-resp">Responsáveis: ${esc(respUnico)}</p>` : ''}`;
      gs.forEach((g) => {
        const fe = g.itens.filter((i) => i.feito_por).length;
        corpo += `<div class="cu-grupo"><div class="cu-gtit"><b>${esc(g.titulo)}</b><span>${fe}/${g.itens.length}</span></div>
          ${!respUnico && g.responsaveis ? `<p class="cu-resp">${esc(g.responsaveis)}</p>` : ''}
          ${g.itens.map((i) => `<button class="cu-item${i.feito_por ? ' ok' : ''}" data-ev="${c.evento_id}" data-item="${i.id}">
            <span class="cu-box">${i.feito_por ? ic('check') : ''}</span><span class="cu-tx">${esc(i.texto)}</span>
            ${i.feito_por ? `<small>${esc(nomeCurto(i.feito_por))} · ${esc(i.feito_em)}</small>` : ''}</button>`).join('')}
        </div>`;
      });
    });
    const q = quando(c.data, c.hora);
    return `<div class="cu-card" style="--cor:${COR(c.cor)}">
      <div class="cu-topo"><div><span class="cu-ao">${c.antes ? 'Começa às ' + esc(q.hora) : 'Culto em andamento'}</span>
        <h2>${esc(c.titulo)}</h2><span class="cu-min"><i></i>${esc(c.ministerio)} · você: ${esc(c.minha_funcao || '—')}</span></div>
        <div class="cu-pct"><b>${pct}%</b><small>${feitos} de ${itens.length}</small></div></div>
      <div class="es-barra ac-barra"><i style="width:${pct}%"></i></div>
      ${c.registra ? htmlVisitantes(c) : ''}
      ${corpo || '<p class="vazio">O líder ainda não montou o checklist deste ministério.</p>'}
      ${c.equipe.length ? `<p class="cu-eq">Equipe: ${c.equipe.map((p) => `<span class="${p.confirmado ? 'ok' : p.nao_vai ? 'nao' : ''}">${p.confirmado ? ic('check') + ' ' : ''}${esc(nomeCurto(p.nome))}</span>` + (p.funcao ? ` <span>(${esc(p.funcao)})</span>` : '')).join(', ')}</p>` : ''}
    </div>`;
  }
  const telBR = (t) => (t ? fmtTelefone(t) : 'sem telefone');
  function htmlVisitantes(c) {
    const v = c.visitantes || [];
    return `<div class="vi-bloco">
      <button class="vi-novo" data-novo-vis="${c.evento_id}">${ic('visitante')}<span><b>Novo visitante</b><small>Anote o nome e o telefone</small></span></button>
      ${v.length ? `<div class="vi-lista"><div class="cu-gtit"><b>Visitantes deste culto</b><span>${v.length}</span></div>
        ${v.map((x) => `<div class="vi-item"><span class="vi-av">${esc(nomeCurto(x.nome).charAt(0))}</span>
          <span class="vi-tx"><b>${esc(x.nome)}</b><small>${esc(telBR(x.telefone))} · ${esc(x.hora)}${x.por ? ' · ' + esc(nomeCurto(x.por)) : ''}</small></span>
          <button class="ed-x" data-del-vis="${x.id}" data-ev="${c.evento_id}" aria-label="Apagar">${ic('fechar')}</button></div>`).join('')}</div>` : ''}
    </div>`;
  }
  function novoVisitante(eventoId, depois) {
    const m = abrirModal('Novo visitante', `
      <form id="vi-f" class="form-grid">
        <label>Nome *<input type="text" id="vi-nome" required autocomplete="off" autocapitalize="words" placeholder="Nome e sobrenome"></label>
        <label>Telefone (WhatsApp)<input type="tel" id="vi-tel" data-tel inputmode="numeric" autocomplete="off" placeholder="(48) 99999-9999"></label>
        <button type="submit" id="vi-ok">Salvar visitante</button>
        <p id="vi-msg" class="erro"></p>
      </form>`);
    setTimeout(() => document.getElementById('vi-nome').focus(), 30);
    document.getElementById('vi-f').addEventListener('submit', async (e) => {
      e.preventDefault();
      const bt = document.getElementById('vi-ok'); bt.disabled = true;
      const r = await api(`minha/culto/${eventoId}/visitantes`, { method: 'POST', body: JSON.stringify({
        nome: document.getElementById('vi-nome').value, telefone: document.getElementById('vi-tel').value }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { document.getElementById('vi-msg').textContent = d.erro || 'Não foi possível salvar.'; bt.disabled = false; return; }
      m.fechar(); depois();
    });
  }
  const nomeCurto = (n) => { const p = String(n || '').trim().split(/\s+/); const f = (s) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase(); return p.length > 1 ? f(p[0]) + ' ' + f(p[p.length - 1]).charAt(0) + '.' : f(p[0] || ''); };

  VIEWS.culto = async () => {
    if (cultoTimer) clearInterval(cultoTimer);
    titulo.textContent = 'Hoje no culto';
    app.innerHTML = '<div id="cu-raiz"><div class="painel"><p class="vazio">Carregando...</p></div></div>';
    const raiz = document.getElementById('cu-raiz');
    let ocupado = false;
    async function atualizar() {
      if (!document.body.contains(raiz)) { clearInterval(cultoTimer); cultoTimer = null; return; }
      if (ocupado) return;
      const r = await api('minha/culto'); if (!r.ok) return;
      const cultos = await r.json();
      if (!document.body.contains(raiz) || ocupado) return;
      raiz.innerHTML = cultos.length ? cultos.map(htmlCulto).join('')
        : `<div class="painel"><p class="vazio">Nenhum culto seu agora. O checklist abre 1h antes do culto em que você está escalado.</p></div>
           <button class="mi-aviso troca" data-voltar style="width:100%;text-align:left"><span class="mi-aviso-ic">${ic('voltar')}</span><span><b>Voltar ao início</b></span></button>`;
      const v = raiz.querySelector('[data-voltar]'); if (v) v.addEventListener('click', () => navegar('minha'));
      raiz.querySelectorAll('.cu-item').forEach((b) => b.addEventListener('click', async () => {
        const feito = !b.classList.contains('ok');
        b.classList.toggle('ok', feito);                       // resposta na hora; a lista se acerta no próximo ciclo
        b.querySelector('.cu-box').innerHTML = feito ? ic('check') : '';
        const sm = b.querySelector('small'); if (sm && !feito) sm.remove();
        ocupado = true;
        try {
          const r2 = await api(`minha/culto/${b.dataset.ev}/itens/${b.dataset.item}`, { method: 'POST', body: JSON.stringify({ feito }) });
          if (!r2.ok) { const d2 = await r2.json().catch(() => ({})); alert(d2.erro || 'Não foi possível marcar.'); }
        } finally { ocupado = false; atualizar(); }
      }));
    }
    // visitantes: os botões são re-desenhados a cada atualização, então o clique é tratado na raiz
    raiz.addEventListener('click', async (e) => {
      const nv = e.target.closest('[data-novo-vis]');
      if (nv) { novoVisitante(nv.dataset.novoVis, atualizar); return; }
      const dv = e.target.closest('[data-del-vis]');
      if (dv) {
        if (!confirm('Apagar este visitante da lista?')) return;
        await api(`minha/culto/${dv.dataset.ev}/visitantes/${dv.dataset.delVis}`, { method: 'DELETE' });
        atualizar();
      }
    });
    await atualizar();
    cultoTimer = setInterval(atualizar, 5000);                 // o que os colegas marcam aparece em segundos
  };
  TITULOS.culto = 'Hoje no culto';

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
      ${pendente ? '' : `<a class="mi-aviso troca" href="${linkDias}"><span class="mi-aviso-ic">${ic('calendario')}</span><span><b>Meus dias</b><br>Mudar os dias em que posso servir.</span></a>`}`;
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

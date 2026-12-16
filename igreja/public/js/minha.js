// ════════════════════════════════════════════════
//  Minha área — o que o voluntário vê
//  próximas escalas · marcar os dias do mês liberado · pedir/assumir troca · meu cadastro
// ════════════════════════════════════════════════
(function () {
  TITULOS.minha = 'Minha área';
  const DIAS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
  const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
  const quando = (iso, hora) => {
    const [a, m, d] = iso.split('-').map(Number);
    const dt = new Date(a, m - 1, d);
    return { dia: d, mes: MESES[m - 1].slice(0, 3), semana: DIAS[dt.getDay()], hora: hora ? String(hora).slice(0, 5) : '' };
  };
  const nomeMes = (ym) => { const [a, m] = ym.split('-').map(Number); return MESES[m - 1] + (a !== new Date().getFullYear() ? ' de ' + a : ''); };

  VIEWS.minha = async () => {
    app.innerHTML = '<div class="painel"><p class="vazio">Carregando...</p></div>';
    const r = await api('minha');
    const d = await r.json();
    if (!r.ok) { app.innerHTML = `<div class="painel"><p class="vazio">${esc(d.erro)}</p></div>`; return; }
    const linkDias = 'disponibilidade.html?t=' + encodeURIComponent(d.membro.escala_token);
    const primeiro = d.membro.nome.trim().split(/\s+/)[0];

    const blocoMeses = d.meses.length ? d.meses.map((m) => `
      <a class="mi-aviso ${m.respondeu ? 'ok' : ''}" href="${linkDias}" target="_blank" rel="noopener">
        <span class="mi-aviso-ic">${m.respondeu ? '✓' : '!'}</span>
        <span><b>Escala de ${esc(nomeMes(m.mes))}</b><br>${m.respondeu ? 'Você já marcou seus dias. Toque para mudar.' : 'Marque os dias em que você pode servir.'}</span>
      </a>`).join('') : '';

    const cartao = (e) => {
      const q = quando(e.data, e.hora);
      return `<div class="mi-card" style="--cor:${esc(e.cor || '#c9a24a')}">
        <div class="mi-data"><b>${q.dia}</b><span>${q.mes}</span></div>
        <div class="mi-info">
          <div class="mi-tit">${esc(e.titulo)} <span class="mi-hora">${q.semana}${q.hora ? ' · ' + q.hora : ''}</span></div>
          <div class="mi-min"><i></i>${esc(e.ministerio)}${e.funcao ? ' · ' + esc(e.funcao) : ''}</div>
          ${e.equipe ? `<div class="mi-eq">Com: ${esc(e.equipe)}</div>` : ''}
        </div>
        <div class="mi-acao">${e.troca
          ? `<span class="tag-pendente">troca pedida</span><button class="acao-link" data-cancelar="${e.troca.id}">desistir</button>`
          : `<button class="ghost" data-trocar="${e.id}">Pedir troca</button>`}</div>
      </div>`;
    };

    const ofertas = d.trocas_para_mim.map((t) => {
      const q = quando(t.data, t.hora);
      return `<div class="mi-card oferta" style="--cor:${esc(t.cor || '#c9a24a')}">
        <div class="mi-data"><b>${q.dia}</b><span>${q.mes}</span></div>
        <div class="mi-info">
          <div class="mi-tit">${esc(t.solicitante)} precisa de alguém</div>
          <div class="mi-min"><i></i>${esc(t.ministerio)}${t.funcao ? ' · ' + esc(t.funcao) : ''} · ${esc(t.titulo)} ${q.semana}${q.hora ? ' ' + q.hora : ''}</div>
          ${t.motivo ? `<div class="mi-eq">"${esc(t.motivo)}"</div>` : ''}
          ${t.casal ? '<div class="mi-eq">Função de casal: você e seu cônjuge assumem juntos.</div>' : ''}
        </div>
        <div class="mi-acao"><button data-assumir="${t.id}">Eu assumo</button></div>
      </div>`;
    }).join('');

    app.innerHTML = `
      <div class="mi-topo">
        <div><h2>Olá, ${esc(primeiro)}!</h2>
          <div class="mi-chips">${d.ministerios.map((m) => `<span class="mi-chip" style="--cor:${esc(m.cor || '#c9a24a')}">${m.lider ? '★ ' : ''}${esc(m.nome)}</span>`).join('') || '<span class="desc">Você ainda não está em nenhum ministério.</span>'}</div>
        </div>
      </div>
      ${blocoMeses}
      ${ofertas ? `<div class="painel"><h2>Trocas que você pode assumir</h2>${ofertas}</div>` : ''}
      <div class="painel">
        <h2>Minhas escalas</h2>
        ${d.escalas.length ? d.escalas.map(cartao).join('') : '<p class="vazio">Você não está escalado nos próximos dias.</p>'}
      </div>
      <div class="painel">
        <h2>Meu cadastro</h2>
        <div class="mi-cad">
          <div><span>Nome</span><b>${esc(d.membro.nome)}</b></div>
          <div><span>Telefone</span><b>${esc(d.membro.telefone || '—')}</b></div>
          <div><span>Nascimento</span><b>${dataBR(d.membro.nasc) || '—'}</b></div>
          <div><span>Cônjuge</span><b>${esc(d.membro.conjuge || '—')}</b></div>
        </div>
        <p class="desc">Algum dado errado? Fale com o seu líder ou com o pastor.</p>
      </div>`;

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
        m.fechar(); VIEWS.minha();
      });
    }));
    app.querySelectorAll('[data-cancelar]').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm('Desistir do pedido de troca? Você continua escalado.')) return;
      await api('minha/trocas/' + b.dataset.cancelar, { method: 'DELETE' }); VIEWS.minha();
    }));
    app.querySelectorAll('[data-assumir]').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm('Assumir esta escala no lugar do seu colega?')) return;
      const r2 = await api('minha/trocas/' + b.dataset.assumir + '/assumir', { method: 'POST' });
      const d2 = await r2.json();
      if (!r2.ok) { alert(d2.erro); }
      VIEWS.minha();
    }));
  };
})();

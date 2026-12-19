// ════════════════════════════════════════════════
//  ESCALAS — Calendário, Ministérios, Membros, Eventos
//  (módulo carregado após app.js; usa VIEWS/TITULOS/api/esc/tabela/abrirModal)
// ════════════════════════════════════════════════
(function () {
  TITULOS['escalas-calendario'] = 'Escalas';
  TITULOS['escalas-ministerios'] = 'Pessoas';
  TITULOS['escalas-membros'] = 'Pessoas';
  TITULOS['escalas-eventos'] = 'Escalas';
  TITULOS['escalas-config'] = 'Configurar culto / evento';
  TITULOS['escalas-escalar'] = 'Escalas';
  let configAlvo = null;   // { fixo: id } ou { evento: id } — qual a tela de configuração abre

  const MESES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
  const DIAS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
  const hojeMes = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
  const hojeISOlocal = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const diaDoISO = (iso) => Number(iso.slice(8, 10));           // '2026-10-17' -> 17
  const mesLabel = (mes) => { const [a, m] = mes.split('-'); return `${MESES[m - 1]} ${a}`; };
  const proxMes = (mes, d) => { const [a, m] = mes.split('-').map(Number); const x = new Date(a, m - 1 + d, 1); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}`; };
  const addDiasISO = (iso, n) => { const [a, m, d] = iso.split('-').map(Number); const x = new Date(Date.UTC(a, m - 1, d + n)); return x.toISOString().slice(0, 10); };
  const TIPO = {
    culto:          { nome: 'Culto',          cor: '#fbbf24', cls: 'tag-fixo' },
    culto_especial: { nome: 'Culto especial', cor: '#a78bfa', cls: 'tag-especial' },
    reuniao:        { nome: 'Reunião',        cor: '#34d399', cls: 'tag-reuniao' },
    evento:         { nome: 'Evento',         cor: '#93a4b8', cls: 'tag-evento' },
  };
  const tipoInfo = (t) => TIPO[t === 'culto_fixo' ? 'culto' : t] || TIPO.evento;
  const tipoTag = (t) => { const i = tipoInfo(t); return `<span class="tag-tipo ${i.cls}">${i.nome}</span>`; };
  const fixoTag = '<span class="tag-semanal" title="Repete toda semana">' + ic('repetir') + ' toda semana</span>';
  const optTipos = (sel) => Object.entries(TIPO).map(([k, v]) => `<option value="${k}" ${k === sel ? 'selected' : ''}>${v.nome}</option>`).join('');
  const DIASEM = ['Domingo', 'Segunda-feira', 'Terça-feira', 'Quarta-feira', 'Quinta-feira', 'Sexta-feira', 'Sábado'];

  // ══════════════════════════════════════════════
  //  MINISTÉRIOS
  // ══════════════════════════════════════════════
  VIEWS['escalas-ministerios'] = async () => {
    const T = acessoTotal();   // líder: só os ministérios dele, sem criar/editar/excluir
    app.innerHTML = `
    ${T ? '<div class="min-acoes-topo"><button id="m-novo">+ Novo ministério</button></div>' : ''}
    <div id="lista-min" class="min-lista"></div>`;

    // cores prontas (toque) + opção de escolher outra
    const CORES = ['#f5b301', '#ef4444', '#ec4899', '#a855f7', '#6366f1', '#3b82f6', '#06b6d4', '#22c55e', '#84cc16', '#f97316', '#94a3b8'];
    const seletorCor = (atual) => `<div class="cor-opcoes">${CORES.map((c) => `<button type="button" class="cor-bola${c.toLowerCase() === String(atual).toLowerCase() ? ' ativa' : ''}" data-cor="${c}" style="--c:${c}" aria-label="Cor ${c}"></button>`).join('')}
      <label class="cor-outra" title="Outra cor"><input type="color" value="${esc(atual)}"><span>+</span></label></div>`;
    const ligarCor = (raiz, inicial) => {
      let cor = inicial;
      raiz.querySelectorAll('.cor-bola').forEach((b) => b.addEventListener('click', () => {
        cor = b.dataset.cor; raiz.querySelectorAll('.cor-bola').forEach((x) => x.classList.toggle('ativa', x === b));
      }));
      const inp = raiz.querySelector('.cor-outra input');
      inp.addEventListener('input', () => { cor = inp.value; raiz.querySelectorAll('.cor-bola').forEach((x) => x.classList.remove('ativa')); });
      return () => cor;
    };

    // formulário (novo ou editar) numa janela
    function formMinisterio(m) {
      const novo = !m;
      m = m || { nome: '', cor: CORES[0], descricao: '', usa_bandas: false };
      const { el, fechar } = abrirModal(novo ? 'Novo ministério' : 'Editar ministério', `
        <form id="fe" class="form-grid">
          <label>Nome *<input type="text" id="e-nome" value="${esc(m.nome)}" required placeholder="Louvor, Recepção, Estacionamento..."></label>
          <div><span class="rotulo">Cor</span>${seletorCor(m.cor)}</div>
          <label>Descrição<input type="text" id="e-desc" value="${esc(m.descricao || '')}" placeholder="Opcional"></label>
          <label class="check-linha"><input type="checkbox" id="e-bandas" ${m.usa_bandas ? 'checked' : ''}> <span>Trabalha por bandas<small class="sub-txt" style="display:block">O líder escolhe a banda ao montar a escala (ex.: Louvor)</small></span></label>
          <button type="submit">${novo ? 'Criar ministério' : 'Salvar'}</button>
          <p id="e-msg" class="erro"></p>
        </form>`);
      const corAtual = ligarCor(el, m.cor);
      el.querySelector('#fe').addEventListener('submit', async (e) => {
        e.preventDefault();
        const r = await api('escalas/ministerios' + (novo ? '' : '/' + m.id), { method: novo ? 'POST' : 'PUT', body: JSON.stringify({
          nome: el.querySelector('#e-nome').value,
          cor: corAtual(),
          descricao: el.querySelector('#e-desc').value,
          usa_bandas: el.querySelector('#e-bandas').checked,
        }) });
        const d = await r.json();
        if (!r.ok) { el.querySelector('#e-msg').textContent = d.erro; return; }
        fechar(); listar();
      });
    }
    const bNovo = document.getElementById('m-novo');
    if (bNovo) bNovo.addEventListener('click', () => formMinisterio(null));

    // opções do ministério (abre ao tocar no cartão)
    function opcoes(m) {
      const item = (acao, icn, tx, sub, cls) => `<button class="op-item ${cls || ''}" data-op="${acao}"><span class="op-ic">${icn}</span><span class="op-tx"><b>${tx}</b>${sub ? `<small>${sub}</small>` : ''}</span><span class="mm-seta">${ic('chevron')}</span></button>`;
      const { el, fechar } = abrirModal(`<span class="min-dot" style="background:${esc(m.cor)}"></span> ${esc(m.nome)}`, `
        <div class="op-lista">
          ${item('membros', ic('pessoas'), 'Membros', `${m.qtd_membros} pessoa${m.qtd_membros == 1 ? '' : 's'}${m.lideres ? ' · líder: ' + esc(m.lideres.split(', ').map(nomeBonito).join(', ')) : ''}`)}
          ${item('funcoes', ic('funcoes'), 'Funções', 'Cargos e quantas pessoas de cada')}
          ${item('checklist', ic('checklist'), 'Checklist do culto', 'Tarefas que a equipe marca em todo culto')}
          ${m.usa_bandas ? item('bandas', ic('bandas'), 'Bandas', 'Grupos fixos que tocam juntos') : ''}
          ${T ? item('editar', ic('editar'), 'Editar', 'Nome, cor e descrição') : ''}
          ${T ? item('excluir', ic('excluir'), 'Excluir ministério', '', 'perigo') : ''}
        </div>`);
      el.querySelectorAll('[data-op]').forEach((b) => b.addEventListener('click', async () => {
        const op = b.dataset.op; fechar();
        if (op === 'membros') gerirMembros(m.id);
        else if (op === 'funcoes') gerirFuncoes(m.id);
        else if (op === 'bandas') gerirBandas(m.id);
        else if (op === 'checklist') gerirChecklist(m);
        else if (op === 'editar') formMinisterio(m);
        else if (op === 'excluir') {
          if (!confirm('Excluir o ministério ' + m.nome + '? As escalas ligadas a ele serão removidas.')) return;
          await api('escalas/ministerios/' + m.id, { method: 'DELETE' }); listar();
        }
      }));
    }

    async function listar() {
      const mins = await getJSON('escalas/ministerios');
      const lista = document.getElementById('lista-min');
      lista.innerHTML = mins.length
        ? mins.map((m) => `<button class="min-card" data-min="${m.id}" style="--cor:${esc(m.cor)}">
            <span class="min-card-cor"></span>
            <span class="min-card-txt"><b>${esc(m.nome)}</b>
              <small>${m.qtd_membros} pessoa${m.qtd_membros == 1 ? '' : 's'} · ${m.lideres ? ic('lider') + ' ' + esc(m.lideres.split(', ').map(nomeBonito).join(', ')) : 'sem líder'}</small>
              ${m.descricao ? `<small>${esc(m.descricao)}</small>` : ''}</span>
            <span class="mm-seta">${ic('chevron')}</span></button>`).join('')
        : `<div class="painel"><p class="vazio">${T ? 'Nenhum ministério criado ainda. Toque em "+ Novo ministério".' : 'Você ainda não é líder de nenhum ministério. Peça ao pastor.'}</p></div>`;
      lista.querySelectorAll('[data-min]').forEach((b) => b.addEventListener('click', () => opcoes(mins.find((x) => String(x.id) === b.dataset.min))));
    }

    // Checklist do culto: grupos (Banheiros, Água, Salão...) por momento, cada um com as suas tarefas
    async function gerirChecklist(m) {
      const MOM = { chegada: 'Ao chegar na igreja', apos: 'Após o culto' };
      const grupos = await getJSON('escalas/ministerios/' + m.id + '/checklist');
      const bloco = (mo) => {
        const gs = grupos.filter((g) => g.momento === mo);
        return `<h4 class="ck-mom">${MOM[mo]}</h4>${gs.length ? gs.map((g) => `<button class="min-card ck-g" data-g="${g.id}" style="--cor:${esc(m.cor)}">
          <span class="min-card-txt"><b>${esc(g.titulo)}</b><small>${g.itens.length} tarefa${g.itens.length === 1 ? '' : 's'}${g.responsaveis ? ' · ' + esc(g.responsaveis) : ''}</small></span>
          <span class="mm-seta">${ic('chevron')}</span></button>`).join('') : '<p class="sub-txt" style="margin:0 0 8px">Nenhum grupo.</p>'}`;
      };
      const { el, fechar } = abrirModal('Checklist · ' + esc(m.nome), `
        <p class="desc">Vale para todo culto. De 1h antes até o fim do culto, quem está escalado vê esta lista no app e vai marcando; o que um marca aparece para todos.</p>
        ${bloco('chegada')}${bloco('apos')}
        <button id="ck-novo" style="margin-top:10px">+ Novo grupo de tarefas</button>`);
      el.querySelectorAll('[data-g]').forEach((b) => b.addEventListener('click', () => { fechar(); formGrupo(m, grupos.find((g) => String(g.id) === b.dataset.g)); }));
      el.querySelector('#ck-novo').addEventListener('click', () => { fechar(); formGrupo(m, null); });
    }
    function formGrupo(m, g) {
      const novo = !g;
      g = g || { momento: 'chegada', titulo: '', responsaveis: '', itens: [] };
      const { el, fechar } = abrirModal(novo ? 'Novo grupo de tarefas' : 'Editar grupo', `
        <form id="fg" class="form-grid" style="max-width:none">
          <label>Quando<select id="g-mom"><option value="chegada" ${g.momento === 'chegada' ? 'selected' : ''}>Ao chegar na igreja</option><option value="apos" ${g.momento === 'apos' ? 'selected' : ''}>Após o culto</option></select></label>
          <label>Nome do grupo *<input type="text" id="g-tit" value="${esc(g.titulo)}" placeholder="Banheiros, Água, Salão..." maxlength="80" required></label>
          <label>Responsáveis<input type="text" id="g-resp" value="${esc(g.responsaveis || '')}" placeholder="Ex.: casais da recepção" maxlength="200"></label>
          <label>Tarefas * <small class="sub-txt">uma por linha</small><textarea id="g-itens" rows="8" placeholder="Tem papel higiênico?&#10;Tem papel toalha?">${esc(g.itens.map((i) => i.texto).join('\n'))}</textarea></label>
          <button type="submit">${novo ? 'Criar grupo' : 'Salvar'}</button>
          ${novo ? '' : '<button type="button" class="ghost" id="g-del" style="color:var(--vermelho)">Excluir grupo</button>'}
          <p id="g-msg" class="erro"></p>
        </form>`);
      el.querySelector('#fg').addEventListener('submit', async (e) => {
        e.preventDefault();
        const r = await api(novo ? `escalas/ministerios/${m.id}/checklist` : `escalas/checklist/${g.id}`, { method: novo ? 'POST' : 'PUT', body: JSON.stringify({
          momento: el.querySelector('#g-mom').value,
          titulo: el.querySelector('#g-tit').value,
          responsaveis: el.querySelector('#g-resp').value,
          itens: el.querySelector('#g-itens').value.split('\n'),
        }) });
        const d = await r.json();
        if (!r.ok) { el.querySelector('#g-msg').textContent = d.erro; return; }
        fechar(); gerirChecklist(m);
      });
      const del = el.querySelector('#g-del');
      if (del) del.addEventListener('click', async () => {
        if (!confirm('Excluir o grupo ' + g.titulo + ' e as tarefas dele?')) return;
        await api('escalas/checklist/' + g.id, { method: 'DELETE' }); fechar(); gerirChecklist(m);
      });
    }

    // Gerir as funções (cargos) de um ministério
    async function gerirFuncoes(id) {
      const det = await getJSON('escalas/ministerios/' + id);
      const { el, fechar } = abrirModal('Funções de ' + esc(det.nome), `
        <p class="desc">Cargos deste ministério e quantas pessoas de cada um normalmente trabalham. Essa quantidade é usada automaticamente quando o ministério é escalado num culto/evento.</p>
        <form id="ff2" class="form-grid" style="margin-bottom:14px">
          <div class="linha">
            <input type="text" id="fn-nome" class="cresce" placeholder="Nova função…" autocomplete="off">
            <label style="flex:none">Qtd<input type="number" id="fn-qtd" min="0" value="1" style="width:64px"></label>
            <button type="submit" class="pequeno">Adicionar</button>
          </div>
          <label class="check-linha"><input type="checkbox" id="fn-casal"> Sempre em casal (ao escalar uma pessoa, o cônjuge entra junto)</label>
          <label class="check-linha"><input type="checkbox" id="fn-vis"> Cadastra visitantes (aparece o botão "Novo visitante" no culto)</label>
        </form>
        <div id="fn-lista" class="mb2-equipe"></div>`);

      const pintar = () => {
        document.getElementById('fn-lista').innerHTML = det.funcoes.length
          ? det.funcoes.map((f) => `<div class="mb2-item fn-item">
               <span class="fn-item-nome">${esc(f.nome)} ${f.casal ? '<span class="tag-tipo tag-especial">casal</span>' : ''}
                 <button type="button" class="fn-vis${f.registra_visitantes ? ' on' : ''}" data-visf="${f.id}" title="Quem está nesta função cadastra visitantes no culto">${ic('visitante')} visitantes</button></span>
               <label class="fn-item-qtd">Qtd <input type="number" min="0" value="${f.qtd_padrao == null ? 1 : f.qtd_padrao}" data-qtdf="${f.id}"></label>
               <button class="mb2-rem" data-delf="${f.id}" title="Excluir">${ic('fechar')}</button></div>`).join('')
          : '<p class="vazio">Nenhuma função ainda.</p>';
        el.querySelectorAll('[data-delf]').forEach((b) => b.addEventListener('click', async () => {
          await api('escalas/funcoes/' + b.dataset.delf, { method: 'DELETE' });
          det.funcoes = det.funcoes.filter((x) => String(x.id) !== String(b.dataset.delf)); pintar();
        }));
        el.querySelectorAll('[data-visf]').forEach((bt) => bt.addEventListener('click', async () => {
          const f = det.funcoes.find((x) => String(x.id) === String(bt.dataset.visf)); if (!f) return;
          f.registra_visitantes = !f.registra_visitantes;
          await api('escalas/funcoes/' + f.id, { method: 'PUT', body: JSON.stringify({ nome: f.nome, casal: f.casal, qtd_padrao: f.qtd_padrao, registra_visitantes: f.registra_visitantes }) });
          pintar();
        }));
        el.querySelectorAll('[data-qtdf]').forEach((inp) => inp.addEventListener('change', async () => {
          const f = det.funcoes.find((x) => String(x.id) === String(inp.dataset.qtdf));
          const q = Math.max(0, Number(inp.value) || 0); inp.value = q; if (f) f.qtd_padrao = q;
          await api('escalas/funcoes/' + inp.dataset.qtdf, { method: 'PUT', body: JSON.stringify({ nome: f.nome, casal: f.casal, qtd_padrao: q }) });
        }));
      };
      document.getElementById('ff2').addEventListener('submit', async (e) => {
        e.preventDefault();
        const nome = document.getElementById('fn-nome').value.trim(); if (!nome) return;
        const casal = document.getElementById('fn-casal').checked;
        const qtd_padrao = Math.max(0, Number(document.getElementById('fn-qtd').value) || 0);
        const registra_visitantes = document.getElementById('fn-vis').checked;
        const r = await api('escalas/ministerios/' + id + '/funcoes', { method: 'POST', body: JSON.stringify({ nome, casal, qtd_padrao, registra_visitantes }) });
        const d = await r.json(); if (!r.ok) return;
        det.funcoes.push(d);
        document.getElementById('fn-nome').value = ''; document.getElementById('fn-qtd').value = '1'; document.getElementById('fn-casal').checked = false; document.getElementById('fn-vis').checked = false; pintar();
      });
      pintar();
    }

    async function gerirMembros(id) {
      const [det, todos] = await Promise.all([getJSON('escalas/ministerios/' + id), getJSON('membros?situacao=ativo')]);
      const porId = {}; todos.forEach((m) => (porId[m.id] = m));
      const funcoes = det.funcoes || [];
      const temCasal = funcoes.some((f) => f.casal);
      const equipe = det.membros.map((m) => m.id);
      const lideres = new Set(det.membros.filter((m) => m.lider).map((m) => m.id));
      det.membros.forEach((m) => { if (!porId[m.id]) porId[m.id] = m; });   // pré-cadastros também
      const fnDe = {}; det.membros.forEach((m) => (fnDe[m.id] = new Set((m.funcoes || []).map(Number))));
      const conj = {}; todos.forEach((m) => { if (m.conjuge_id) conj[m.id] = m.conjuge_id; });

      const { el, fechar } = abrirModal('Membros de ' + esc(det.nome), `
        <div class="mb2">
          <div class="mb2-busca">
            <input type="text" id="mb-busca" placeholder="Buscar na igreja para adicionar…" autocomplete="off">
            <div id="mb-result" class="mb2-result" hidden></div>
          </div>
          <div class="mb2-equipe-head"><b>Na equipe</b> <span id="mb-cont" class="sub-txt"></span></div>
          ${funcoes.length ? '' : '<p class="desc">Dica: crie as funções em “Funções” para marcar o cargo de cada um.</p>'}
          <div id="mb-equipe" class="mb2-equipe"></div>
          <div class="linha" style="margin-top:14px"><button id="mb-salvar">Salvar</button><span id="mb-msg" class="sub-txt"></span></div>
        </div>`);

      const pintarEquipe = () => {
        document.getElementById('mb-cont').textContent = equipe.length + (equipe.length === 1 ? ' pessoa' : ' pessoas');
        document.getElementById('mb-equipe').innerHTML = equipe.length
          ? equipe.map((mid) => `<div class="mb2-item mb2-item-col">
               <div class="mb2-row"><span>${esc(porId[mid] ? porId[mid].nome : '—')}
                   ${porId[mid] && porId[mid].cadastro_pendente ? `<button type="button" class="tag-pendente" data-linkcad="${mid}" title="Reenviar o link do cadastro">cadastro pendente · ${ic('link')} link</button>` : ''}</span>
                 <span class="mb2-acoes">${acessoTotal()
                   ? `<button type="button" class="lider-chip ${lideres.has(mid) ? 'on' : ''}" data-lider="${mid}" title="Líder do ministério">${ic('lider')} Líder</button>
                      <button class="mb2-rem" data-rem="${mid}" title="Remover">${ic('fechar')}</button>`
                   : (lideres.has(mid) ? '<span class="lider-chip on">' + ic('lider') + ' Líder</span>' : `<button class="mb2-rem" data-rem="${mid}" title="Remover">${ic('fechar')}</button>`)}</span></div>
               ${funcoes.length ? `<div class="mb2-funcs">${funcoes.map((f) => `<button type="button" class="fn-chip ${(fnDe[mid] || new Set()).has(f.id) ? 'on' : ''}" data-m="${mid}" data-f="${f.id}">${esc(f.nome)}</button>`).join('')}</div>` : ''}
               ${temCasal ? `<div class="mb2-conj">${ic('alianca')} ${conj[mid] && porId[conj[mid]] ? esc(porId[conj[mid]].nome) : '<span class="sub-txt">sem cônjuge</span>'} <button type="button" class="acao-link" data-conj="${mid}">${conj[mid] ? 'trocar' : 'definir'}</button></div>` : ''}
             </div>`).join('')
          : '<p class="vazio">Ninguém ainda. Busque acima para adicionar.</p>';
        el.querySelectorAll('[data-rem]').forEach((b) => b.addEventListener('click', () => {
          const i = equipe.indexOf(Number(b.dataset.rem)); if (i >= 0) equipe.splice(i, 1);
          pintarEquipe(); buscar();
        }));
        el.querySelectorAll('.fn-chip').forEach((b) => b.addEventListener('click', () => {
          const mid = Number(b.dataset.m), fid = Number(b.dataset.f);
          fnDe[mid] = fnDe[mid] || new Set();
          if (fnDe[mid].has(fid)) fnDe[mid].delete(fid); else fnDe[mid].add(fid);
          b.classList.toggle('on');
        }));
        el.querySelectorAll('[data-conj]').forEach((b) => b.addEventListener('click', () => escolherConjuge(Number(b.dataset.conj))));
        el.querySelectorAll('[data-lider]').forEach((b) => b.addEventListener('click', () => {
          const mid = Number(b.dataset.lider);
          if (lideres.has(mid)) lideres.delete(mid); else lideres.add(mid);
          b.classList.toggle('on');
        }));
        el.querySelectorAll('[data-linkcad]').forEach((b) => b.addEventListener('click', async () => {
          const r = await api('escalas/membros/' + b.dataset.linkcad + '/link-cadastro', { method: 'POST' });
          const d = await r.json(); if (!r.ok) { alert(d.erro || 'Erro'); return; }
          linkCadastro(porId[b.dataset.linkcad].nome, d.token, porId[b.dataset.linkcad].telefone);
        }));
      };

      // escolhe/troca o cônjuge (grava na hora, é global do membro)
      function escolherConjuge(mid) {
        const { el: el2, fechar: fechar2 } = abrirModal('Cônjuge de ' + esc(porId[mid] ? porId[mid].nome : ''), `
          <div class="mb2-busca"><input type="text" id="cj-busca" placeholder="Buscar o cônjuge na igreja…" autocomplete="off"><div id="cj-res" class="mb2-result" hidden></div></div>
          ${conj[mid] ? '<button id="cj-remover" class="acao-link acao-del" style="margin-top:10px">Remover cônjuge atual</button>' : ''}`);
        const salvar = async (cid) => {
          const r = await api('escalas/membros/' + mid + '/conjuge', { method: 'PUT', body: JSON.stringify({ conjuge_id: cid }) });
          if (!r.ok) return;
          // atualiza os dois lados localmente
          const antigo = conj[mid];
          if (antigo) { delete conj[antigo]; }
          for (const k in conj) if (conj[k] === mid) delete conj[k];
          if (cid) { conj[mid] = cid; conj[cid] = mid; if (porId[cid]) porId[cid].conjuge_id = mid; if (porId[mid]) porId[mid].conjuge_id = cid; }
          else { delete conj[mid]; if (porId[mid]) porId[mid].conjuge_id = null; }
          fechar2(); pintarEquipe();
        };
        const rem = document.getElementById('cj-remover'); if (rem) rem.addEventListener('click', () => salvar(null));
        document.getElementById('cj-busca').addEventListener('input', (e) => {
          const f = e.target.value.trim().toLowerCase(); const box = document.getElementById('cj-res');
          if (!f) { box.hidden = true; return; }
          const ach = todos.filter((m) => m.id !== mid && m.nome.toLowerCase().includes(f)).slice(0, 30);
          box.hidden = false;
          box.innerHTML = ach.map((m) => `<button class="mb2-add" data-cj="${m.id}"><span>${esc(m.nome)}</span><span class="mb2-plus">escolher</span></button>`).join('') || '<div class="mb2-vazio">Nada encontrado.</div>';
          box.querySelectorAll('[data-cj]').forEach((b) => b.addEventListener('click', () => salvar(Number(b.dataset.cj))));
        });
      }

      const buscar = () => {
        const f = document.getElementById('mb-busca').value.trim().toLowerCase();
        const box = document.getElementById('mb-result');
        if (!f) { box.hidden = true; box.innerHTML = ''; return; }
        const achados = todos.filter((m) => !equipe.includes(m.id) && m.nome.toLowerCase().includes(f)).slice(0, 30);
        const digitado = document.getElementById('mb-busca').value.trim();
        box.hidden = false;
        box.innerHTML = (achados.length
          ? achados.map((m) => `<button class="mb2-add" data-add="${m.id}"><span>${esc(m.nome)}</span><span class="mb2-plus">+ adicionar</span></button>`).join('')
          : '<div class="mb2-vazio">Ninguém com esse nome na igreja.</div>')
          + `<button class="mb2-add cfg-criar" data-pre="1"><span>＋ Não é membro ainda? Pré-cadastrar <b>“${esc(digitado)}”</b></span><span class="mb2-plus">nome + telefone</span></button>`;
        box.querySelector('[data-pre]').addEventListener('click', () => preCadastrar(digitado));
        box.querySelectorAll('[data-add]').forEach((b) => b.addEventListener('click', () => {
          const mid = Number(b.dataset.add);
          if (!equipe.includes(mid)) equipe.push(mid);
          document.getElementById('mb-busca').value = ''; buscar(); pintarEquipe();
          document.getElementById('mb-busca').focus();
        }));
      };

      // pessoa sem cadastro: o líder põe nome + telefone; gera link pra ela completar
      function preCadastrar(nome) {
        const { fechar: fechar2 } = abrirModal('Pré-cadastro', `
          <p class="desc">A pessoa entra no ministério agora e recebe um link para completar o cadastro de membro.</p>
          <form id="pc-f" class="form-grid">
            <label>Nome *<input type="text" id="pc-nome" value="${esc(nome)}" required></label>
            <label>Telefone (WhatsApp) *<input type="text" id="pc-tel" inputmode="numeric" maxlength="16" placeholder="(48) 99999-9999" required></label>
            <div class="linha"><button type="submit" id="pc-ok">Pré-cadastrar e gerar link</button></div>
            <p id="pc-msg" class="erro"></p>
          </form>`);
        const tel = document.getElementById('pc-tel');
        tel.addEventListener('input', () => {
          const d = tel.value.replace(/\D/g, '').slice(0, 11);
          tel.value = !d ? '' : d.length <= 2 ? '(' + d : d.length <= 6 ? `(${d.slice(0, 2)}) ${d.slice(2)}`
            : d.length <= 10 ? `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}` : `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
        });
        setTimeout(() => (nome ? tel : document.getElementById('pc-nome')).focus(), 30);
        document.getElementById('pc-f').addEventListener('submit', async (e) => {
          e.preventDefault();
          const bt = document.getElementById('pc-ok'); bt.disabled = true;
          const r = await api('escalas/membros/pre-cadastro', { method: 'POST', body: JSON.stringify({
            nome: document.getElementById('pc-nome').value, telefone: tel.value, ministerio_id: id }) });
          const d = await r.json(); bt.disabled = false;
          if (!r.ok) { document.getElementById('pc-msg').textContent = d.erro || 'Erro'; return; }
          porId[d.id] = d; todos.push(d); equipe.push(d.id);
          document.getElementById('mb-busca').value = ''; buscar(); pintarEquipe();
          fechar2(); linkCadastro(d.nome, d.token, d.telefone);
        });
      }

      document.getElementById('mb-busca').addEventListener('input', buscar);
      document.getElementById('mb-salvar').addEventListener('click', async () => {
        const funcMap = {}; equipe.forEach((mid) => { funcMap[mid] = [...(fnDe[mid] || [])]; });
        const r = await api('escalas/ministerios/' + id + '/membros', { method: 'PUT', body: JSON.stringify({ membros: equipe, funcoes: funcMap, lideres: equipe.filter((m) => lideres.has(m)) }) });
        if (!r.ok) { document.getElementById('mb-msg').textContent = 'Erro ao salvar'; return; }
        fechar(); listar();
      });
      pintarEquipe();
    }

    // Gerir as bandas de um ministério (presets de músicos por função)
    async function gerirBandas(id) {
      const det = await getJSON('escalas/ministerios/' + id);
      const funcoes = det.funcoes || [];
      const membros = det.membros || [];
      const aptosDe = (fid) => membros.filter((m) => (m.funcoes || []).map(Number).includes(Number(fid)));
      let bandas = await getJSON('escalas/ministerios/' + id + '/bandas');

      const { el, fechar } = abrirModal('Bandas de ' + esc(det.nome), `
        <p class="desc">Monte bandas fixando quem toca em cada função. Deixe <b>“— variável —”</b> nas posições que mudam (ficam em aberto pra escolher na hora).</p>
        ${funcoes.length ? '' : '<p class="vazio">Crie as funções deste ministério primeiro (botão “Funções”).</p>'}
        <div id="bd-lista"></div>
        ${funcoes.length ? `<div class="banda-nova">
          <h3 style="margin:16px 0 8px">Nova banda</h3>
          <input type="text" id="bd-nome" class="cresce" placeholder="Nome da banda (ex.: Banda A, Banda Jovem…)" autocomplete="off">
          <div class="banda-grade">${funcoes.map((f) => `
            <label class="banda-pos"><span>${esc(f.nome)}</span>
              <select data-bf="${f.id}"><option value="">— variável —</option>
                ${aptosDe(f.id).map((m) => `<option value="${m.id}">${esc(m.nome)}</option>`).join('')}
              </select></label>`).join('')}</div>
          <div class="linha" style="margin-top:10px"><button id="bd-criar" class="pequeno">Criar banda</button><span id="bd-msg" class="sub-txt"></span></div>
        </div>` : ''}`);

      const pintar = () => {
        document.getElementById('bd-lista').innerHTML = bandas.length
          ? bandas.map((b) => {
              const fixos = b.membros || [];
              const idsFixos = new Set(fixos.map((x) => Number(x.funcao_id)));
              const variaveis = funcoes.filter((f) => !idsFixos.has(Number(f.id)));
              return `<div class="banda-card">
                <div class="banda-card-head"><b>${esc(b.nome)}</b>
                  <button class="mb2-rem" data-delb="${b.id}" title="Excluir">${ic('fechar')}</button></div>
                <div class="esc-chips">
                  ${fixos.map((x) => `<span class="chip-pessoa">${esc(x.funcao)}: <b>${esc(x.membro)}</b></span>`).join('')}
                  ${variaveis.map((f) => `<span class="chip-pessoa chip-var">${esc(f.nome)}: variável</span>`).join('')}
                  ${fixos.length ? '' : (variaveis.length ? '' : '<span class="sub-txt">Vazia.</span>')}
                </div>
              </div>`;
            }).join('')
          : (funcoes.length ? '<p class="vazio">Nenhuma banda ainda.</p>' : '');
        el.querySelectorAll('[data-delb]').forEach((b) => b.addEventListener('click', async () => {
          if (!confirm('Excluir esta banda?')) return;
          await api('escalas/bandas/' + b.dataset.delb, { method: 'DELETE' });
          bandas = bandas.filter((x) => String(x.id) !== String(b.dataset.delb)); pintar();
        }));
      };

      const btCriar = document.getElementById('bd-criar');
      if (btCriar) btCriar.addEventListener('click', async () => {
        const nome = document.getElementById('bd-nome').value.trim();
        const msg = document.getElementById('bd-msg');
        if (!nome) { msg.textContent = 'Dê um nome à banda.'; return; }
        const mp = {};
        el.querySelectorAll('[data-bf]').forEach((s) => { if (s.value) mp[s.dataset.bf] = Number(s.value); });
        const r = await api('escalas/ministerios/' + id + '/bandas', { method: 'POST', body: JSON.stringify({ nome, membros: mp }) });
        if (!r.ok) { msg.textContent = 'Erro ao salvar'; return; }
        bandas = await getJSON('escalas/ministerios/' + id + '/bandas');
        document.getElementById('bd-nome').value = '';
        el.querySelectorAll('[data-bf]').forEach((s) => (s.value = ''));
        msg.textContent = ''; pintar();
      });
      pintar();
    }

    listar();
  };

  // ══════════════════════════════════════════════
  //  EVENTOS
  // ══════════════════════════════════════════════
  VIEWS['escalas-eventos'] = async () => {
    let mes = hojeMes();
    app.innerHTML = `
    <div class="painel">
      <h2>Novo culto / evento</h2>
      <form id="fev" class="form-grid">
        <div class="linha">
          <label class="cresce">Título *<input type="text" id="ev-titulo" required placeholder="Culto de Domingo, Santa Ceia..."></label>
          <label>Tipo<select id="ev-tipo">${optTipos('culto')}</select></label>
        </div>
        <label class="check-linha"><input type="checkbox" id="ev-repete" checked> <b>Fixo</b>: repete toda semana (ex.: culto de domingo)</label>
        <div id="ev-fixo">
          <label>Dias da semana *</label>
          <div class="dias-semana" id="ev-dias">${DIAS.map((d, i) => `<label class="dia-chip"><input type="checkbox" value="${i}"><span>${d}</span></label>`).join('')}</div>
          <p class="desc">Aparece toda semana, em todos os meses, nos dias marcados. Para tirar um dia só (ex.: Natal), exclua aquele dia no Calendário.</p>
        </div>
        <div class="linha" id="ev-datado" style="display:none">
          <label>Data *<input type="date" id="ev-data"></label>
        </div>
        <div class="linha">
          <label>Horário<input type="time" id="ev-hora"></label>
          <label id="ev-obs-lbl" style="display:none">Observação<input type="text" id="ev-obs" placeholder="opcional"></label>
        </div>
        <div class="ev-vagas-sec">
          <div class="ev-vagas-head"><b>Quais ministérios vão trabalhar</b> <span class="sub-txt">marque os ministérios deste culto/evento. As funções e quantidades vêm da configuração de cada ministério.</span></div>
          <div id="ev-vagas">Carregando ministérios…</div>
        </div>
        <button type="submit">Cadastrar</button>
        <p id="ev-msg" class="erro"></p>
      </form>
    </div>
    <div class="painel">
      <h2>Fixos (toda semana)</h2>
      <div id="lista-fixos"></div>
    </div>
    <div class="painel">
      <div class="toolbar toolbar-mes">
        <b>Avulsos (com data)</b>
        <span style="flex:1"></span>
        <button class="pequeno" id="mes-ant">${ic('chevron_esq')}</button>
        <b id="mes-lbl"></b>
        <button class="pequeno" id="mes-prox">${ic('chevron')}</button>
      </div>
      <div id="lista-ev"></div>
    </div>`;

    const sinc = () => {
      const fixo = document.getElementById('ev-repete').checked;
      document.getElementById('ev-fixo').style.display = fixo ? '' : 'none';
      document.getElementById('ev-datado').style.display = fixo ? 'none' : '';
      document.getElementById('ev-obs-lbl').style.display = fixo ? 'none' : '';
      const dt = document.getElementById('ev-data');
      if (!fixo && !dt.value) dt.value = hojeISOlocal();
    };
    document.getElementById('ev-repete').addEventListener('change', sinc);
    // culto costuma ser fixo; os outros tipos costumam ter data
    document.getElementById('ev-tipo').addEventListener('change', (e) => { document.getElementById('ev-repete').checked = e.target.value === 'culto'; sinc(); });
    sinc();

    // Seleção de ministérios: busca → clica → vai pra lista embaixo
    let detsMin = [];
    const selMin = [];   // ids escolhidos
    (async () => {
      const mins = await getJSON('escalas/ministerios');
      detsMin = await Promise.all(mins.map((m) => getJSON('escalas/ministerios/' + m.id)));
      const comFunc = detsMin.filter((d) => d.funcoes.length);
      if (!comFunc.length) {
        document.getElementById('ev-vagas').innerHTML = '<p class="vazio">Nenhum ministério com funções ainda. Crie em Ministérios › Funções (pode cadastrar o evento agora e definir as vagas depois).</p>';
        return;
      }
      document.getElementById('ev-vagas').innerHTML = `
        <div class="mb2-busca"><input type="text" id="evm-busca" placeholder="Buscar ministério para adicionar…" autocomplete="off"><div id="evm-result" class="mb2-result" hidden></div></div>
        <div id="evm-sel" class="mb2-equipe" style="margin-top:10px"></div>`;
      const porId = {}; comFunc.forEach((d) => (porId[d.id] = d));

      const pintarSel = () => {
        document.getElementById('evm-sel').innerHTML = selMin.length
          ? selMin.map((id) => `<div class="mb2-item"><span><span class="min-dot" style="background:${esc(porId[id].cor)}"></span> ${esc(porId[id].nome)}</span>
               <button type="button" class="mb2-rem" data-remmin="${id}" title="Remover">${ic('fechar')}</button></div>`).join('')
          : '<p class="vazio" style="margin:4px 0">Nenhum ministério selecionado. Busque acima.</p>';
        document.querySelectorAll('[data-remmin]').forEach((b) => b.addEventListener('click', () => {
          const i = selMin.indexOf(Number(b.dataset.remmin)); if (i >= 0) selMin.splice(i, 1);
          pintarSel(); buscar();
        }));
      };
      const buscar = () => {
        const f = document.getElementById('evm-busca').value.trim().toLowerCase();
        const box = document.getElementById('evm-result');
        const achados = comFunc.filter((d) => !selMin.includes(d.id) && (!f || d.nome.toLowerCase().includes(f)));
        if (!f && !achados.length) { box.hidden = true; box.innerHTML = ''; return; }
        box.hidden = false;
        box.innerHTML = achados.length
          ? achados.map((d) => `<button type="button" class="mb2-add" data-addmin="${d.id}"><span><span class="min-dot" style="background:${esc(d.cor)}"></span> ${esc(d.nome)}</span><span class="mb2-plus">+ adicionar</span></button>`).join('')
          : '<div class="mb2-vazio">Nenhum ministério encontrado.</div>';
        box.querySelectorAll('[data-addmin]').forEach((b) => b.addEventListener('click', () => {
          const id = Number(b.dataset.addmin);
          if (!selMin.includes(id)) selMin.push(id);
          document.getElementById('evm-busca').value = ''; buscar(); pintarSel();
          document.getElementById('evm-busca').focus();
        }));
      };
      const inp = document.getElementById('evm-busca');
      inp.addEventListener('input', buscar);
      inp.addEventListener('focus', buscar);
      pintarSel();
    })();

    // expande os ministérios escolhidos nas vagas (funcao × quantidade padrão)
    const coletarVagas = () => {
      const itens = [];
      detsMin.filter((d) => selMin.includes(d.id)).forEach((d) => d.funcoes.forEach((f) => {
        const q = f.qtd_padrao == null ? 1 : f.qtd_padrao;
        if (q > 0) itens.push({ funcao_id: f.id, quantidade: q });
      }));
      return itens;
    };

    document.getElementById('fev').addEventListener('submit', async (e) => {
      e.preventDefault();
      const msg = document.getElementById('ev-msg');
      const tipo = document.getElementById('ev-tipo').value;
      const titulo = document.getElementById('ev-titulo').value;
      const hora = document.getElementById('ev-hora').value;
      const itens = coletarVagas();
      let r;
      const fixo = document.getElementById('ev-repete').checked;
      if (fixo) {
        const dias = [...document.querySelectorAll('#ev-dias input:checked')].map((c) => Number(c.value));
        if (!dias.length) { msg.className = 'erro'; msg.textContent = 'Marque ao menos um dia da semana.'; return; }
        r = await api('escalas/cultos-fixos', { method: 'POST', body: JSON.stringify({ titulo, tipo, dias, hora }) });
      } else {
        r = await api('escalas/eventos', { method: 'POST', body: JSON.stringify({
          titulo, tipo, data: document.getElementById('ev-data').value, hora,
          observacao: document.getElementById('ev-obs').value }) });
      }
      const d = await r.json();
      if (!r.ok) { msg.className = 'erro'; msg.textContent = d.erro; return; }
      // grava as vagas do que acabou de ser criado
      if (itens.length) {
        if (fixo) {
          await Promise.all((d.ids || []).map((cfid) => api('escalas/necessidades', { method: 'PUT', body: JSON.stringify({ culto_fixo_id: cfid, itens }) })));
        } else if (d.id) {
          await api('escalas/necessidades', { method: 'PUT', body: JSON.stringify({ evento_id: d.id, itens }) });
        }
      }
      if (d.data) mes = d.data.slice(0, 7);
      document.getElementById('fev').reset();
      document.getElementById('ev-repete').checked = true;
      selMin.length = 0;
      const selBox = document.getElementById('evm-sel'); if (selBox) selBox.innerHTML = '<p class="vazio" style="margin:4px 0">Nenhum ministério selecionado. Busque acima.</p>';
      const buscaBox = document.getElementById('evm-busca'); if (buscaBox) buscaBox.value = '';
      const resBox = document.getElementById('evm-result'); if (resBox) { resBox.hidden = true; resBox.innerHTML = ''; }
      sinc();
      listar();
    });

    document.getElementById('mes-ant').addEventListener('click', () => { mes = proxMes(mes, -1); listar(); });
    document.getElementById('mes-prox').addEventListener('click', () => { mes = proxMes(mes, 1); listar(); });

    async function listar() {
      document.getElementById('mes-lbl').textContent = mesLabel(mes);

      // cultos fixos (regras)
      const fixos = await getJSON('escalas/cultos-fixos');
      document.getElementById('lista-fixos').innerHTML = tabela(fixos, [
        ['Nome', (f) => `${esc(f.titulo)} ${tipoTag(f.tipo)}`],
        ['Dia da semana', (f) => DIASEM[f.dia_semana]],
        ['Horário', (f) => f.hora || '—'],
        ['', (f) => `<span data-abrirfixo="${f.id}" hidden></span>
                     <button class="acao-link" data-dupfixo="${f.id}">⧉ Duplicar</button>
                     <button class="acao-link acao-del" data-delfixo="${f.id}">${ic('excluir')} Excluir</button>`],
      ], 'Nenhum evento fixo. Crie um acima marcando "Fixo".');
      linhasClicaveis('lista-fixos', '[data-abrirfixo]', (m) => abrirConfig({ fixo: Number(m.dataset.abrirfixo) }));
      document.querySelectorAll('[data-dupfixo]').forEach((b) => b.addEventListener('click', async () => {
        b.disabled = true;
        const r = await api('escalas/cultos-fixos/' + b.dataset.dupfixo + '/duplicar', { method: 'POST' });
        const d = await r.json().catch(() => ({}));
        b.disabled = false;
        if (!r.ok) { alert(d.erro || 'Não foi possível duplicar.'); return; }
        // já abre a cópia para ajustar nome, dia, horário e ministérios
        abrirConfig({ fixo: d.culto.id });
      }));
      document.querySelectorAll('[data-delfixo]').forEach((b) => b.addEventListener('click', async () => {
        if (!confirm('Excluir este evento fixo de TODAS as semanas? As escalas já montadas nele também serão removidas.\n\nPara tirar só um dia, use o Calendário.')) return;
        await api('escalas/cultos-fixos/' + b.dataset.delfixo, { method: 'DELETE' }); listar();
      }));

      // eventos datados do mês
      const evs = await getJSON('escalas/eventos?mes=' + mes);
      document.getElementById('lista-ev').innerHTML = tabela(evs, [
        ['Data', (e) => `<b>${diaDoISO(e.data)}</b> <span class="sub-txt">${DIAS[new Date(e.data + 'T12:00').getDay()]}${e.hora ? ' · ' + e.hora : ''}</span>`],
        ['Título', (e) => `${esc(e.titulo)} ${tipoTag(e.tipo)}${e.observacao ? `<div class="sub-txt">${esc(e.observacao)}</div>` : ''}`],
        ['Escalados', (e) => `${e.qtd_escalados}`],
        ['', (e) => `<span data-abrirev="${e.id}" hidden></span>
                     <button class="acao-link" data-escalar="${e.id}">Montar escala</button>
                     <button class="acao-link acao-del" data-delev="${e.id}">${ic('excluir')} Excluir</button>`],
      ], 'Nenhum evento avulso neste mês.');
      linhasClicaveis('lista-ev', '[data-abrirev]', (m) => abrirConfig({ evento: Number(m.dataset.abrirev) }));
      document.querySelectorAll('[data-escalar]').forEach((b) => b.addEventListener('click', () => abrirEscala(b.dataset.escalar, listar)));
      document.querySelectorAll('[data-delev]').forEach((b) => b.addEventListener('click', () => {
        if (!confirm('Excluir este evento e sua escala?')) return;
        api('escalas/eventos/' + b.dataset.delev, { method: 'DELETE' }).then(listar);
      }));
    }
    listar();
  };

  // Linha da tabela inteira abre a configuração (botões da linha continuam com a ação deles)
  function linhasClicaveis(caixaId, marcaSel, abrir) {
    document.querySelectorAll('#' + caixaId + ' tbody tr').forEach((tr) => {
      const marca = tr.querySelector(marcaSel); if (!marca) return;
      tr.classList.add('linha-clicavel');
      tr.title = 'Clique para configurar';
      tr.addEventListener('click', (e) => { if (e.target.closest('button, a, input, select')) return; abrir(marca); });
    });
  }
  function abrirConfig(alvo) { configAlvo = alvo; navegar('escalas-config'); }

  // Criar ministério rápido (nome, cor e funções com quantidade padrão) sem sair da tela
  function criarMinisterio(nomeInicial, aoCriar) {
    const linhaFn = () => `<div class="cm-fn">
        <input type="text" class="cm-fn-nome" placeholder="Função (ex.: Vocal, Recepção…)">
        <label class="cm-fn-q">Qtd <input type="number" min="0" value="1" class="cm-fn-qtd"></label>
        <label class="check-linha cm-fn-casal"><input type="checkbox" class="cm-fn-c"> casal</label>
        <button type="button" class="mb2-rem cm-fn-x" title="Tirar">${ic('fechar')}</button></div>`;
    const { fechar } = abrirModal('Novo ministério', `
      <form id="cm-form" class="form-grid">
        <div class="linha">
          <label class="cresce">Nome *<input type="text" id="cm-nome" value="${esc(nomeInicial || '')}" required placeholder="Louvor, Recepção, Mídia…"></label>
          <label>Cor<input type="color" id="cm-cor" value="#c9a24a"></label>
        </div>
        <div>
          <b>Funções</b> <span class="sub-txt">o que as pessoas fazem nesse ministério e quantas costumam servir por culto</span>
          <div id="cm-fns" style="margin-top:8px">${linhaFn()}</div>
          <button type="button" class="acao-link" id="cm-mais-fn" style="margin-left:-8px">＋ adicionar função</button>
        </div>
        <label class="check-linha"><input type="checkbox" id="cm-bandas"> Trabalha por bandas (ex.: Louvor)</label>
        <div class="linha"><button type="submit" id="cm-ok">Criar ministério</button></div>
        <p id="cm-msg" class="erro"></p>
      </form>`);
    const box = document.getElementById('cm-fns');
    const ligarX = () => box.querySelectorAll('.cm-fn-x').forEach((b) => (b.onclick = () => { if (box.children.length > 1) b.closest('.cm-fn').remove(); else b.closest('.cm-fn').querySelector('.cm-fn-nome').value = ''; }));
    ligarX();
    document.getElementById('cm-mais-fn').addEventListener('click', () => {
      box.insertAdjacentHTML('beforeend', linhaFn()); ligarX();
      box.lastElementChild.querySelector('.cm-fn-nome').focus();
    });
    setTimeout(() => (nomeInicial ? box.querySelector('.cm-fn-nome') : document.getElementById('cm-nome')).focus(), 30);
    document.getElementById('cm-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const msg = document.getElementById('cm-msg'); const bt = document.getElementById('cm-ok');
      const nome = document.getElementById('cm-nome').value.trim();
      const fns = [...box.querySelectorAll('.cm-fn')].map((l) => ({
        nome: l.querySelector('.cm-fn-nome').value.trim(),
        qtd_padrao: Math.max(0, Number(l.querySelector('.cm-fn-qtd').value) || 0),
        casal: l.querySelector('.cm-fn-c').checked,
      })).filter((x) => x.nome);
      if (!nome) { msg.textContent = 'Informe o nome do ministério.'; return; }
      if (!fns.length) { msg.textContent = 'Adicione ao menos uma função.'; return; }
      bt.disabled = true; msg.textContent = '';
      const r = await api('escalas/ministerios', { method: 'POST', body: JSON.stringify({
        nome, cor: document.getElementById('cm-cor').value, usa_bandas: document.getElementById('cm-bandas').checked }) });
      const m = await r.json().catch(() => ({}));
      if (!r.ok) { bt.disabled = false; msg.textContent = m.erro || 'Não foi possível criar.'; return; }
      for (const fn of fns) await api('escalas/ministerios/' + m.id + '/funcoes', { method: 'POST', body: JSON.stringify(fn) });
      const det = await getJSON('escalas/ministerios/' + m.id);
      fechar(); aoCriar(det);
    });
  }

  // ══════════════════════════════════════════════
  //  CONFIGURAR um culto fixo ou evento (tela própria)
  //  dados + ministérios que atuam + quantas pessoas por função
  // ══════════════════════════════════════════════
  VIEWS['escalas-config'] = async () => {
    const alvo = configAlvo;
    if (!alvo) return navegar('escalas-eventos');
    // mantém "Eventos" marcado no menu
    const item = document.querySelector(`.menu .item[data-rota="${alvo.voltar || 'escalas-eventos'}"]`); if (item) item.classList.add('ativo');
    app.innerHTML = '<div class="painel"><p class="sub-txt">Carregando…</p></div>';

    const ehFixo = !!alvo.fixo;
    let reg;
    if (ehFixo) reg = (await getJSON('escalas/cultos-fixos')).find((f) => f.id === alvo.fixo);
    else reg = (await getJSON('escalas/eventos/' + alvo.evento + '/escala')).evento;
    if (!reg) { app.innerHTML = '<div class="painel"><p class="vazio">Este culto/evento não existe mais.</p></div>'; return; }

    const [mins, atuais] = await Promise.all([
      getJSON('escalas/ministerios'),
      getJSON('escalas/necessidades?' + (ehFixo ? 'culto_fixo_id=' + reg.id : 'evento_id=' + reg.id)),
    ]);
    const dets = (await Promise.all(mins.map((m) => getJSON('escalas/ministerios/' + m.id)))).filter((d) => d.funcoes.length);
    const porId = {}; dets.forEach((d) => (porId[d.id] = d));
    // quantidade por função (o que já está salvo) e ministérios em uso
    const qtd = {}; atuais.forEach((n) => (qtd[n.funcao_id] = n.quantidade));
    const sel = [...new Set(atuais.map((n) => n.ministerio_id))].filter((id) => porId[id]);
    const dataEv = ehFixo ? '' : String(reg.data).slice(0, 10);
    const tipoAtual = reg.tipo || 'culto';
    const excecoes = ehFixo ? await getJSON('escalas/cultos-fixos/' + reg.id + '/excecoes') : [];

    app.innerHTML = `
    <button class="acao-link cfg-voltar" id="cfg-voltar">${ic('voltar')} Voltar para Eventos e Cultos</button>
    <div class="painel">
      <div class="cfg-topo"><h2 id="cfg-nome">${esc(reg.titulo)}</h2> ${tipoTag(tipoAtual)} ${ehFixo ? fixoTag : ''}</div>
      <div class="form-grid">
        <div class="linha">
          <label class="cresce">Título *<input type="text" id="cfg-titulo" value="${esc(reg.titulo)}" required></label>
          <label>Tipo<select id="cfg-tipo">${optTipos(tipoAtual)}</select></label>
        </div>
        <div class="linha">
          ${ehFixo
            ? `<label>Dia da semana<select id="cfg-dia">${DIASEM.map((d, i) => `<option value="${i}" ${i === reg.dia_semana ? 'selected' : ''}>${d}</option>`).join('')}</select></label>`
            : `<label>Data *<input type="date" id="cfg-data" value="${dataEv}"></label>`}
          <label>Horário<input type="time" id="cfg-hora" value="${esc(reg.hora || '')}"></label>
        </div>
        ${ehFixo ? '' : `<label>Observação<input type="text" id="cfg-obs" value="${esc(reg.observacao || '')}" placeholder="opcional"></label>`}
      </div>
      ${excecoes.length ? `<div class="cfg-exc"><b>Dias excluídos</b> <span class="sub-txt">não acontece nesses dias</span>
        <div class="esc-chips" style="margin-top:6px">${excecoes.map((d) => `<span class="chip-pessoa">${dataBR(d)}<button class="chip-x" data-volta="${d}" title="Voltar a acontecer neste dia">${ic('desfazer')}</button></span>`).join('')}</div></div>` : ''}
    </div>

    <div class="painel">
      <div class="cfg-topo"><h2>Ministérios que vão atuar</h2><span class="cfg-total" id="cfg-total"></span></div>
      <div class="mb2-busca"><input type="text" id="cfg-busca" placeholder="Buscar ministério para adicionar…" autocomplete="off"><div id="cfg-result" class="mb2-result" hidden></div></div>
      <div id="cfg-mins"></div>
    </div>

    <div class="cfg-rodape">
      <button id="cfg-salvar">Salvar configuração</button>
      <span id="cfg-msg" class="sub-txt"></span>
    </div>`;

    const voltar = () => navegar(alvo.voltar || 'escalas-eventos');
    document.getElementById('cfg-voltar').addEventListener('click', voltar);
    if (alvo.voltar === 'escalas-calendario') document.getElementById('cfg-voltar').innerHTML = ic('voltar') + ' Voltar para o Calendário';
    document.querySelectorAll('[data-volta]').forEach((b) => b.addEventListener('click', async () => {
      await api('escalas/cultos-fixos/' + reg.id + '/excecao/' + b.dataset.volta, { method: 'DELETE' });
      b.closest('.chip-pessoa').remove();
    }));
    document.getElementById('cfg-titulo').addEventListener('input', (e) => { document.getElementById('cfg-nome').textContent = e.target.value || '—'; });

    const total = () => {
      let p = 0;
      sel.forEach((id) => porId[id].funcoes.forEach((f) => { p += (qtd[f.id] || 0) * (f.casal ? 2 : 1); }));
      const el = document.getElementById('cfg-total');
      if (el) el.textContent = sel.length ? `${p} ${p === 1 ? 'pessoa' : 'pessoas'} no total` : '';
    };
    const pintar = () => {
      const box = document.getElementById('cfg-mins'); if (!box) return;
      box.innerHTML = sel.length ? sel.map((id) => {
        const d = porId[id];
        const sub = d.funcoes.reduce((s, f) => s + (qtd[f.id] || 0) * (f.casal ? 2 : 1), 0);
        return `<div class="esc-min cfg-min" style="--cor:${esc(d.cor)}">
          <div class="cfg-min-head"><span class="min-dot" style="background:${esc(d.cor)}"></span> <b>${esc(d.nome)}</b>
            <span class="sub-txt">${sub} ${sub === 1 ? 'pessoa' : 'pessoas'}</span><span style="flex:1"></span>
            <button type="button" class="mb2-rem" data-tirar="${id}" title="Tirar este ministério">${ic('fechar')}</button></div>
          ${d.funcoes.map((f) => `<div class="vaga-linha">
            <span class="vaga-nome">${esc(f.nome)} ${f.casal ? '<span class="tag-tipo tag-especial">casal</span>' : ''}</span>
            <div class="cfg-passo">
              <button type="button" data-menos="${f.id}" aria-label="Menos">−</button>
              <input type="number" min="0" class="vaga-q" data-q="${f.id}" value="${qtd[f.id] || 0}">
              <button type="button" data-mais="${f.id}" aria-label="Mais">+</button>
            </div>
            <span class="sub-txt cfg-unid">${f.casal ? 'casais' : 'pessoas'}</span>
          </div>`).join('')}
        </div>`;
      }).join('') : '<p class="vazio" style="margin:4px 0">Nenhum ministério ainda. Busque acima e adicione os que vão atuar.</p>';
      box.querySelectorAll('[data-tirar]').forEach((b) => b.addEventListener('click', () => {
        const id = Number(b.dataset.tirar);
        porId[id].funcoes.forEach((f) => delete qtd[f.id]);
        sel.splice(sel.indexOf(id), 1); pintar(); buscar();
      }));
      const muda = (fid, v) => { qtd[fid] = Math.max(0, v); pintar(); };
      box.querySelectorAll('[data-menos]').forEach((b) => b.addEventListener('click', () => muda(b.dataset.menos, (qtd[b.dataset.menos] || 0) - 1)));
      box.querySelectorAll('[data-mais]').forEach((b) => b.addEventListener('click', () => muda(b.dataset.mais, (qtd[b.dataset.mais] || 0) + 1)));
      box.querySelectorAll('[data-q]').forEach((i) => i.addEventListener('change', () => muda(i.dataset.q, Number(i.value) || 0)));
      total();
    };
    const buscar = () => {
      const inp = document.getElementById('cfg-busca'); if (!inp) return;
      const f = inp.value.trim().toLowerCase();
      const res = document.getElementById('cfg-result');
      const achados = dets.filter((d) => !sel.includes(d.id) && (!f || d.nome.toLowerCase().includes(f)));
      if (document.activeElement !== inp && !f) { res.hidden = true; return; }
      res.hidden = false;
      const nomeDigitado = inp.value.trim();
      const jaExiste = dets.some((d) => d.nome.toLowerCase() === f);
      res.innerHTML = (achados.length
        ? achados.map((d) => `<button type="button" class="mb2-add" data-add="${d.id}"><span><span class="min-dot" style="background:${esc(d.cor)}"></span> ${esc(d.nome)}</span><span class="mb2-plus">+ adicionar</span></button>`).join('')
        : (dets.length ? '<div class="mb2-vazio">' + (sel.length === dets.length && !f ? 'Todos os ministérios já foram adicionados.' : 'Nenhum ministério encontrado.') + '</div>' : ''))
        + (jaExiste ? '' : `<button type="button" class="mb2-add cfg-criar" data-criar="1"><span>＋ Criar ministério${nomeDigitado ? ` <b>“${esc(nomeDigitado)}”</b>` : ''}</span><span class="mb2-plus">novo</span></button>`);
      const btCriar = res.querySelector('[data-criar]');
      if (btCriar) btCriar.addEventListener('mousedown', (e) => {
        e.preventDefault(); inp.blur();
        criarMinisterio(nomeDigitado, (novo) => {
          dets.push(novo); porId[novo.id] = novo;
          novo.funcoes.forEach((fn) => { qtd[fn.id] = fn.qtd_padrao == null ? 1 : fn.qtd_padrao; });
          sel.push(novo.id); inp.value = ''; res.hidden = true; res.innerHTML = ''; pintar();
          const m = document.getElementById('cfg-msg'); m.className = 'sub-txt'; m.textContent = `Ministério “${novo.nome}” criado. Ajuste as quantidades e salve.`;
        });
      });
      res.querySelectorAll('[data-add]').forEach((b) => b.addEventListener('mousedown', (e) => {
        e.preventDefault();
        const id = Number(b.dataset.add);
        // entra com a quantidade padrão de cada função (configurada no ministério)
        porId[id].funcoes.forEach((fn) => { if (qtd[fn.id] == null) qtd[fn.id] = fn.qtd_padrao == null ? 1 : fn.qtd_padrao; });
        sel.push(id); inp.value = ''; pintar(); buscar();
      }));
    };
    const inp = document.getElementById('cfg-busca');
    if (inp) {
      inp.addEventListener('input', buscar);
      inp.addEventListener('focus', buscar);
      inp.addEventListener('blur', () => setTimeout(() => { document.getElementById('cfg-result').hidden = true; }, 120));
    }
    pintar();

    document.getElementById('cfg-salvar').addEventListener('click', async () => {
      const msg = document.getElementById('cfg-msg'); const bt = document.getElementById('cfg-salvar');
      const titulo = document.getElementById('cfg-titulo').value.trim();
      if (!titulo) { msg.className = 'erro'; msg.textContent = 'Informe o título.'; return; }
      bt.disabled = true; msg.className = 'sub-txt'; msg.textContent = 'Salvando…';
      const hora = document.getElementById('cfg-hora').value;
      const r1 = ehFixo
        ? await api('escalas/cultos-fixos/' + reg.id, { method: 'PUT', body: JSON.stringify({ titulo, tipo: document.getElementById('cfg-tipo').value, dia_semana: document.getElementById('cfg-dia').value, hora }) })
        : await api('escalas/eventos/' + reg.id, { method: 'PUT', body: JSON.stringify({
            titulo, tipo: document.getElementById('cfg-tipo').value, data: document.getElementById('cfg-data').value, hora,
            observacao: document.getElementById('cfg-obs').value }) });
      const itens = [];
      sel.forEach((id) => porId[id].funcoes.forEach((f) => { if ((qtd[f.id] || 0) > 0) itens.push({ funcao_id: f.id, quantidade: qtd[f.id] }); }));
      const r2 = r1.ok ? await api('escalas/necessidades', { method: 'PUT', body: JSON.stringify({ [ehFixo ? 'culto_fixo_id' : 'evento_id']: reg.id, itens }) }) : null;
      bt.disabled = false;
      if (!r1.ok || !r2 || !r2.ok) {
        const d = await (r2 && !r2.ok ? r2 : r1).json().catch(() => ({}));
        msg.className = 'erro'; msg.textContent = d.erro || 'Não foi possível salvar.'; return;
      }
      msg.className = 'sub-txt cfg-ok'; msg.innerHTML = ic('check') + ' Configuração salva';
      setTimeout(() => { if (msg.textContent.trim() === 'Configuração salva') msg.textContent = ''; }, 3000);
    });
  };

  // Modal: montar a escala de um evento (por vagas/função; casais entram juntos)
  // ══════════════════════════════════════════════
  //  EDITOR DA ESCALA DE UM CULTO — o automático é sugestão; o líder remaneja tocando na pessoa.
  //  Bolinha com número = em quantos cultos a pessoa serve no mês (somando todos os ministérios).
  // ══════════════════════════════════════════════
  async function abrirEscala(eventoId, aoConcluir, focoMin) {
    const { el, fechar } = abrirModal('Escala', `<div id="esc-body" class="sub-txt">Carregando…</div>`);
    el.classList.add('modal-escala');
    const bandasPorMin = {};
    let dados = null;
    const iniciais = (n) => { const p = nomeBonito(n).split(' ').filter((x) => x.length > 2); return ((p[0] || n)[0] + (p.length > 1 ? p[p.length - 1][0] : '')).toUpperCase(); };
    const curto = (n) => { const p = nomeBonito(n).split(' '); return p.length > 2 ? p[0] + ' ' + p[p.length - 1] : nomeBonito(n); };
    const bola = (id) => { const q = dados.qtd_mes[id] || 0; return `<span class="ed-qtd${q >= 4 ? ' alto' : ''}" title="${q} culto(s) no mês, somando todos os ministérios">${q}</span>`; };
    const PRES = { confirmado: '<span class="ed-pres ok" title="Confirmou presença">' + ic('check') + '</span>', nao_vai: '<span class="ed-pres nao" title="Avisou que não vai">' + ic('fechar') + '</span>' };

    async function carregar() {
      dados = await getJSON('escalas/eventos/' + eventoId + '/escala');
      const ev = dados.evento;
      el.querySelector('.modal-head h2').textContent = `${ev.titulo} · ${dataBR(ev.data).slice(0, 5)}${ev.hora ? ' · ' + ev.hora : ''}`;
      const usaBanda = {}; (dados.ministerios || []).forEach((m) => (usaBanda[m.id] = m.usa_bandas === true));
      const idsMin = [...new Set(dados.necessidades.map((n) => n.ministerio_id))];
      await Promise.all(idsMin.filter((id) => usaBanda[id] && !bandasPorMin[id]).map(async (id) => {
        bandasPorMin[id] = await getJSON('escalas/ministerios/' + id + '/bandas');
      }));
      const body = document.getElementById('esc-body');
      body.className = '';
      if (!dados.necessidades.length) {
        body.innerHTML = `<p class="vazio">Nenhuma vaga definida para este culto/evento.<br>O pastor define os ministérios e as vagas em Eventos.</p>`;
        return;
      }
      const porMinNec = {};
      dados.necessidades.forEach((n) => (porMinNec[n.ministerio_id] = porMinNec[n.ministerio_id] || []).push(n));
      const escPorFunc = {};
      dados.escala.forEach((s) => (escPorFunc[s.ministerio_id + '|' + s.funcao_id] = escPorFunc[s.ministerio_id + '|' + s.funcao_id] || []).push(s));
      const pessoa = (id) => dados.pessoas.find((p) => p.id === id) || {};

      body.innerHTML = `<p class="ed-legenda"><span class="ed-qtd">3</span> cultos no mês, somando todos os ministérios · toque na pessoa para trocar</p>`
        + Object.entries(porMinNec).map(([minId, necs]) => {
        const bandas = bandasPorMin[minId] || [];
        const seletorBanda = (usaBanda[minId] && bandas.length)
          ? `<div class="esc-banda"><select data-banda-min="${minId}"><option value="">Aplicar banda…</option>${bandas.map((b) => `<option value="${b.id}">${esc(b.nome)}</option>`).join('')}</select></div>` : '';
        return `<div class="ed-min" id="ed-min-${minId}" style="--cor:${esc(necs[0].cor)}">
          <div class="ed-min-head"><span class="min-dot" style="background:${esc(necs[0].cor)}"></span> <b>${esc(necs[0].ministerio)}</b></div>
          ${seletorBanda}
          ${necs.map((n) => {
            const ja = escPorFunc[minId + '|' + n.funcao_id] || [];
            const alvo = n.quantidade * (n.casal ? 2 : 1);
            // casal: uma linha por casal
            const linhas = [];
            const usados = new Set();
            ja.forEach((s) => {
              if (usados.has(s.id)) return;
              usados.add(s.id);
              let par = null;
              if (n.casal) { const cj = pessoa(s.membro_id).conjuge_id; par = ja.find((x) => x.membro_id === cj && !usados.has(x.id)); if (par) usados.add(par.id); }
              linhas.push({ s, par });
            });
            const vagasAbertas = n.casal ? Math.ceil(Math.max(0, alvo - ja.length) / 2) : Math.max(0, alvo - ja.length);
            return `<div class="ed-func">
              <div class="ed-func-head">${esc(n.funcao)} ${n.casal ? '<span class="tag-tipo tag-especial">casal</span>' : ''}<span class="sub-txt">${ja.length}/${alvo}</span></div>
              ${linhas.map(({ s, par }) => `<div class="ed-linha">
                <button class="ed-pessoa" data-trocar="${s.id}" data-func="${n.funcao_id}" data-min="${minId}" data-casal="${n.casal ? 1 : ''}">
                  <span class="mm-av">${esc(iniciais(s.membro_nome))}</span>
                  <span class="ed-nome">${esc(curto(s.membro_nome))}${par ? ' &amp; ' + esc(curto(par.membro_nome).split(' ')[0]) : ''}${PRES[s.presenca] || ''}</span>
                  ${bola(s.membro_id)}
                  <span class="ed-trocar">Trocar</span>
                </button>
                <button class="ed-x" data-rem="${s.id}" aria-label="Tirar da escala">${ic('fechar')}</button>
              </div>`).join('')}
              ${Array.from({ length: vagasAbertas }, () => `<button class="ed-vazio" data-add-func="${n.funcao_id}" data-add-min="${minId}" data-casal="${n.casal ? 1 : ''}">+ Escolher ${n.casal ? 'casal' : 'pessoa'}</button>`).join('')}
            </div>`;
          }).join('')}
        </div>`;
      }).join('')
        + (dados.necessidades.some((n) => (escPorFunc[n.ministerio_id + '|' + n.funcao_id] || []).length < n.quantidade * (n.casal ? 2 : 1))
          ? `<div class="ed-rodape"><button id="esc-gerar" class="ghost pequeno">Preencher vagas abertas automaticamente</button></div>` : '');

      if (focoMin) { const f = [...body.querySelectorAll('.ed-min')].find((x) => x.querySelector('b').textContent === focoMin); if (f) f.scrollIntoView({ block: 'start' }); focoMin = null; }

      body.querySelector('#esc-gerar')?.addEventListener('click', async (e) => {
        const b = e.currentTarget;
        b.disabled = true; b.textContent = 'Preenchendo…';
        const r = await api('escalas/eventos/' + eventoId + '/gerar', { method: 'POST' });
        const d = await r.json();
        if (!r.ok) { alert(d.erro || 'Erro ao gerar'); }
        else if (d.faltando && d.faltando.length) alert('Ficaram vagas sem gente disponível:\n' + d.faltando.map((x) => `• ${x.funcao}: faltam ${x.faltam}`).join('\n'));
        await carregar(); if (aoConcluir) aoConcluir();
      });
      body.querySelectorAll('[data-banda-min]').forEach((sel) => sel.addEventListener('change', async () => {
        if (!sel.value) return;
        const r = await api('escalas/eventos/' + eventoId + '/aplicar-banda', { method: 'POST', body: JSON.stringify({ banda_id: sel.value }) });
        const d = await r.json();
        if (!r.ok) { alert(d.erro || 'Erro ao aplicar a banda'); return; }
        await carregar(); if (aoConcluir) aoConcluir();
      }));
      body.querySelectorAll('[data-rem]').forEach((b) => b.addEventListener('click', async () => {
        const s = dados.escala.find((x) => String(x.id) === b.dataset.rem);
        if (!confirm(`Tirar ${nomeBonito(s.membro_nome)} desta escala?`)) return;
        await api('escalas/escala/' + b.dataset.rem, { method: 'DELETE' });
        await carregar(); if (aoConcluir) aoConcluir();
      }));
      body.querySelectorAll('[data-trocar]').forEach((b) => b.addEventListener('click', () =>
        escolher({ escalaId: Number(b.dataset.trocar), funcaoId: Number(b.dataset.func), minId: Number(b.dataset.min), casal: !!b.dataset.casal })));
      body.querySelectorAll('[data-add-func]').forEach((b) => b.addEventListener('click', () =>
        escolher({ funcaoId: Number(b.dataset.addFunc), minId: Number(b.dataset.addMin), casal: !!b.dataset.casal })));
    }

    // lista de quem pode entrar: livres que marcaram o dia → livres que não marcaram → já servindo no dia
    function escolher({ escalaId, funcaoId, minId, casal }) {
      const atual = escalaId ? dados.escala.find((x) => x.id === escalaId) : null;
      const pessoa = (id) => dados.pessoas.find((p) => p.id === id) || {};
      const naFuncao = new Set(dados.escala.filter((x) => x.ministerio_id === minId && x.funcao_id === funcaoId).map((x) => x.membro_id));
      const sai = new Set(atual ? [atual.membro_id, casal ? pessoa(atual.membro_id).conjuge_id : null] : []);
      const disp = new Set(dados.disponiveis || []);
      const vistos = new Set();
      const cands = dados.pessoas.filter((p) => p.ministerios.includes(minId) && p.funcoes.includes(funcaoId) && !naFuncao.has(p.id)
        && (!casal || (p.conjuge_id && !naFuncao.has(p.conjuge_id)))).filter((p) => {
        if (casal) { if (vistos.has(p.id)) return false; vistos.add(p.conjuge_id); }
        return true;
      }).map((p) => {
        const ids = casal ? [p.id, p.conjuge_id] : [p.id];
        const ocup = ids.flatMap((id) => (dados.no_dia[id] || []).filter((x) => !(x.evento_id === dados.evento.id && sai.has(x.membro_id)))
          .map((x) => `${x.ministerio}${x.hora ? ' · ' + x.hora : ''}`));
        const bloq = ids.some((id) => pessoa(id).bloqueado);
        const marcou = ids.every((id) => disp.has(id));
        const q = ids.reduce((t, id) => Math.max(t, dados.qtd_mes[id] || 0), 0);
        return { p, ocup, bloq, marcou, q, nome: casal ? `${curto(p.nome)} & ${curto(p.conjuge_nome || '').split(' ')[0]}` : curto(p.nome) };
      }).filter((c) => !c.bloq);
      const ordem = (a, b) => a.q - b.q || a.nome.localeCompare(b.nome, 'pt-BR');
      const grupos = [
        ['Livres e marcaram que podem', cands.filter((c) => !c.ocup.length && c.marcou).sort(ordem), ''],
        ['Livres, mas não marcaram este dia', cands.filter((c) => !c.ocup.length && !c.marcou).sort(ordem), 'fraco'],
        ['Já servindo neste dia', cands.filter((c) => c.ocup.length).sort(ordem), 'ocupado'],
      ];
      const func = dados.necessidades.find((n) => n.funcao_id === funcaoId && n.ministerio_id === minId) || {};
      const m = abrirModal(atual ? `Trocar ${esc(curto(atual.membro_nome))}` : `Escolher para ${esc(func.funcao || '')}`, `
        <div style="--cor:${esc(func.cor || '#999')}"><p class="desc" style="margin:0 0 6px">${esc(func.ministerio || '')} · ${esc(func.funcao || '')}${casal ? ' (casal)' : ''}. O número é quantos cultos a pessoa já serve no mês.</p>
        ${grupos.map(([tit, arr, cls]) => arr.length ? `<h4 class="ed-grupo">${tit}</h4>${arr.map((c) => `<button class="ed-cand ${cls}" data-pick="${c.p.id}">
            <span class="mm-av">${esc(iniciais(c.p.nome))}</span>
            <span class="ed-nome">${esc(c.nome)}${c.ocup.length ? `<small>já está em ${esc(c.ocup.join(', '))}</small>` : ''}</span>
            <span class="ed-qtd${c.q >= 4 ? ' alto' : ''}">${c.q}</span></button>`).join('')}` : '').join('')
          || '<p class="vazio">Ninguém mais tem esta função. Marque a função nos membros em Pessoas › Ministérios.</p>'}</div>`);
      m.el.querySelectorAll('[data-pick]').forEach((b) => b.addEventListener('click', async () => {
        const id = Number(b.dataset.pick);
        const enviar = (forcar) => atual
          ? api('escalas/escala/' + atual.id, { method: 'PUT', body: JSON.stringify({ membro_id: id, forcar }) })
          : api('escalas/escala', { method: 'POST', body: JSON.stringify({ evento_id: eventoId, ministerio_id: minId, membro_id: id, funcao_id: funcaoId, forcar }) });
        let r = await enviar(false), d = await r.json();
        if (r.status === 409 && d.conflito) {
          const txt = d.conflitos.map((c) => `• ${nomeBonito(c.nome)}: ${c.ministerio}${c.hora ? ' às ' + c.hora : ''} (${c.titulo})`).join('\n');
          if (!confirm(`Já está servindo neste dia:\n${txt}\n\nEscalar mesmo assim?`)) return;
          r = await enviar(true); d = await r.json();
        }
        if (!r.ok) { alert(d.erro || 'Não foi possível.'); return; }
        if (d.aviso === 'sem_conjuge') alert('Função de casal, mas esta pessoa está sem cônjuge definido.');
        m.fechar(); await carregar(); if (aoConcluir) aoConcluir();
      }));
    }
    carregar();
  }

  // abre o editor de um culto do calendário (cria o dia do culto fixo se ainda não existe)
  async function editarCulto(e, aoFechar, focoMin) {
    let id = e.id;
    if (!id && e.fixo_id) {
      const r = await api('escalas/ocorrencia', { method: 'POST', body: JSON.stringify({ culto_fixo_id: e.fixo_id, data: e.data }) });
      const d = await r.json(); if (!r.ok) { alert(d.erro || 'Erro'); return; } id = d.id;
    }
    if (id) abrirEscala(id, aoFechar, focoMin);
  }

  // ══════════════════════════════════════════════
  //  ESCALAR O MÊS: liberar → todos marcam os dias → gerar a escala do mês
  // ══════════════════════════════════════════════
  let mesEscalar = proxMes(hojeMes(), 1);   // normalmente se escala o mês seguinte
  VIEWS['escalas-escalar'] = async () => {
    app.innerHTML = `
    <div class="painel">
      <div class="toolbar toolbar-mes">
        <button class="pequeno" id="es-ant">${ic('chevron_esq')}</button>
        <b id="es-lbl" class="cal-titulo"></b>
        <button class="pequeno" id="es-prox">${ic('chevron')}</button>
      </div>
    </div>
    <div id="es-estado"></div>
    <div id="es-corpo"></div>`;
    document.getElementById('es-ant').addEventListener('click', () => { mesEscalar = proxMes(mesEscalar, -1); carregar(); });
    document.getElementById('es-prox').addEventListener('click', () => { mesEscalar = proxMes(mesEscalar, 1); carregar(); });

    async function carregar() {
      const mes = mesEscalar;
      document.getElementById('es-lbl').textContent = mesLabel(mes);
      const d = await getJSON('escalas/meses/' + mes);
      if (mes !== mesEscalar) return;
      const nomeMes = MESES[Number(mes.slice(5)) - 1];
      const comVagas = d.ocorrencias.filter((o) => o.vagas.length);
      const semVagas = d.ocorrencias.filter((o) => !o.vagas.length);
      // bloqueado o mês inteiro não entra na conta (não precisa escolher datas)
      const ativos = d.pessoas.filter((p) => !p.bloqueado_mes);
      const total = ativos.length, resp = ativos.filter((p) => p.respondeu).length, faltam = total - resp;
      const sg = d.status_geral || d.status;
      const liberado = sg !== 'fechado', gerado = sg === 'escalado';
      const geral = d.geral || { total, resp, ministerios: [] };
      const meusIds = new Set(ativos.flatMap((p) => p.ministerios.map((m) => m.id)));
      const outros = geral.ministerios.filter((m) => !meusIds.has(m.id) && m.r < m.t);
      const [aMes, mMes] = mes.split('-').map(Number);
      const antes = MESES[(mMes + 10) % 12].toLowerCase();
      const prazo = d.prazo ? d.prazo.slice(8, 10) + '/' + d.prazo.slice(5, 7) : '';
      const regra = prazo ? ` Quem não escolher até ${prazo} fica disponível em todos os dias, e a escala sai nesse dia.` : '';
      const gerarJa = acessoTotal() ? `<button id="es-gerar" class="pequeno" style="margin-top:10px">Gerar agora</button>
        <small class="sub-txt" style="display:block;margin-top:4px">quem ainda não escolheu entra como disponível em todos os dias</small>` : '';

      // um estado só, no lugar dos 3 passos: o que falta acontecer para a escala sair
      const estado = (cls, icn, tit, txt, extra) => `<div class="painel es-estado ${cls}"><span class="es-estado-ic">${icn}</span>
        <div class="es-estado-tx"><b>${tit}</b><span>${txt}</span>${extra || ''}</div></div>`;
      const barra = (r, t) => `<div class="es-barra ac-barra"><i style="width:${t ? Math.round(r / t * 100) : 0}%"></i></div>`;
      let est;
      if (!liberado) {
        est = estado('espera', ic('cadeado'), `Aguardando liberar a escala de ${nomeMes}`,
          `Abre sozinha no dia 15 de ${antes}${d.pode_liberar ? ', ou libere agora' : ''}.`,
          d.pode_liberar ? `<button id="es-liberar" class="pequeno" style="margin-top:10px" ${comVagas.length ? '' : 'disabled'}>Liberar ${nomeMes} agora</button>` : '');
      } else if (gerado) {
        const em = d.gerado_em_geral ? new Date(d.gerado_em_geral).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }) : '';
        est = estado('ok', ic('check'), `Escala de ${nomeMes} pronta`,
          `Gerada automaticamente${em ? ' em ' + em : ''}. Dá para ajustar cada dia abaixo.`);
      } else if (faltam) {
        est = estado('atual', ic('grupo'), `Aguardando ${d.lider ? 'a sua equipe' : 'os membros'} escolher as datas`,
          `${resp} de ${total} já escolheram · ${faltam === 1 ? 'falta 1 pessoa' : 'faltam ' + faltam + ' pessoas'}.${regra}`,
          barra(resp, total) + gerarJa);
      } else {
        est = estado('espera', ic('ampulheta'), 'Sua equipe terminou. Aguardando os outros ministérios',
          `${geral.resp} de ${geral.total} na igreja já escolheram. A escala de ${nomeMes} sai quando todos terminarem${prazo ? ' ou no dia ' + prazo : ''}.`,
          outros.length ? `<div class="ac-mins" style="margin-top:10px">${outros.map((m) => `<div class="ac-min"><span><span class="min-dot" style="background:${esc(m.cor)}"></span> ${esc(m.nome)}</span><span class="sub-txt">${m.r}/${m.t}</span>
            <div class="es-barra"><i style="width:${m.t ? Math.round(m.r / m.t * 100) : 0}%;background:${esc(m.cor)}"></i></div></div>`).join('')}</div>` : barra(geral.resp, geral.total));
      }
      document.getElementById('es-estado').innerHTML = est;

      let html = '';
      if (semVagas.length && !d.lider) html += `<div class="painel aviso-cfg"><b>${ic('alerta')} ${semVagas.length} ${semVagas.length === 1 ? 'culto/evento' : 'cultos/eventos'} de ${nomeMes} sem ministérios configurados</b>
        <span class="sub-txt">não entram na escala. Configure em Eventos.</span>
        <div class="esc-chips" style="margin-top:8px">${[...new Map(semVagas.map((o) => [o.fixo_id ? 'f' + o.fixo_id : 'e' + o.id, o])).values()].map((o) => `<span class="chip-pessoa">${esc(o.titulo)}${o.fixo_id ? ' (toda semana)' : ' · ' + dataBR(o.data)}</span>`).join('')}</div></div>`;

      if (liberado && !gerado) {
        // acompanhamento: quem já escolheu as datas e quem falta (a escala só gera com todos)
        const porMin = {};
        ativos.forEach((p) => p.ministerios.forEach((mi) => {
          const x = porMin[mi.id] = porMin[mi.id] || { nome: mi.nome, cor: mi.cor, t: 0, r: 0 };
          x.t++; if (p.respondeu) x.r++;
        }));
        const mins = Object.values(porMin).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
        html += `<div class="painel">
          <span class="sub-txt">Quem já escolheu as datas de ${nomeMes}</span>
          ${mins.length > 1 ? `<div class="ac-mins">${mins.map((m) => `<div class="ac-min"><span><span class="min-dot" style="background:${esc(m.cor)}"></span> ${esc(m.nome)}</span><span class="sub-txt">${m.r}/${m.t}</span>
            <div class="es-barra"><i style="width:${m.t ? Math.round(m.r / m.t * 100) : 0}%;background:${esc(m.cor)}"></i></div></div>`).join('')}</div>` : ''}
          <div id="ac-filtros" class="pilulas-filtro"></div>
          <div id="ac-lista" class="mm-lista"></div>
        </div>`;
      }

      if (gerado && acessoTotal()) html += `<div class="painel es-centro"><button id="es-gerar" class="ghost">${ic('repetir')} Gerar de novo</button>
        <p class="sub-txt">Refaz só o que foi gerado automático. O que foi escalado na mão fica.</p></div>`;
      // a escala do mês
      if (liberado && comVagas.length) {
        html += `<div class="painel"><h2>Escala de ${nomeMes}</h2><div class="es-dias">` + comVagas.map((o) => {
          const porMin = {};
          o.vagas.forEach((v) => (porMin[v.ministerio_id] = porMin[v.ministerio_id] || { nome: v.ministerio, cor: v.cor, vagas: [] }).vagas.push(v));
          const abertas = o.vagas.reduce((t, v) => t + Math.max(0, v.quantidade * (v.casal ? 2 : 1) - v.pessoas.length), 0);
          return `<div class="es-dia">
            <div class="es-dia-head"><b>${Number(o.data.slice(8))}</b><span>${DIAS[new Date(o.data + 'T12:00').getDay()]}</span>
              <div class="es-dia-tit">${esc(o.titulo)}${o.hora ? ' · ' + o.hora : ''}<div>${tipoTag(o.tipo)} ${abertas ? `<span class="tag-falta">${abertas} em aberto</span>` : (o.id && gerado ? '<span class="st st-ok">completa</span>' : '')}</div></div>
              ${o.id || o.fixo_id ? `<button class="acao-link" data-ajustar="${o.id || ''}" data-fx="${o.fixo_id || ''}" data-dt="${o.data}">Ajustar</button>` : ''}</div>
            ${Object.values(porMin).map((m) => `<div class="es-min"><span class="min-dot" style="background:${esc(m.cor)}"></span> <b>${esc(m.nome)}</b>
              ${m.vagas.map((v) => {
                const alvo = v.quantidade * (v.casal ? 2 : 1), falta = Math.max(0, alvo - v.pessoas.length);
                return `<div class="es-vaga"><span class="sub-txt">${esc(v.funcao)}</span> ${v.pessoas.map((n) => `<span class="chip-pessoa">${esc(n)}</span>`).join('')}${falta ? `<span class="chip-falta">${falta} em aberto</span>` : ''}</div>`;
              }).join('')}</div>`).join('')}
          </div>`;
        }).join('') + '</div></div>';
      }
      // trocas pedidas pelos voluntários neste mês
      const trocas = liberado ? await getJSON('escalas/trocas/' + mes) : [];
      if (mes !== mesEscalar) return;
      if (trocas.length) {
        html += `<div class="painel"><h2>Trocas de ${nomeMes}</h2>
          <p class="desc">O voluntário pede a troca na área dele; quem faz a mesma função e está livre no dia pode assumir.</p>
          ${tabela(trocas, [
            ['Dia', (t) => `<b>${dataBR(t.data)}</b> <span class="sub-txt">${esc(t.titulo)}${t.hora ? ' · ' + String(t.hora).slice(0, 5) : ''}</span>`],
            ['Ministério', (t) => `<span class="chip-min" style="border-color:${esc(t.cor)};color:${esc(t.cor)}">${esc(t.ministerio)}</span>${t.funcao ? ' <span class="sub-txt">' + esc(t.funcao) + '</span>' : ''}`],
            ['Pedido', (t) => `${esc(t.solicitante)}${t.motivo ? `<div class="sub-txt">“${esc(t.motivo)}”</div>` : ''}`],
            ['Situação', (t) => t.status === 'feita' ? `<span class="st st-ok">${ic('check')} ${esc(t.substituto || '')} assumiu</span>` : '<span class="st st-aberto">aguardando alguém assumir</span>'],
          ])}</div>`;
      }
      document.getElementById('es-corpo').innerHTML = html;

      const bl = document.getElementById('es-liberar');
      if (bl) bl.addEventListener('click', async () => {
        if (!confirm(`Liberar ${nomeMes} para as escalas?\n\nA partir de agora cada pessoa pode marcar, pelo link, os dias em que pode servir.`)) return;
        bl.disabled = true;
        const r = await api('escalas/meses/' + mes + '/liberar', { method: 'POST' });
        const x = await r.json(); if (!r.ok) { alert(x.erro || 'Erro'); bl.disabled = false; return; }
        carregar();
      });
      // lista de acompanhamento (filtro Faltam / Já escolheram) — tocar na pessoa abre as opções
      const lista = document.getElementById('ac-lista');
      if (lista) {
        const ini = (n) => { const p = nomeBonito(n).split(' ').filter((x) => x.length > 2); return ((p[0] || n)[0] + (p.length > 1 ? p[p.length - 1][0] : '')).toUpperCase(); };
        const faltamL = ativos.filter((p) => !p.respondeu), jaL = ativos.filter((p) => p.respondeu);
        const bloqL = d.pessoas.filter((p) => p.bloqueio);
        let filtro = faltamL.length ? 'faltam' : 'ja';
        const status = (p) => p.bloqueio && filtro === 'bloq' ? `<span class="st st-bloq">${ic('cadeado')} até ${dataBR(p.bloqueio.ate).slice(0, 5)}</span>`
          : (p.bloqueio ? '<span class="st-cad" title="bloqueado parte do mês">' + ic('cadeado') + '</span> ' : '') + (!p.respondeu ? '<span class="st st-aberto">falta</span>'
          : p.pelo_lider ? '<span class="sub-txt">não vai servir</span>'
          : d.modo === 'nao_pode' ? `<span class="st st-ok">${ic('check')} ${p.dias ? 'não pode ' + p.dias : 'todos os dias'}</span>`
          : `<span class="st st-ok">${ic('check')} ${p.dias} ${p.dias === 1 ? 'dia' : 'dias'}</span>`);
        const desenhar = () => {
          document.getElementById('ac-filtros').innerHTML =
            `<button class="pilula ${filtro === 'faltam' ? 'ativa' : ''}" data-f="faltam">Faltam · ${faltamL.length}</button>
             <button class="pilula ${filtro === 'ja' ? 'ativa' : ''}" data-f="ja">Já escolheram · ${jaL.length}</button>
             ${bloqL.length ? `<button class="pilula ${filtro === 'bloq' ? 'ativa' : ''}" data-f="bloq">${ic('cadeado')} Bloqueados · ${bloqL.length}</button>` : ''}`;
          const arr = (filtro === 'faltam' ? faltamL : filtro === 'bloq' ? bloqL : jaL).slice().sort((a, b) => nomeBonito(a.nome).localeCompare(nomeBonito(b.nome), 'pt-BR'));
          lista.innerHTML = arr.length ? arr.map((p) => `<button class="mm-item" data-p="${p.id}">
              <span class="mm-av" style="--cor:${esc((p.ministerios[0] || {}).cor || '#888')}">${esc(ini(p.nome))}</span>
              <span class="mm-txt"><b>${esc(nomeBonito(p.nome))}</b><small>${p.ministerios.map((mi) => esc(mi.nome)).join(' · ')}${p.cadastro_pendente ? ' · cadastro pendente' : ''}</small></span>
              ${status(p)}<span class="mm-seta">${ic('chevron')}</span></button>`).join('')
            : `<p class="vazio">${filtro === 'faltam' ? ic('festa') + ' Todos já escolheram as datas.' : filtro === 'bloq' ? 'Ninguém bloqueado.' : 'Ninguém escolheu ainda.'}</p>`;
          document.querySelectorAll('#ac-filtros [data-f]').forEach((b) => b.addEventListener('click', () => { filtro = b.dataset.f; desenhar(); }));
          lista.querySelectorAll('[data-p]').forEach((b) => b.addEventListener('click', () => opcoesPessoa(d.pessoas.find((x) => String(x.id) === b.dataset.p))));
        };
        desenhar();
      }
      function opcoesPessoa(p) {
        const nome = nomeBonito(p.nome);
        const fmt = (k) => { const dt = new Date(k.slice(0, 10) + 'T12:00'); return `${DIAS[dt.getDay()]} ${dt.getDate()}${k.length > 10 ? ' · ' + k.slice(11) : ''}`; };
        const item = (acao, icn, tx, sub) => `<button class="op-item" data-op="${acao}"><span class="op-ic">${icn}</span><span class="op-tx"><b>${tx}</b>${sub ? `<small>${sub}</small>` : ''}</span><span class="mm-seta">${ic('chevron')}</span></button>`;
        const bq = p.bloqueio;
        const corpo = (bq ? `<div class="bloq-box">${ic('cadeado')} <b>Bloqueado das escalas</b> de ${dataBR(bq.de)} até ${dataBR(bq.ate)}${bq.motivo ? `<div class="sub-txt">Motivo: ${esc(bq.motivo)}</div>` : ''}${bq.por ? `<div class="sub-txt">por ${esc(bq.por)}</div>` : ''}</div>` : '')
          + (p.bloqueado_mes ? '' : !p.respondeu ? '<p class="desc" style="margin-top:0">Ainda não escolheu as datas.</p>'
            : p.pelo_lider || (d.modo !== 'nao_pode' && !p.datas.length) ? '<p class="desc" style="margin-top:0">Não vai servir neste mês.</p>'
            : d.modo === 'nao_pode' && !p.datas.length ? '<p class="desc" style="margin-top:0">Pode em todos os dias.</p>'
            : `<p class="desc" style="margin-top:0">${d.modo === 'nao_pode' ? 'Não pode em:' : 'Pode servir em:'}</p><div class="esc-chips" style="margin-bottom:12px">${p.datas.map((k) => `<span class="chip-pessoa">${fmt(k)}</span>`).join('')}</div>`)
          + (!p.bloqueado_mes ? item('datas', ic('calendario'), p.respondeu ? 'Mudar as datas por ' + esc(nome.split(' ')[0]) : 'Escolher as datas por ' + esc(nome.split(' ')[0]), 'se você sabe quando a pessoa pode') : '')
          + (!p.respondeu && !p.bloqueado_mes ? item('lembrar', ic('whatsapp'), 'Lembrar pelo WhatsApp', 'manda o link pra escolher as datas') + item('semdias', ic('proibido'), 'Não vai servir este mês', 'conta como respondido') : '')
          + (bq ? item('editbloq', ic('editar'), 'Mudar o período do bloqueio', '') + item('desbloq', ic('cadeado_aberto'), 'Desbloquear', 'volta a poder ser escalado')
                : item('bloq', ic('cadeado'), 'Bloquear por um período', 'ex.: disciplina · fica fora das escalas'));
        const m = abrirModal(nome, corpo);
        const bt = (op) => m.el.querySelector(`[data-op="${op}"]`);
        if (bt('lembrar')) bt('lembrar').addEventListener('click', async () => {
          const r = await api('escalas/membros/' + p.id + '/token', { method: 'POST' });
          const x = await r.json(); if (!r.ok) { alert('Erro ao gerar link'); return; }
          const url = new URL('disponibilidade.html?t=' + x.token, location.href).href;
          m.fechar();
          mostrarLink(p.nome, url, p.telefone, `Oi, ${nome.split(' ')[0]}! As escalas de ${nomeMes} estão abertas. Escolha aqui os dias em que você pode servir: ${url}`);
        });
        if (bt('datas')) bt('datas').addEventListener('click', async () => {
          const r = await api('escalas/membros/' + p.id + '/token', { method: 'POST' });
          const x = await r.json(); if (!r.ok) { alert('Não foi possível abrir as datas.'); return; }
          location.href = 'disponibilidade.html?lider=1&t=' + encodeURIComponent(x.token);
        });
        const formBloq = () => {
          m.fechar();
          const hoje = new Date().toISOString().slice(0, 10);
          const f = abrirModal('Bloquear ' + nome.split(' ')[0], `<form id="fb" class="form-grid" style="max-width:none">
            <p class="desc" style="margin-top:0">Enquanto estiver bloqueado, ${esc(nome.split(' ')[0])} não entra na escala, não precisa escolher datas e não assume trocas. Se já estiver escalado nesse período, sai da escala.</p>
            <div class="linha"><label>De<input type="date" id="fb-de" value="${esc(bq ? bq.de : hoje)}" required></label>
              <label>Até<input type="date" id="fb-ate" value="${esc(bq ? bq.ate : '')}" required></label></div>
            <label>Motivo (opcional)<input type="text" id="fb-mot" maxlength="200" value="${esc(bq ? bq.motivo || '' : '')}" placeholder="só líderes e pastor veem"></label>
            <button type="submit">${ic('cadeado')} Bloquear</button><p id="fb-msg" class="erro"></p></form>`);
          f.el.querySelector('#fb').addEventListener('submit', async (ev) => {
            ev.preventDefault();
            const r = await api('escalas/membros/' + p.id + '/bloqueio', { method: 'PUT', body: JSON.stringify({
              de: f.el.querySelector('#fb-de').value, ate: f.el.querySelector('#fb-ate').value, motivo: f.el.querySelector('#fb-mot').value }) });
            const x = await r.json();
            if (!r.ok) { f.el.querySelector('#fb-msg').textContent = x.erro || 'Erro'; return; }
            f.fechar();
            if (x.tirado_de) alert(`${nome.split(' ')[0]} saiu de ${x.tirado_de} ${x.tirado_de === 1 ? 'escala' : 'escalas'} nesse período. Confira as vagas que ficaram em aberto.`);
            carregar();
          });
        };
        if (bt('bloq')) bt('bloq').addEventListener('click', formBloq);
        if (bt('editbloq')) bt('editbloq').addEventListener('click', formBloq);
        if (bt('desbloq')) bt('desbloq').addEventListener('click', async () => {
          if (!confirm(`Desbloquear ${nome}?`)) return;
          await api('escalas/membros/' + p.id + '/bloqueio', { method: 'DELETE' });
          m.fechar(); carregar();
        });
        if (bt('semdias')) bt('semdias').addEventListener('click', async () => {
          if (!confirm(`Marcar que ${nome} não vai servir em ${nomeMes}?`)) return;
          await api('escalas/meses/' + mes + '/sem-dias/' + p.id, { method: 'POST' });
          m.fechar(); carregar();
        });
      }
      const bg = document.getElementById('es-gerar');
      if (bg && !bg.disabled) bg.addEventListener('click', async () => {
        if (gerado && !confirm('Gerar de novo? O que foi gerado automático é refeito; o que você escalou na mão fica.')) return;
        if (!gerado && !confirm(`Gerar a escala de ${nomeMes} agora? Quem ainda não escolheu as datas entra como disponível em todos os dias.`)) return;
        bg.disabled = true; bg.textContent = 'Gerando…';
        const r = await api('escalas/meses/' + mes + '/gerar', { method: 'POST' });
        const x = await r.json();
        if (!r.ok) { alert(x.erro || 'Erro ao gerar'); carregar(); return; }
        let m = `Escala de ${nomeMes} gerada: ${x.escalados} ${x.escalados === 1 ? 'pessoa escalada' : 'escalações'}.`;
        if (x.faltando.length) m += '\n\nFicaram vagas em aberto (ninguém disponível):\n' + x.faltando.map((f) => `• ${dataBR(f.data)} ${f.titulo}: ${f.funcao} (${f.ministerio}), faltam ${f.faltam}`).join('\n');
        alert(m);
        carregar();
      });
      document.querySelectorAll('[data-ajustar]').forEach((b) => b.addEventListener('click', async () => {
        let id = b.dataset.ajustar;
        if (!id) {
          const r = await api('escalas/ocorrencia', { method: 'POST', body: JSON.stringify({ culto_fixo_id: b.dataset.fx, data: b.dataset.dt }) });
          const x = await r.json(); if (!r.ok) { alert(x.erro || 'Erro'); return; } id = x.id;
        }
        abrirEscala(id, carregar);
      }));
    }
    carregar();
  };

  // ══════════════════════════════════════════════
  //  MEMBROS (dos ministérios)
  // ══════════════════════════════════════════════
  VIEWS['escalas-membros'] = async () => {
    const urlAcesso = new URL('login.html', location.href).href;
    const msgAcesso = `Paz! As escalas agora ficam no sistema da Abarim.\nEntre em: ${urlAcesso}\nLogin: seu número de celular\nSenha: 123456 (no 1º acesso ele pede pra você criar a sua)\nLá você vê suas escalas, marca os dias que pode servir e pede troca.`;
    app.innerHTML = `<div class="painel">
      <div id="mm-filtros" class="pilulas-filtro"></div>
      <input type="search" id="mm-busca" placeholder="Buscar por nome..." class="mm-busca">
      <div id="lista-mm" class="mm-lista"></div></div>
    <div class="painel">
      <div class="mm-acesso">
        <div><b>Link de acesso</b><span class="sub-txt">Um só para todos: entram com o telefone e a senha.</span></div>
        <div class="linha">
          <button id="mm-copiar" class="ghost pequeno">${ic('copiar')} Copiar</button>
          <a class="botao ghost pequeno" href="https://wa.me/?text=${encodeURIComponent(msgAcesso)}" target="_blank" style="text-decoration:none">${ic('whatsapp')} WhatsApp</a>
        </div>
      </div>
    </div>`;
    document.getElementById('mm-copiar').addEventListener('click', async (ev) => {
      try { await navigator.clipboard.writeText(msgAcesso); ev.target.innerHTML = ic('check') + ' Copiada'; } catch (e) { prompt('Copie a mensagem:', msgAcesso); }
    });
    const membros = (await getJSON('escalas/membros'))
      .map((m) => ({ ...m, nome: nomeBonito(m.nome) }))
      .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
    const lista = document.getElementById('lista-mm');
    // ministérios presentes (para o filtro em pílula)
    const mins = [];
    membros.forEach((m) => m.ministerios.forEach((mi) => { if (!mins.some((x) => x.id === mi.id)) mins.push(mi); }));
    mins.sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
    let filtroMin = 0;
    const filtros = document.getElementById('mm-filtros');
    filtros.innerHTML = mins.length > 1
      ? [{ id: 0, nome: `Todos · ${membros.length}` }, ...mins].map((mi) => `<button class="pilula${mi.id === 0 ? ' ativa' : ''}" data-min="${mi.id}">${esc(mi.nome)}</button>`).join('')
      : '';
    const iniciais = (n) => { const p = n.split(' ').filter((x) => x.length > 2 || x === n.split(' ')[0]); return ((p[0] || '')[0] || '') + ((p.length > 1 ? p[p.length - 1][0] : '') || ''); };
    const linha = (m, mi) => {
      const fun = m.funcoes.filter((f) => f.ministerio_id === mi.id).map((f) => f.nome);
      const ehLider = m.ministerios.some((x) => x.id === mi.id && x.lider);
      const sub = [ehLider ? 'Líder' : '', ...fun].filter(Boolean).join(' · ') || 'Sem função definida';
      return `<button class="mm-item" data-id="${m.id}">
        <span class="mm-av" style="--cor:${esc(mi.cor)}">${esc(iniciais(m.nome).toUpperCase())}</span>
        <span class="mm-txt"><b>${esc(m.nome)}</b><small>${esc(sub)}${m.cadastro_pendente ? ' · cadastro pendente' : ''}</small></span>
        <span class="mm-seta">${ic('chevron')}</span></button>`;
    };
    const desenhar = () => {
      const f = (document.getElementById('mm-busca').value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
      const bate = (m) => !f || m.nome.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().includes(f);
      const grupos = (filtroMin ? mins.filter((mi) => mi.id === filtroMin) : mins)
        .map((mi) => ({ mi, gente: membros.filter((m) => bate(m) && m.ministerios.some((x) => x.id === mi.id)) }))
        .filter((g) => g.gente.length);
      lista.innerHTML = grupos.length
        ? grupos.map((g) => `<div class="mm-grupo"><span class="min-dot" style="background:${esc(g.mi.cor)}"></span>${esc(g.mi.nome)} <small>${g.gente.length}</small></div>${g.gente.map((m) => linha(m, g.mi)).join('')}`).join('')
        : `<p class="vazio">${membros.length ? 'Ninguém com esse nome.' : 'Nenhum membro em ministérios ainda. Vá em Ministérios › Membros.'}</p>`;
      lista.querySelectorAll('.mm-item').forEach((b) => b.addEventListener('click', () => fichaMembro(membros.find((x) => x.id === Number(b.dataset.id)))));
    };
    filtros.querySelectorAll('[data-min]').forEach((b) => b.addEventListener('click', () => {
      filtroMin = Number(b.dataset.min);
      filtros.querySelectorAll('.pilula').forEach((x) => x.classList.toggle('ativa', x === b));
      desenhar();
    }));
    document.getElementById('mm-busca').addEventListener('input', desenhar);
    desenhar();
  };

  // "MARIA DA SILVA" → "Maria da Silva" (nomes da base vêm em maiúsculas)
  function nomeBonito(n) {
    n = String(n || '').trim();
    if (n !== n.toUpperCase()) return n;
    return n.toLowerCase().split(/\s+/).map((p, i) => (i > 0 && ['da', 'de', 'do', 'das', 'dos', 'e'].includes(p)) ? p : p.charAt(0).toUpperCase() + p.slice(1)).join(' ');
  }

  // Ficha do membro (abre ao tocar no nome)
  function fichaMembro(m) {
    const fone = String(m.telefone || '').replace(/\D/g, '');
    abrirModal(esc(m.nome), `
      <div class="mm-ficha">
        <div class="mm-campo"><span>Telefone</span><b>${m.telefone ? `<a href="https://wa.me/55${fone}" target="_blank">${esc(m.telefone)}</a>` : '—'}</b></div>
        <div class="mm-campo"><span>Acesso ao sistema</span><b>${m.tem_acesso ? ic('check') + ' tem acesso' : '<span class="sub-txt">sem acesso</span>'}</b></div>
        <div class="mm-campo"><span>Ministérios</span><div>${m.ministerios.map((mi) => `<span class="chip-min" style="border-color:${esc(mi.cor)};color:${esc(mi.cor)}">${mi.lider ? ic('lider') + ' ' : ''}${esc(mi.nome)}</span>`).join(' ') || '—'}</div></div>
        <div class="mm-campo"><span>Funções</span><b>${m.funcoes.length ? esc(m.funcoes.map((f) => f.nome).join(', ')) : '—'}</b></div>
        <div class="mm-campo mm-col"><span>Próximas escalas</span>${m.proximas.length
          ? m.proximas.slice(0, 6).map((p) => `<div class="prox-linha"><span class="min-dot" style="background:${esc(p.cor)}"></span> ${dataBR(p.data)}${p.hora ? ' ' + p.hora : ''} — ${esc(p.titulo)} <span class="sub-txt">(${esc(p.ministerio)})</span></div>`).join('')
          : '<span class="sub-txt">Sem escalas futuras.</span>'}</div>
      </div>`);
  }

  // Link do pré-cadastro (a pessoa completa o cadastro de membro)
  function linkCadastro(nome, token, telefone) {
    const url = new URL('cadastro.html?c=' + token, location.href).href;
    mostrarLink(nome, url, telefone, `Oi, ${nome.split(' ')[0]}! Complete seu cadastro de membro aqui: ${url}`,
      `Envie este link para ${esc(nome.split(' ')[0])} completar o cadastro. Ele já vem com o nome e o telefone preenchidos.`);
  }

  // Modal com o link pronto p/ copiar / mandar no WhatsApp
  function mostrarLink(nome, url, telefone, textoZap, descricao) {
    let fone = String(telefone || '').replace(/\D/g, ''); if (fone.length === 10 || fone.length === 11) fone = '55' + fone;
    const zap = 'https://wa.me/' + fone + '?text=' + encodeURIComponent(textoZap || `Oi, ${nome.split(' ')[0]}! Marque aqui os dias em que você pode servir: ${url}`);
    const { el, fechar } = abrirModal('Link de ' + esc(nome), `
      <p class="desc">${descricao || `Envie este link para ${esc(nome.split(' ')[0])} marcar os dias em que pode servir. Ele é fixo: pode reenviar todo mês.`}</p>
      <div class="lk-linha"><input type="text" id="lk-url" value="${esc(url)}" readonly onclick="this.select()"></div>
      <div class="linha" style="margin-top:10px">
        <button id="lk-copiar" class="pequeno">${ic('copiar')} Copiar link</button>
        <a class="botao pequeno" href="${zap}" target="_blank" style="text-decoration:none">${ic('whatsapp')} Enviar no WhatsApp</a>
      </div>
      <p id="lk-msg" class="sub-txt"></p>`);
    document.getElementById('lk-copiar').addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(url); } catch (e) { document.getElementById('lk-url').select(); document.execCommand('copy'); }
      document.getElementById('lk-msg').innerHTML = ic('check') + ' Link copiado!';
    });
  }

  // ══════════════════════════════════════════════
  //  CALENDÁRIO
  // ══════════════════════════════════════════════
  VIEWS['escalas-calendario'] = async () => {
    let mes = hojeMes();
    const T = acessoTotal();   // líder: só vê e monta a escala; criar/excluir evento é com o pastor
    app.innerHTML = `
    <div class="painel">
      <div class="toolbar toolbar-mes">
        <button class="pequeno" id="c-ant">${ic('chevron_esq')}</button>
        <b id="c-lbl" class="cal-titulo"></b>
        <button class="pequeno" id="c-prox">${ic('chevron')}</button>
        <span id="c-status" class="cal-status"></span>
        <button class="pequeno" id="c-hoje" style="margin-left:auto">Hoje</button>
      </div>
      <p class="desc cal-dica">${T ? (window.matchMedia('(max-width: 700px)').matches ? 'Toque no evento para ver, montar a escala, configurar ou excluir só aquele dia.' : 'Clique no <b>+</b> de um dia para criar um evento ali. Clique no evento para ver, configurar ou excluir só aquele dia.')
        : 'Clique no evento para ver quem está escalado e montar a escala dos seus ministérios.'}</p>
      <div id="cal"></div>
    </div>`;
    document.getElementById('c-ant').addEventListener('click', () => { mes = proxMes(mes, -1); render(); });
    document.getElementById('c-prox').addEventListener('click', () => { mes = proxMes(mes, 1); render(); });
    document.getElementById('c-hoje').addEventListener('click', () => { mes = hojeMes(); render(); });

    async function render() {
      document.getElementById('c-lbl').textContent = mesLabel(mes);
      const { eventos, status } = await getJSON('escalas/calendario?mes=' + mes);
      document.getElementById('c-status').innerHTML = status === 'escalado' ? '<span class="st st-ok">escala gerada</span>'
        : status === 'aberto' ? '<span class="st st-aberto">liberado p/ escalas</span>' : '<span class="st">não liberado</span>';
      const porDia = {};
      eventos.forEach((e, i) => { e._i = i; (porDia[diaDoISO(e.data)] = porDia[diaDoISO(e.data)] || []).push(e); });

      const [ano, m] = mes.split('-').map(Number);
      const inicioSemana = new Date(ano, m - 1, 1).getDay();   // 0=Dom
      const diasNoMes = new Date(ano, m, 0).getDate();
      const hojeIso = hojeISOlocal();

      let celulas = '';
      for (let i = 0; i < inicioSemana; i++) celulas += '<div class="cal-cell vazia"></div>';
      for (let dia = 1; dia <= diasNoMes; dia++) {
        const iso = `${mes}-${String(dia).padStart(2, '0')}`;
        const evs = porDia[dia] || [];
        const hoje = iso === hojeIso ? ' hoje' : '';
        const temEv = evs.length ? ' com-ev' : '';
        const borda = evs.length ? ` style="--evcor:${tipoInfo(evs[0].tipo).cor}"` : '';
        // chips de ministérios escalados no dia (um por ministério, com a contagem)
        const chips = [];
        evs.forEach((e) => {
          const porMin = {};
          e.escalados.forEach((s) => { (porMin[s.ministerio] = porMin[s.ministerio] || { cor: s.cor, n: 0 }).n++; });
          Object.entries(porMin).forEach(([nome, o]) => chips.push({ i: e._i, nome, cor: o.cor, n: o.n }));
        });
        celulas += `<div class="cal-cell${hoje}${temEv}"${borda}>
          ${T ? `<button class="cal-novo" data-novo="${iso}" title="Criar evento neste dia">+</button>` : ''}
          <div class="cal-tags">${evs.map((e) => `<button class="cal-tag" data-ev="${e._i}" title="${esc(e.titulo)}${e.hora ? ' · ' + e.hora : ''}" style="background:${tipoInfo(e.tipo).cor}">${tipoInfo(e.tipo).nome}</button>`).join('')}</div>
          <span class="cal-dia">${dia}</span>
          ${chips.length
            ? `<div class="cal-mins">${chips.map((c) => `<button class="cal-min" style="--c:${esc(c.cor)}" data-ev="${c.i}" data-min="${esc(c.nome)}">${esc(c.nome)}<i>${c.n}</i></button>`).join('')}</div>`
            : (evs.length ? `<button class="cal-vazio" data-ev="${evs[0]._i}">+ montar escala</button>` : '')}
        </div>`;
      }

      const cal = document.getElementById('cal');
      if (window.matchMedia('(max-width: 700px)').matches) {
        // celular: lista de dias (agenda), em vez da grade apertada
        const dias = Object.keys(porDia).map(Number).sort((a, b) => a - b);
        cal.innerHTML = (T ? `<div class="ag-novo"><label>Novo evento no dia<input type="date" id="ag-data" min="${mes}-01" max="${mes}-${String(diasNoMes).padStart(2, '0')}"></label></div>` : '')
          + (dias.length ? dias.map((dia) => {
            const iso = `${mes}-${String(dia).padStart(2, '0')}`;
            const wd = new Date(ano, m - 1, dia).getDay();
            return `<div class="ag-dia${iso === hojeIso ? ' hoje' : ''}">
              <div class="ag-data"><b>${dia}</b><span>${DIAS[wd]}</span></div>
              <div class="ag-evs">${porDia[dia].map((e) => {
                const porMin = {};
                e.escalados.forEach((x) => { (porMin[x.ministerio] = porMin[x.ministerio] || { cor: x.cor, n: 0 }).n++; });
                return `<div class="ag-ev" style="--evcor:${tipoInfo(e.tipo).cor}">
                  <button class="ag-ev-tit" data-ev="${e._i}"><span>${esc(e.titulo)}</span><small>${tipoInfo(e.tipo).nome}${e.hora ? ' · ' + e.hora : ''}</small></button>
                  ${Object.keys(porMin).length
                    ? `<div class="ag-mins">${Object.entries(porMin).map(([nome, o]) => `<button class="cal-min" style="--c:${esc(o.cor)}" data-ev="${e._i}" data-min="${esc(nome)}">${esc(nome)}<i>${o.n}</i></button>`).join('')}</div>`
                    : `<button class="cal-vazio" data-ev="${e._i}">+ montar escala</button>`}
                </div>`;
              }).join('')}</div>
            </div>`;
          }).join('') : '<p class="vazio">Nenhum culto ou evento neste mês.</p>');
        cal.querySelectorAll('.ag-ev-tit').forEach((b) => b.addEventListener('click', () => verEvento(Number(b.dataset.ev), eventos, render)));
        cal.querySelectorAll('.cal-vazio').forEach((b) => b.addEventListener('click', () => editarCulto(eventos[Number(b.dataset.ev)], render)));
        cal.querySelectorAll('.cal-min').forEach((b) => b.addEventListener('click', () => editarCulto(eventos[Number(b.dataset.ev)], render, b.dataset.min)));
        const ag = document.getElementById('ag-data');
        if (ag) ag.addEventListener('change', () => { if (ag.value) novoNoDia(ag.value); });
        return;
      }
      cal.innerHTML = `
        <div class="cal-grid cal-head">${DIAS.map((d) => `<div class="cal-wd">${d}</div>`).join('')}</div>
        <div class="cal-grid">${celulas}</div>`;

      // clicar na TAG (ou "montar escala") abre o evento; clicar num MINISTÉRIO abre os escalados dele
      cal.querySelectorAll('.cal-tag, .cal-vazio').forEach((b) => b.addEventListener('click', () => verEvento(Number(b.dataset.ev), eventos, render)));
      cal.querySelectorAll('.cal-min').forEach((b) => b.addEventListener('click', () => editarCulto(eventos[Number(b.dataset.ev)], render, b.dataset.min)));
      cal.querySelectorAll('[data-novo]').forEach((b) => b.addEventListener('click', () => novoNoDia(b.dataset.novo)));
    }

    // Criar evento direto num dia do calendário (avulso, ou fixo a partir desse dia da semana)
    function novoNoDia(iso) {
      const wd = new Date(iso + 'T12:00').getDay();
      const { fechar } = abrirModal('Novo evento · ' + dataBR(iso) + ' (' + DIASEM[wd].split('-')[0].toLowerCase() + ')', `
        <form id="nd-f" class="form-grid">
          <div class="linha">
            <label class="cresce">Título *<input type="text" id="nd-titulo" required placeholder="Culto de Natal, Reunião de líderes…"></label>
            <label>Tipo<select id="nd-tipo">${optTipos('culto_especial')}</select></label>
          </div>
          <label>Horário<input type="time" id="nd-hora"></label>
          <label class="check-linha"><input type="checkbox" id="nd-repete"> Repetir toda semana (todo ${DIASEM[wd].split('-')[0].toLowerCase()})</label>
          <div class="linha"><button type="submit" id="nd-ok">Criar e configurar ministérios</button></div>
          <p id="nd-msg" class="erro"></p>
        </form>`);
      setTimeout(() => document.getElementById('nd-titulo').focus(), 30);
      document.getElementById('nd-f').addEventListener('submit', async (e) => {
        e.preventDefault();
        const titulo = document.getElementById('nd-titulo').value, tipo = document.getElementById('nd-tipo').value, hora = document.getElementById('nd-hora').value;
        const fixo = document.getElementById('nd-repete').checked;
        const r = fixo
          ? await api('escalas/cultos-fixos', { method: 'POST', body: JSON.stringify({ titulo, tipo, dias: [wd], hora }) })
          : await api('escalas/eventos', { method: 'POST', body: JSON.stringify({ titulo, tipo, data: iso, hora }) });
        const d = await r.json();
        if (!r.ok) { document.getElementById('nd-msg').textContent = d.erro || 'Erro'; return; }
        fechar();
        abrirConfig(fixo ? { fixo: d.ids[0], voltar: 'escalas-calendario' } : { evento: d.id, voltar: 'escalas-calendario' });
      });
    }

    // nome do escalado com a presença: ✓ confirmou · ✕ não vai · sem marca = ainda não respondeu
    const chipPresenca = (s) => `<span class="chip-pessoa pr-${s.presenca || 'pend'}" title="${s.presenca === 'confirmado' ? 'Confirmou presença' : s.presenca === 'nao_vai' ? 'Avisou que não vai' + (s.motivo ? ': ' + esc(s.motivo) : '') : 'Ainda não confirmou'}">${s.presenca === 'confirmado' ? ic('check') + ' ' : s.presenca === 'nao_vai' ? ic('fechar') + ' ' : ''}${esc(nomeBonito(s.membro))}</span>${s.presenca === 'nao_vai' && s.motivo ? `<span class="pr-motivo">"${esc(s.motivo)}"</span>` : ''}`;
    const legendaPresenca = '<p class="pr-legenda"><span class="pr-confirmado">' + ic('check') + ' confirmou</span> <span class="pr-nao_vai">' + ic('fechar') + ' não vai</span> <span>sem marca: ainda não respondeu</span></p>';
    function verMinisterio(e, nome) {
      const lista = e.escalados.filter((s) => s.ministerio === nome);
      abrirModal(esc(nome) + ' — ' + dataBR(e.data), `
        <p class="desc">${tipoTag(e.tipo)} ${esc(e.titulo)}${e.hora ? ' · ' + e.hora : ''}</p>
        <div class="esc-chips">${lista.map(chipPresenca).join('') || '<span class="sub-txt">Ninguém escalado neste ministério.</span>'}</div>
        ${lista.length ? legendaPresenca : ''}`);
    }

    function verEvento(idx, eventos, aoFechar) {
      const e = eventos[idx];
      const porMin = {};
      e.escalados.forEach((s) => (porMin[s.ministerio] = porMin[s.ministerio] || { cor: s.cor, nomes: [] }).nomes.push(s));
      const corpo = `
        <p class="desc">${tipoTag(e.tipo)} ${e.fixo_id ? fixoTag : ''} ${dataBR(e.data)}${e.hora ? ' às ' + e.hora : ''}</p>
        ${Object.keys(porMin).length ? Object.entries(porMin).map(([min, o]) =>
          `<div class="esc-min"><div class="esc-min-head"><span class="min-dot" style="background:${esc(o.cor)}"></span> <b>${esc(min)}</b></div>
           <div class="esc-chips">${o.nomes.map(chipPresenca).join('')}</div></div>`).join('') + legendaPresenca
          : '<p class="vazio">Ninguém escalado ainda.</p>'}
        <div class="linha ver-acoes" style="margin-top:14px">
          <button id="ver-montar">Montar escala</button>
          ${T ? `<button id="ver-config" class="ghost">Configurar ministérios</button>
          <span style="flex:1"></span>
          <button id="ver-excluir" class="acao-link acao-del">${ic('excluir')} ${e.fixo_id ? 'Excluir só este dia' : 'Excluir evento'}</button>` : ''}
        </div>`;
      const { fechar } = abrirModal(esc(e.titulo), corpo);
      if (T) document.getElementById('ver-config').addEventListener('click', () => {
        fechar(); abrirConfig(e.fixo_id ? { fixo: e.fixo_id, voltar: 'escalas-calendario' } : { evento: e.id, voltar: 'escalas-calendario' });
      });
      if (T) document.getElementById('ver-excluir').addEventListener('click', async () => {
        const quando = dataBR(e.data);
        if (e.fixo_id) {
          if (!confirm(`Excluir "${e.titulo}" só no dia ${quando}?\n\nAs outras semanas continuam. Se já tinha escala nesse dia, ela é apagada.`)) return;
          await api('escalas/cultos-fixos/' + e.fixo_id + '/excecao', { method: 'POST', body: JSON.stringify({ data: e.data }) });
        } else {
          if (!confirm(`Excluir "${e.titulo}" (${quando}) e a escala dele?`)) return;
          await api('escalas/eventos/' + e.id, { method: 'DELETE' });
        }
        fechar(); aoFechar();
      });
      document.getElementById('ver-montar').addEventListener('click', async () => {
        fechar();
        let eventoId = e.id;
        if (!eventoId && e.fixo_id) { // ocorrência de culto fixo ainda não materializada
          const r = await api('escalas/ocorrencia', { method: 'POST', body: JSON.stringify({ culto_fixo_id: e.fixo_id, data: e.data }) });
          const d = await r.json(); if (!r.ok) { alert(d.erro || 'Erro'); return; } eventoId = d.id;
        }
        abrirEscala(eventoId, aoFechar);
      });
    }

    render();
  };
})();

// ════════════════════════════════════════════════
//  Ocorrências de cultos/eventos num intervalo de datas
//  = eventos com data (avulsos + dias de evento fixo já "materializados")
//  + regras fixas semanais expandidas, menos os dias excluídos (exceções)
//  Usado pelo calendário, pelo link de disponibilidade e pelo gerador do mês.
// ════════════════════════════════════════════════
const db = require('./db');

const addDias = (iso, n) => {
  const [a, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, d + n)).toISOString().slice(0, 10);
};
const diaSemana = (iso) => { const [a, m, d] = iso.split('-').map(Number); return new Date(Date.UTC(a, m - 1, d)).getUTCDay(); };
const mesValido = (mes) => /^\d{4}-(0[1-9]|1[0-2])$/.test(mes || '');
const intervaloMes = (mes) => {
  const [a, m] = mes.split('-').map(Number);
  const ultimo = new Date(Date.UTC(a, m, 0)).getUTCDate();
  return [`${mes}-01`, `${mes}-${String(ultimo).padStart(2, '0')}`];
};

// [{ id|null, fixo_id|null, titulo, tipo, hora, data }]
async function ocorrencias(igId, ini, fim) {
  const conc = await db.query(
    `SELECT id, titulo, tipo, hora, culto_fixo_id, observacao, to_char(data,'YYYY-MM-DD') AS data
       FROM eventos WHERE igreja_id=$1 AND data BETWEEN $2 AND $3`, [igId, ini, fim]
  );
  const fixos = await db.query(
    'SELECT id, titulo, tipo, dia_semana, hora FROM cultos_fixos WHERE igreja_id=$1 AND ativo=TRUE', [igId]
  );
  const exc = await db.query(
    `SELECT x.culto_fixo_id, to_char(x.data,'YYYY-MM-DD') AS data
       FROM culto_fixo_excecoes x JOIN cultos_fixos f ON f.id=x.culto_fixo_id
      WHERE f.igreja_id=$1 AND x.data BETWEEN $2 AND $3`, [igId, ini, fim]
  );
  const fora = new Set(exc.rows.map((r) => r.culto_fixo_id + '|' + r.data));
  const out = conc.rows.map((r) => ({
    id: r.id, fixo_id: r.culto_fixo_id || null, titulo: r.titulo,
    tipo: r.tipo === 'culto_fixo' ? 'culto' : r.tipo, hora: r.hora || '', data: r.data, observacao: r.observacao || '',
  }));
  const ja = new Set(out.filter((o) => o.fixo_id).map((o) => o.fixo_id + '|' + o.data));
  for (let d = ini; d <= fim; d = addDias(d, 1)) {
    const wd = diaSemana(d);
    for (const f of fixos.rows) {
      if (f.dia_semana !== wd) continue;
      const k = f.id + '|' + d;
      if (ja.has(k) || fora.has(k)) continue;
      out.push({ id: null, fixo_id: f.id, titulo: f.titulo, tipo: f.tipo || 'culto', hora: f.hora || '', data: d, observacao: '' });
    }
  }
  return out.sort((a, b) => (a.data + a.hora).localeCompare(b.data + b.hora));
}

// Anexa a cada ocorrência as vagas (nec): do molde do fixo e/ou do próprio evento
async function anexarNecessidades(igId, occs) {
  const { rows } = await db.query(
    `SELECT n.evento_id, n.culto_fixo_id, n.funcao_id, n.quantidade, f.nome AS funcao, f.casal,
            f.ministerio_id, mi.nome AS ministerio, mi.cor
       FROM evento_necessidades n JOIN funcoes f ON f.id=n.funcao_id JOIN ministerios mi ON mi.id=f.ministerio_id
      WHERE n.igreja_id=$1 AND f.ativo=TRUE`, [igId]
  );
  const porEv = {}, porFixo = {};
  rows.forEach((r) => {
    if (r.evento_id) (porEv[r.evento_id] = porEv[r.evento_id] || []).push(r);
    if (r.culto_fixo_id) (porFixo[r.culto_fixo_id] = porFixo[r.culto_fixo_id] || []).push(r);
  });
  occs.forEach((o) => { o.nec = [...(o.id ? porEv[o.id] || [] : []), ...(o.fixo_id ? porFixo[o.fixo_id] || [] : [])]; });
  return occs;
}

module.exports = { ocorrencias, anexarNecessidades, addDias, intervaloMes, mesValido };

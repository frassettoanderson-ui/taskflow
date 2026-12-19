// Disponibilidade das pessoas para escalar.
// Mês 'pode'     → a pessoa marca os dias em que PODE (tabela disponibilidades).
// Mês 'nao_pode' → a pessoa marca os dias em que NÃO pode (tabela indisponibilidades); o resto fica disponível.
// Até jan/2027 o modo era 'pode'; daí em diante 'nao_pode' (vale também para mês ainda não liberado).
const db = require('./db');

const modoPadrao = (mes) => (mes <= '2027-01' ? 'pode' : 'nao_pode');
async function modoDoMes(igId, mes) {
  const r = (await db.query('SELECT modo FROM escala_meses WHERE igreja_id=$1 AND mes=$2', [igId, mes])).rows[0];
  return (r && r.modo) || modoPadrao(mes);
}
// tabela onde ficam as marcações do mês
const tabelaDoModo = (modo) => (modo === 'nao_pode' ? 'indisponibilidades' : 'disponibilidades');

// ids de quem está disponível numa data/hora (para o editor da escala de um culto)
async function disponiveisEm(igId, data, hora) {
  const mes = String(data).slice(0, 7);
  if ((await modoDoMes(igId, mes)) === 'pode') {
    return new Set((await db.query(
      `SELECT membro_id FROM disponibilidades WHERE igreja_id=$1 AND data=$2 AND (hora='' OR hora=$3)`, [igId, data, hora || ''])).rows.map((r) => r.membro_id));
  }
  // não pode: todo mundo, menos quem marcou que não pode e quem o líder marcou "não vai servir este mês"
  return new Set((await db.query(
    `SELECT me.id FROM membros me
      WHERE me.igreja_id=$1 AND me.ativo=TRUE
        AND NOT EXISTS (SELECT 1 FROM indisponibilidades i WHERE i.membro_id=me.id AND i.data=$2 AND (i.hora='' OR i.hora=$3))
        AND NOT EXISTS (SELECT 1 FROM disponibilidade_respostas r WHERE r.membro_id=me.id AND r.mes=$4 AND r.pelo_lider)`,
    [igId, data, hora || '', mes])).rows.map((r) => r.id));
}

module.exports = { modoPadrao, modoDoMes, tabelaDoModo, disponiveisEm };

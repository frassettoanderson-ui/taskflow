// Níveis de acesso
//  admin / pastor (e super-admin) → tudo
//  financeiro                     → só o financeiro (lançamentos, contas, relatórios, cadastros)
//  lider                          → Membresia + Escalas, só nos ministérios em que é ★ líder
//  membro                         → só a Minha área (minhas escalas, marcar dias, pedir troca)
const db = require('./db');

const PAPEIS = ['admin', 'pastor', 'financeiro', 'lider', 'membro'];
const total = (u) => !!u && (u.super_admin || u.papel === 'admin' || u.papel === 'pastor');
const papel = (u) => {
  if (!u) return '';
  if (total(u)) return 'total';
  if (u.papel === 'contador' || u.papel === 'tesoureiro') return 'financeiro';
  return u.papel || '';
};

// middleware: libera só os papéis listados (quem tem acesso total sempre passa)
const permitir = (...papeis) => (req, res, next) => {
  const u = req.session && req.session.usuario;
  if (!u) return res.status(401).json({ erro: 'Nao autenticado' });
  if (total(u) || papeis.includes(papel(u))) return next();
  return res.status(403).json({ erro: 'Seu acesso não permite esta área.' });
};

// ministérios em que o usuário (líder) é ★ líder — sempre lido na hora
async function meusMinisterios(u) {
  if (!u || !u.membro_id) return [];
  const { rows } = await db.query(
    `SELECT mm.ministerio_id FROM ministerio_membros mm JOIN ministerios mi ON mi.id=mm.ministerio_id
      WHERE mm.membro_id=$1 AND mm.lider AND mi.igreja_id=$2`, [u.membro_id, u.igreja_id]);
  return rows.map((r) => r.ministerio_id);
}

// A partir do dia 15, o mês seguinte abre sozinho para todos marcarem os dias (o pastor ainda pode liberar antes).
async function abrirMesAuto(igrejaId) {
  await db.query(
    `INSERT INTO escala_meses (igreja_id, mes, status, liberado_por)
     SELECT $1, to_char((NOW() AT TIME ZONE 'America/Sao_Paulo')::date + INTERVAL '1 month', 'YYYY-MM'), 'aberto', 'automático (dia 15)'
      WHERE EXTRACT(DAY FROM (NOW() AT TIME ZONE 'America/Sao_Paulo')) >= 15
     ON CONFLICT (igreja_id, mes) DO NOTHING`, [igrejaId]);
}

module.exports = { PAPEIS, total, papel, permitir, meusMinisterios, abrirMesAuto };

// Minha área — o que todo voluntário vê (inclusive líderes e o pastor, se estiverem ligados a um membro):
// próximas escalas, marcar os dias do mês liberado, pedir troca e assumir a troca de um colega.
const express = require('express');
const crypto = require('crypto');
const db = require('../db');
const router = express.Router();

// precisa estar ligado a um cadastro de membro
router.use((req, res, next) => {
  if (!req.session.usuario.membro_id) return res.status(400).json({ erro: 'Seu acesso não está ligado a um cadastro de membro. Fale com o pastor.' });
  next();
});
const eu = (req) => req.session.usuario.membro_id;
const { abrirMesAuto } = require('../acesso');
const ig = (req) => req.session.usuario.igreja_id;

// Pedidos de troca abertos que EU posso assumir: mesma função e ministério, livre no dia;
// se a função é de casal, o casal todo troca (preciso ter cônjuge, livre também).
const SQL_PARA_MIM = `
  SELECT t.id, t.motivo, to_char(e.data,'YYYY-MM-DD') AS data, e.hora, e.titulo,
         mi.nome AS ministerio, mi.cor, f.nome AS funcao, COALESCE(f.casal,FALSE) AS casal, sol.nome AS solicitante
    FROM escala_trocas t
    JOIN escalas s ON s.id = t.escala_id
    JOIN eventos e ON e.id = s.evento_id
    JOIN ministerios mi ON mi.id = s.ministerio_id
    LEFT JOIN funcoes f ON f.id = s.funcao_id
    JOIN membros sol ON sol.id = t.solicitante_id
    JOIN membros me ON me.id = $2
   WHERE t.igreja_id = $1 AND t.status = 'aberta' AND e.data >= CURRENT_DATE
     AND t.solicitante_id <> $2 AND COALESCE(sol.conjuge_id,0) <> $2
     AND NOT (me.bloq_ate IS NOT NULL AND e.data BETWEEN me.bloq_de AND me.bloq_ate)
     AND EXISTS (SELECT 1 FROM ministerio_membros mm WHERE mm.membro_id=$2 AND mm.ministerio_id=s.ministerio_id)
     AND (s.funcao_id IS NULL OR EXISTS (SELECT 1 FROM membro_funcoes mf WHERE mf.membro_id=$2 AND mf.funcao_id=s.funcao_id))
     AND NOT EXISTS (SELECT 1 FROM escalas s2 JOIN eventos e2 ON e2.id=s2.evento_id WHERE s2.membro_id=$2 AND e2.data=e.data)
     AND (NOT COALESCE(f.casal,FALSE) OR (me.conjuge_id IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM escalas s3 JOIN eventos e3 ON e3.id=s3.evento_id WHERE s3.membro_id=me.conjuge_id AND e3.data=e.data)))`;

router.get('/', async (req, res) => {
  const igId = ig(req), mid = eu(req);
  await abrirMesAuto(igId);
  const m = await db.query(
    `SELECT me.id, me.nome, me.telefone, to_char(me.data_nascimento,'YYYY-MM-DD') AS nasc, me.endereco, me.escala_token,
            me.sexo, (me.consentimento_em IS NOT NULL) AS cadastro_ok, c.nome AS conjuge
       FROM membros me LEFT JOIN membros c ON c.id=me.conjuge_id WHERE me.id=$1 AND me.igreja_id=$2`, [mid, igId]);
  if (!m.rows.length) return res.status(404).json({ erro: 'Cadastro não encontrado' });
  const membro = m.rows[0];
  if (!membro.escala_token) {
    membro.escala_token = crypto.randomBytes(16).toString('hex');
    await db.query('UPDATE membros SET escala_token=$1 WHERE id=$2', [membro.escala_token, mid]);
  }
  const escalas = (await db.query(
    `SELECT s.id, to_char(e.data,'YYYY-MM-DD') AS data, e.hora, e.titulo, mi.nome AS ministerio, mi.cor,
            f.nome AS funcao, COALESCE(f.casal,FALSE) AS casal,
            (SELECT string_agg(m2.nome, ', ' ORDER BY m2.nome) FROM escalas s2 JOIN membros m2 ON m2.id=s2.membro_id
              WHERE s2.evento_id=s.evento_id AND s2.ministerio_id=s.ministerio_id AND s2.membro_id<>s.membro_id) AS equipe,
            to_char(s.confirmado_em,'DD/MM HH24:MI') AS confirmado, (s.nao_vai_em IS NOT NULL) AS nao_vai, s.nao_vai_motivo,
            (SELECT json_build_object('id', t.id, 'status', t.status) FROM escala_trocas t
              WHERE t.escala_id=s.id AND t.status='aberta' LIMIT 1) AS troca
       FROM escalas s JOIN eventos e ON e.id=s.evento_id JOIN ministerios mi ON mi.id=s.ministerio_id
       LEFT JOIN funcoes f ON f.id=s.funcao_id
      WHERE s.membro_id=$1 AND s.igreja_id=$2 AND e.data >= CURRENT_DATE
      ORDER BY e.data, e.hora`, [mid, igId])).rows;
  const meses = (await db.query(
    `SELECT em.mes, (r.membro_id IS NOT NULL OR (me.bloq_ate IS NOT NULL
              AND me.bloq_de <= to_date(em.mes || '-01','YYYY-MM-DD')
              AND me.bloq_ate >= (to_date(em.mes || '-01','YYYY-MM-DD') + INTERVAL '1 month - 1 day')::date)) AS respondeu,
            (r.membro_id IS NOT NULL) AS escolheu,
            COALESCE(em.modo, 'nao_pode') AS modo,
            CASE WHEN COALESCE(em.modo, 'nao_pode')='nao_pode'
              THEN (SELECT COUNT(DISTINCT d.data)::int FROM indisponibilidades d WHERE d.membro_id=$2 AND to_char(d.data,'YYYY-MM')=em.mes)
              ELSE (SELECT COUNT(DISTINCT d.data)::int FROM disponibilidades d WHERE d.membro_id=$2 AND to_char(d.data,'YYYY-MM')=em.mes) END AS dias
       FROM escala_meses em JOIN membros me ON me.id=$2
       LEFT JOIN disponibilidade_respostas r ON r.mes=em.mes AND r.membro_id=$2
      WHERE em.igreja_id=$1 AND em.status='aberto' AND em.mes >= to_char(CURRENT_DATE,'YYYY-MM') ORDER BY em.mes`, [igId, mid])).rows;
  const ministerios = (await db.query(
    `SELECT mi.nome, mi.cor, mm.lider FROM ministerio_membros mm JOIN ministerios mi ON mi.id=mm.ministerio_id
      WHERE mm.membro_id=$1 ORDER BY mi.nome`, [mid])).rows;
  const paraMim = (await db.query(SQL_PARA_MIM + ' ORDER BY e.data', [igId, mid])).rows;
  res.json({ membro, escalas, meses, ministerios, trocas_para_mim: paraMim });
});

// ── Modo culto: de 1h antes até 4h depois do início, quem está escalado (e o ★ líder do ministério)
// vê o checklist do ministério daquele culto; a marcação é compartilhada com a equipe toda.
const SQL_CULTOS_AGORA = `
  WITH agora AS (SELECT (NOW() AT TIME ZONE 'America/Sao_Paulo') AS t)
  SELECT DISTINCT e.id AS evento_id, e.titulo, to_char(e.data,'YYYY-MM-DD') AS data, e.hora,
         mi.id AS ministerio_id, mi.nome AS ministerio, mi.cor,
         (agora.t < e.data + e.hora::time) AS antes
    FROM eventos e CROSS JOIN agora
    JOIN escalas s ON s.evento_id = e.id
    JOIN ministerios mi ON mi.id = s.ministerio_id
   WHERE e.igreja_id = $1 AND e.hora ~ '^\\d{2}:\\d{2}$'
     AND e.data BETWEEN (agora.t::date - 1) AND (agora.t::date + 1)
     AND agora.t BETWEEN (e.data + e.hora::time - INTERVAL '1 hour') AND (e.data + e.hora::time + INTERVAL '4 hours')
     AND (s.membro_id = $2 OR EXISTS (SELECT 1 FROM ministerio_membros mm
            WHERE mm.ministerio_id = s.ministerio_id AND mm.membro_id = $2 AND mm.lider))`;

router.get('/culto', async (req, res) => {
  const igId = ig(req), mid = eu(req);
  const cultos = (await db.query(SQL_CULTOS_AGORA + ' ORDER BY data, hora, ministerio', [igId, mid])).rows;
  for (const c of cultos) {
    c.equipe = (await db.query(
      `SELECT me.id, me.nome, COALESCE(f.nome, s.funcao, '') AS funcao, (s.confirmado_em IS NOT NULL) AS confirmado,
              (s.nao_vai_em IS NOT NULL) AS nao_vai FROM escalas s JOIN membros me ON me.id=s.membro_id
         LEFT JOIN funcoes f ON f.id=s.funcao_id WHERE s.evento_id=$1 AND s.ministerio_id=$2 ORDER BY f.nome, me.nome`,
      [c.evento_id, c.ministerio_id])).rows;
    const eu_ = c.equipe.find((p) => p.id === mid);
    c.minha_funcao = eu_ ? eu_.funcao : 'Líder';
    const grupos = (await db.query(
      `SELECT id, momento, titulo, responsaveis FROM checklist_grupos WHERE ministerio_id=$1
        ORDER BY (momento<>'chegada'), ordem, id`, [c.ministerio_id])).rows;
    const itens = (await db.query(
      `SELECT i.id, i.grupo_id, i.texto, me.nome AS feito_por, to_char(k.marcado_em,'HH24:MI') AS feito_em
         FROM checklist_itens i JOIN checklist_grupos g ON g.id=i.grupo_id
         LEFT JOIN checklist_marcas k ON k.item_id=i.id AND k.evento_id=$2
         LEFT JOIN membros me ON me.id=k.membro_id
        WHERE g.ministerio_id=$1 ORDER BY i.ordem, i.id`, [c.ministerio_id, c.evento_id])).rows;
    grupos.forEach((g) => (g.itens = itens.filter((i) => i.grupo_id === g.id)));
    c.grupos = grupos;
    c.registra = await registraVisitantes(c.evento_id, c.ministerio_id, mid);
    c.visitantes = c.registra ? await visitantesDoCulto(igId, c.evento_id) : [];
  }
  res.json(cultos);
});

// ── Visitantes: quem está numa função "cadastra visitantes" (ex.: Organização, Acomodação) neste culto,
// ou o ★ líder do ministério dessa função, anota nome e telefone. A lista é a mesma para todos.
async function registraVisitantes(eventoId, ministerioId, mid) {
  const r = await db.query(
    `SELECT 1 FROM escalas s JOIN funcoes f ON f.id=s.funcao_id
      WHERE s.evento_id=$1 AND s.ministerio_id=$2 AND s.membro_id=$3 AND f.registra_visitantes
     UNION ALL
     SELECT 1 FROM ministerio_membros mm JOIN funcoes f ON f.ministerio_id=mm.ministerio_id
      WHERE mm.ministerio_id=$2 AND mm.membro_id=$3 AND mm.lider AND f.registra_visitantes
     LIMIT 1`, [eventoId, ministerioId, mid]);
  return r.rows.length > 0;
}
const visitantesDoCulto = async (igId, eventoId) => (await db.query(
  `SELECT v.id, v.nome, v.telefone, to_char(v.criado_em,'HH24:MI') AS hora, me.nome AS por
     FROM visitantes v LEFT JOIN membros me ON me.id=v.registrado_por
    WHERE v.igreja_id=$1 AND v.evento_id=$2 ORDER BY v.criado_em DESC`, [igId, eventoId])).rows;
async function podeVisitantes(req, eventoId) {
  const cs = (await db.query(SQL_CULTOS_AGORA + ' AND e.id=$3', [ig(req), eu(req), eventoId])).rows;
  for (const c of cs) if (await registraVisitantes(c.evento_id, c.ministerio_id, eu(req))) return true;
  return false;
}
router.post('/culto/:evento/visitantes', async (req, res) => {
  const igId = ig(req);
  if (!(await podeVisitantes(req, req.params.evento)))
    return res.status(403).json({ erro: 'Só quem está na Organização/Acomodação deste culto cadastra visitantes, de 1h antes até o fim do culto.' });
  const nome = String(req.body.nome || '').trim().replace(/\s+/g, ' ').slice(0, 150);
  const tel = String(req.body.telefone || '').replace(/\D/g, '').slice(0, 11);
  if (nome.length < 2) return res.status(400).json({ erro: 'Informe o nome do visitante.' });
  if (tel && tel.length < 10) return res.status(400).json({ erro: 'Telefone incompleto (DDD + número).' });
  if (tel) {
    const ja = (await db.query(
      `SELECT nome FROM visitantes WHERE igreja_id=$1 AND evento_id=$2 AND telefone=$3`, [igId, req.params.evento, tel])).rows[0];
    if (ja) return res.status(409).json({ erro: `Este telefone já foi anotado neste culto (${ja.nome}).` });
  }
  const { rows } = await db.query(
    `INSERT INTO visitantes (igreja_id, evento_id, nome, telefone, registrado_por) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
    [igId, req.params.evento, nome, tel, eu(req)]);
  res.status(201).json({ ok: true, id: rows[0].id });
});
router.delete('/culto/:evento/visitantes/:id', async (req, res) => {
  if (!(await podeVisitantes(req, req.params.evento))) return res.status(403).json({ erro: 'Sem permissão.' });
  await db.query('DELETE FROM visitantes WHERE id=$1 AND evento_id=$2 AND igreja_id=$3', [req.params.id, req.params.evento, ig(req)]);
  res.json({ ok: true });
});

// marcar / desmarcar uma tarefa (só no horário do culto e para quem é da equipe)
router.post('/culto/:evento/itens/:item', async (req, res) => {
  const igId = ig(req), mid = eu(req);
  const it = await db.query(
    `SELECT g.ministerio_id FROM checklist_itens i JOIN checklist_grupos g ON g.id=i.grupo_id
      WHERE i.id=$1 AND g.igreja_id=$2`, [req.params.item, igId]);
  if (!it.rows.length) return res.status(404).json({ erro: 'Tarefa não encontrada' });
  const pode = await db.query(SQL_CULTOS_AGORA + ' AND e.id=$3 AND mi.id=$4', [igId, mid, req.params.evento, it.rows[0].ministerio_id]);
  if (!pode.rows.length) return res.status(403).json({ erro: 'O checklist só fica aberto para a equipe, de 1h antes até o fim do culto.' });
  if (req.body.feito) {
    await db.query(
      `INSERT INTO checklist_marcas (evento_id, item_id, membro_id, marcado_em)
       VALUES ($1,$2,$3, NOW() AT TIME ZONE 'America/Sao_Paulo') ON CONFLICT DO NOTHING`,
      [req.params.evento, req.params.item, mid]);
  } else {
    await db.query('DELETE FROM checklist_marcas WHERE evento_id=$1 AND item_id=$2', [req.params.evento, req.params.item]);
  }
  res.json({ ok: true });
});

// Finalizar / atualizar o próprio cadastro (1º acesso). O telefone é o login: não muda por aqui.
router.put('/cadastro', async (req, res) => {
  const igId = ig(req), mid = eu(req);
  const nome = String(req.body.nome || '').trim().slice(0, 150);
  const endereco = String(req.body.endereco || '').trim().slice(0, 200);
  const nasc = /^\d{4}-\d{2}-\d{2}$/.test(req.body.data_nascimento || '') ? req.body.data_nascimento : null;
  const sexo = ['M', 'F'].includes(req.body.sexo) ? req.body.sexo : null;
  if (nome.length < 3) return res.status(400).json({ erro: 'Informe o seu nome completo.' });
  if (!nasc) return res.status(400).json({ erro: 'Informe a data de nascimento.' });
  if (!sexo) return res.status(400).json({ erro: 'Informe o sexo.' });
  if (!req.body.consentimento) return res.status(400).json({ erro: 'É necessário aceitar a Política de Privacidade.' });
  await db.query(
    `UPDATE membros SET nome=$1, endereco=$2, data_nascimento=$3, sexo=$4,
            consentimento_em=COALESCE(consentimento_em, NOW()), cadastro_pendente=FALSE
      WHERE id=$5 AND igreja_id=$6`, [nome, endereco, nasc, sexo, mid, igId]);
  res.json({ ok: true });
});

// ── Presença: confirmar / avisar que não vai ──
async function minhaEscalaFutura(req, id) {
  const r = await db.query(
    `SELECT s.id, s.evento_id, s.funcao_id, e.data >= CURRENT_DATE AS futura
       FROM escalas s JOIN eventos e ON e.id=s.evento_id WHERE s.id=$1 AND s.membro_id=$2 AND s.igreja_id=$3`,
    [id, eu(req), ig(req)]);
  return r.rows[0];
}
router.post('/escalas/:id/confirmar', async (req, res) => {
  const s = await minhaEscalaFutura(req, req.params.id);
  if (!s) return res.status(404).json({ erro: 'Escala não encontrada' });
  if (!s.futura) return res.status(400).json({ erro: 'Esta data já passou.' });
  await db.query(`UPDATE escalas SET confirmado_em=NOW() AT TIME ZONE 'America/Sao_Paulo', nao_vai_em=NULL, nao_vai_motivo=NULL WHERE id=$1`, [s.id]);
  await db.query(`UPDATE escala_trocas SET status='cancelada' WHERE escala_id=$1 AND status='aberta'`, [s.id]);
  res.json({ ok: true });
});
router.delete('/escalas/:id/confirmar', async (req, res) => {
  const s = await minhaEscalaFutura(req, req.params.id);
  if (!s) return res.status(404).json({ erro: 'Escala não encontrada' });
  await db.query('UPDATE escalas SET confirmado_em=NULL WHERE id=$1', [s.id]);
  res.json({ ok: true });
});
// não vou: o líder vê, e o pedido fica aberto para um colega da mesma função assumir
router.post('/escalas/:id/nao-vou', async (req, res) => {
  const s = await minhaEscalaFutura(req, req.params.id);
  if (!s) return res.status(404).json({ erro: 'Escala não encontrada' });
  if (!s.futura) return res.status(400).json({ erro: 'Esta data já passou.' });
  const motivo = String(req.body.motivo || '').trim().slice(0, 200);
  await db.query(`UPDATE escalas SET nao_vai_em=NOW() AT TIME ZONE 'America/Sao_Paulo', nao_vai_motivo=$2, confirmado_em=NULL WHERE id=$1`, [s.id, motivo]);
  const ja = await db.query(`SELECT 1 FROM escala_trocas WHERE escala_id=$1 AND status='aberta'`, [s.id]);
  if (!ja.rows.length) {
    await db.query(
      `INSERT INTO escala_trocas (igreja_id, escala_id, solicitante_id, evento_id, funcao_id, motivo) VALUES ($1,$2,$3,$4,$5,$6)`,
      [ig(req), s.id, eu(req), s.evento_id, s.funcao_id, motivo || 'Não vai poder ir']);
  }
  res.json({ ok: true });
});
router.delete('/escalas/:id/nao-vou', async (req, res) => {
  const s = await minhaEscalaFutura(req, req.params.id);
  if (!s) return res.status(404).json({ erro: 'Escala não encontrada' });
  await db.query('UPDATE escalas SET nao_vai_em=NULL, nao_vai_motivo=NULL WHERE id=$1', [s.id]);
  await db.query(`UPDATE escala_trocas SET status='cancelada' WHERE escala_id=$1 AND status='aberta'`, [s.id]);
  res.json({ ok: true });
});

// Pedir troca de uma escala minha
router.post('/trocas', async (req, res) => {
  const igId = ig(req), mid = eu(req);
  const motivo = String(req.body.motivo || '').trim().slice(0, 200);
  const s = await db.query(
    `SELECT s.id, s.evento_id, s.funcao_id, e.data >= CURRENT_DATE AS futura
       FROM escalas s JOIN eventos e ON e.id=s.evento_id WHERE s.id=$1 AND s.membro_id=$2 AND s.igreja_id=$3`,
    [req.body.escala_id, mid, igId]);
  if (!s.rows.length) return res.status(404).json({ erro: 'Escala não encontrada' });
  if (!s.rows[0].futura) return res.status(400).json({ erro: 'Esta data já passou.' });
  const ja = await db.query(`SELECT 1 FROM escala_trocas WHERE escala_id=$1 AND status='aberta'`, [s.rows[0].id]);
  if (ja.rows.length) return res.status(409).json({ erro: 'Você já pediu troca para esta data.' });
  await db.query(
    `INSERT INTO escala_trocas (igreja_id, escala_id, solicitante_id, evento_id, funcao_id, motivo) VALUES ($1,$2,$3,$4,$5,$6)`,
    [igId, s.rows[0].id, mid, s.rows[0].evento_id, s.rows[0].funcao_id, motivo]);
  res.status(201).json({ ok: true });
});

// Desistir do pedido
router.delete('/trocas/:id', async (req, res) => {
  await db.query(`UPDATE escala_trocas SET status='cancelada' WHERE id=$1 AND solicitante_id=$2 AND status='aberta'`, [req.params.id, eu(req)]);
  res.json({ ok: true });
});

// Assumir a troca de um colega: a escala passa pra mim (e pro meu cônjuge, se for função de casal)
router.post('/trocas/:id/assumir', async (req, res) => {
  const igId = ig(req), mid = eu(req);
  const ok = await db.query(SQL_PARA_MIM + ' AND t.id=$3', [igId, mid, req.params.id]);
  if (!ok.rows.length) return res.status(400).json({ erro: 'Esta troca não está mais disponível para você.' });
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const t = (await client.query(
      `SELECT t.*, s.evento_id AS ev, s.funcao_id AS fn, s.ministerio_id AS mn, sol.conjuge_id AS sol_conj, me.conjuge_id AS meu_conj
         FROM escala_trocas t JOIN escalas s ON s.id=t.escala_id JOIN membros sol ON sol.id=t.solicitante_id
         JOIN membros me ON me.id=$2 WHERE t.id=$1 AND t.status='aberta' FOR UPDATE OF t`, [req.params.id, mid])).rows[0];
    if (!t) { await client.query('ROLLBACK'); return res.status(409).json({ erro: 'Alguém assumiu antes de você.' }); }
    const LIMPA = ', confirmado_em=NULL, nao_vai_em=NULL, nao_vai_motivo=NULL';
    await client.query('UPDATE escalas SET membro_id=$1, auto=FALSE' + LIMPA + ' WHERE id=$2', [mid, t.escala_id]);
    if (ok.rows[0].casal && t.sol_conj && t.meu_conj) {
      await client.query(
        'UPDATE escalas SET membro_id=$1, auto=FALSE' + LIMPA + ' WHERE evento_id=$2 AND ministerio_id=$3 AND membro_id=$4',
        [t.meu_conj, t.ev, t.mn, t.sol_conj]);
    }
    await client.query(`UPDATE escala_trocas SET status='feita', substituto_id=$1, feito_em=NOW() WHERE id=$2`, [mid, t.id]);
    await client.query('COMMIT');
    res.json({ ok: true });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    if (e.code === '23505') return res.status(409).json({ erro: 'Você já está escalado neste culto.' });
    console.error(e); res.status(500).json({ erro: 'Erro ao assumir a troca' });
  } finally { client.release(); }
});

module.exports = router;

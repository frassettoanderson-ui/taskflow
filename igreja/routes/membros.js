const express = require('express');
const db = require('../db');
const { papel } = require('../acesso');
const router = express.Router();

// financeiro consulta e cadastra (o "+" do lançar dízimo); líder cadastra e edita;
// excluir/inativar só quem tem acesso total
router.use((req, res, next) => {
  const p = papel(req.session.usuario);
  if (req.method === 'GET' || p === 'total') return next();
  if (req.method === 'POST' && req.path === '/' && (p === 'lider' || p === 'financeiro')) return next();
  if (p === 'lider' && req.method === 'PUT') return next();
  return res.status(403).json({ erro: 'Seu acesso não permite alterar este cadastro.' });
});

// Lista membros (filtros: busca, situacao=ativo|inativo)
router.get('/', async (req, res) => {
  const { igreja_id } = req.session.usuario;
  const { busca, situacao } = req.query;
  const params = [igreja_id];
  let where = 'igreja_id=$1';
  if (busca) { params.push('%' + busca.trim() + '%'); where += ` AND nome ILIKE $${params.length}`; }
  if (situacao === 'ativo') where += ' AND ativo=TRUE';
  if (situacao === 'inativo') where += ' AND ativo=FALSE';
  const { rows } = await db.query(`SELECT * FROM membros WHERE ${where} ORDER BY nome`, params);
  res.json(rows);
});

// Aniversariantes ativos, ordenados pelo mais próximo de aniversariar (a partir de hoje)
// Visitantes anotados nos cultos (pastor, financeiro e líderes)
router.get('/visitantes', async (req, res) => {
  const mes = /^\d{4}-\d{2}$/.test(req.query.mes || '') ? req.query.mes : null;
  const { rows } = await db.query(
    `SELECT v.id, v.nome, v.telefone, to_char(v.criado_em,'YYYY-MM-DD') AS dia, to_char(v.criado_em,'HH24:MI') AS hora,
            e.id AS evento_id, e.titulo, to_char(e.data,'YYYY-MM-DD') AS data, e.hora AS evento_hora, me.nome AS por
       FROM visitantes v LEFT JOIN eventos e ON e.id=v.evento_id LEFT JOIN membros me ON me.id=v.registrado_por
      WHERE v.igreja_id=$1 AND ($2::text IS NULL OR to_char(v.criado_em,'YYYY-MM')=$2)
      ORDER BY v.criado_em DESC`, [req.session.usuario.igreja_id, mes]);
  res.json(rows);
});
router.delete('/visitantes/:id', async (req, res) => {
  // (o filtro do topo já deixa excluir só quem tem acesso total)
  await db.query('DELETE FROM visitantes WHERE id=$1 AND igreja_id=$2', [req.params.id, req.session.usuario.igreja_id]);
  res.json({ ok: true });
});

router.get('/aniversariantes', async (req, res) => {
  const { igreja_id } = req.session.usuario;
  const { rows } = await db.query(
    `SELECT id, nome, telefone, to_char(data_nascimento,'YYYY-MM-DD') AS nasc
     FROM membros
     WHERE igreja_id=$1 AND ativo=TRUE AND data_nascimento IS NOT NULL`,
    [igreja_id]
  );

  const hoje = new Date();
  const hojeZero = new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate());
  const lista = rows.map((m) => {
    const [, mes, dia] = m.nasc.split('-').map(Number);
    let prox = new Date(hojeZero.getFullYear(), mes - 1, dia);
    if (prox < hojeZero) prox = new Date(hojeZero.getFullYear() + 1, mes - 1, dia);
    const dias = Math.round((prox - hojeZero) / 86400000);
    return { id: m.id, nome: m.nome, telefone: m.telefone, nasc: m.nasc, dia, mes, dias, hoje: dias === 0 };
  });
  lista.sort((a, b) => a.dias - b.dias);
  res.json(lista);
});

router.post('/', async (req, res) => {
  const { igreja_id } = req.session.usuario;
  const { nome, telefone, endereco, data_nascimento, sexo } = req.body;
  if (!nome || !nome.trim()) return res.status(400).json({ erro: 'Nome é obrigatório' });

  // Trava: não permite mesmo nome + mesmo telefone
  const dup = await db.query(
    `SELECT 1 FROM membros WHERE igreja_id=$1
       AND lower(btrim(nome)) = lower(btrim($2))
       AND regexp_replace(coalesce(telefone,''),'\\D','','g') = regexp_replace($3,'\\D','','g')
     LIMIT 1`,
    [igreja_id, nome, telefone || '']
  );
  if (dup.rows.length) return res.status(409).json({ erro: 'Já existe um membro com este nome e telefone.' });

  const { rows } = await db.query(
    `INSERT INTO membros (igreja_id, nome, telefone, endereco, data_nascimento, sexo, origem)
     VALUES ($1,$2,$3,$4,$5,$6,'interno') RETURNING *`,
    [igreja_id, nome.trim(), telefone || '', endereco || '', data_nascimento || null, sexo || null]
  );
  res.status(201).json(rows[0]);
});

router.put('/:id', async (req, res) => {
  const { igreja_id } = req.session.usuario;
  const { nome, telefone, endereco, data_nascimento, sexo, ativo } = req.body;
  if (!nome || !nome.trim()) return res.status(400).json({ erro: 'Nome é obrigatório' });
  await db.query(
    `UPDATE membros SET nome=$1, telefone=$2, endereco=$3, data_nascimento=$4, sexo=$5,
            ativo = CASE WHEN $9 THEN $6 ELSE ativo END
     WHERE id=$7 AND igreja_id=$8`,
    [nome.trim(), telefone || '', endereco || '', data_nascimento || null, sexo || null,
     ativo !== false, req.params.id, igreja_id, papel(req.session.usuario) === 'total']
  );
  res.json({ ok: true });
});

// Alterna ativo/inativo
router.patch('/:id/ativo', async (req, res) => {
  const { igreja_id } = req.session.usuario;
  await db.query(
    'UPDATE membros SET ativo = NOT ativo WHERE id=$1 AND igreja_id=$2',
    [req.params.id, igreja_id]
  );
  res.json({ ok: true });
});

// Exclui (bloqueia se houver lançamentos vinculados)
router.delete('/:id', async (req, res) => {
  const { igreja_id } = req.session.usuario;
  try {
    await db.query('DELETE FROM membros WHERE id=$1 AND igreja_id=$2', [req.params.id, igreja_id]);
    res.json({ ok: true });
  } catch (e) {
    if (e.code === '23503') {
      return res.status(409).json({ erro: 'Este membro tem lançamentos e não pode ser excluído. Use "Inativar".' });
    }
    console.error(e);
    res.status(500).json({ erro: 'Erro ao excluir' });
  }
});

module.exports = router;

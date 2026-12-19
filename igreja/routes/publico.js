const express = require('express');
const rateLimit = require('express-rate-limit');
const db = require('../db');
const router = express.Router();

// Anti-spam no cadastro público (sem login)
const publicoLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false,
  message: { erro: 'Muitos cadastros a partir deste acesso. Tente mais tarde.' },
});

// Cadastro publico de membro (sem login) — usado pelo formulario que a pessoa preenche.
// Hoje a igreja e unica (id da primeira). Quando virar multi-igreja, recebe um token/slug.
router.post('/cadastro-membro', publicoLimiter, async (req, res) => {
  const { nome, telefone, endereco, data_nascimento, sexo, slug, consentimento } = req.body;
  if (!nome || !nome.trim()) return res.status(400).json({ erro: 'Nome é obrigatório' });
  if (!slug) return res.status(400).json({ erro: 'Link de cadastro inválido (igreja não identificada).' });
  if (!consentimento) return res.status(400).json({ erro: 'É necessário aceitar a Política de Privacidade.' });

  try {
    // Multi-tenant: a igreja é identificada pelo slug do link, nunca "a primeira".
    const { rows: igr } = await db.query('SELECT id FROM igrejas WHERE slug = $1', [slug]);
    if (!igr.length) return res.status(404).json({ erro: 'Igreja não encontrada para este link.' });
    const igreja_id = igr[0].id;

    // Trava: não permite mesmo nome + mesmo telefone
    const dup = await db.query(
      `SELECT 1 FROM membros WHERE igreja_id=$1
         AND lower(btrim(nome)) = lower(btrim($2))
         AND regexp_replace(coalesce(telefone,''),'\\D','','g') = regexp_replace($3,'\\D','','g')
       LIMIT 1`,
      [igreja_id, nome, telefone || '']
    );
    if (dup.rows.length) return res.status(409).json({ erro: 'Você já está cadastrado (mesmo nome e telefone).' });

    await db.query(
      `INSERT INTO membros (igreja_id, nome, telefone, endereco, data_nascimento, sexo, origem, consentimento_em)
       VALUES ($1,$2,$3,$4,$5,$6,'publico', NOW())`,
      [igreja_id, nome.trim(), telefone || '', endereco || '', data_nascimento || null, sexo || null]
    );
    res.status(201).json({ ok: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ erro: 'Erro ao cadastrar' });
  }
});

// ══════════════════════════════════════════════
//  DISPONIBILIDADE (link público por membro) — Fase 3
//  A pessoa marca as DATAS em que PODE servir. Sem login; identificada pelo token.
// ══════════════════════════════════════════════
const dispLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, max: 120, standardHeaders: true, legacyHeaders: false,
  message: { erro: 'Muitos acessos. Tente mais tarde.' },
});

const { ocorrencias, anexarNecessidades, intervaloMes } = require('../ocorrencias');
const { modoDoMes, tabelaDoModo } = require('../ocupacao');

// Meses que o pastor liberou e ainda estão recebendo disponibilidade
async function mesesAbertos(igreja_id) {
  const atual = new Date().toISOString().slice(0, 7);
  const { rows } = await db.query(
    `SELECT mes FROM escala_meses WHERE igreja_id=$1 AND status='aberto' AND mes >= $2 ORDER BY mes`, [igreja_id, atual]
  );
  return rows.map((r) => r.mes.trim());
}

router.get('/disponibilidade/:token', dispLimiter, async (req, res) => {
  const { rows } = await db.query(
    `SELECT id, igreja_id, nome, to_char(bloq_de,'YYYY-MM-DD') AS bloq_de, to_char(bloq_ate,'YYYY-MM-DD') AS bloq_ate
       FROM membros WHERE escala_token=$1`, [req.params.token]);
  if (!rows.length) return res.status(404).json({ erro: 'Link inválido' });
  const me = rows[0];
  const bloqueado = (data) => !!me.bloq_ate && data >= me.bloq_de && data <= me.bloq_ate;   // fora das escalas nesse período
  const igr = await db.query('SELECT nome FROM igrejas WHERE id=$1', [me.igreja_id]);
  const meses = await mesesAbertos(me.igreja_id);
  // só os cultos/eventos em que algum ministério da pessoa vai atuar
  const meusMin = new Set((await db.query('SELECT ministerio_id FROM ministerio_membros WHERE membro_id=$1', [me.id])).rows.map((r) => r.ministerio_id));
  const out = [];
  for (const mes of meses) {
    const [ini, fim] = intervaloMes(mes);
    const occs = await anexarNecessidades(me.igreja_id, await ocorrencias(me.igreja_id, ini, fim));
    occs.filter((o) => o.nec.some((n) => meusMin.has(n.ministerio_id)) && !bloqueado(o.data))
      .forEach((o) => out.push({ data: o.data, titulo: o.titulo, hora: o.hora, tipo: o.tipo }));
  }
  // cada mês tem o seu modo: 'pode' (marca os dias que pode) ou 'nao_pode' (marca os dias que NÃO pode)
  const modos = {}, marc = [];
  for (const mes of meses) {
    modos[mes] = await modoDoMes(me.igreja_id, mes);
    (await db.query(`SELECT to_char(data,'YYYY-MM-DD') AS data, hora FROM ${tabelaDoModo(modos[mes])} WHERE membro_id=$1 AND to_char(data,'YYYY-MM')=$2`, [me.id, mes]))
      .rows.forEach((r) => marc.push(r.hora ? r.data + ' ' + r.hora : r.data));   // 'AAAA-MM-DD' = dia todo; 'AAAA-MM-DD HH:MM' = um culto
  }
  const resp = meses.length ? (await db.query(
    'SELECT mes FROM disponibilidade_respostas WHERE membro_id=$1 AND mes = ANY($2)', [me.id, meses]
  )).rows.map((r) => r.mes.trim()) : [];
  const { prazoDoMes } = require('./escalas');
  res.json({ membro: me.nome, igreja: igr.rows[0] ? igr.rows[0].nome : '', meses, respondidos: resp, ocorrencias: out, marcadas: marc, modos,
    prazo: meses.length ? prazoDoMes(meses[0]) : null });
});

router.post('/disponibilidade/:token', dispLimiter, async (req, res) => {
  const { rows } = await db.query('SELECT id, igreja_id FROM membros WHERE escala_token=$1', [req.params.token]);
  if (!rows.length) return res.status(404).json({ erro: 'Link inválido' });
  const me = rows[0];
  const meses = await mesesAbertos(me.igreja_id);
  if (!meses.length) return res.status(400).json({ erro: 'Nenhum mês aberto para marcar agora.' });
  // cada item: 'AAAA-MM-DD' (o dia todo) ou 'AAAA-MM-DD HH:MM' (só aquele culto)
  const datas = [...new Set((Array.isArray(req.body.datas) ? req.body.datas : [])
    .filter((d) => /^\d{4}-\d{2}-\d{2}( \d{2}:\d{2})?$/.test(d) && meses.includes(d.slice(0, 7))))];
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const tab = {};
    for (const mes of meses) {
      const [ini, fim] = intervaloMes(mes);
      tab[mes] = tabelaDoModo(await modoDoMes(me.igreja_id, mes));
      await client.query('DELETE FROM disponibilidades WHERE membro_id=$1 AND data BETWEEN $2 AND $3', [me.id, ini, fim]);
      await client.query('DELETE FROM indisponibilidades WHERE membro_id=$1 AND data BETWEEN $2 AND $3', [me.id, ini, fim]);
      await client.query(
        `INSERT INTO disponibilidade_respostas (igreja_id, membro_id, mes, pelo_lider) VALUES ($1,$2,$3,FALSE)
         ON CONFLICT (membro_id, mes) DO UPDATE SET pelo_lider=FALSE, respondido_em=NOW()`, [me.igreja_id, me.id, mes]
      );
    }
    for (const d of datas) {
      await client.query(`INSERT INTO ${tab[d.slice(0, 7)]} (igreja_id, membro_id, data, hora) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
        [me.igreja_id, me.id, d.slice(0, 10), d.slice(11, 16)]);
    }
    await client.query('COMMIT');
    res.json({ ok: true, total: new Set(datas.map((d) => d.slice(0, 10))).size });
    // se esta era a última resposta que faltava, a escala do mês sai sozinha
    const { gerarAutoSeCompleto } = require('./escalas');
    for (const mes of meses) await gerarAutoSeCompleto(me.igreja_id, mes);
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    console.error(e); res.status(500).json({ erro: 'Erro ao salvar' });
  } finally { client.release(); }
});

// ══════════════════════════════════════════════
//  PRÉ-CADASTRO: a pessoa abre o link que o líder mandou e completa os dados
// ══════════════════════════════════════════════
router.get('/pre-cadastro/:token', dispLimiter, async (req, res) => {
  const { rows } = await db.query(
    `SELECT m.nome, m.telefone, i.nome AS igreja FROM membros m JOIN igrejas i ON i.id=m.igreja_id
      WHERE m.cadastro_token=$1 AND m.cadastro_pendente=TRUE`, [req.params.token]
  );
  if (!rows.length) return res.status(404).json({ erro: 'Link inválido ou cadastro já concluído.' });
  res.json(rows[0]);
});

router.post('/pre-cadastro/:token', publicoLimiter, async (req, res) => {
  const { nome, telefone, endereco, data_nascimento, sexo, consentimento } = req.body;
  if (!nome || !nome.trim()) return res.status(400).json({ erro: 'Nome é obrigatório' });
  if (!consentimento) return res.status(400).json({ erro: 'É necessário aceitar a Política de Privacidade.' });
  const r = await db.query(
    `UPDATE membros SET nome=$1, telefone=$2, endereco=$3, data_nascimento=$4, sexo=$5,
            consentimento_em=NOW(), cadastro_pendente=FALSE, cadastro_token=NULL
      WHERE cadastro_token=$6 AND cadastro_pendente=TRUE RETURNING id`,
    [nome.trim(), telefone || '', endereco || '', data_nascimento || null, sexo || null, req.params.token]
  );
  if (!r.rowCount) return res.status(404).json({ erro: 'Link inválido ou cadastro já concluído.' });
  res.json({ ok: true });
});

module.exports = router;

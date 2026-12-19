const express = require('express');
const crypto = require('crypto');
const db = require('../db');
const { ocorrencias, anexarNecessidades, intervaloMes, mesValido } = require('../ocorrencias');
const { modoDoMes, disponiveisEm } = require('../ocupacao');
const router = express.Router();

const ig = (req) => req.session.usuario.igreja_id;

// ── Acesso ──
// pastor/admin: tudo. líder: só os ministérios em que é ★ líder (req.escopo = [ids]).
const { papel, meusMinisterios, abrirMesAuto } = require('../acesso');
router.use(async (req, res, next) => {
  try {
    req.escopo = papel(req.session.usuario) === 'lider' ? await meusMinisterios(req.session.usuario) : null;
    next();
  } catch (e) { next(e); }
});
const NEGADO = { erro: 'Isso fica com o pastor. Seu acesso de líder cobre só os seus ministérios.' };
const soPastor = (req, res, next) => (req.escopo ? res.status(403).json(NEGADO) : next());
const podeMin = (req, minId) => !req.escopo || req.escopo.includes(Number(minId));
const negar = (res) => res.status(403).json(NEGADO);
// membro está em algum ministério do líder?
async function podeMembro(req, membroId) {
  if (!req.escopo) return true;
  const r = await db.query('SELECT 1 FROM ministerio_membros WHERE membro_id=$1 AND ministerio_id = ANY($2) LIMIT 1', [membroId, req.escopo]);
  return r.rows.length > 0;
}
// bloqueio de escala (ex.: disciplina): { membro_id: [de, ate] } dos bloqueios que pegam o intervalo
async function bloqueiosNoPeriodo(igId, ini, fim) {
  const out = {};
  (await db.query(
    `SELECT id, to_char(bloq_de,'YYYY-MM-DD') AS de, to_char(bloq_ate,'YYYY-MM-DD') AS ate FROM membros
      WHERE igreja_id=$1 AND bloq_ate IS NOT NULL AND bloq_ate >= $2 AND bloq_de <= $3`, [igId, ini, fim]
  )).rows.forEach((r) => (out[r.id] = [r.de, r.ate]));
  return out;
}
const bloqueadoEm = (bloq, mid, data) => !!bloq[mid] && data >= bloq[mid][0] && data <= bloq[mid][1];
const minDaFuncao = async (id, igId) => ((await db.query('SELECT ministerio_id FROM funcoes WHERE id=$1 AND igreja_id=$2', [id, igId])).rows[0] || {}).ministerio_id;
const minDaBanda = async (id, igId) => ((await db.query('SELECT ministerio_id FROM bandas WHERE id=$1 AND igreja_id=$2', [id, igId])).rows[0] || {}).ministerio_id;

// soma dias a uma data 'YYYY-MM-DD' sem cair na armadilha de fuso
const addDias = (iso, n) => {
  const [a, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(a, m - 1, d + n));
  return dt.toISOString().slice(0, 10);
};

// ══════════════════════════════════════════════
//  MINISTÉRIOS
// ══════════════════════════════════════════════

// Lista ministérios com a contagem de membros
router.get('/ministerios', async (req, res) => {
  const { rows } = await db.query(
    `SELECT m.*, (SELECT COUNT(*) FROM ministerio_membros mm WHERE mm.ministerio_id = m.id) AS qtd_membros,
            COALESCE((SELECT string_agg(me.nome, ', ' ORDER BY me.nome) FROM ministerio_membros mm
                        JOIN membros me ON me.id=mm.membro_id WHERE mm.ministerio_id=m.id AND mm.lider), '') AS lideres
     FROM ministerios m WHERE m.igreja_id=$1 AND ($2::int[] IS NULL OR m.id = ANY($2)) ORDER BY m.nome`,
    [ig(req), req.escopo]
  );
  res.json(rows);
});

// Detalhe de um ministério + os membros que fazem parte
router.get('/ministerios/:id', async (req, res) => {
  if (!podeMin(req, req.params.id)) return negar(res);
  const { rows } = await db.query(
    'SELECT * FROM ministerios WHERE id=$1 AND igreja_id=$2', [req.params.id, ig(req)]
  );
  if (!rows.length) return res.status(404).json({ erro: 'Ministério não encontrado' });
  const membros = await db.query(
    `SELECT me.id, me.nome, me.telefone, me.conjuge_id, c.nome AS conjuge_nome, mm.lider, me.cadastro_pendente,
            COALESCE(array_agg(mf.funcao_id) FILTER (WHERE mf.funcao_id IS NOT NULL
              AND mf.funcao_id IN (SELECT id FROM funcoes WHERE ministerio_id=$1)), '{}') AS funcoes
     FROM ministerio_membros mm
     JOIN membros me ON me.id = mm.membro_id
     LEFT JOIN membros c ON c.id = me.conjuge_id
     LEFT JOIN membro_funcoes mf ON mf.membro_id = me.id
     WHERE mm.ministerio_id=$1 GROUP BY me.id, c.nome, mm.lider ORDER BY mm.lider DESC, me.nome`, [req.params.id]
  );
  const funcoes = await db.query('SELECT * FROM funcoes WHERE ministerio_id=$1 AND ativo=TRUE ORDER BY nome', [req.params.id]);
  res.json({ ...rows[0], membros: membros.rows, funcoes: funcoes.rows });
});

// ── Checklist do culto (o líder monta; a equipe escalada marca na hora) ──
async function checklistDoMinisterio(minId) {
  const grupos = (await db.query(
    'SELECT id, momento, titulo, responsaveis, ordem FROM checklist_grupos WHERE ministerio_id=$1 ORDER BY (momento<>\'chegada\'), ordem, id', [minId])).rows;
  const itens = (await db.query(
    `SELECT i.id, i.grupo_id, i.texto FROM checklist_itens i JOIN checklist_grupos g ON g.id=i.grupo_id
      WHERE g.ministerio_id=$1 ORDER BY i.ordem, i.id`, [minId])).rows;
  grupos.forEach((g) => (g.itens = itens.filter((i) => i.grupo_id === g.id)));
  return grupos;
}
const limparItens = (lista) => (Array.isArray(lista) ? lista : [])
  .map((t) => String(t || '').replace(/^\s*[-*•]?\s*(\(\s*\)\s*)?/, '').trim().slice(0, 250)).filter(Boolean);

router.get('/ministerios/:id/checklist', async (req, res) => {
  if (!podeMin(req, req.params.id)) return negar(res);
  const ok = await db.query('SELECT 1 FROM ministerios WHERE id=$1 AND igreja_id=$2', [req.params.id, ig(req)]);
  if (!ok.rows.length) return res.status(404).json({ erro: 'Ministério não encontrado' });
  res.json(await checklistDoMinisterio(req.params.id));
});

// salva um grupo (novo ou existente) com a lista de itens; itens com o mesmo texto mantêm as marcações
async function salvarGrupo(req, res, grupoId) {
  const igId = ig(req);
  const titulo = String(req.body.titulo || '').trim().slice(0, 80);
  const responsaveis = String(req.body.responsaveis || '').trim().slice(0, 200);
  const momento = req.body.momento === 'apos' ? 'apos' : 'chegada';
  const itens = limparItens(req.body.itens);
  if (!titulo) return res.status(400).json({ erro: 'Dê um nome ao grupo (ex.: Banheiros).' });
  if (!itens.length) return res.status(400).json({ erro: 'Coloque pelo menos uma tarefa.' });
  let minId = req.params.id;
  if (grupoId) {
    const g = await db.query('SELECT ministerio_id FROM checklist_grupos WHERE id=$1 AND igreja_id=$2', [grupoId, igId]);
    if (!g.rows.length) return res.status(404).json({ erro: 'Grupo não encontrado' });
    minId = g.rows[0].ministerio_id;
  } else {
    const m = await db.query('SELECT 1 FROM ministerios WHERE id=$1 AND igreja_id=$2', [minId, igId]);
    if (!m.rows.length) return res.status(404).json({ erro: 'Ministério não encontrado' });
  }
  if (!podeMin(req, minId)) return negar(res);
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    if (grupoId) {
      await client.query('UPDATE checklist_grupos SET titulo=$1, responsaveis=$2, momento=$3 WHERE id=$4', [titulo, responsaveis, momento, grupoId]);
    } else {
      const o = await client.query('SELECT COALESCE(MAX(ordem),0)+1 AS o FROM checklist_grupos WHERE ministerio_id=$1', [minId]);
      grupoId = (await client.query(
        'INSERT INTO checklist_grupos (igreja_id, ministerio_id, momento, titulo, responsaveis, ordem) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
        [igId, minId, momento, titulo, responsaveis, o.rows[0].o])).rows[0].id;
    }
    const atuais = (await client.query('SELECT id, texto FROM checklist_itens WHERE grupo_id=$1 ORDER BY ordem, id', [grupoId])).rows;
    const usados = new Set();
    for (let i = 0; i < itens.length; i++) {
      const ja = atuais.find((a) => a.texto === itens[i] && !usados.has(a.id));
      if (ja) { usados.add(ja.id); await client.query('UPDATE checklist_itens SET ordem=$1 WHERE id=$2', [i, ja.id]); }
      else await client.query('INSERT INTO checklist_itens (grupo_id, texto, ordem) VALUES ($1,$2,$3)', [grupoId, itens[i], i]);
    }
    const sobra = atuais.filter((a) => !usados.has(a.id)).map((a) => a.id);
    if (sobra.length) await client.query('DELETE FROM checklist_itens WHERE id = ANY($1)', [sobra]);
    await client.query('COMMIT');
    res.json({ ok: true, id: grupoId });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    console.error(e); res.status(500).json({ erro: 'Erro ao salvar o checklist' });
  } finally { client.release(); }
}
router.post('/ministerios/:id/checklist', (req, res) => salvarGrupo(req, res, null));
router.put('/checklist/:gid', (req, res) => salvarGrupo(req, res, Number(req.params.gid)));
router.delete('/checklist/:gid', async (req, res) => {
  const g = await db.query('SELECT ministerio_id FROM checklist_grupos WHERE id=$1 AND igreja_id=$2', [req.params.gid, ig(req)]);
  if (!g.rows.length) return res.status(404).json({ erro: 'Grupo não encontrado' });
  if (!podeMin(req, g.rows[0].ministerio_id)) return negar(res);
  await db.query('DELETE FROM checklist_grupos WHERE id=$1', [req.params.gid]);
  res.json({ ok: true });
});

// ── Funções (cargos) de um ministério ──
router.post('/ministerios/:id/funcoes', async (req, res) => {
  if (!podeMin(req, req.params.id)) return negar(res);
  const { nome, casal } = req.body;
  if (!nome || !nome.trim()) return res.status(400).json({ erro: 'Informe o nome da função' });
  const qtd = Math.max(0, Number(req.body.qtd_padrao));
  const dono = await db.query('SELECT 1 FROM ministerios WHERE id=$1 AND igreja_id=$2', [req.params.id, ig(req)]);
  if (!dono.rows.length) return res.status(404).json({ erro: 'Ministério não encontrado' });
  const { rows } = await db.query(
    'INSERT INTO funcoes (igreja_id, ministerio_id, nome, casal, qtd_padrao, registra_visitantes) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *',
    [ig(req), req.params.id, nome.trim(), casal === true, Number.isFinite(qtd) ? qtd : 1, req.body.registra_visitantes === true]
  );
  res.status(201).json(rows[0]);
});

router.put('/funcoes/:id', async (req, res) => {
  if (req.escopo && !podeMin(req, await minDaFuncao(req.params.id, ig(req)))) return negar(res);
  const { nome, casal } = req.body;
  if (!nome || !nome.trim()) return res.status(400).json({ erro: 'Informe o nome' });
  const qtd = Math.max(0, Number(req.body.qtd_padrao));
  await db.query(`UPDATE funcoes SET nome=$1, casal=$2, qtd_padrao=$3,
      registra_visitantes=COALESCE($6, registra_visitantes) WHERE id=$4 AND igreja_id=$5`,
    [nome.trim(), casal === true, Number.isFinite(qtd) ? qtd : 1, req.params.id, ig(req),
     typeof req.body.registra_visitantes === 'boolean' ? req.body.registra_visitantes : null]);
  res.json({ ok: true });
});

router.delete('/funcoes/:id', async (req, res) => {
  if (req.escopo && !podeMin(req, await minDaFuncao(req.params.id, ig(req)))) return negar(res);
  await db.query('DELETE FROM funcoes WHERE id=$1 AND igreja_id=$2', [req.params.id, ig(req)]);
  res.json({ ok: true });
});

// ── Cônjuge de um membro (mútuo) ──
router.put('/membros/:id/conjuge', async (req, res) => {
  const id = Number(req.params.id);
  if (!(await podeMembro(req, id))) return negar(res);
  const c = req.body.conjuge_id ? Number(req.body.conjuge_id) : null;
  const meu = await db.query('SELECT conjuge_id FROM membros WHERE id=$1 AND igreja_id=$2', [id, ig(req)]);
  if (!meu.rows.length) return res.status(404).json({ erro: 'Membro não encontrado' });
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    // desfaz o vínculo antigo dos dois lados
    const antigo = meu.rows[0].conjuge_id;
    if (antigo) await client.query('UPDATE membros SET conjuge_id=NULL WHERE id=$1', [antigo]);
    await client.query('UPDATE membros SET conjuge_id=NULL WHERE conjuge_id=$1', [id]);
    if (c) {
      const ok = await client.query('SELECT 1 FROM membros WHERE id=$1 AND igreja_id=$2', [c, ig(req)]);
      if (!ok.rows.length) throw new Error('conjuge inválido');
      // limpa vínculo anterior do escolhido também
      await client.query('UPDATE membros SET conjuge_id=NULL WHERE id=$1 OR conjuge_id=$1', [c]);
      await client.query('UPDATE membros SET conjuge_id=$1 WHERE id=$2', [c, id]);
      await client.query('UPDATE membros SET conjuge_id=$1 WHERE id=$2', [id, c]);
    } else {
      await client.query('UPDATE membros SET conjuge_id=NULL WHERE id=$1', [id]);
    }
    await client.query('COMMIT');
    res.json({ ok: true });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    res.status(400).json({ erro: 'Não foi possível definir o cônjuge' });
  } finally { client.release(); }
});

// ── Necessidades (vagas por função) de um culto fixo (molde) ou evento datado ──
router.get('/necessidades', async (req, res) => {
  const col = req.query.culto_fixo_id ? 'culto_fixo_id' : 'evento_id';
  const val = Number(req.query.culto_fixo_id || req.query.evento_id);
  if (!val) return res.json([]);
  const { rows } = await db.query(
    `SELECT n.id, n.funcao_id, n.quantidade, f.nome AS funcao, f.casal, mi.id AS ministerio_id, mi.nome AS ministerio, mi.cor
     FROM evento_necessidades n JOIN funcoes f ON f.id=n.funcao_id JOIN ministerios mi ON mi.id=f.ministerio_id
     WHERE n.igreja_id=$1 AND n.${col}=$2 ORDER BY mi.nome, f.nome`, [ig(req), val]
  );
  res.json(rows);
});

router.put('/necessidades', soPastor, async (req, res) => {
  const fixo = req.body.culto_fixo_id ? Number(req.body.culto_fixo_id) : null;
  const evento = req.body.evento_id ? Number(req.body.evento_id) : null;
  if (!fixo && !evento) return res.status(400).json({ erro: 'Informe o culto fixo ou evento' });
  const itens = Array.isArray(req.body.itens) ? req.body.itens : [];
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    if (fixo) await client.query('DELETE FROM evento_necessidades WHERE culto_fixo_id=$1 AND igreja_id=$2', [fixo, ig(req)]);
    else await client.query('DELETE FROM evento_necessidades WHERE evento_id=$1 AND igreja_id=$2', [evento, ig(req)]);
    for (const it of itens) {
      const q = Math.max(1, Number(it.quantidade) || 1);
      const fid = Number(it.funcao_id);
      const ok = await client.query('SELECT 1 FROM funcoes WHERE id=$1 AND igreja_id=$2', [fid, ig(req)]);
      if (!ok.rows.length) continue;
      await client.query(
        'INSERT INTO evento_necessidades (igreja_id, evento_id, culto_fixo_id, funcao_id, quantidade) VALUES ($1,$2,$3,$4,$5)',
        [ig(req), evento, fixo, fid, q]
      );
    }
    await client.query('COMMIT');
    res.json({ ok: true, total: itens.length });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    console.error(e); res.status(500).json({ erro: 'Erro ao salvar as vagas' });
  } finally { client.release(); }
});

router.post('/ministerios', soPastor, async (req, res) => {
  const { nome, cor, descricao, usa_bandas } = req.body;
  if (!nome || !nome.trim()) return res.status(400).json({ erro: 'Informe o nome do ministério' });
  const { rows } = await db.query(
    `INSERT INTO ministerios (igreja_id, nome, cor, descricao, usa_bandas) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [ig(req), nome.trim(), cor || '#c9a24a', (descricao || '').trim(), usa_bandas === true]
  );
  res.status(201).json(rows[0]);
});

router.put('/ministerios/:id', soPastor, async (req, res) => {
  const { nome, cor, descricao, ativo, usa_bandas } = req.body;
  if (!nome || !nome.trim()) return res.status(400).json({ erro: 'Informe o nome do ministério' });
  await db.query(
    `UPDATE ministerios SET nome=$1, cor=$2, descricao=$3, ativo=$4, usa_bandas=$5 WHERE id=$6 AND igreja_id=$7`,
    [nome.trim(), cor || '#c9a24a', (descricao || '').trim(), ativo !== false, usa_bandas === true, req.params.id, ig(req)]
  );
  res.json({ ok: true });
});

router.delete('/ministerios/:id', soPastor, async (req, res) => {
  await db.query('DELETE FROM ministerios WHERE id=$1 AND igreja_id=$2', [req.params.id, ig(req)]);
  res.json({ ok: true });
});

// Define a lista de membros de um ministério (substitui a atual) + funções de cada um
router.put('/ministerios/:id/membros', async (req, res) => {
  const idMin = req.params.id;
  if (!podeMin(req, idMin)) return negar(res);
  const ids = Array.isArray(req.body.membros) ? req.body.membros.map(Number).filter(Boolean) : [];
  const funcMap = req.body.funcoes && typeof req.body.funcoes === 'object' ? req.body.funcoes : {};
  let lideres = new Set((Array.isArray(req.body.lideres) ? req.body.lideres : []).map(Number));
  if (req.escopo) {
    // líder não escolhe líderes nem tira um líder do ministério: isso é com o pastor
    lideres = new Set((await db.query('SELECT membro_id FROM ministerio_membros WHERE ministerio_id=$1 AND lider', [idMin])).rows.map((r) => r.membro_id));
    for (const l of lideres) if (!ids.includes(l)) ids.push(l);
  }
  const dono = await db.query('SELECT 1 FROM ministerios WHERE id=$1 AND igreja_id=$2', [idMin, ig(req)]);
  if (!dono.rows.length) return res.status(404).json({ erro: 'Ministério não encontrado' });
  const funcOk = new Set((await db.query('SELECT id FROM funcoes WHERE ministerio_id=$1', [idMin])).rows.map((r) => r.id));
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM ministerio_membros WHERE ministerio_id=$1', [idMin]);
    // limpa as funções deste ministério de todos, depois regrava
    await client.query('DELETE FROM membro_funcoes WHERE funcao_id IN (SELECT id FROM funcoes WHERE ministerio_id=$1)', [idMin]);
    for (const mid of ids) {
      const ok = await client.query('SELECT 1 FROM membros WHERE id=$1 AND igreja_id=$2', [mid, ig(req)]);
      if (!ok.rows.length) continue;
      await client.query('INSERT INTO ministerio_membros (ministerio_id, membro_id, lider) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [idMin, mid, lideres.has(mid)]);
      const fns = Array.isArray(funcMap[mid]) ? funcMap[mid].map(Number).filter((f) => funcOk.has(f)) : [];
      for (const f of fns) {
        await client.query('INSERT INTO membro_funcoes (membro_id, funcao_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [mid, f]);
      }
    }
    await client.query('COMMIT');
    res.json({ ok: true, total: ids.length });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    console.error(e); res.status(500).json({ erro: 'Erro ao salvar membros' });
  } finally { client.release(); }
});

// ══════════════════════════════════════════════
//  BANDAS (presets de músicos por função — ex.: Louvor)
//  Uma banda guarda, por função, quem toca fixo. Função sem membro = posição
//  variável (fica em aberto p/ escolher na hora ou no gerador automático).
// ══════════════════════════════════════════════

// Lista as bandas de um ministério (com os membros fixos por função)
router.get('/ministerios/:id/bandas', async (req, res) => {
  if (!podeMin(req, req.params.id)) return negar(res);
  const dono = await db.query('SELECT 1 FROM ministerios WHERE id=$1 AND igreja_id=$2', [req.params.id, ig(req)]);
  if (!dono.rows.length) return res.status(404).json({ erro: 'Ministério não encontrado' });
  const { rows } = await db.query(
    `SELECT b.id, b.nome, b.ativo,
            COALESCE(json_agg(json_build_object(
              'funcao_id', bm.funcao_id, 'funcao', f.nome, 'casal', f.casal,
              'membro_id', bm.membro_id, 'membro', me.nome
            ) ORDER BY f.nome) FILTER (WHERE bm.funcao_id IS NOT NULL), '[]') AS membros
     FROM bandas b
     LEFT JOIN banda_membros bm ON bm.banda_id = b.id
     LEFT JOIN funcoes f ON f.id = bm.funcao_id
     LEFT JOIN membros me ON me.id = bm.membro_id
     WHERE b.ministerio_id=$1 AND b.igreja_id=$2 AND b.ativo=TRUE
     GROUP BY b.id ORDER BY b.nome`, [req.params.id, ig(req)]
  );
  res.json(rows);
});

// Cria/edita banda. Body: { nome, membros: { funcao_id: membro_id, ... } }
// funções ausentes/vazias = posições variáveis.
router.post('/ministerios/:id/bandas', async (req, res) => {
  const idMin = Number(req.params.id);
  if (!podeMin(req, idMin)) return negar(res);
  const { nome } = req.body;
  if (!nome || !nome.trim()) return res.status(400).json({ erro: 'Informe o nome da banda' });
  const dono = await db.query('SELECT 1 FROM ministerios WHERE id=$1 AND igreja_id=$2', [idMin, ig(req)]);
  if (!dono.rows.length) return res.status(404).json({ erro: 'Ministério não encontrado' });
  const mapa = req.body.membros && typeof req.body.membros === 'object' ? req.body.membros : {};
  const funcOk = new Set((await db.query('SELECT id FROM funcoes WHERE ministerio_id=$1', [idMin])).rows.map((r) => r.id));
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const b = await client.query(
      'INSERT INTO bandas (igreja_id, ministerio_id, nome) VALUES ($1,$2,$3) RETURNING id',
      [ig(req), idMin, nome.trim()]
    );
    const bandaId = b.rows[0].id;
    for (const [fid, mid] of Object.entries(mapa)) {
      const f = Number(fid), mem = Number(mid);
      if (!funcOk.has(f) || !mem) continue;
      const ok = await client.query('SELECT 1 FROM membros WHERE id=$1 AND igreja_id=$2', [mem, ig(req)]);
      if (!ok.rows.length) continue;
      await client.query('INSERT INTO banda_membros (banda_id, funcao_id, membro_id) VALUES ($1,$2,$3)', [bandaId, f, mem]);
    }
    await client.query('COMMIT');
    res.status(201).json({ ok: true, id: bandaId });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    console.error(e); res.status(500).json({ erro: 'Erro ao salvar a banda' });
  } finally { client.release(); }
});

// Atualiza banda (nome + membros fixos por função)
router.put('/bandas/:id', async (req, res) => {
  const bandaId = Number(req.params.id);
  if (req.escopo && !podeMin(req, await minDaBanda(bandaId, ig(req)))) return negar(res);
  const { nome } = req.body;
  if (!nome || !nome.trim()) return res.status(400).json({ erro: 'Informe o nome da banda' });
  const b = await db.query('SELECT ministerio_id FROM bandas WHERE id=$1 AND igreja_id=$2', [bandaId, ig(req)]);
  if (!b.rows.length) return res.status(404).json({ erro: 'Banda não encontrada' });
  const idMin = b.rows[0].ministerio_id;
  const mapa = req.body.membros && typeof req.body.membros === 'object' ? req.body.membros : {};
  const funcOk = new Set((await db.query('SELECT id FROM funcoes WHERE ministerio_id=$1', [idMin])).rows.map((r) => r.id));
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('UPDATE bandas SET nome=$1 WHERE id=$2', [nome.trim(), bandaId]);
    await client.query('DELETE FROM banda_membros WHERE banda_id=$1', [bandaId]);
    for (const [fid, mid] of Object.entries(mapa)) {
      const f = Number(fid), mem = Number(mid);
      if (!funcOk.has(f) || !mem) continue;
      const ok = await client.query('SELECT 1 FROM membros WHERE id=$1 AND igreja_id=$2', [mem, ig(req)]);
      if (!ok.rows.length) continue;
      await client.query('INSERT INTO banda_membros (banda_id, funcao_id, membro_id) VALUES ($1,$2,$3)', [bandaId, f, mem]);
    }
    await client.query('COMMIT');
    res.json({ ok: true });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    console.error(e); res.status(500).json({ erro: 'Erro ao salvar a banda' });
  } finally { client.release(); }
});

router.delete('/bandas/:id', async (req, res) => {
  if (req.escopo && !podeMin(req, await minDaBanda(req.params.id, ig(req)))) return negar(res);
  await db.query('DELETE FROM bandas WHERE id=$1 AND igreja_id=$2', [req.params.id, ig(req)]);
  res.json({ ok: true });
});

// Aplica uma banda a um evento: escala os membros fixos nas suas funções.
// Só preenche vagas ainda vazias; nunca dá double-booking no mesmo ministério.
router.post('/eventos/:id/aplicar-banda', async (req, res) => {
  const evId = Number(req.params.id);
  const bandaId = Number(req.body.banda_id);
  const igId = ig(req);
  const ev = await db.query('SELECT 1 FROM eventos WHERE id=$1 AND igreja_id=$2', [evId, igId]);
  if (!ev.rows.length) return res.status(404).json({ erro: 'Evento não encontrado' });
  const b = await db.query('SELECT ministerio_id FROM bandas WHERE id=$1 AND igreja_id=$2', [bandaId, igId]);
  if (!b.rows.length) return res.status(404).json({ erro: 'Banda não encontrada' });
  const minId = b.rows[0].ministerio_id;
  if (!podeMin(req, minId)) return negar(res);
  const membros = await db.query('SELECT funcao_id, membro_id FROM banda_membros WHERE banda_id=$1', [bandaId]);
  let aplicados = 0, jaOcupados = 0;
  for (const m of membros.rows) {
    try {
      await db.query(
        `INSERT INTO escalas (igreja_id, evento_id, ministerio_id, membro_id, funcao_id) VALUES ($1,$2,$3,$4,$5)`,
        [igId, evId, minId, m.membro_id, m.funcao_id]
      );
      aplicados++;
    } catch (e) { if (e.code === '23505') jaOcupados++; else throw e; }
  }
  res.json({ ok: true, aplicados, jaOcupados, ministerio_id: minId });
});

// ══════════════════════════════════════════════
//  EVENTOS / CULTOS
// ══════════════════════════════════════════════

const TIPOS = ['culto', 'culto_especial', 'reuniao', 'evento'];
const norm = (t) => (TIPOS.includes(t) ? t : 'evento');

// Lista eventos DATADOS (evento | culto especial) do mês
router.get('/eventos', async (req, res) => {
  const params = [ig(req)];
  let where = `e.igreja_id=$1 AND e.culto_fixo_id IS NULL`;
  if (/^\d{4}-\d{2}$/.test(req.query.mes || '')) {
    params.push(req.query.mes + '-01');
    where += ` AND date_trunc('month', e.data) = date_trunc('month', $${params.length}::date)`;
  }
  const { rows } = await db.query(
    `SELECT e.*, to_char(e.data,'YYYY-MM-DD') AS data,
            (SELECT COUNT(*) FROM escalas s WHERE s.evento_id = e.id) AS qtd_escalados
     FROM eventos e WHERE ${where} ORDER BY e.data, e.hora`, params
  );
  res.json(rows);
});

router.post('/eventos', soPastor, async (req, res) => {
  const { titulo, tipo, data, hora, observacao } = req.body;
  if (!titulo || !titulo.trim()) return res.status(400).json({ erro: 'Informe o título' });
  if (!data) return res.status(400).json({ erro: 'Informe a data' });
  const { rows } = await db.query(
    `INSERT INTO eventos (igreja_id, titulo, tipo, data, hora, observacao)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING *, to_char(data,'YYYY-MM-DD') AS data`,
    [ig(req), titulo.trim(), norm(tipo), data, hora || '', (observacao || '').trim()]
  );
  res.status(201).json(rows[0]);
});

router.put('/eventos/:id', soPastor, async (req, res) => {
  const { titulo, tipo, data, hora, observacao } = req.body;
  if (!titulo || !titulo.trim()) return res.status(400).json({ erro: 'Informe o título' });
  if (!data) return res.status(400).json({ erro: 'Informe a data' });
  await db.query(
    `UPDATE eventos SET titulo=$1, tipo=$2, data=$3, hora=$4, observacao=$5 WHERE id=$6 AND igreja_id=$7`,
    [titulo.trim(), norm(tipo), data, hora || '', (observacao || '').trim(), req.params.id, ig(req)]
  );
  res.json({ ok: true });
});

// ── CULTOS FIXOS (regra semanal por dia da semana) ──
router.get('/cultos-fixos', async (req, res) => {
  const { rows } = await db.query(
    'SELECT * FROM cultos_fixos WHERE igreja_id=$1 AND ativo=TRUE ORDER BY dia_semana, hora', [ig(req)]
  );
  res.json(rows);
});

router.post('/cultos-fixos', soPastor, async (req, res) => {
  const { titulo, dias, hora } = req.body;
  const tipo = norm(req.body.tipo || 'culto');
  const lista = (Array.isArray(dias) ? dias : [dias]).map(Number).filter((d) => d >= 0 && d <= 6);
  if (!titulo || !titulo.trim()) return res.status(400).json({ erro: 'Informe o título' });
  if (!lista.length) return res.status(400).json({ erro: 'Selecione ao menos um dia da semana' });
  const criados = [];
  for (const d of [...new Set(lista)]) {
    const { rows } = await db.query(
      `INSERT INTO cultos_fixos (igreja_id, titulo, dia_semana, hora, tipo) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [ig(req), titulo.trim(), d, hora || '', tipo]
    );
    criados.push(rows[0]);
  }
  res.status(201).json({ ok: true, criados: criados.length, ids: criados.map((c) => c.id) });
});

router.put('/cultos-fixos/:id', soPastor, async (req, res) => {
  const { titulo, dia_semana, hora } = req.body;
  if (!titulo || !titulo.trim()) return res.status(400).json({ erro: 'Informe o título' });
  const tipo = norm(req.body.tipo || 'culto');
  await db.query(
    'UPDATE cultos_fixos SET titulo=$1, dia_semana=$2, hora=$3, tipo=$4 WHERE id=$5 AND igreja_id=$6',
    [titulo.trim(), Number(dia_semana), hora || '', tipo, req.params.id, ig(req)]
  );
  // os dias futuros já criados deste fixo acompanham o nome/tipo/horário
  await db.query(
    'UPDATE eventos SET titulo=$1, hora=$2, tipo=$3 WHERE culto_fixo_id=$4 AND igreja_id=$5 AND data >= CURRENT_DATE',
    [titulo.trim(), hora || '', tipo, req.params.id, ig(req)]
  );
  res.json({ ok: true });
});

// Duplica um culto fixo: mesmo dia/horário e as mesmas vagas (escalas NÃO são copiadas)
router.post('/cultos-fixos/:id/duplicar', soPastor, async (req, res) => {
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `INSERT INTO cultos_fixos (igreja_id, titulo, dia_semana, hora, tipo)
       SELECT igreja_id, LEFT(titulo || ' (cópia)', 120), dia_semana, hora, tipo FROM cultos_fixos
        WHERE id=$1 AND igreja_id=$2 RETURNING *`,
      [req.params.id, ig(req)]
    );
    if (!rows.length) { await client.query('ROLLBACK'); return res.status(404).json({ erro: 'Culto fixo não encontrado' }); }
    await client.query(
      `INSERT INTO evento_necessidades (igreja_id, culto_fixo_id, funcao_id, quantidade)
       SELECT igreja_id, $1, funcao_id, quantidade FROM evento_necessidades WHERE culto_fixo_id=$2 AND igreja_id=$3`,
      [rows[0].id, req.params.id, ig(req)]
    );
    await client.query('COMMIT');
    res.status(201).json({ ok: true, culto: rows[0] });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    console.error(e); res.status(500).json({ erro: 'Erro ao duplicar o culto fixo' });
  } finally { client.release(); }
});

// Excluir SÓ um dia de um evento fixo (ex.: domingo que cai no Natal). Apaga a escala daquele dia.
router.post('/cultos-fixos/:id/excecao', soPastor, async (req, res) => {
  const data = req.body.data;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data || '')) return res.status(400).json({ erro: 'Data inválida' });
  const fx = await db.query('SELECT 1 FROM cultos_fixos WHERE id=$1 AND igreja_id=$2', [req.params.id, ig(req)]);
  if (!fx.rows.length) return res.status(404).json({ erro: 'Evento fixo não encontrado' });
  await db.query('INSERT INTO culto_fixo_excecoes (culto_fixo_id, data) VALUES ($1,$2) ON CONFLICT DO NOTHING', [req.params.id, data]);
  await db.query('DELETE FROM eventos WHERE culto_fixo_id=$1 AND data=$2 AND igreja_id=$3', [req.params.id, data, ig(req)]);
  res.json({ ok: true });
});
// Dias excluídos (daqui pra frente) de um evento fixo
router.get('/cultos-fixos/:id/excecoes', async (req, res) => {
  const { rows } = await db.query(
    `SELECT to_char(x.data,'YYYY-MM-DD') AS data FROM culto_fixo_excecoes x JOIN cultos_fixos f ON f.id=x.culto_fixo_id
      WHERE x.culto_fixo_id=$1 AND f.igreja_id=$2 AND x.data >= CURRENT_DATE ORDER BY x.data`, [req.params.id, ig(req)]
  );
  res.json(rows.map((r) => r.data));
});
// Volta um dia excluído
router.delete('/cultos-fixos/:id/excecao/:data', soPastor, async (req, res) => {
  await db.query(
    `DELETE FROM culto_fixo_excecoes x USING cultos_fixos f
      WHERE x.culto_fixo_id=f.id AND f.id=$1 AND f.igreja_id=$2 AND x.data=$3`, [req.params.id, ig(req), req.params.data]
  );
  res.json({ ok: true });
});

router.delete('/cultos-fixos/:id', soPastor, async (req, res) => {
  await db.query('DELETE FROM cultos_fixos WHERE id=$1 AND igreja_id=$2', [req.params.id, ig(req)]);
  res.json({ ok: true });
});

// Materializa (ou acha) o evento concreto de uma ocorrência de culto fixo, p/ montar escala
router.post('/ocorrencia', async (req, res) => {
  const { culto_fixo_id, data } = req.body;
  if (!culto_fixo_id || !/^\d{4}-\d{2}-\d{2}$/.test(data || '')) return res.status(400).json({ erro: 'Dados inválidos' });
  const fx = await db.query('SELECT * FROM cultos_fixos WHERE id=$1 AND igreja_id=$2', [culto_fixo_id, ig(req)]);
  if (!fx.rows.length) return res.status(404).json({ erro: 'Culto fixo não encontrado' });
  const ex = await db.query('SELECT 1 FROM culto_fixo_excecoes WHERE culto_fixo_id=$1 AND data=$2', [culto_fixo_id, data]);
  if (ex.rows.length) return res.status(400).json({ erro: 'Este dia foi excluído do calendário.' });
  const ja = await db.query(
    'SELECT id FROM eventos WHERE igreja_id=$1 AND culto_fixo_id=$2 AND data=$3', [ig(req), culto_fixo_id, data]
  );
  if (ja.rows.length) return res.json({ id: ja.rows[0].id });
  const f = fx.rows[0];
  const { rows } = await db.query(
    `INSERT INTO eventos (igreja_id, titulo, tipo, data, hora, culto_fixo_id)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [ig(req), f.titulo, f.tipo || 'culto', data, f.hora, culto_fixo_id]
  );
  res.json({ id: rows[0].id });
});

router.delete('/eventos/:id', soPastor, async (req, res) => {
  // ?serie=1 remove todos os cultos da mesma série semanal
  if (req.query.serie === '1') {
    const r = await db.query(
      `DELETE FROM eventos WHERE igreja_id=$1
         AND serie_id = (SELECT serie_id FROM eventos WHERE id=$2 AND igreja_id=$1)
         AND serie_id IS NOT NULL`,
      [ig(req), req.params.id]
    );
    if (r.rowCount) return res.json({ ok: true, removidos: r.rowCount });
  }
  await db.query('DELETE FROM eventos WHERE id=$1 AND igreja_id=$2', [req.params.id, ig(req)]);
  res.json({ ok: true, removidos: 1 });
});

// Escala de um evento: ministérios (que têm membros) + quem está escalado
router.get('/eventos/:id/escala', async (req, res) => {
  const evId = req.params.id;
  const ev = await db.query(
    `SELECT *, to_char(data,'YYYY-MM-DD') AS data FROM eventos WHERE id=$1 AND igreja_id=$2`,
    [evId, ig(req)]
  );
  if (!ev.rows.length) return res.status(404).json({ erro: 'Evento não encontrado' });

  const sc = req.escopo;   // líder: só os ministérios dele
  const mins = await db.query('SELECT * FROM ministerios WHERE igreja_id=$1 AND ativo=TRUE AND ($2::int[] IS NULL OR id = ANY($2)) ORDER BY nome', [ig(req), sc]);
  const esc = await db.query(
    `SELECT s.id, s.ministerio_id, s.membro_id, s.funcao_id, me.nome AS membro_nome, f.nome AS funcao_nome, f.casal, s.auto,
            CASE WHEN s.nao_vai_em IS NOT NULL THEN 'nao_vai' WHEN s.confirmado_em IS NOT NULL THEN 'confirmado' ELSE '' END AS presenca
     FROM escalas s JOIN membros me ON me.id = s.membro_id LEFT JOIN funcoes f ON f.id = s.funcao_id
     WHERE s.evento_id=$1 AND ($2::int[] IS NULL OR s.ministerio_id = ANY($2)) ORDER BY me.nome`, [evId, sc]
  );
  // necessidades: do molde do culto fixo (se for ocorrência) ou do próprio evento
  const nec = await db.query(
    `SELECT n.funcao_id, n.quantidade, f.nome AS funcao, f.casal, mi.id AS ministerio_id, mi.nome AS ministerio, mi.cor
     FROM evento_necessidades n JOIN funcoes f ON f.id=n.funcao_id JOIN ministerios mi ON mi.id=f.ministerio_id
     WHERE n.igreja_id=$1 AND ( n.evento_id=$2 OR (n.culto_fixo_id=$3 AND $3 IS NOT NULL) )
       AND ($4::int[] IS NULL OR mi.id = ANY($4))
     ORDER BY mi.nome, f.nome`, [ig(req), evId, ev.rows[0].culto_fixo_id, sc]
  );
  // disponibilidade marcada pelos membros para a data deste evento (Fase 3)
  const disp = { rows: [...(await disponiveisEm(ig(req), ev.rows[0].data, ev.rows[0].hora || ''))].map((id) => ({ membro_id: id })) };
  // para o líder remanejar: quem pode entrar em cada função, quantos cultos já serve no mês (todos os ministérios)
  // e onde já está servindo neste mesmo dia
  const e0 = ev.rows[0];
  const [mIni, mFim] = intervaloMes(e0.data.slice(0, 7));
  const minIds = [...new Set(nec.rows.map((n) => n.ministerio_id))];
  const pessoas = minIds.length ? (await db.query(
    `SELECT me.id, me.nome, me.conjuge_id, c.nome AS conjuge_nome,
            COALESCE(array_agg(DISTINCT mf.funcao_id) FILTER (WHERE mf.funcao_id IS NOT NULL), '{}') AS funcoes,
            array_agg(DISTINCT mm.ministerio_id) AS ministerios,
            (me.bloq_ate IS NOT NULL AND $3::date BETWEEN me.bloq_de AND me.bloq_ate) AS bloqueado
       FROM ministerio_membros mm JOIN membros me ON me.id=mm.membro_id
       LEFT JOIN membros c ON c.id=me.conjuge_id
       LEFT JOIN membro_funcoes mf ON mf.membro_id=me.id
      WHERE mm.ministerio_id = ANY($1) AND me.igreja_id=$2 AND me.ativo=TRUE
      GROUP BY me.id, c.nome ORDER BY me.nome`, [minIds, ig(req), e0.data])).rows : [];
  const qtdMes = {};
  (await db.query(
    `SELECT s.membro_id, COUNT(DISTINCT s.evento_id)::int AS n FROM escalas s JOIN eventos e ON e.id=s.evento_id
      WHERE e.igreja_id=$1 AND e.data BETWEEN $2 AND $3 GROUP BY s.membro_id`, [ig(req), mIni, mFim])).rows
    .forEach((r) => (qtdMes[r.membro_id] = r.n));
  const noDia = {};
  (await db.query(
    `SELECT s.id, s.membro_id, s.evento_id, e.titulo, e.hora, mi.nome AS ministerio FROM escalas s
       JOIN eventos e ON e.id=s.evento_id JOIN ministerios mi ON mi.id=s.ministerio_id
      WHERE e.igreja_id=$1 AND e.data=$2`, [ig(req), e0.data])).rows
    .forEach((r) => (noDia[r.membro_id] = noDia[r.membro_id] || []).push(r));
  res.json({
    evento: e0, ministerios: mins.rows, escala: esc.rows, necessidades: nec.rows,
    disponiveis: disp.rows.map((r) => r.membro_id),
    pessoas, qtd_mes: qtdMes, no_dia: noDia,
  });
});

// Trocar quem está numa vaga (o líder remaneja). Função de casal: troca o casal todo.
// Se a pessoa nova já serve em outro lugar neste dia, avisa (409) e só troca com forcar=true.
router.put('/escala/:id', async (req, res) => {
  const igId = ig(req), novo = Number(req.body.membro_id);
  const r = (await db.query(
    `SELECT s.*, to_char(e.data,'YYYY-MM-DD') AS data, f.casal, me.conjuge_id AS conj_antigo
       FROM escalas s JOIN eventos e ON e.id=s.evento_id LEFT JOIN funcoes f ON f.id=s.funcao_id
       JOIN membros me ON me.id=s.membro_id WHERE s.id=$1 AND s.igreja_id=$2`, [req.params.id, igId])).rows[0];
  if (!r) return res.status(404).json({ erro: 'Escala não encontrada' });
  if (!podeMin(req, r.ministerio_id)) return negar(res);
  const m = (await db.query(
    `SELECT me.id, me.nome, me.conjuge_id, c.nome AS conjuge_nome,
            (me.bloq_ate IS NOT NULL AND $3::date BETWEEN me.bloq_de AND me.bloq_ate) AS bloqueado
       FROM membros me LEFT JOIN membros c ON c.id=me.conjuge_id
      WHERE me.id=$1 AND me.igreja_id=$2`, [novo, igId, r.data])).rows[0];
  if (!m) return res.status(400).json({ erro: 'Pessoa não encontrada' });
  if (m.bloqueado) return res.status(400).json({ erro: `${m.nome} está bloqueado(a) para escalas nesta data.` });
  const casal = r.casal === true;
  if (casal && !m.conjuge_id) return res.status(400).json({ erro: 'Esta função é de casal e esta pessoa está sem cônjuge definido.' });
  const saem = [r.membro_id, casal ? r.conj_antigo : null].filter(Boolean);
  const entram = [m.id, casal ? m.conjuge_id : null].filter(Boolean);
  const conflitos = (await db.query(
    `SELECT me.nome, e.titulo, e.hora, mi.nome AS ministerio FROM escalas s JOIN eventos e ON e.id=s.evento_id
       JOIN ministerios mi ON mi.id=s.ministerio_id JOIN membros me ON me.id=s.membro_id
      WHERE e.igreja_id=$1 AND e.data=$2 AND s.membro_id = ANY($3)
        AND NOT (s.evento_id=$4 AND s.ministerio_id=$5 AND s.membro_id = ANY($6))`,
    [igId, r.data, entram, r.evento_id, r.ministerio_id, saem])).rows;
  if (conflitos.length && !req.body.forcar) return res.status(409).json({ conflito: true, conflitos });
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const LIMPA = 'auto=FALSE, confirmado_em=NULL, nao_vai_em=NULL, nao_vai_motivo=NULL';
    await client.query(`UPDATE escalas SET membro_id=$1, ${LIMPA} WHERE id=$2`, [m.id, r.id]);
    if (casal) {
      const up = await client.query(
        `UPDATE escalas SET membro_id=$1, ${LIMPA} WHERE evento_id=$2 AND ministerio_id=$3 AND funcao_id=$4 AND membro_id=$5`,
        [m.conjuge_id, r.evento_id, r.ministerio_id, r.funcao_id, r.conj_antigo]);
      if (!up.rowCount) await client.query(
        `INSERT INTO escalas (igreja_id, evento_id, ministerio_id, membro_id, funcao_id) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
        [igId, r.evento_id, r.ministerio_id, m.conjuge_id, r.funcao_id]);
    }
    await client.query(`UPDATE escala_trocas SET status='cancelada' WHERE escala_id=$1 AND status='aberta'`, [r.id]);
    await client.query('COMMIT');
    res.json({ ok: true });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    if (e.code === '23505') return res.status(409).json({ erro: 'Esta pessoa já está nesta escala.' });
    console.error(e); res.status(500).json({ erro: 'Erro ao trocar' });
  } finally { client.release(); }
});

// ══════════════════════════════════════════════
//  ESCALAÇÃO
// ══════════════════════════════════════════════
router.post('/escala', async (req, res) => {
  const { evento_id, ministerio_id, membro_id, funcao_id } = req.body;
  if (!evento_id || !ministerio_id || !membro_id)
    return res.status(400).json({ erro: 'Dados incompletos' });
  const igId = ig(req);
  const ok = await db.query(
    `SELECT (SELECT 1 FROM eventos WHERE id=$1 AND igreja_id=$4) AS e,
            (SELECT 1 FROM ministerios WHERE id=$2 AND igreja_id=$4) AS m,
            (SELECT conjuge_id FROM membros WHERE id=$3 AND igreja_id=$4) AS conj`,
    [evento_id, ministerio_id, membro_id, igId]
  );
  const v = ok.rows[0];
  if (!v || v.e == null || v.m == null) return res.status(400).json({ erro: 'Registro inválido' });
  if (!podeMin(req, ministerio_id)) return negar(res);

  // a função é casal?
  let casal = false, fid = funcao_id ? Number(funcao_id) : null;
  if (fid) {
    const f = await db.query('SELECT casal FROM funcoes WHERE id=$1 AND ministerio_id=$2 AND igreja_id=$3', [fid, ministerio_id, igId]);
    if (!f.rows.length) fid = null; else casal = f.rows[0].casal === true;
  }

  const inserir = async (mid) => {
    try {
      const { rows } = await db.query(
        `INSERT INTO escalas (igreja_id, evento_id, ministerio_id, membro_id, funcao_id) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [igId, evento_id, ministerio_id, mid, fid]
      );
      return rows[0].id;
    } catch (e) { if (e.code === '23505') return null; throw e; }
  };

  const bq = (await db.query(
    `SELECT to_char(me.bloq_ate,'DD/MM') AS ate FROM membros me, eventos e
      WHERE me.id=$1 AND e.id=$2 AND me.bloq_ate IS NOT NULL AND e.data BETWEEN me.bloq_de AND me.bloq_ate`, [membro_id, evento_id])).rows[0];
  if (bq) return res.status(400).json({ erro: `Esta pessoa está bloqueada para escalas até ${bq.ate}.` });
  if (!req.body.forcar) {
    const entram = [Number(membro_id), casal && v.conj ? v.conj : null].filter(Boolean);
    const conflitos = (await db.query(
      `SELECT me.nome, e2.titulo, e2.hora, mi.nome AS ministerio FROM escalas s JOIN eventos e2 ON e2.id=s.evento_id
         JOIN eventos e ON e.id=$2 JOIN ministerios mi ON mi.id=s.ministerio_id JOIN membros me ON me.id=s.membro_id
        WHERE e2.igreja_id=$1 AND e2.data=e.data AND s.membro_id = ANY($3)`, [igId, evento_id, entram])).rows;
    if (conflitos.length) return res.status(409).json({ conflito: true, conflitos });
  }

  try {
    const id = await inserir(membro_id);
    if (id === null) return res.status(409).json({ erro: 'Esta pessoa já está escalada neste ministério.' });
    let aviso = null;
    if (casal) {
      if (v.conj) await inserir(v.conj);         // escala o cônjuge junto
      else aviso = 'sem_conjuge';                // função de casal, mas sem cônjuge definido
    }
    res.status(201).json({ ok: true, id, aviso });
  } catch (e) { console.error(e); res.status(500).json({ erro: 'Erro ao escalar' }); }
});

router.delete('/escala/:id', async (req, res) => {
  const igId = ig(req);
  const r = await db.query(
    `SELECT s.evento_id, s.funcao_id, s.membro_id, s.ministerio_id, f.casal, me.conjuge_id
     FROM escalas s LEFT JOIN funcoes f ON f.id=s.funcao_id JOIN membros me ON me.id=s.membro_id
     WHERE s.id=$1 AND s.igreja_id=$2`, [req.params.id, igId]
  );
  if (r.rows[0] && !podeMin(req, r.rows[0].ministerio_id)) return negar(res);
  await db.query('DELETE FROM escalas WHERE id=$1 AND igreja_id=$2', [req.params.id, igId]);
  // função de casal: remove o cônjuge da mesma função/evento também
  const row = r.rows[0];
  if (row && row.casal && row.conjuge_id && row.funcao_id) {
    await db.query('DELETE FROM escalas WHERE igreja_id=$1 AND evento_id=$2 AND funcao_id=$3 AND membro_id=$4',
      [igId, row.evento_id, row.funcao_id, row.conjuge_id]);
  }
  res.json({ ok: true });
});

// ══════════════════════════════════════════════
//  CALENDÁRIO — eventos do mês com escala agrupada por ministério
// ══════════════════════════════════════════════
router.get('/calendario', async (req, res) => {
  const igId = ig(req);
  const mes = mesValido(req.query.mes) ? req.query.mes : new Date().toISOString().slice(0, 7);
  const [ini, fim] = intervaloMes(mes);
  const occs = await ocorrencias(igId, ini, fim);
  const ids = occs.filter((o) => o.id).map((o) => o.id);
  const esc = ids.length ? (await db.query(
    `SELECT s.evento_id, mi.nome AS ministerio, mi.cor, me.nome AS membro,
            CASE WHEN s.nao_vai_em IS NOT NULL THEN 'nao_vai' WHEN s.confirmado_em IS NOT NULL THEN 'confirmado' ELSE '' END AS presenca,
            s.nao_vai_motivo AS motivo
       FROM escalas s JOIN ministerios mi ON mi.id=s.ministerio_id JOIN membros me ON me.id=s.membro_id
      WHERE s.evento_id = ANY($1) ORDER BY mi.nome, me.nome`, [ids]
  )).rows : [];
  const porEv = {};
  esc.forEach((r) => (porEv[r.evento_id] = porEv[r.evento_id] || []).push({ ministerio: r.ministerio, cor: r.cor, membro: r.membro, presenca: r.presenca, motivo: r.motivo }));
  const st = await db.query('SELECT status FROM escala_meses WHERE igreja_id=$1 AND mes=$2', [igId, mes]);
  res.json({ mes, status: st.rows[0] ? st.rows[0].status : null, eventos: occs.map((o) => ({ ...o, escalados: o.id ? porEv[o.id] || [] : [] })) });
});

// ══════════════════════════════════════════════
//  MEMBROS — quem está em algum ministério + próximas escalas
// ══════════════════════════════════════════════
router.get('/membros', async (req, res) => {
  const igId = ig(req);
  // membros que estão em >= 1 ministério
  const membros = await db.query(
    `SELECT DISTINCT me.id, me.nome, me.telefone, me.cadastro_pendente,
            EXISTS (SELECT 1 FROM usuarios u WHERE u.membro_id = me.id AND u.ativo) AS tem_acesso
     FROM membros me JOIN ministerio_membros mm ON mm.membro_id = me.id
     JOIN ministerios mi ON mi.id = mm.ministerio_id
     WHERE me.igreja_id=$1 AND ($2::int[] IS NULL OR mi.id = ANY($2)) ORDER BY me.nome`, [igId, req.escopo]
  );
  // ministérios de cada um
  const mins = await db.query(
    `SELECT mm.membro_id, mi.id, mi.nome, mi.cor, mm.lider
     FROM ministerio_membros mm JOIN ministerios mi ON mi.id = mm.ministerio_id
     WHERE mi.igreja_id=$1 AND ($2::int[] IS NULL OR mi.id = ANY($2)) ORDER BY mi.nome`, [igId, req.escopo]
  );
  // próximas escalas (de hoje em diante)
  const prox = await db.query(
    `SELECT s.membro_id, to_char(e.data,'YYYY-MM-DD') AS data, e.titulo, e.hora, mi.nome AS ministerio, mi.cor
     FROM escalas s JOIN eventos e ON e.id = s.evento_id JOIN ministerios mi ON mi.id = s.ministerio_id
     WHERE s.igreja_id=$1 AND e.data >= CURRENT_DATE
     ORDER BY e.data, e.hora`, [igId]
  );
  // funções de cada um
  const fun = await db.query(
    `SELECT mf.membro_id, f.nome, f.ministerio_id FROM membro_funcoes mf JOIN funcoes f ON f.id = mf.funcao_id
     WHERE f.igreja_id=$1 AND f.ativo ORDER BY f.nome`, [igId]
  );
  const porMembro = {};
  membros.rows.forEach((m) => (porMembro[m.id] = { ...m, ministerios: [], funcoes: [], proximas: [] }));
  fun.rows.forEach((r) => porMembro[r.membro_id]?.funcoes.push({ nome: r.nome, ministerio_id: r.ministerio_id }));
  mins.rows.forEach((r) => porMembro[r.membro_id]?.ministerios.push({ id: r.id, nome: r.nome, cor: r.cor, lider: r.lider }));
  prox.rows.forEach((r) => porMembro[r.membro_id]?.proximas.push(r));
  res.json(Object.values(porMembro));
});

// ── Pré-cadastro: o líder cria a pessoa com nome + telefone e manda o link pra ela completar ──
const somenteDigitos = (t) => String(t || '').replace(/\D/g, '');
router.post('/membros/pre-cadastro', async (req, res) => {
  const igId = ig(req);
  const nome = String(req.body.nome || '').trim();
  const telefone = String(req.body.telefone || '').trim();
  if (!nome) return res.status(400).json({ erro: 'Informe o nome' });
  if (somenteDigitos(telefone).length < 10) return res.status(400).json({ erro: 'Informe o telefone com DDD' });
  if (req.escopo && !podeMin(req, req.body.ministerio_id)) return negar(res);
  const dup = await db.query(
    `SELECT id, nome FROM membros WHERE igreja_id=$1 AND regexp_replace(coalesce(telefone,''),'\\D','','g') = $2 LIMIT 1`,
    [igId, somenteDigitos(telefone)]
  );
  if (dup.rows.length) return res.status(409).json({ erro: `Este telefone já é de ${dup.rows[0].nome}. Busque por esse nome.`, membro_id: dup.rows[0].id });
  const token = crypto.randomBytes(16).toString('hex');
  const { rows } = await db.query(
    `INSERT INTO membros (igreja_id, nome, telefone, origem, cadastro_pendente, cadastro_token)
     VALUES ($1,$2,$3,'pre_cadastro',TRUE,$4) RETURNING id, nome, telefone, cadastro_pendente`,
    [igId, nome, telefone, token]
  );
  const minId = Number(req.body.ministerio_id);
  if (minId) {
    const okMin = await db.query('SELECT 1 FROM ministerios WHERE id=$1 AND igreja_id=$2', [minId, igId]);
    if (okMin.rows.length) await db.query('INSERT INTO ministerio_membros (ministerio_id, membro_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [minId, rows[0].id]);
  }
  res.status(201).json({ ...rows[0], token });
});
// Link pra pessoa completar o cadastro (só enquanto estiver pendente)
router.post('/membros/:id/link-cadastro', async (req, res) => {
  if (!(await podeMembro(req, req.params.id))) return negar(res);
  const m = await db.query('SELECT cadastro_pendente, cadastro_token FROM membros WHERE id=$1 AND igreja_id=$2', [req.params.id, ig(req)]);
  if (!m.rows.length) return res.status(404).json({ erro: 'Membro não encontrado' });
  if (!m.rows[0].cadastro_pendente) return res.status(400).json({ erro: 'Esta pessoa já completou o cadastro.' });
  let token = m.rows[0].cadastro_token;
  if (!token) { token = crypto.randomBytes(16).toString('hex'); await db.query('UPDATE membros SET cadastro_token=$1 WHERE id=$2', [token, req.params.id]); }
  res.json({ token });
});

// ── Token público do membro (link de disponibilidade) ──
router.post('/membros/:id/token', async (req, res) => {
  const id = Number(req.params.id);
  if (!(await podeMembro(req, id))) return negar(res);
  const m = await db.query('SELECT escala_token FROM membros WHERE id=$1 AND igreja_id=$2', [id, ig(req)]);
  if (!m.rows.length) return res.status(404).json({ erro: 'Membro não encontrado' });
  let token = m.rows[0].escala_token;
  if (!token) {
    token = crypto.randomBytes(16).toString('hex');
    await db.query('UPDATE membros SET escala_token=$1 WHERE id=$2', [token, id]);
  }
  res.json({ token });
});

// ══════════════════════════════════════════════
//  GERADOR AUTOMÁTICO DE ESCALA (Fase 3)
//  Preenche as vagas ainda abertas de um evento distribuindo o mais uniforme
//  possível: respeita função, disponibilidade marcada, casais, bandas já
//  aplicadas e não repete a mesma pessoa no mesmo dia.
// ══════════════════════════════════════════════
router.post('/eventos/:id/gerar', async (req, res) => {
  const evId = Number(req.params.id);
  const igId = ig(req);
  const ev = await db.query(
    `SELECT to_char(data,'YYYY-MM-DD') AS data, hora, culto_fixo_id FROM eventos WHERE id=$1 AND igreja_id=$2`, [evId, igId]
  );
  if (!ev.rows.length) return res.status(404).json({ erro: 'Evento não encontrado' });
  const data = ev.rows[0].data, fixoId = ev.rows[0].culto_fixo_id, horaEv = ev.rows[0].hora || '';

  // vagas (necessidades) deste evento (próprias ou do molde do culto fixo)
  const nec = await db.query(
    `SELECT n.funcao_id, n.quantidade, f.nome AS funcao, f.casal, f.ministerio_id
       FROM evento_necessidades n JOIN funcoes f ON f.id=n.funcao_id
      WHERE n.igreja_id=$1 AND ( n.evento_id=$2 OR (n.culto_fixo_id=$3 AND $3 IS NOT NULL) )
        AND ($4::int[] IS NULL OR f.ministerio_id = ANY($4))`,
    [igId, evId, fixoId, req.escopo]
  );
  if (!nec.rows.length) return res.status(400).json({ erro: 'Defina as vagas deste culto/evento antes de gerar.' });

  // quem já está escalado neste evento (por função) — não mexemos no que já existe
  const jaEv = await db.query('SELECT ministerio_id, membro_id, funcao_id FROM escalas WHERE evento_id=$1', [evId]);
  const contaFunc = {};                       // funcao_id -> qtde já escalada
  const ocupadoDia = new Set();               // membros já comprometidos no dia (qualquer evento)
  jaEv.rows.forEach((s) => { contaFunc[s.funcao_id] = (contaFunc[s.funcao_id] || 0) + 1; });
  const mesmoDia = await db.query(
    `SELECT DISTINCT s.membro_id FROM escalas s JOIN eventos e ON e.id=s.evento_id
      WHERE e.igreja_id=$1 AND e.data=$2`, [igId, data]
  );
  mesmoDia.rows.forEach((r) => ocupadoDia.add(r.membro_id));

  // disponibilidade marcada para a data
  const disp = await disponiveisEm(igId, data, horaEv);

  const bloqEv = await bloqueiosNoPeriodo(igId, data, data);
  // carga histórica (quantas vezes cada membro já foi escalado) p/ distribuir uniforme
  const carga = {};
  (await db.query('SELECT membro_id, COUNT(*)::int AS n FROM escalas WHERE igreja_id=$1 GROUP BY membro_id', [igId]))
    .rows.forEach((r) => (carga[r.membro_id] = r.n));

  // membros aptos por função (do ministério e que têm a função), com cônjuge
  const aptosPorFunc = {};
  for (const n of nec.rows) {
    const r = await db.query(
      `SELECT me.id, me.nome, me.conjuge_id
         FROM ministerio_membros mm JOIN membros me ON me.id=mm.membro_id
         JOIN membro_funcoes mf ON mf.membro_id=me.id
        WHERE mm.ministerio_id=$1 AND mf.funcao_id=$2 AND me.igreja_id=$3`,
      [n.ministerio_id, n.funcao_id, igId]
    );
    aptosPorFunc[n.funcao_id] = r.rows;
  }

  const inserir = async (mid, minId, fid) => {
    try {
      await db.query('INSERT INTO escalas (igreja_id, evento_id, ministerio_id, membro_id, funcao_id) VALUES ($1,$2,$3,$4,$5)',
        [igId, evId, minId, mid, fid]);
      return true;
    } catch (e) { if (e.code === '23505') return false; throw e; }
  };

  let add = 0, semGente = [];
  // ordena por vagas mais restritas primeiro (menos aptos) p/ não "gastar" pessoas versáteis
  const ordem = [...nec.rows].sort((a, b) => (aptosPorFunc[a.funcao_id].length) - (aptosPorFunc[b.funcao_id].length));

  for (const n of ordem) {
    const alvo = n.quantidade * (n.casal ? 2 : 1);
    let faltam = alvo - (contaFunc[n.funcao_id] || 0);
    if (faltam <= 0) continue;

    // candidatos: disponíveis, não ocupados no dia; casal precisa ter cônjuge
    let cand = aptosPorFunc[n.funcao_id].filter((c) =>
      disp.has(c.id) && !ocupadoDia.has(c.id) && !bloqueadoEm(bloqEv, c.id, data)
      && (!n.casal || (c.conjuge_id && !bloqueadoEm(bloqEv, c.conjuge_id, data))));
    // cônjuge já escalado neste culto (em outro ministério) primeiro; depois os menos carregados; desempate aleatório leve
    const noCulto = new Set(jaEv.rows.map((s) => s.membro_id));
    const jt = (c) => (!n.casal && c.conjuge_id && noCulto.has(c.conjuge_id) ? 0 : 1);
    cand.sort((a, b) => jt(a) - jt(b) || (carga[a.id] || 0) - (carga[b.id] || 0) || (a.id % 7) - (b.id % 7));

    for (const c of cand) {
      if (faltam <= 0) break;
      if (ocupadoDia.has(c.id)) continue;
      if (n.casal) {
        if (ocupadoDia.has(c.conjuge_id)) continue;
        const okA = await inserir(c.id, n.ministerio_id, n.funcao_id);
        if (!okA) continue;
        await inserir(c.conjuge_id, n.ministerio_id, n.funcao_id);
        ocupadoDia.add(c.id); ocupadoDia.add(c.conjuge_id);
        carga[c.id] = (carga[c.id] || 0) + 1; carga[c.conjuge_id] = (carga[c.conjuge_id] || 0) + 1;
        add += 2; faltam -= 2;
      } else {
        const ok = await inserir(c.id, n.ministerio_id, n.funcao_id);
        if (!ok) continue;
        jaEv.rows.push({ membro_id: c.id });
        ocupadoDia.add(c.id); carga[c.id] = (carga[c.id] || 0) + 1;
        add += 1; faltam -= 1;
      }
    }
    if (faltam > 0) semGente.push({ funcao: n.funcao, faltam });
  }

  res.json({ ok: true, escalados: add, faltando: semGente });
});

// ══════════════════════════════════════════════
//  ESCALAR O MÊS
//  1) pastor libera o mês → 2) cada pessoa marca os dias que pode →
//  3) quando todos responderam, o líder gera a escala do mês inteiro,
//     equilibrando quantas vezes cada um serve (somando todos os ministérios).
// ══════════════════════════════════════════════
const podeLiberar = (u) => u.super_admin || u.papel === 'admin' || u.papel === 'pastor';

// Dados do mês: ocorrências do mês, quem precisa responder, e a escala (se já gerada)
// escopo = ministérios do líder (null = todos). Com escopo, só as vagas e as pessoas desses ministérios.
async function dadosDoMes(igId, mes, escopo) {
  const [ini, fim] = intervaloMes(mes);
  const st = (await db.query('SELECT * FROM escala_meses WHERE igreja_id=$1 AND mes=$2', [igId, mes])).rows[0] || null;
  let occs = await anexarNecessidades(igId, await ocorrencias(igId, ini, fim));
  if (escopo) {
    occs.forEach((o) => (o.nec = o.nec.filter((n) => escopo.includes(n.ministerio_id))));
    occs = occs.filter((o) => o.nec.length);
  }
  const minIds = [...new Set(occs.flatMap((o) => o.nec.map((n) => n.ministerio_id)))];
  // pessoas dos ministérios que vão atuar no mês
  const pessoas = minIds.length ? (await db.query(
    `SELECT me.id, me.nome, me.telefone, me.conjuge_id, me.cadastro_pendente,
            json_agg(json_build_object('id', mi.id, 'nome', mi.nome, 'cor', mi.cor) ORDER BY mi.nome) AS ministerios
       FROM ministerio_membros mm JOIN membros me ON me.id=mm.membro_id JOIN ministerios mi ON mi.id=mm.ministerio_id
      WHERE mi.igreja_id=$1 AND mi.id = ANY($2) AND me.ativo=TRUE
      GROUP BY me.id ORDER BY me.nome`, [igId, minIds]
  )).rows : [];
  const resp = {};
  (await db.query('SELECT membro_id, pelo_lider FROM disponibilidade_respostas WHERE igreja_id=$1 AND mes=$2', [igId, mes]))
    .rows.forEach((r) => (resp[r.membro_id] = r));
  const modo = (st && st.modo) || await modoDoMes(igId, mes);
  const dias = {};      // dias em que a pessoa PODE (é o que o gerador usa)
  const marcas = {};    // o que a pessoa marcou (pode ou não pode, conforme o modo) — para mostrar ao líder
  // cada item: 'AAAA-MM-DD' (o dia todo) ou 'AAAA-MM-DD HH:MM' (só aquele culto)
  const tabela = modo === 'nao_pode' ? 'indisponibilidades' : 'disponibilidades';
  (await db.query(`SELECT membro_id, to_char(data,'YYYY-MM-DD') AS data, hora FROM ${tabela} WHERE igreja_id=$1 AND data BETWEEN $2 AND $3`, [igId, ini, fim]))
    .rows.forEach((r) => (marcas[r.membro_id] = marcas[r.membro_id] || []).push(r.hora ? r.data + ' ' + r.hora : r.data));
  if (modo === 'pode') Object.assign(dias, marcas);
  else {
    // não pode: respondeu → todos os cultos do mês menos os que marcou (o líder marcou "não vai servir" → nenhum)
    const chave = (o) => (o.hora ? o.data + ' ' + o.hora : o.data);
    pessoas.filter((p) => resp[p.id]).forEach((p) => {
      if (resp[p.id].pelo_lider) { dias[p.id] = []; return; }
      const nao = new Set(marcas[p.id] || []);
      dias[p.id] = occs.filter((o) => !nao.has(o.data) && !(o.hora && nao.has(o.data + ' ' + o.hora))).map(chave);
    });
  }
  const bloq = await bloqueiosNoPeriodo(igId, ini, fim);
  // bloqueado o mês inteiro: não precisa escolher datas (não trava a geração)
  const bloqMes = (mid) => !!bloq[mid] && bloq[mid][0] <= ini && bloq[mid][1] >= fim;
  return { st, occs, pessoas, resp, dias, marcas, modo, ini, fim, bloq, bloqMes };
}

router.get('/meses/:mes', async (req, res) => {
  await abrirMesAuto(ig(req));
  const igId = ig(req), mes = req.params.mes;
  if (!mesValido(mes)) return res.status(400).json({ erro: 'Mês inválido' });
  await gerarAutoSeCompleto(igId, mes);   // rede de segurança: se já está tudo respondido, gera agora
  const { st, occs, pessoas, resp, marcas, modo, bloqMes } = await dadosDoMes(igId, mes, req.escopo);
  const motivos = {};
  if (pessoas.length) (await db.query(
    `SELECT id, to_char(bloq_de,'YYYY-MM-DD') AS de, to_char(bloq_ate,'YYYY-MM-DD') AS ate, bloq_motivo AS motivo, bloq_por AS por
       FROM membros WHERE id = ANY($1) AND bloq_ate >= CURRENT_DATE`, [pessoas.map((p) => p.id)])).rows.forEach((r) => (motivos[r.id] = r));
  // escala atual das ocorrências já criadas
  const ids = occs.filter((o) => o.id).map((o) => o.id);
  const esc = ids.length ? (await db.query(
    `SELECT s.evento_id, s.funcao_id, s.membro_id, s.auto, me.nome AS membro
       FROM escalas s JOIN membros me ON me.id=s.membro_id WHERE s.evento_id = ANY($1) ORDER BY me.nome`, [ids]
  )).rows : [];
  const qtdNoMes = {};
  esc.forEach((r) => (qtdNoMes[r.membro_id] = (qtdNoMes[r.membro_id] || 0) + 1));
  // líder: a parte dele conta como "escalada" quando já gerou a escala dos ministérios dele
  let status = st ? st.status : 'fechado';
  if (req.escopo && status === 'aberto') {
    const [ini, fim] = intervaloMes(mes);
    const g = await db.query(
      `SELECT 1 FROM escalas s JOIN eventos e ON e.id=s.evento_id
        WHERE e.igreja_id=$1 AND e.data BETWEEN $2 AND $3 AND s.auto AND s.ministerio_id = ANY($4) LIMIT 1`, [igId, ini, fim, req.escopo]);
    if (g.rows.length) status = 'escalado';
  }
  // andamento da igreja toda (o líder espera os outros ministérios antes da escala sair)
  let geral = null;
  {
    const g = req.escopo ? await dadosDoMes(igId, mes, null) : { pessoas, resp, bloqMes };
    const at = g.pessoas.filter((p) => !g.bloqMes(p.id));
    const porMin = {};
    at.forEach((p) => p.ministerios.forEach((mi) => {
      const x = porMin[mi.id] = porMin[mi.id] || { id: mi.id, nome: mi.nome, cor: mi.cor, t: 0, r: 0 };
      x.t++; if (g.resp[p.id]) x.r++;
    }));
    geral = { total: at.length, resp: at.filter((p) => g.resp[p.id]).length,
      ministerios: Object.values(porMin).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')) };
  }
  res.json({
    mes, status, geral, gerado_em_geral: st ? st.gerado_em : null, status_geral: st ? st.status : 'fechado', prazo: prazoDoMes(mes), modo,
    liberado_por: st ? st.liberado_por : '', liberado_em: st ? st.liberado_em : null, gerado_em: st ? st.gerado_em : null,
    pode_liberar: podeLiberar(req.session.usuario),
    lider: !!req.escopo,
    ocorrencias: occs.map((o) => ({
      id: o.id, fixo_id: o.fixo_id, titulo: o.titulo, tipo: o.tipo, hora: o.hora, data: o.data,
      vagas: o.nec.map((n) => ({ funcao_id: n.funcao_id, funcao: n.funcao, casal: n.casal, quantidade: n.quantidade,
        ministerio_id: n.ministerio_id, ministerio: n.ministerio, cor: n.cor,
        pessoas: esc.filter((s) => s.evento_id === o.id && s.funcao_id === n.funcao_id).map((s) => s.membro) })),
    })),
    pessoas: pessoas.map((p) => ({
      id: p.id, nome: p.nome, telefone: p.telefone, ministerios: p.ministerios, cadastro_pendente: p.cadastro_pendente,
      respondeu: !!resp[p.id], pelo_lider: !!(resp[p.id] && resp[p.id].pelo_lider),
      dias: new Set((marcas[p.id] || []).map((d) => d.slice(0, 10))).size, datas: (marcas[p.id] || []).sort(), escalas: qtdNoMes[p.id] || 0,
      bloqueio: motivos[p.id] || null, bloqueado_mes: bloqMes(p.id),
    })),
  });
});

router.post('/meses/:mes/liberar', soPastor, async (req, res) => {
  const u = req.session.usuario, mes = req.params.mes;
  if (!mesValido(mes)) return res.status(400).json({ erro: 'Mês inválido' });
  if (!podeLiberar(u)) return res.status(403).json({ erro: 'Só o pastor (ou administrador) libera o mês.' });
  await db.query(
    `INSERT INTO escala_meses (igreja_id, mes, status, liberado_por) VALUES ($1,$2,'aberto',$3) ON CONFLICT (igreja_id, mes) DO NOTHING`,
    [u.igreja_id, mes, u.nome || '']
  );
  res.json({ ok: true });
});

// Bloquear a pessoa das escalas por um período (ex.: disciplina). Tira das escalas já feitas nesse período.
router.put('/membros/:id/bloqueio', async (req, res) => {
  const igId = ig(req), mid = Number(req.params.id);
  const m = await db.query('SELECT conjuge_id FROM membros WHERE id=$1 AND igreja_id=$2', [mid, igId]);
  if (!m.rows.length) return res.status(404).json({ erro: 'Membro não encontrado' });
  if (!(await podeMembro(req, mid))) return negar(res);
  const ok = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '');
  const { de, ate } = req.body;
  if (!ok(de) || !ok(ate) || ate < de) return res.status(400).json({ erro: 'Informe o período (de / até).' });
  const motivo = String(req.body.motivo || '').trim().slice(0, 200);
  await db.query('UPDATE membros SET bloq_de=$1, bloq_ate=$2, bloq_motivo=$3, bloq_por=$4 WHERE id=$5',
    [de, ate, motivo, req.session.usuario.nome || '', mid]);
  // sai das escalas desse período (de hoje em diante); em função de casal, o cônjuge sai junto
  const periodo = 'e.data BETWEEN GREATEST($3::date, CURRENT_DATE) AND $4::date';
  if (m.rows[0].conjuge_id) await db.query(
    `DELETE FROM escalas s2 USING escalas s, eventos e, funcoes f
      WHERE s.igreja_id=$1 AND s.membro_id=$2 AND s.evento_id=e.id AND ${periodo}
        AND f.id=s.funcao_id AND f.casal AND s2.evento_id=s.evento_id AND s2.funcao_id=s.funcao_id AND s2.membro_id=$5`,
    [igId, mid, de, ate, m.rows[0].conjuge_id]);
  const saiu = await db.query(
    `DELETE FROM escalas s USING eventos e WHERE s.evento_id=e.id AND s.igreja_id=$1 AND s.membro_id=$2 AND ${periodo}`,
    [igId, mid, de, ate]);
  res.json({ ok: true, tirado_de: saiu.rowCount });
  gerarAutoMesesAbertos(ig(req));   // o bloqueado pode ter sido o último que faltava
});
router.delete('/membros/:id/bloqueio', async (req, res) => {
  const igId = ig(req), mid = Number(req.params.id);
  if (!(await podeMembro(req, mid))) return negar(res);
  await db.query('UPDATE membros SET bloq_de=NULL, bloq_ate=NULL, bloq_motivo=NULL, bloq_por=NULL WHERE id=$1 AND igreja_id=$2', [mid, igId]);
  res.json({ ok: true });
});

// Líder marca que a pessoa não vai servir neste mês (conta como respondido, sem dias)
router.post('/meses/:mes/sem-dias/:membro', async (req, res) => {
  const igId = ig(req), mes = req.params.mes;
  if (!mesValido(mes)) return res.status(400).json({ erro: 'Mês inválido' });
  const m = await db.query('SELECT 1 FROM membros WHERE id=$1 AND igreja_id=$2', [req.params.membro, igId]);
  if (!m.rows.length) return res.status(404).json({ erro: 'Membro não encontrado' });
  if (!(await podeMembro(req, req.params.membro))) return negar(res);
  const [ini, fim] = intervaloMes(mes);
  await db.query('DELETE FROM disponibilidades WHERE membro_id=$1 AND data BETWEEN $2 AND $3', [req.params.membro, ini, fim]);
  await db.query('DELETE FROM indisponibilidades WHERE membro_id=$1 AND data BETWEEN $2 AND $3', [req.params.membro, ini, fim]);
  await db.query(
    `INSERT INTO disponibilidade_respostas (igreja_id, membro_id, mes, pelo_lider) VALUES ($1,$2,$3,TRUE)
     ON CONFLICT (membro_id, mes) DO UPDATE SET pelo_lider=TRUE, respondido_em=NOW()`, [igId, req.params.membro, mes]
  );
  const gerou = await gerarAutoSeCompleto(igId, mes);
  res.json({ ok: true, gerou });
});

// Gera a escala do mês inteiro (refaz só o que foi gerado automático; o manual fica)
router.post('/meses/:mes/gerar', async (req, res) => {
  if (!mesValido(req.params.mes)) return res.status(400).json({ erro: 'Mês inválido' });
  const r = await gerarMes(ig(req), req.params.mes, req.escopo);
  res.status(r.code).json(r.json);
});

// Geração automática: quando TODOS os ministérios do mês terminaram de escolher as datas,
// a escala do mês inteiro é gerada sozinha (uma vez; depois o pastor pode gerar de novo na mão).
const gerando = new Set();
// Prazo para escolher as datas: dia 25 do mês anterior. Depois dele, quem não escolheu conta como disponível em todos os dias.
function prazoDoMes(mes) {
  const [a, m] = mes.split('-').map(Number);
  const d = new Date(Date.UTC(a, m - 2, 25));
  return d.toISOString().slice(0, 10);
}
const hojeSP = () => new Date(Date.now() - 3 * 3600 * 1000).toISOString().slice(0, 10);
router.prazoDoMes = prazoDoMes;
async function gerarAutoSeCompleto(igId, mes) {
  const k = igId + '|' + mes;
  if (gerando.has(k)) return false;
  gerando.add(k);
  try {
    const { st, occs, pessoas, resp, bloqMes } = await dadosDoMes(igId, mes, null);
    if (!st || st.status !== 'aberto' || !pessoas.length || !occs.some((o) => o.nec.length)) return false;
    const falta = pessoas.some((p) => !resp[p.id] && !bloqMes(p.id));
    if (falta && hojeSP() < prazoDoMes(mes)) return false;   // ainda no prazo: espera todo mundo escolher
    const r = await gerarMes(igId, mes, null);
    return r.code === 200;
  } catch (e) { console.error('gerar automático', e); return false; } finally { gerando.delete(k); }
}
router.gerarAutoSeCompleto = gerarAutoSeCompleto;
async function gerarAutoMesesAbertos(igId) {
  const ms = (await db.query(`SELECT mes FROM escala_meses WHERE igreja_id=$1 AND status='aberto'`, [igId])).rows;
  for (const m of ms) await gerarAutoSeCompleto(igId, m.mes);
}
router.gerarAutoMesesAbertos = gerarAutoMesesAbertos;

const menorLista = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i]; return false; };
async function gerarMes(igId, mes, sc) {
  const res = { status(code) { return { json: (json) => ({ code, json }) }; }, json: (json) => ({ code: 200, json }) };
  const { st, occs: todas, pessoas, resp, dias, bloq, bloqMes } = await dadosDoMes(igId, mes, sc);
  if (!st) return res.status(400).json({ erro: 'O mês ainda não foi liberado pelo pastor.' });
  const occs = todas.filter((o) => o.nec.length);
  if (!occs.length) return res.status(400).json({ erro: sc ? 'Nenhum culto/evento deste mês usa os seus ministérios.' : 'Nenhum culto/evento deste mês tem ministérios configurados.' });
  const pessoaIds = new Set(pessoas.map((p) => p.id));
  const disp = {}; Object.entries(dias).forEach(([mid, ds]) => (disp[mid] = new Set(ds)));
  // quem não escolheu as datas fica disponível em todos os dias do mês (regra da igreja)
  const todosDias = [...new Set(occs.map((o) => o.data))];
  pessoas.filter((p) => !resp[p.id]).forEach((p) => (disp[p.id] = new Set(todosDias)));
  const podeDia = (mid, data, hora) => !bloqueadoEm(bloq, mid, data)
    && !!disp[mid] && (disp[mid].has(data) || (!!hora && disp[mid].has(data + ' ' + hora)));

  // quem faz cada função (membro do ministério + tem a função)
  const aptos = {};
  (await db.query(
    `SELECT mf.funcao_id, me.id, me.conjuge_id FROM membro_funcoes mf
       JOIN funcoes f ON f.id=mf.funcao_id JOIN membros me ON me.id=mf.membro_id
       JOIN ministerio_membros mm ON mm.membro_id=me.id AND mm.ministerio_id=f.ministerio_id
      WHERE f.igreja_id=$1 AND me.ativo=TRUE`, [igId]
  )).rows.forEach((r) => (aptos[r.funcao_id] = aptos[r.funcao_id] || []).push(r));
  // histórico (desempate leve: quem serviu menos no geral)
  const hist = {};
  (await db.query('SELECT membro_id, COUNT(*)::int AS n FROM escalas WHERE igreja_id=$1 GROUP BY membro_id', [igId]))
    .rows.forEach((r) => (hist[r.membro_id] = r.n));

  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    // cria os dias dos eventos fixos que ainda são "virtuais"
    for (const o of occs) {
      if (o.id) continue;
      const { rows } = await client.query(
        `INSERT INTO eventos (igreja_id, titulo, tipo, data, hora, culto_fixo_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [igId, o.titulo, o.tipo, o.data, o.hora, o.fixo_id]
      );
      o.id = rows[0].id;
    }
    const [ini, fim] = intervaloMes(mes);
    // refaz só o automático do mês
    await client.query(
      `DELETE FROM escalas s USING eventos e WHERE s.evento_id=e.id AND e.igreja_id=$1 AND e.data BETWEEN $2 AND $3 AND s.auto=TRUE
          AND ($4::int[] IS NULL OR s.ministerio_id = ANY($4))`,
      [igId, ini, fim, sc]
    );
    // o que já está escalado (manual/bandas) conta no equilíbrio
    const ja = (await client.query(
      `SELECT s.evento_id, s.funcao_id, s.membro_id, s.ministerio_id, to_char(e.data,'YYYY-MM-DD') AS data
         FROM escalas s JOIN eventos e ON e.id=s.evento_id WHERE e.igreja_id=$1 AND e.data BETWEEN $2 AND $3`, [igId, ini, fim]
    )).rows;
    // Monta a escala em memória. A montagem é "gulosa" (vaga por vaga), então às vezes ela se fecha num beco
    // (ex.: usa de manhã o único casal que podia à noite). Por isso monta várias vezes, mudando só os desempates,
    // e fica com a melhor: menos vagas em aberto → menos cultos seguidos no mesmo ministério → mais equilibrada → mais espalhada (em cultos, não em dias).
    const montar = (tentativa) => {
    let semente = tentativa * 2654435761 >>> 0;
    const sorteio = () => { semente = (semente + 0x6D2B79F5) >>> 0; let t = semente; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const peso = {}; const desempate = (id) => (tentativa ? (peso[id] = peso[id] ?? sorteio()) : id);
    const ocupado = new Set(), noMes = {}, noMin = {}, preenchido = {}, noEvento = new Set();
    // posição de cada culto no mês (1º, 2º, 3º…): o espaçamento conta em CULTOS, não em dias
    // (ex.: domingo 10 e domingo 17 são cultos seguidos, mesmo com 7 dias entre eles)
    const pos = {};
    [...occs].sort((a, b) => (a.data + (a.hora || '')).localeCompare(b.data + (b.hora || ''))).forEach((o, i) => (pos[o.id] = i));
    const servDias = {};   // pessoa -> [{ c: posição do culto, min }] para espalhar no mês e evitar cultos seguidos
    const marca = (mid, data, minId, evId) => {
      ocupado.add(mid + '|' + data); noMes[mid] = (noMes[mid] || 0) + 1; if (evId) noEvento.add(mid + '|' + evId);
      if (evId != null && pos[evId] != null) (servDias[mid] = servDias[mid] || []).push({ c: pos[evId], min: minId });
      noMin[mid + '|' + minId] = (noMin[mid + '|' + minId] || 0) + 1;
    };
    ja.forEach((r) => { marca(r.membro_id, r.data, r.ministerio_id, r.evento_id); preenchido[r.evento_id + '|' + r.funcao_id] = (preenchido[r.evento_id + '|' + r.funcao_id] || 0) + 1; });
    // dias ainda livres de cada pessoa (quem tem menos dias livres tem prioridade no empate)
    const livres = (mid) => new Set([...(disp[mid] || [])].map((d) => d.slice(0, 10)).filter((d) => !ocupado.has(mid + '|' + d))).size;

    // vagas a preencher (casal = 1 vaga que leva os dois)
    let vagas = [];
    for (const o of occs) for (const n of o.nec) {
      const alvo = n.quantidade * (n.casal ? 2 : 1);
      const falta = alvo - (preenchido[o.id + '|' + n.funcao_id] || 0);
      const unid = n.casal ? Math.ceil(falta / 2) : falta;
      for (let i = 0; i < unid; i++) vagas.push({ o, n });
    }
    if (tentativa) for (let i = vagas.length - 1; i > 0; i--) { const j = Math.floor(sorteio() * (i + 1)); [vagas[i], vagas[j]] = [vagas[j], vagas[i]]; }

    // culto seguido (o culto anterior ou o próximo do mês): no mesmo ministério não pode; em outro, evita
    const seguido = (mid, evId, minId) => (servDias[mid] || []).some((x) => Math.abs(x.c - pos[evId]) === 1 && (minId == null || x.min === minId));
    // quantos cultos de distância até o culto mais próximo que a pessoa já tem — quanto mais, melhor espalhado
    const folga = (mid, evId) => Math.min(99, ...(servDias[mid] || []).map((x) => Math.abs(x.c - pos[evId])));
    const candidatos = (v) => {
      const base = candidatosBase(v);
      const semSeguido = base.filter((p) => !seguido(p.id, v.o.id, v.n.ministerio_id)
        && !(v.n.casal && p.conjuge_id && seguido(p.conjuge_id, v.o.id, v.n.ministerio_id)));
      return semSeguido.length ? semSeguido : base;   // só repete culto seguido se não houver mais ninguém
    };
    const candidatosBase = (v) => {
      const d = v.o.data;
      return (aptos[v.n.funcao_id] || []).filter((p) => {
        if (!podeDia(p.id, d, v.o.hora) || ocupado.has(p.id + '|' + d)) return false;
        if (!v.n.casal) return true;
        const c = p.conjuge_id;
        if (!c || ocupado.has(c + '|' + d)) return false;
        if (bloqueadoEm(bloq, c, d)) return false;
        return podeDia(c, d, v.o.hora) || !pessoaIds.has(c);   // cônjuge que não foi consultado acompanha
      });
    };
    // ministérios em que cada pessoa pode atuar neste mês (pra dividir quem serve em mais de um)
    const minsDe = {};
    for (const o of occs) for (const n of o.nec) for (const a of aptos[n.funcao_id] || []) (minsDe[a.id] = minsDe[a.id] || new Set()).add(n.ministerio_id);
    // quanto a pessoa já está "pendendo" pra este ministério em relação aos outros dela
    const desvio = (pid, minId) => {
      const outros = [...(minsDe[pid] || [])].filter((m) => m !== minId);
      if (!outros.length) return 0;
      return Math.max(0, (noMin[pid + '|' + minId] || 0) - Math.min(...outros.map((m) => noMin[pid + '|' + m] || 0)));
    };
    // casados em ministérios diferentes: o ideal é servirem no mesmo culto
    // (um pode servir mais vezes que o outro; os cultos de quem serve menos caem junto com os do cônjuge)
    const junto = (p, v) => !v.n.casal && !!p.conjuge_id && noEvento.has(p.conjuge_id + '|' + v.o.id);
    const nota = (p, v) => {
      const c = v.n.casal ? p.conjuge_id : null;
      const dv = desvio(p.id, v.n.ministerio_id);
      const jt = junto(p, v) ? 1 : 0;
      const sg = seguido(p.id, v.o.id) || (c && seguido(c, v.o.id)) ? 1 : 0;
      const fg = Math.min(folga(p.id, v.o.id), c ? folga(c, v.o.id) : 99);
      return [
        (noMes[p.id] || 0) + (c ? noMes[c] || 0 : 0) + dv - jt, // 1º: quem serviu menos no mês (+ peso de repetir o mesmo ministério; cônjuge no culto conta a favor)
        sg,                                                    // 2º: evita culto seguido (mesmo em outro ministério)
        1 - jt,                                                // 3º: cônjuge já está neste culto
        -fg,                                                   // 4º: espalha no mês (mais cultos de distância do mais próximo da pessoa)
        dv,                                                    // 5º: divide entre os ministérios da pessoa
        noMin[p.id + '|' + v.n.ministerio_id] || 0,            // 3º: menos vezes neste ministério
        livres(p.id),                                          // 4º: quem tem menos dias livres
        hist[p.id] || 0,                                       // 5º: histórico geral
        desempate(p.id),
      ];
    };
    const menor = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i]; return false; };

    const faltando = {}; let escalados = 0, faltam = 0;
    const picks = [];
    while (vagas.length) {
      // a vaga mais difícil primeiro (menos gente que pode)
      let melhorI = -1, melhorC = null;
      for (let i = 0; i < vagas.length; i++) {
        const c = candidatos(vagas[i]);
        if (melhorC === null || c.length < melhorC.length) { melhorI = i; melhorC = c; if (!c.length) break; }
      }
      const v = vagas.splice(melhorI, 1)[0];
      if (!melhorC.length) {
        const k = v.o.id + '|' + v.n.funcao_id;
        faltando[k] = faltando[k] || { data: v.o.data, titulo: v.o.titulo, hora: v.o.hora, ministerio: v.n.ministerio, funcao: v.n.funcao, faltam: 0 };
        faltando[k].faltam += v.n.casal ? 2 : 1; faltam += v.n.casal ? 2 : 1;
        continue;
      }
      let esc = melhorC[0], escN = nota(esc, v);
      for (const p of melhorC.slice(1)) { const n = nota(p, v); if (menor(n, escN)) { esc = p; escN = n; } }
      picks.push([esc.id, v]); marca(esc.id, v.o.data, v.n.ministerio_id, v.o.id); escalados++;
      if (v.n.casal) { picks.push([esc.conjuge_id, v]); marca(esc.conjuge_id, v.o.data, v.n.ministerio_id, v.o.id); escalados++; }
    }
    // nota da montagem inteira (menor = melhor)
    let segMin = 0, segQq = 0, quad = 0, perto = 0;
    for (const [mid, lista] of Object.entries(servDias)) {
      const ls = [...lista].sort((a, b) => a.c - b.c);
      for (let i = 1; i < ls.length; i++) {
        const dist = ls[i].c - ls[i - 1].c;
        if (dist === 1) { segQq++; if (ls[i].min === ls[i - 1].min) segMin++; }
        perto += 1 / Math.max(1, dist) ** 2;  // cultos próximos pesam muito mais que cultos distantes
      }
      quad += (noMes[mid] || 0) ** 2;          // equilíbrio: penaliza quem ficou com muito mais que os outros
    }
    return { picks, faltando, escalados, nota: [faltam, segMin, quad, Math.round(perto * 1000), segQq, tentativa] };
    };
    let melhor = null;
    const t0 = Date.now();
    for (let t = 0; t < 400 && (t < 20 || Date.now() - t0 < 4000); t++) {
      const r = montar(t);
      if (!melhor || menorLista(r.nota, melhor.nota)) melhor = r;
    }
    const { faltando, escalados } = melhor;

    // ── Ajuste fino: troca pessoas entre cultos (e põe quem está livre) enquanto a escala melhorar ──
    // mesma ordem de prioridade: sem cultos seguidos no mesmo ministério → equilíbrio → casal junto → bem espalhado
    const posG = {};
    [...occs].sort((x, y) => (x.data + (x.hora || '')).localeCompare(y.data + (y.hora || ''))).forEach((o, i) => (posG[o.id] = i));
    const unidades = [];
    for (let i = 0; i < melhor.picks.length; i++) {
      const [mid, v] = melhor.picks[i];
      if (v.n.casal && melhor.picks[i + 1] && melhor.picks[i + 1][1] === v) { unidades.push({ v, ids: [mid, melhor.picks[i + 1][0]] }); i++; }
      else unidades.push({ v, ids: [mid] });
    }
    const conj = {}; Object.values(aptos).flat().forEach((a) => (conj[a.id] = a.conjuge_id));
    const fixos = ja.map((r) => ({ id: r.membro_id, ev: r.evento_id, data: r.data, min: r.ministerio_id }));
    const cabe = (ids, v) => {   // as pessoas podem estar neste culto/função?
      const ap = aptos[v.n.funcao_id] || [];
      if (!ap.some((a) => a.id === ids[0])) return false;
      return ids.every((id, k) => !bloqueadoEm(bloq, id, v.o.data)
        && (podeDia(id, v.o.data, v.o.hora) || (k === 1 && !pessoaIds.has(id))));
    };
    const avaliar = () => {
      const serv = {}, porData = new Set();
      const add = (id, ev, data, min) => {
        const k = id + '|' + data; if (porData.has(k)) return false; porData.add(k);
        (serv[id] = serv[id] || []).push({ c: posG[ev] ?? -99, min, ev }); return true;
      };
      for (const f of fixos) add(f.id, f.ev, f.data, f.min);
      for (const u of unidades) for (const id of u.ids) if (!add(id, u.v.o.id, u.v.o.data, u.v.n.ministerio_id)) return null;
      let segMin = 0, segQq = 0, quad = 0, perto = 0, juntos = 0;
      for (const [id, l] of Object.entries(serv)) {
        const ls = l.filter((x) => x.c >= 0).sort((x, y) => x.c - y.c);
        for (let i = 1; i < ls.length; i++) {
          const dist = ls[i].c - ls[i - 1].c;
          if (dist === 1) { segQq++; if (ls[i].min === ls[i - 1].min) segMin++; }
          perto += 1 / Math.max(1, dist) ** 2;
        }
        quad += l.length ** 2;
        const c = conj[id];
        if (c && serv[c] && id < c) juntos += l.filter((x) => serv[c].some((y) => y.ev === x.ev && y.min !== x.min)).length;
      }
      return [segMin, quad, -juntos, Math.round(perto * 1000), segQq];
    };
    let atual = avaliar();
    for (let rodada = 0; atual && rodada < 6; rodada++) {
      let melhorou = false;
      for (let i = 0; i < unidades.length; i++) {
        const u = unidades[i];
        // 1) trocar com outra unidade da mesma função
        for (let j = i + 1; j < unidades.length; j++) {
          const w = unidades[j];
          if (w.v.n.funcao_id !== u.v.n.funcao_id || w.v.o.id === u.v.o.id || w.ids.length !== u.ids.length) continue;
          if (!cabe(w.ids, u.v) || !cabe(u.ids, w.v)) continue;
          [u.ids, w.ids] = [w.ids, u.ids];
          const n = avaliar();
          if (n && menorLista(n, atual)) { atual = n; melhorou = true; } else [u.ids, w.ids] = [w.ids, u.ids];
        }
        // 2) pôr outra pessoa apta no lugar
        for (const a of aptos[u.v.n.funcao_id] || []) {
          const novos = u.v.n.casal ? [a.id, a.conjuge_id] : [a.id];
          if (novos.includes(u.ids[0]) || (u.v.n.casal && !a.conjuge_id) || !cabe(novos, u.v)) continue;
          const antes = u.ids; u.ids = novos;
          const n = avaliar();
          if (n && menorLista(n, atual)) { atual = n; melhorou = true; } else u.ids = antes;
        }
      }
      if (!melhorou) break;
    }
    if (atual) melhor.picks = unidades.flatMap((u) => u.ids.map((id) => [id, u.v]));

    for (const [mid, v] of melhor.picks) {
      await client.query(
        `INSERT INTO escalas (igreja_id, evento_id, ministerio_id, membro_id, funcao_id, auto) VALUES ($1,$2,$3,$4,$5,TRUE)
         ON CONFLICT DO NOTHING`, [igId, v.o.id, v.n.ministerio_id, mid, v.n.funcao_id]);
    }
    // o mês só vira "escalado" quando o pastor gera o todo (o líder gera só a parte dele)
    if (!sc) await client.query(`UPDATE escala_meses SET status='escalado', gerado_em=NOW() WHERE igreja_id=$1 AND mes=$2`, [igId, mes]);
    await client.query('COMMIT');
    return res.json({ ok: true, escalados, faltando: Object.values(faltando) });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    console.error(e); return res.status(500).json({ erro: 'Erro ao gerar a escala do mês' });
  } finally { client.release(); }
}

// Trocas do mês (pedidos abertos e feitos) — o líder vê só as dos ministérios dele
router.get('/trocas/:mes', async (req, res) => {
  if (!mesValido(req.params.mes)) return res.status(400).json({ erro: 'Mês inválido' });
  const [ini, fim] = intervaloMes(req.params.mes);
  const { rows } = await db.query(
    `SELECT t.id, t.status, t.motivo, to_char(e.data,'YYYY-MM-DD') AS data, e.hora, e.titulo,
            mi.nome AS ministerio, mi.cor, f.nome AS funcao, so.nome AS solicitante, su.nome AS substituto
       FROM escala_trocas t JOIN eventos e ON e.id=t.evento_id
       LEFT JOIN escalas s ON s.id=t.escala_id
       LEFT JOIN funcoes f ON f.id=t.funcao_id
       JOIN ministerios mi ON mi.id = COALESCE(s.ministerio_id, f.ministerio_id)
       JOIN membros so ON so.id=t.solicitante_id LEFT JOIN membros su ON su.id=t.substituto_id
      WHERE t.igreja_id=$1 AND e.data BETWEEN $2 AND $3 AND t.status IN ('aberta','feita')
        AND ($4::int[] IS NULL OR mi.id = ANY($4))
      ORDER BY e.data, e.hora`, [ig(req), ini, fim, req.escopo]);
  res.json(rows);
});

module.exports = router;

const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db');
const router = express.Router();

// Líderes da igreja (papel 'admin' ou 'pastor') ou super-admin gerenciam usuários
function requireAdmin(req, res, next) {
  const u = req.session && req.session.usuario;
  if (u && (u.papel === 'admin' || u.papel === 'pastor' || u.super_admin)) return next();
  return res.status(403).json({ erro: 'Só o pastor cria e altera os acessos.' });
}

const { PAPEIS } = require('../acesso');
const PRECISA_MEMBRO = ['lider', 'membro'];           // entram pelo telefone do cadastro de membro
const digitos = (t) => String(t || '').replace(/\D/g, '');

// valida o vínculo com o membro (líder/membro precisam de um, com telefone)
async function checarMembro(igreja_id, papel, membro_id, ignorarUsuario) {
  if (!membro_id) return PRECISA_MEMBRO.includes(papel) ? 'Escolha a pessoa (cadastro de membro) para este acesso.' : null;
  const m = await db.query('SELECT telefone FROM membros WHERE id=$1 AND igreja_id=$2', [membro_id, igreja_id]);
  if (!m.rows.length) return 'Membro não encontrado.';
  if (PRECISA_MEMBRO.includes(papel) && digitos(m.rows[0].telefone).length < 10)
    return 'Esta pessoa não tem telefone com DDD no cadastro. Complete o cadastro dela primeiro.';
  const ja = await db.query('SELECT nome FROM usuarios WHERE membro_id=$1 AND id<>$2', [membro_id, ignorarUsuario || 0]);
  if (ja.rows.length) return `Esta pessoa já tem acesso (${ja.rows[0].nome}).`;
  return null;
}
// senha inicial padrão (fácil de passar); no 1º acesso a pessoa é obrigada a criar a dela
const senhaProvisoria = () => '123456';

// Lista os usuários DA IGREJA do solicitante (isolado por tenant)
router.get('/', requireAdmin, async (req, res) => {
  const { igreja_id } = req.session.usuario;
  const { rows } = await db.query(
    `SELECT u.id, u.nome, u.email, u.papel, u.ativo, u.senha_provisoria, u.criado_em, u.membro_id, m.telefone,
            COALESCE((SELECT string_agg(mi.nome, ', ' ORDER BY mi.nome) FROM ministerio_membros mm
                        JOIN ministerios mi ON mi.id=mm.ministerio_id WHERE mm.membro_id=u.membro_id AND mm.lider), '') AS lider_de
     FROM usuarios u LEFT JOIN membros m ON m.id=u.membro_id
     WHERE u.igreja_id=$1 AND u.super_admin=FALSE ORDER BY u.nome`,
    [igreja_id]
  );
  res.json(rows);
});

// Cria usuário na igreja do solicitante, com senha provisória (retornada para compartilhar)
router.post('/', requireAdmin, async (req, res) => {
  const { igreja_id } = req.session.usuario;
  const { nome, papel } = req.body;
  const email = String(req.body.email || '').trim();
  const membro_id = Number(req.body.membro_id) || null;
  if (!nome || !nome.trim()) return res.status(400).json({ erro: 'Nome é obrigatório' });
  if (!PAPEIS.includes(papel)) return res.status(400).json({ erro: 'Escolha o tipo de acesso' });
  if (!PRECISA_MEMBRO.includes(papel) && !email.includes('@')) return res.status(400).json({ erro: 'E-mail inválido' });
  if (email && !email.includes('@')) return res.status(400).json({ erro: 'E-mail inválido' });
  const emailNorm = email ? email.toLowerCase() : null;
  try {
    const erroM = await checarMembro(igreja_id, papel, membro_id);
    if (erroM) return res.status(400).json({ erro: erroM });
    if (emailNorm) {
      const ja = await db.query('SELECT 1 FROM usuarios WHERE email=$1', [emailNorm]);
      if (ja.rows.length) return res.status(409).json({ erro: 'E-mail já está em uso' });
    }
    const senha = senhaProvisoria();
    const hash = await bcrypt.hash(senha, 10);
    await db.query(
      `INSERT INTO usuarios (igreja_id, nome, email, senha, papel, senha_provisoria, membro_id)
       VALUES ($1,$2,$3,$4,$5,TRUE,$6)`,
      [igreja_id, nome.trim(), emailNorm, hash, papel, membro_id]
    );
    res.status(201).json({ ok: true, senha }); // pastor compartilha; usuário troca no 1º login
  } catch (e) {
    console.error(e);
    res.status(500).json({ erro: 'Erro ao criar usuário' });
  }
});

// Edita nome, papel e ativo (não mexe em super-admin; não permite auto-desativar)
router.put('/:id', requireAdmin, async (req, res) => {
  const { igreja_id, id: meuId } = req.session.usuario;
  const { nome, papel, ativo } = req.body;
  const membro_id = Number(req.body.membro_id) || null;
  if (!nome || !nome.trim()) return res.status(400).json({ erro: 'Nome é obrigatório' });
  if (!PAPEIS.includes(papel)) return res.status(400).json({ erro: 'Escolha o tipo de acesso' });
  const atual = await db.query('SELECT email FROM usuarios WHERE id=$1 AND igreja_id=$2 AND super_admin=FALSE', [req.params.id, igreja_id]);
  if (!atual.rows.length) return res.status(404).json({ erro: 'Usuário não encontrado' });
  if (!PRECISA_MEMBRO.includes(papel) && !atual.rows[0].email)
    return res.status(400).json({ erro: 'Este usuário entra pelo telefone; para Pastor/Financeiro crie um acesso novo com e-mail.' });
  const erroM = await checarMembro(igreja_id, papel, membro_id, req.params.id);
  if (erroM) return res.status(400).json({ erro: erroM });
  let ativoFinal = ativo !== false;
  let papelFinal = papel;
  if (String(req.params.id) === String(meuId)) { ativoFinal = true; papelFinal = req.session.usuario.papel; } // não se auto-rebaixa
  await db.query(
    `UPDATE usuarios SET nome=$1, papel=$2, ativo=$3, membro_id=$4
     WHERE id=$5 AND igreja_id=$6 AND super_admin=FALSE`,
    [nome.trim(), papelFinal, ativoFinal, membro_id, req.params.id, igreja_id]
  );
  res.json({ ok: true });
});

// Reseta a senha (gera provisória, retorna para o admin compartilhar)
router.post('/:id/reset-senha', requireAdmin, async (req, res) => {
  const { igreja_id } = req.session.usuario;
  const senha = senhaProvisoria();
  const hash = await bcrypt.hash(senha, 10);
  const r = await db.query(
    `UPDATE usuarios SET senha=$1, senha_provisoria=TRUE
     WHERE id=$2 AND igreja_id=$3 AND super_admin=FALSE RETURNING id`,
    [hash, req.params.id, igreja_id]
  );
  if (!r.rows.length) return res.status(404).json({ erro: 'Usuário não encontrado' });
  res.json({ ok: true, senha });
});

module.exports = router;

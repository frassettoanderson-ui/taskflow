require('dotenv').config();
const path = require('path');
const express = require('express');
const session = require('express-session');
const helmet = require('helmet');

const app = express();
const PORT = process.env.PORT || 3002;
const BASE = process.env.BASE_PATH || ''; // ex.: '/igreja' em producao

const router = express.Router();

app.set('trust proxy', 1); // atras do nginx (https + IP real p/ rate limit)

// Headers de segurança. CSP desligado por ora (app usa CDN do Chart.js + scripts inline);
// os demais headers (HSTS, X-Frame-Options, noSniff, referrer) ficam ativos.
app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false }));

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(
  session({
    name: 'cf.sid',
    secret: process.env.SESSION_SECRET || 'dev-secret',
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      secure: 'auto',   // cookie só por HTTPS quando atrás do proxy seguro
      sameSite: 'lax',  // mitiga CSRF
      maxAge: 1000 * 60 * 60 * 8,
    },
  })
);

// Confere a sessão e relê papel/ativo do banco a cada chamada: se o pastor muda o
// acesso de alguém (ou desativa), vale na hora, sem precisar sair e entrar de novo.
const db = require('./db');
async function requireLogin(req, res, next) {
  const u = req.session && req.session.usuario;
  if (!u) return res.status(401).json({ erro: 'Nao autenticado' });
  try {
    const { rows } = await db.query('SELECT papel, ativo, membro_id FROM usuarios WHERE id=$1', [u.id]);
    if (!rows.length || !rows[0].ativo) {
      return req.session.destroy(() => res.status(401).json({ erro: 'Nao autenticado' }));
    }
    u.papel = rows[0].papel; u.membro_id = rows[0].membro_id;
    next();
  } catch (e) { next(e); }
}

// ─── APIs ─────────────────────────────────────────
router.use('/api/auth', require('./routes/auth'));
// rota publica: formulario de cadastro de membro (sem login)
router.use('/api/publico', require('./routes/publico'));

const { permitir } = require('./acesso');
const FIN = permitir('financeiro');
router.use('/api/bancos', requireLogin, FIN, require('./routes/bancos'));
router.use('/api/centros-custo', requireLogin, FIN, require('./routes/centrosCusto'));
router.use('/api/formas-pagamento', requireLogin, FIN, require('./routes/formasPagamento'));
router.use('/api/fornecedores', requireLogin, FIN, require('./routes/fornecedores'));
// membros: financeiro só consulta (dízimo por membro); líder cadastra/edita (regras no router)
router.use('/api/membros', requireLogin, permitir('financeiro', 'lider'), require('./routes/membros'));
router.use('/api/escalas', requireLogin, permitir('lider'), require('./routes/escalas'));
router.use('/api/minha', requireLogin, require('./routes/minha'));
router.use('/api/lancamentos', requireLogin, FIN, require('./routes/lancamentos'));
router.use('/api/despesas-fixas', requireLogin, FIN, require('./routes/despesasFixas'));
router.use('/api/dashboard', requireLogin, FIN, require('./routes/dashboard'));
router.use('/api/admin', requireLogin, require('./routes/admin'));
router.use('/api/usuarios', requireLogin, require('./routes/usuarios'));
router.use('/api/exportar', requireLogin, FIN, require('./routes/exportar'));

// ─── Front ────────────────────────────────────────
// HTML sempre revalida (senão o celular fica com a versão antiga do app); js/css levam ?v=N
router.use(express.static(path.join(__dirname, 'public'), {
  setHeaders: (res, arq) => { if (arq.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache'); },
}));

router.get('/', (req, res) => {
  if (!req.session.usuario) return res.redirect((BASE || '') + '/login.html');
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.use(BASE || '/', router);

app.listen(PORT, () => {
  console.log(`Igreja financeiro na porta ${PORT}${BASE ? ' (base ' + BASE + ')' : ''}`);
});

// De hora em hora: mês aberto cujo prazo de escolher as datas já passou → gera a escala sozinha
// (quem não escolheu entra como disponível em todos os dias)
const { gerarAutoMesesAbertos } = require('./routes/escalas');
async function gerarVencidos() {
  try {
    const ig = (await require('./db').query(`SELECT DISTINCT igreja_id FROM escala_meses WHERE status='aberto'`)).rows;
    for (const r of ig) await gerarAutoMesesAbertos(r.igreja_id);
  } catch (e) { console.error('gerar vencidos', e.message); }
}
setTimeout(gerarVencidos, 60 * 1000);
setInterval(gerarVencidos, 60 * 60 * 1000);

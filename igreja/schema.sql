-- ═══════════════════════════════════════════════
--  IGREJA — Sistema financeiro  (PostgreSQL)
--  Fase 0 + 1: fundação + financeiro
-- ═══════════════════════════════════════════════

-- Igreja / área de dados. `teste`=TRUE é a área isolada (sandbox) para usuários sem acesso ao real.
CREATE TABLE IF NOT EXISTS igrejas (
  id        SERIAL PRIMARY KEY,
  nome      VARCHAR(150) NOT NULL,
  teste     BOOLEAN DEFAULT FALSE,
  criado_em TIMESTAMP DEFAULT NOW()
);
ALTER TABLE igrejas ADD COLUMN IF NOT EXISTS teste BOOLEAN DEFAULT FALSE;
ALTER TABLE igrejas ADD COLUMN IF NOT EXISTS slug VARCHAR(60) UNIQUE;

-- Usuários do sistema (login próprio)
CREATE TABLE IF NOT EXISTS usuarios (
  id        SERIAL PRIMARY KEY,
  igreja_id INT NOT NULL REFERENCES igrejas(id),
  nome      VARCHAR(120) NOT NULL,
  email     VARCHAR(150) NOT NULL UNIQUE,
  senha     VARCHAR(255) NOT NULL,
  papel     VARCHAR(20)  NOT NULL DEFAULT 'admin',
  senha_provisoria BOOLEAN DEFAULT FALSE,
  ativo     BOOLEAN DEFAULT TRUE,
  criado_em TIMESTAMP DEFAULT NOW()
);
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS senha_provisoria BOOLEAN DEFAULT FALSE;
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS super_admin BOOLEAN DEFAULT FALSE;

-- Bancos / contas (SICOBE, CREDIFOZ...)
CREATE TABLE IF NOT EXISTS bancos (
  id            SERIAL PRIMARY KEY,
  igreja_id     INT NOT NULL REFERENCES igrejas(id),
  nome          VARCHAR(100) NOT NULL,
  agencia       VARCHAR(20)  DEFAULT '',
  conta         VARCHAR(30)  DEFAULT '',
  chave_pix     VARCHAR(150) DEFAULT '',
  saldo_inicial NUMERIC(12,2) NOT NULL DEFAULT 0,
  ativo         BOOLEAN DEFAULT TRUE
);
-- Migração para bancos já existentes:
ALTER TABLE bancos ADD COLUMN IF NOT EXISTS agencia   VARCHAR(20)  DEFAULT '';
ALTER TABLE bancos ADD COLUMN IF NOT EXISTS conta     VARCHAR(30)  DEFAULT '';
ALTER TABLE bancos ADD COLUMN IF NOT EXISTS chave_pix VARCHAR(150) DEFAULT '';
-- Conta "caixinha"/poupança: recebe depósitos (transferências) de outras contas
ALTER TABLE bancos ADD COLUMN IF NOT EXISTS caixinha BOOLEAN DEFAULT FALSE;

-- Centros de custo (só para despesas)
CREATE TABLE IF NOT EXISTS centros_custo (
  id        SERIAL PRIMARY KEY,
  igreja_id INT NOT NULL REFERENCES igrejas(id),
  nome      VARCHAR(100) NOT NULL,
  ativo     BOOLEAN DEFAULT TRUE
);

-- Formas de pagamento (configuráveis)
CREATE TABLE IF NOT EXISTS formas_pagamento (
  id        SERIAL PRIMARY KEY,
  igreja_id INT NOT NULL REFERENCES igrejas(id),
  nome      VARCHAR(60) NOT NULL,
  ativo     BOOLEAN DEFAULT TRUE
);

-- Membros
CREATE TABLE IF NOT EXISTS membros (
  id              SERIAL PRIMARY KEY,
  igreja_id       INT NOT NULL REFERENCES igrejas(id),
  nome            VARCHAR(150) NOT NULL,
  telefone        VARCHAR(30)  DEFAULT '',
  endereco        VARCHAR(255) DEFAULT '',
  data_nascimento DATE,
  sexo            VARCHAR(1),            -- M | F
  ativo           BOOLEAN DEFAULT TRUE,
  origem          VARCHAR(20) DEFAULT 'interno', -- interno | publico
  consentimento_em TIMESTAMP,                    -- LGPD: quando o titular consentiu (cadastro público)
  criado_em       TIMESTAMP DEFAULT NOW()
);
ALTER TABLE membros ADD COLUMN IF NOT EXISTS consentimento_em TIMESTAMP;

-- Fornecedores
CREATE TABLE IF NOT EXISTS fornecedores (
  id         SERIAL PRIMARY KEY,
  igreja_id  INT NOT NULL REFERENCES igrejas(id),
  nome       VARCHAR(150) NOT NULL,
  telefone   VARCHAR(30)  DEFAULT '',
  documento  VARCHAR(30)  DEFAULT '',   -- CNPJ/CPF opcional
  endereco   VARCHAR(255) DEFAULT '',
  observacao VARCHAR(255) DEFAULT '',
  ativo      BOOLEAN DEFAULT TRUE,
  criado_em  TIMESTAMP DEFAULT NOW()
);
ALTER TABLE fornecedores ADD COLUMN IF NOT EXISTS endereco VARCHAR(255) DEFAULT '';

-- Despesas fixas (modelos recorrentes — geram lançamento todo mês)
CREATE TABLE IF NOT EXISTS despesas_fixas (
  id              SERIAL PRIMARY KEY,
  igreja_id       INT NOT NULL REFERENCES igrejas(id),
  fornecedor_id   INT REFERENCES fornecedores(id),
  centro_custo_id INT REFERENCES centros_custo(id),
  banco_id        INT REFERENCES bancos(id),
  descricao       VARCHAR(255) DEFAULT '',
  valor           NUMERIC(12,2) NOT NULL CHECK (valor > 0),
  dia_vencimento  INT NOT NULL DEFAULT 1, -- dia do mês
  forma_pagamento VARCHAR(30) DEFAULT 'Pix',
  pago_padrao     BOOLEAN DEFAULT FALSE,  -- gera os lançamentos já como pagos
  ativo           BOOLEAN DEFAULT TRUE,
  criado_em       TIMESTAMP DEFAULT NOW()
);
ALTER TABLE despesas_fixas ADD COLUMN IF NOT EXISTS pago_padrao BOOLEAN DEFAULT FALSE;

-- Lançamentos (entradas E saídas — espelha o export contábil)
CREATE TABLE IF NOT EXISTS lancamentos (
  id              SERIAL PRIMARY KEY,
  igreja_id       INT NOT NULL REFERENCES igrejas(id),
  tipo            VARCHAR(10) NOT NULL,        -- entrada | saida
  situacao        VARCHAR(12) NOT NULL,        -- recebido | pago | pendente
  data            DATE NOT NULL,
  banco_id        INT NOT NULL REFERENCES bancos(id),
  valor           NUMERIC(12,2) NOT NULL CHECK (valor > 0),
  descricao       VARCHAR(120) DEFAULT '',     -- RECEITA PIX / FORNECEDOR...
  detalhes        VARCHAR(255) DEFAULT '',
  forma_pagamento VARCHAR(30)  DEFAULT 'Pix',
  parcelamento    VARCHAR(20)  DEFAULT 'À vista', -- À vista | Sim | Recorrente
  parcela_label   VARCHAR(10)  DEFAULT '',     -- ex.: 4/12
  -- entrada:
  membro_id       INT REFERENCES membros(id),
  visitante       BOOLEAN DEFAULT FALSE,
  -- saida:
  fornecedor_id   INT REFERENCES fornecedores(id),
  centro_custo_id INT REFERENCES centros_custo(id),
  tipo_gasto      VARCHAR(40) DEFAULT '',      -- DIZIMO/OFERTA (entrada) ou classif. (saida)
  -- vínculos:
  despesa_fixa_id INT REFERENCES despesas_fixas(id),
  grupo_parcela   UUID,                        -- agrupa parcelas de uma mesma compra
  usuario_id      INT REFERENCES usuarios(id),
  criado_em       TIMESTAMP DEFAULT NOW()
);
-- Classifica o lançamento: 'normal' (dízimo/oferta/despesa) | 'transferencia' (entre contas) | 'ajuste' (correção de saldo).
-- Movimentos != 'normal' afetam o saldo das contas mas NÃO entram nas receitas/despesas dos relatórios.
ALTER TABLE lancamentos ADD COLUMN IF NOT EXISTS movimento VARCHAR(20) DEFAULT 'normal';

CREATE INDEX IF NOT EXISTS idx_lanc_igreja_data ON lancamentos(igreja_id, data);
CREATE INDEX IF NOT EXISTS idx_lanc_situacao    ON lancamentos(igreja_id, situacao);
CREATE INDEX IF NOT EXISTS idx_lanc_tipo        ON lancamentos(igreja_id, tipo);

-- Evita gerar a mesma despesa fixa duas vezes no mesmo mês.
-- date_trunc sobre timestamp (cast explícito) é IMMUTABLE e pode ir em índice.
CREATE UNIQUE INDEX IF NOT EXISTS uq_fixa_mes
  ON lancamentos (despesa_fixa_id, (date_trunc('month', data::timestamp)))
  WHERE despesa_fixa_id IS NOT NULL;

-- ─── Dados iniciais ───────────────────────────────
-- Área real (única) e área de teste (sandbox). Não duplica em re-execuções.
INSERT INTO igrejas (nome, teste)
  SELECT 'Abarim', FALSE WHERE NOT EXISTS (SELECT 1 FROM igrejas WHERE teste = FALSE);
INSERT INTO igrejas (nome, teste)
  SELECT 'Abarim (Teste)', TRUE WHERE NOT EXISTS (SELECT 1 FROM igrejas WHERE teste = TRUE);

INSERT INTO bancos (igreja_id, nome)
  SELECT (SELECT id FROM igrejas WHERE teste=FALSE ORDER BY id LIMIT 1), b
  FROM (VALUES ('Sicoob'), ('CREDIFOZ')) AS t(b)
  WHERE NOT EXISTS (SELECT 1 FROM bancos WHERE igreja_id = (SELECT id FROM igrejas WHERE teste=FALSE ORDER BY id LIMIT 1));

-- Corrige o nome que estava errado (SICOBE -> Sicoob)
UPDATE bancos SET nome = 'Sicoob' WHERE nome IN ('SICOBE', 'SICOOB', 'Sicobe');

-- Formas de pagamento padrão
INSERT INTO formas_pagamento (igreja_id, nome)
  SELECT 1, f FROM (VALUES ('Pix'), ('Cartão'), ('Débito automático'), ('Dinheiro')) AS t(f)
  WHERE NOT EXISTS (SELECT 1 FROM formas_pagamento WHERE igreja_id = 1);

-- ═══════════════════════════════════════════════
--  ESCALAS — ministérios, eventos e escalação
--  (visível só na área de TESTE por enquanto)
-- ═══════════════════════════════════════════════

-- Ministérios (louvor, sonoplastia, recepção...)
CREATE TABLE IF NOT EXISTS ministerios (
  id        SERIAL PRIMARY KEY,
  igreja_id INT NOT NULL REFERENCES igrejas(id),
  nome      VARCHAR(120) NOT NULL,
  cor       VARCHAR(9)   DEFAULT '#c9a24a',
  descricao VARCHAR(255) DEFAULT '',
  ativo     BOOLEAN DEFAULT TRUE,
  criado_em TIMESTAMP DEFAULT NOW()
);

-- Quem faz parte de cada ministério (N:N com membros; membro pode estar em vários)
CREATE TABLE IF NOT EXISTS ministerio_membros (
  ministerio_id INT NOT NULL REFERENCES ministerios(id) ON DELETE CASCADE,
  membro_id     INT NOT NULL REFERENCES membros(id) ON DELETE CASCADE,
  PRIMARY KEY (ministerio_id, membro_id)
);

-- Cultos e eventos da igreja
CREATE TABLE IF NOT EXISTS eventos (
  id         SERIAL PRIMARY KEY,
  igreja_id  INT NOT NULL REFERENCES igrejas(id),
  titulo     VARCHAR(120) NOT NULL,
  tipo       VARCHAR(20) DEFAULT 'culto',  -- culto | evento
  data       DATE NOT NULL,
  hora       VARCHAR(5) DEFAULT '',        -- HH:MM
  observacao VARCHAR(255) DEFAULT '',
  ativo      BOOLEAN DEFAULT TRUE,
  criado_em  TIMESTAMP DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_eventos_igreja_data ON eventos(igreja_id, data);

-- Escala: membro escalado para um ministério em um evento
CREATE TABLE IF NOT EXISTS escalas (
  id            SERIAL PRIMARY KEY,
  igreja_id     INT NOT NULL REFERENCES igrejas(id),
  evento_id     INT NOT NULL REFERENCES eventos(id) ON DELETE CASCADE,
  ministerio_id INT NOT NULL REFERENCES ministerios(id) ON DELETE CASCADE,
  membro_id     INT NOT NULL REFERENCES membros(id) ON DELETE CASCADE,
  funcao        VARCHAR(80) DEFAULT '',
  criado_em     TIMESTAMP DEFAULT NOW(),
  UNIQUE (evento_id, ministerio_id, membro_id)
);
CREATE INDEX IF NOT EXISTS idx_escalas_evento ON escalas(evento_id);
CREATE INDEX IF NOT EXISTS idx_escalas_membro ON escalas(igreja_id, membro_id);

-- Recorrência de eventos: agrupa a série semanal (null = evento avulso)
ALTER TABLE eventos ADD COLUMN IF NOT EXISTS serie_id UUID;

-- Culto fixo: regra semanal por dia da semana (aparece todo mês, sem data final).
-- As ocorrências viram evento concreto só quando alguém monta a escala daquele dia.
CREATE TABLE IF NOT EXISTS cultos_fixos (
  id         SERIAL PRIMARY KEY,
  igreja_id  INT NOT NULL REFERENCES igrejas(id),
  titulo     VARCHAR(120) NOT NULL,
  dia_semana INT NOT NULL,             -- 0=Dom .. 6=Sáb
  hora       VARCHAR(5) DEFAULT '',
  ativo      BOOLEAN DEFAULT TRUE,
  criado_em  TIMESTAMP DEFAULT NOW()
);
-- Liga uma ocorrência materializada (evento) à sua regra de culto fixo
ALTER TABLE eventos ADD COLUMN IF NOT EXISTS culto_fixo_id INT REFERENCES cultos_fixos(id) ON DELETE CASCADE;

-- Funções (cargos) dentro de um ministério: Louvor→guitarrista/tecladista; Staff→recepção...
CREATE TABLE IF NOT EXISTS funcoes (
  id            SERIAL PRIMARY KEY,
  igreja_id     INT NOT NULL REFERENCES igrejas(id),
  ministerio_id INT NOT NULL REFERENCES ministerios(id) ON DELETE CASCADE,
  nome          VARCHAR(80) NOT NULL,
  ativo         BOOLEAN DEFAULT TRUE,
  criado_em     TIMESTAMP DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_funcoes_min ON funcoes(ministerio_id);

-- Funções que um membro exerce (dentro do ministério da função)
CREATE TABLE IF NOT EXISTS membro_funcoes (
  membro_id INT NOT NULL REFERENCES membros(id) ON DELETE CASCADE,
  funcao_id INT NOT NULL REFERENCES funcoes(id) ON DELETE CASCADE,
  PRIMARY KEY (membro_id, funcao_id)
);

-- Escala pode registrar a função exercida
ALTER TABLE escalas ADD COLUMN IF NOT EXISTS funcao_id INT REFERENCES funcoes(id) ON DELETE SET NULL;

-- Fase 2: necessidade do evento (quantas vagas de cada função) + casais
ALTER TABLE funcoes ADD COLUMN IF NOT EXISTS casal BOOLEAN DEFAULT FALSE;   -- vaga preenchida sempre por um casal
ALTER TABLE membros ADD COLUMN IF NOT EXISTS conjuge_id INT REFERENCES membros(id) ON DELETE SET NULL;

-- Necessidade: pertence a um culto fixo (molde, vale toda semana) OU a um evento datado
CREATE TABLE IF NOT EXISTS evento_necessidades (
  id            SERIAL PRIMARY KEY,
  igreja_id     INT NOT NULL REFERENCES igrejas(id),
  evento_id     INT REFERENCES eventos(id) ON DELETE CASCADE,
  culto_fixo_id INT REFERENCES cultos_fixos(id) ON DELETE CASCADE,
  funcao_id     INT NOT NULL REFERENCES funcoes(id) ON DELETE CASCADE,
  quantidade    INT NOT NULL DEFAULT 1     -- casal: nº de casais; normal: nº de pessoas
);
CREATE INDEX IF NOT EXISTS idx_nec_evento ON evento_necessidades(evento_id);
CREATE INDEX IF NOT EXISTS idx_nec_fixo   ON evento_necessidades(culto_fixo_id);

-- Bandas (presets de músicos por função dentro de um ministério — ex.: Louvor)
CREATE TABLE IF NOT EXISTS bandas (
  id            SERIAL PRIMARY KEY,
  igreja_id     INT NOT NULL REFERENCES igrejas(id),
  ministerio_id INT NOT NULL REFERENCES ministerios(id) ON DELETE CASCADE,
  nome          VARCHAR(80) NOT NULL,
  ativo         BOOLEAN DEFAULT TRUE,
  criado_em     TIMESTAMP DEFAULT NOW()
);
-- membro fixo da banda numa função (função ausente = posição variável)
CREATE TABLE IF NOT EXISTS banda_membros (
  banda_id  INT NOT NULL REFERENCES bandas(id) ON DELETE CASCADE,
  funcao_id INT NOT NULL REFERENCES funcoes(id) ON DELETE CASCADE,
  membro_id INT NOT NULL REFERENCES membros(id) ON DELETE CASCADE,
  PRIMARY KEY (banda_id, funcao_id)
);

-- flag: ministério trabalha por bandas (habilita o seletor de bandas na escala — ex.: Louvor)
ALTER TABLE ministerios ADD COLUMN IF NOT EXISTS usa_bandas BOOLEAN DEFAULT FALSE;

-- Fase 3: disponibilidade por membro (link público) + gerador automático
ALTER TABLE membros ADD COLUMN IF NOT EXISTS escala_token VARCHAR(40) UNIQUE;
CREATE TABLE IF NOT EXISTS disponibilidades (
  igreja_id  INT NOT NULL REFERENCES igrejas(id),
  membro_id  INT NOT NULL REFERENCES membros(id) ON DELETE CASCADE,
  data       DATE NOT NULL,
  criado_em  TIMESTAMP DEFAULT NOW(),
  PRIMARY KEY (membro_id, data)
);
CREATE INDEX IF NOT EXISTS idx_disp_data ON disponibilidades (igreja_id, data);

-- quantidade padrão de pessoas por função (config interna do ministério; usada ao montar o evento)
ALTER TABLE funcoes ADD COLUMN IF NOT EXISTS qtd_padrao INT DEFAULT 1;

-- ═══ Escalas v4 (16/12/2026): líderes, pré-cadastro, tipos, exceções, liberação do mês ═══
-- 1) líderes do ministério (pode ter mais de um)
ALTER TABLE ministerio_membros ADD COLUMN IF NOT EXISTS lider BOOLEAN DEFAULT FALSE;
-- 2) pré-cadastro: o líder cria com nome+telefone e manda o link pra pessoa completar
ALTER TABLE membros ADD COLUMN IF NOT EXISTS cadastro_pendente BOOLEAN DEFAULT FALSE;
ALTER TABLE membros ADD COLUMN IF NOT EXISTS cadastro_token VARCHAR(40) UNIQUE;
-- 3) tipo separado de "fixo": culto | culto_especial | reuniao | evento
ALTER TABLE cultos_fixos ADD COLUMN IF NOT EXISTS tipo VARCHAR(20) DEFAULT 'culto';
UPDATE eventos SET tipo='culto' WHERE tipo='culto_fixo';
-- 4) excluir só um dia de um evento fixo (ex.: domingo que cai no Natal)
CREATE TABLE IF NOT EXISTS culto_fixo_excecoes (
  culto_fixo_id INT NOT NULL REFERENCES cultos_fixos(id) ON DELETE CASCADE,
  data          DATE NOT NULL,
  PRIMARY KEY (culto_fixo_id, data)
);
-- 5) liberação do mês + quem já respondeu a disponibilidade + escala gerada automática
CREATE TABLE IF NOT EXISTS escala_meses (
  igreja_id     INT NOT NULL REFERENCES igrejas(id),
  mes           CHAR(7) NOT NULL,                  -- 'YYYY-MM'
  status        VARCHAR(20) NOT NULL DEFAULT 'aberto', -- aberto | escalado
  liberado_por  VARCHAR(120) DEFAULT '',
  liberado_em   TIMESTAMP DEFAULT NOW(),
  gerado_em     TIMESTAMP,
  PRIMARY KEY (igreja_id, mes)
);
CREATE TABLE IF NOT EXISTS disponibilidade_respostas (
  igreja_id     INT NOT NULL REFERENCES igrejas(id),
  membro_id     INT NOT NULL REFERENCES membros(id) ON DELETE CASCADE,
  mes           CHAR(7) NOT NULL,
  respondido_em TIMESTAMP DEFAULT NOW(),
  pelo_lider    BOOLEAN DEFAULT FALSE,             -- líder marcou "não vai servir este mês"
  PRIMARY KEY (membro_id, mes)
);
ALTER TABLE escalas ADD COLUMN IF NOT EXISTS auto BOOLEAN DEFAULT FALSE;

-- ═══ Níveis de acesso (v5) ═══
-- papéis: admin/pastor = tudo · financeiro = só financeiro · lider = ministérios dele · membro = Minha área
UPDATE usuarios SET papel='financeiro' WHERE papel IN ('contador','tesoureiro');
-- líder/membro entram pelo telefone do cadastro de membro (e-mail fica opcional)
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS membro_id INT REFERENCES membros(id) ON DELETE SET NULL;
ALTER TABLE usuarios ALTER COLUMN email DROP NOT NULL;
-- pedido de troca: o membro pede, um colega da mesma função assume
CREATE TABLE IF NOT EXISTS escala_trocas (
  id            SERIAL PRIMARY KEY,
  igreja_id     INT NOT NULL REFERENCES igrejas(id),
  escala_id     INT REFERENCES escalas(id) ON DELETE CASCADE,
  solicitante_id INT NOT NULL REFERENCES membros(id) ON DELETE CASCADE,
  substituto_id INT REFERENCES membros(id) ON DELETE SET NULL,
  evento_id     INT REFERENCES eventos(id) ON DELETE CASCADE,
  funcao_id     INT REFERENCES funcoes(id) ON DELETE CASCADE,
  motivo        VARCHAR(200) DEFAULT '',
  status        VARCHAR(20) NOT NULL DEFAULT 'aberta', -- aberta | feita | cancelada
  criado_em     TIMESTAMP DEFAULT NOW(),
  feito_em      TIMESTAMP
);

-- disponibilidade por culto (17/12/2026): hora '' = o dia todo (marcações antigas); 'HH:MM' = só aquele culto
ALTER TABLE disponibilidades ADD COLUMN IF NOT EXISTS hora VARCHAR(5) NOT NULL DEFAULT '';
DO $$ BEGIN
  IF (SELECT count(*) FROM information_schema.key_column_usage WHERE constraint_name='disponibilidades_pkey') = 2 THEN
    ALTER TABLE disponibilidades DROP CONSTRAINT disponibilidades_pkey;
    ALTER TABLE disponibilidades ADD PRIMARY KEY (membro_id, data, hora);
  END IF;
END $$;

-- bloqueio de escala por um período (17/12/2026) — ex.: disciplina. Só líderes/pastor veem o motivo.
ALTER TABLE membros ADD COLUMN IF NOT EXISTS bloq_de DATE;
ALTER TABLE membros ADD COLUMN IF NOT EXISTS bloq_ate DATE;
ALTER TABLE membros ADD COLUMN IF NOT EXISTS bloq_motivo VARCHAR(200);
ALTER TABLE membros ADD COLUMN IF NOT EXISTS bloq_por VARCHAR(120);

-- ═══ Checklist do culto (17/12/2026) ═══
-- o líder monta uma vez por ministério; vale para todo culto. Grupos por momento (chegada | apos).
CREATE TABLE IF NOT EXISTS checklist_grupos (
  id            SERIAL PRIMARY KEY,
  igreja_id     INT NOT NULL REFERENCES igrejas(id),
  ministerio_id INT NOT NULL REFERENCES ministerios(id) ON DELETE CASCADE,
  momento       VARCHAR(10) NOT NULL DEFAULT 'chegada',
  titulo        VARCHAR(80) NOT NULL,
  responsaveis  VARCHAR(200) DEFAULT '',
  ordem         INT DEFAULT 0
);
CREATE TABLE IF NOT EXISTS checklist_itens (
  id       SERIAL PRIMARY KEY,
  grupo_id INT NOT NULL REFERENCES checklist_grupos(id) ON DELETE CASCADE,
  texto    VARCHAR(250) NOT NULL,
  ordem    INT DEFAULT 0
);
-- marcação compartilhada: uma por item em cada culto (quem marcou primeiro aparece pra todos)
CREATE TABLE IF NOT EXISTS checklist_marcas (
  evento_id  INT NOT NULL REFERENCES eventos(id) ON DELETE CASCADE,
  item_id    INT NOT NULL REFERENCES checklist_itens(id) ON DELETE CASCADE,
  membro_id  INT REFERENCES membros(id) ON DELETE SET NULL,
  marcado_em TIMESTAMP DEFAULT (NOW() AT TIME ZONE 'America/Sao_Paulo'),   -- hora de Brasília
  PRIMARY KEY (evento_id, item_id)
);

-- presença na escala (17/12/2026): a pessoa confirma ou avisa que não vai (o líder vê nos dois casos)
ALTER TABLE escalas ADD COLUMN IF NOT EXISTS confirmado_em TIMESTAMP;
ALTER TABLE escalas ADD COLUMN IF NOT EXISTS nao_vai_em TIMESTAMP;
ALTER TABLE escalas ADD COLUMN IF NOT EXISTS nao_vai_motivo VARCHAR(200);

-- ── Visitantes: quem está na função marcada "cadastra visitantes" (Organização/Acomodação) anota no culto ──
ALTER TABLE funcoes ADD COLUMN IF NOT EXISTS registra_visitantes BOOLEAN DEFAULT FALSE;
CREATE TABLE IF NOT EXISTS visitantes (
  id             SERIAL PRIMARY KEY,
  igreja_id      INT NOT NULL REFERENCES igrejas(id) ON DELETE CASCADE,
  evento_id      INT REFERENCES eventos(id) ON DELETE SET NULL,
  nome           VARCHAR(150) NOT NULL,
  telefone       VARCHAR(20) DEFAULT '',
  registrado_por INT REFERENCES membros(id) ON DELETE SET NULL,
  criado_em      TIMESTAMP DEFAULT (NOW() AT TIME ZONE 'America/Sao_Paulo')
);
CREATE INDEX IF NOT EXISTS idx_visitantes_ig ON visitantes(igreja_id, criado_em);
UPDATE funcoes SET registra_visitantes = TRUE WHERE nome ILIKE 'organiza%' OR nome ILIKE 'acomoda%';

-- ── A partir de fevereiro/2027 a pessoa marca os dias em que NÃO pode servir (o resto fica disponível) ──
-- modo do mês: 'pode' (marca os dias que pode) | 'nao_pode' (marca os dias que não pode)
ALTER TABLE escala_meses ADD COLUMN IF NOT EXISTS modo VARCHAR(10) DEFAULT 'nao_pode';
UPDATE escala_meses SET modo='pode' WHERE mes <= '2027-01' AND modo='nao_pode';
CREATE TABLE IF NOT EXISTS indisponibilidades (
  igreja_id  INT NOT NULL REFERENCES igrejas(id),
  membro_id  INT NOT NULL REFERENCES membros(id) ON DELETE CASCADE,
  data       DATE NOT NULL,
  hora       VARCHAR(5) NOT NULL DEFAULT '',     -- '' = o dia todo; 'HH:MM' = só aquele culto
  criado_em  TIMESTAMP DEFAULT NOW(),
  PRIMARY KEY (membro_id, data, hora)
);
CREATE INDEX IF NOT EXISTS idx_indisp_data ON indisponibilidades (igreja_id, data);

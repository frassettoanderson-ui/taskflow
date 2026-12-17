# OXFITNESS BRASIL — site da distribuidora MAXPUMP

Site de `oxfitnessbrasil.com.br`: vitrine dos equipamentos **MAXPUMP** (só MaxPump) com **lista de orçamento enviada pelo WhatsApp**. Não mostra preço nem tem checkout.
Decisões do usuário (09/12/2026): vitrine + orçamento · catálogo ao vivo do OX Cloud · só MaxPump · domínio oxfitnessbrasil.com.br.

## Estrutura
- `site/`: site estático (HTML/CSS/JS puro, sem build)
  - `index.html`: página única com estas seções:
    1. palco (abertura)
    2. faixa MaxPump × Olympia
    3. linhas
    4. Olympia Edition
    5. catálogo
    6. como comprar
    7. da fábrica à sua academia
    8. showroom
    9. contato
  - `assets/js/app.js`:
    - catálogo, filtros por linha, busca e "só pronta entrega";
    - ficha da máquina (`#equipamento/CODIGO` abre direto);
    - lista de orçamento (localStorage `oxbr-lista`) → WhatsApp.
    - `WHATS` = WhatsApp do comercial (41) 97400-7299.
  - `assets/img/`: logos, `maq-*.webp` (recortes das máquinas para o palco, feitos com rembg), `og.jpg`, favicon (o escudo da manutenção).
- `_dev/`:
  - `servidor.py`: servidor local na porta 3071 (launch "oxfitness-brasil"); serve `site/` e responde `/api/loja/equipamentos` a partir de `equipamentos.json`, que é uma cópia do retorno do OX Cloud.
  - `cut.py`: recorte das fotos.

## Catálogo ao vivo
- **Endpoint:** `GET /api/loja/equipamentos?marca=MAXPUMP`, público, no OX Cloud (`server/src/modules/loja/equipamentos.ts`, repo raniandark-pdv).
  - Lê `oxpro_produtos` da marca, só as liberadas em `MARCAS_PUBLICAS`.
  - Não expõe custo, preço nem quantidade em estoque.
  - Halteres, anilhas e barras saem como o modelo, com `tamanhosKg`.
  - `prontaEntrega` = `emEstoque`.
- **Linhas do site** (em `LINHAS`, no `app.js`) são montadas a partir de `series`:

  | Linha no site | Vem de |
  |---|---|
  | Evolution | `series` Evolution |
  | Classic | `series` P-Loaded |
  | Elite | `series` Elite |
  | GluteMax | `series` GluteMax |
  | Bancos e racks | `series` Bench & Racks |
  | Pesos livres | linhas de barras, halteres, anilhas, kettlebells e acessórios |

- **Descrições:** as do fabricante estão em inglês. O site NÃO mostra o texto, só "Músculos trabalhados" e "Recursos", tirados por palavra-chave (`MUSCULOS` e `RECURSOS` no `app.js`).
- **Fotos:** vêm de `https://oxcloudbr.com.br/api/uploads/oxpro/<codigo>.webp` (1000 px, fundo cinza de estúdio). No CSS, `mix-blend-mode: multiply` funde essas fotos ao fundo `--studio`.

## Fatos usados (não inventar além disso)
- **MAXPUMP:**
  - marca americana;
  - patrocinadora oficial do Joe Weider's Olympia;
  - linha Olympia Edition: "design de nova geração, biomecânica precisa e acabamento premium".
- **OXFITNESS BRASIL:**
  - distribuição oficial e exclusiva MAXPUMP no Brasil;
  - venda, entrega e pós-venda no Brasil;
  - pronta entrega do estoque em SC, ou sob encomenda.
- **Grupo OX** (fonte: `oxfitness/src/app/apresentacao/conteudo.ts`):
  - cadeia: fábrica → importação → aduaneira → estoque → distribuição;
  - armazéns em Itajaí/SC e Vitória/ES (aduaneiros) e em Pescaria Brava/SC (estoque).
- **Fotos reais:** a fachada da academia (foto 264, letreiro MAXPUMP), o armazém (`armazem-fachada.webp`, `armazem-interno.webp`, enviados em 17/12) e o escudo EUA x Brasil (`escudo-eua-brasil.webp`).
  - As fotos internas da academia mostram Panatta e OxPro: NÃO legendar como MaxPump. Desde 17/12 entram na seção **Showroom** (`sr-*.webp`, tiradas de `oxfitness/public/v2/f/`) só como "a academia do grupo", a pedido do usuário ("a academia é o showroom").
- **Quem somos** (17/12): texto OFICIAL enviado pelo usuário (desde 2009, feiras Arnold South America, RiminiWellness, HFA San Diego, Dubai Pro; PANATTA; MAXPUMP exclusiva; 5 regiões; Grupo OX). Assinatura: "Conectando o que há de melhor no mundo ao mercado fitness brasileiro." Não reescrever sem pedido.
- **Redes** (seção contato): Instagram @oxproimports, Instagram @oxfitnesstrainingcenter (showroom), YouTube @oxfitnessbrasil. Não há Instagram próprio da OXFITNESS BRASIL conhecido.

## Publicação (09/12/2026)
1. **OX Cloud:** endpoint NO AR (commit 1305d50, push feito). Responde 200 com 218 itens; outra marca → 404.
2. **VPS:** oxcloud-vps (178.238.226.21).
   - Site em `/var/www/oxfitnessbrasil`.
   - nginx: `/etc/nginx/sites-available/oxfitnessbrasil` (HTTPS por certbot, válido até 09/03/2027, renova sozinho).
     - Repassa apenas `location = /api/loja/equipamentos` para `127.0.0.1:8401`.
     - O resto de `/api/` dá 404.
   - Testado pelo IP: catálogo carrega e não há erros.
   - **Atualizar o site:**
     - empacotar com `tar czf ../../oxbr-site.tgz -C site .`, rodando de dentro de `oxfitness-brasil/`;
     - copiar com scp para a VPS;
     - na VPS, `tar xzf ... -C /var/www/oxfitnessbrasil`;
     - trocar o `?v=` do css/js no `index.html`.
3. **DNS:** é o do **registro.br** (b/c.sec.dns.br) e é o usuário quem troca.
   - Registro A de `@` e de `www` para 178.238.226.21.
   - O MX é Google (smtp.google.com) e não deve ser mexido.
   - Antes da troca, o A aponta para a HostGator (WordPress antigo + tela de manutenção).
4. **HTTPS:** depois que o DNS propagar, rodar `certbot --nginx -d oxfitnessbrasil.com.br -d www.oxfitnessbrasil.com.br --redirect`.

## Configurador de cores (`/personalizar/`), AMOSTRA de 09/12/2026
- Pedido do usuário: o cliente personaliza a máquina e vê o resultado na hora. Começou com 3 máquinas para aprovação: A7066, A7075, A7086 (`MAQUINAS` em `assets/js/configurador.js`).
- **Endereço fora do menu**: `oxfitnessbrasil.com.br/personalizar/` (noindex). Ainda não tem link no site; só ligar depois que o usuário aprovar.
- **Partes**: estrutura e partes móveis usam a cartela de 81 tintas MAXPUMP (a mesma do OX Cloud, `paleta-maxpump.json` tirado de `oxpro_fornecedores.cores`; amostras em `site/assets/cores/`). Estofado usa as 4 do site do fabricante (preto, vermelho, cinza, azul royal).
- **Como pinta**: cada máquina tem `assets/config/<COD>.webp` (foto) e `<COD>-mask.png` (R = partes móveis, G = estrutura, B = estofado). O JS repinta só os pixels da máscara mantendo a luz da foto (sombra escurece a cor, reflexo clareia). Cromado, torre de placas, pegadores, plataformas e logos brancos não mudam.
- **Gerar a máscara de uma máquina nova**: `_dev/segmentar.py COD` (rembg com SAM, roda local, de graça). Partes móveis saem sozinhas pelo vermelho; estofado e peças que não pintam precisam de pontos clicados na foto, em `_dev/config/pontos.json`. Confere em `_dev/config/<COD>-confere.jpg`. Prancha de conferência: `_dev/prancha.py saida.jpg`.
- Item personalizado entra na lista de orçamento com o campo `cores` e sai assim no WhatsApp: `• 1× A7086 · Iso Incline Chest Press` + linha `Estrutura: … · Partes móveis: … · Estofado: …`.
- Levantamento do site do fornecedor: `docs/maxpumpsport-levantamento.md` (não tem regras de personalização por escrito, só as cartelas).

## Falta

- (DNS trocado e HTTPS ativo em 09/12/2026; o site está NO AR.)
- CNPJ no rodapé, se o usuário quiser.
- Configurador: PAUSADO pelo usuário em 09/12 (retomar em outro momento). A amostra segue no ar só pelo endereço direto, sem link no site. Quando voltar: máscaras das outras máquinas (pontos por máquina) → link no menu e na ficha.

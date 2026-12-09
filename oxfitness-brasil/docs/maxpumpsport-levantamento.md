# Levantamento do site do fornecedor: maxpumpsport.com (09/12/2026)

WordPress + WooCommerce. Catálogo aberto na API pública da loja: `https://maxpumpsport.com/wp-json/wc/store/v1/products?per_page=100&page=N` (227 produtos, 3 páginas, sem preço).

## O que tem
- **Fotos das máquinas:** 1 por produto, 1000×1004 px, fundo cinza de estúdio. É o MESMO render que já temos no OX Cloud (mesma resolução). Não há foto melhor nem outros ângulos.
- **Produtos:** 221 com código; 216 batem com os nossos 218.
  - Só deles: A1065, A1066, A7114 (Power Platform), AA5000-5, AC008.
  - Só nossos: A5000-5, AC08 (provável diferença de grafia).
- **Categorias por músculo** (UPPER BODY, LOWER BODY, GLUTEUS, HAMSTRINGS, PECTORALIS, DELTOIDS, BACK, QUADRICEPS, TRICEPS…): dá para trocar a adivinhação de músculos do site por essa lista oficial.
- **Descrição:** DIMENSIONS em mm e ft + DETAIL (o mesmo texto do catálogo PDF) + desenho de medidas em imagem.
- **Fotos reais de academias com MaxPump** (banners/páginas): `wp-content/uploads/2023/08/111.jpg…444.jpg` (1442×961) e `2026/11/1-1.jpg … 1-5.jpg`, `2026/10/2-11.jpg` (1920 px).

## Personalização (o que o site mostra)
O site NÃO tem texto de regras (nem prazo, custo, mínimo ou quais peças). Só mostra três cartelas:
1. **Frame Colors** (`/frame-colors/`, 2023): 14 cores de estrutura: nacarat, khaki, shining white, royal blue, wrinkled orange, shining black, matte black, wrinkled black, vermilion, amber, ginger, golden, modena, silver grey.
2. **Upholstery Colors** (estofado): 4 cores: black, red, grey, royal blue.
3. **Color Card** (`/color-card/` e `/flooring-color-card-bricks/`, 2026): 81 acabamentos de pintura (as mesmas 81 cores MAXPUMP já cadastradas no OX Cloud para ARMS/FRAMES, com amostras em `web/public/oxpro/cores/maxpump/`). Fotos das amostras em `wp-content/uploads/2026/11/<NOME>-1024x576.jpg`.

Os renders vêm todos no padrão: estrutura preta, partes móveis vermelhas, estofado preto.

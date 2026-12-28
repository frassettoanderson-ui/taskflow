# NFS-e — arquitetura e estado

A NFS-e é o ponto mais fragmentado do fisco brasileiro (cada município podia ter
seu sistema). A estratégia aqui **não** é integrar cidade por cidade, e sim:

## Camadas

1. **Padrão Nacional (ADN / SEFIN Nacional)** — `PadraoNacionalProvider`.
   Uma integração cobre todos os municípios que aderiram ao padrão nacional
   (a maioria, e a adesão caminha para 100%). **É o default.**
2. **Adaptadores por PROVEDOR** — para municípios ainda fora do padrão. A maioria
   usa o mesmo layout **ABRASF** (1.0/2.0/2.03) ou provedores conhecidos
   (GINFES, ISSNet, WebISS, Betha). ~5 adaptadores cobrem centenas de cidades.
   O `sped-nfse` do NFePHP ajuda nesses casos.
3. Só se implementa o adaptador de uma cidade quando há **cliente real** nela.

## Como o código resolve o provider

```
ProviderRegistry (config/nfse-municipios.json)
  código IBGE do município -> nome do provider   ("_default": "nacional")
NFSeService.emitir() -> registry.paraMunicipio(cMun) -> provider.emitir()
```

Todo provider implementa a interface `NFSeProvider` (emitir/consultar/cancelar) e
fala o mesmo **payload normalizado** — quem varia é a tradução interna.

## Estado atual

- ✅ Arquitetura: interface, registry, service, rotas, payload normalizado.
- ✅ `PadraoNacionalProvider`: **emitir** e **consultar** (fluxo DPS -> assina ->
  gzip/base64 -> REST com **mTLS** pelo certificado do emitente).
- ✅ **cancelar** (Padrão Nacional): evento e101101 — `pedRegEvento` assinado
  (Id `PRE` + chave + `101101` + `001`) -> gzip/base64 em
  `pedidoRegistroEventoXmlGZipB64` -> `POST /nfse/{chave}/eventos`. O XML do evento
  fica em `storage/xml/<cnpj>/nfse-cancelamento/`. ⚠️ Montagem e assinatura
  testadas offline; **falta o 1º cancelamento na produção restrita** para
  confirmar o Id e o nome do campo JSON.
- ✅ `IpmAtendeNetProvider` (Imbituba e outras de SC): emitir; **cancelar** pela
  mesma rota com `<situacao>C</situacao>` + número da nota (só em produção: em
  homologação o IPM apenas valida e não existe nota). ⚠️ Texto de sucesso da
  resposta deduzido do NTE-35 — conferir no 1º cancelamento real.
  Cadastro aceita `ipm_subdominio` (ex.: `imbituba`) e `municipio_tom`; sem
  eles usa o nome da cidade sem acento e o código IBGE.
- ✅ **Emitido na produção restrita** (COMPLEMENTARE, 04/09/2025) e em produção.
- 🔜 Adaptadores municipais (ABRASF etc.) — só quando surgir cliente fora do padrão.

## Endereço do tomador e informações complementares (28/12/2026, opcionais)

- `tomador.endereco` = `{cep, codigo_municipio, logradouro, numero, complemento?, bairro}` -> `<toma><end>`. Faltou um dos
  obrigatórios, o grupo não vai. A Receita confere: E0240 (CEP fora da cidade), E0244/E0245 (cidade x cadastro CNPJ/CPF).
- `servico.informacoes_complementares` -> `<serv><infoCompl><xInfComp>` (até 2000, sem quebra de linha).
- Sem esses campos a DPS é idêntica à anterior. Só no Padrão Nacional.

## Leiaute 1.02 (NT 009), pronto e DESLIGADO em produção (28/12/2026)

- Chave por emitente: `nfse_leiaute` = `1.02` (vazio/`1.00` = o de sempre). Em produção muda o endereço para
  `https://sefin.nfse.gov.br/v2` (só aceita 1.02). Voltar = tirar a chave. O ambiente de testes só aceita 1.02, então lá é sempre 1.02.
- O que muda na DPS: `finNFSe` antes de `cLocEmi`, `indDest` antes de `serv`, NBS ANTES da descrição, MEI com `indTotTrib` (E0710).
- `servico.ibscbs` = `{cst, cclasstrib, cindop}` (opcional, exige NBS; só no 1.02, senão o motor recusa com aviso). Alíquotas e
  valores quem calcula é a Sefin. Correlação oficial serviço x NBS x cIndOp x cClassTrib: Anexo VIII v1.02.00. Não há padrão: quem emite decide.
- `nfse_im` no emitente = inscrição municipal na DPS; só para município com cadastro no CNC (E0116 exige, E0120 proíbe).
- A chave da NFS-e passa a poder ter LETRAS. O cancelamento segue o leiaute da própria nota (lido do XML guardado).
- Procurador emite e cancela, mas só consulta nota em que aparece (E2403).
- Testado no governo (sem valor fiscal, canceladas): Simples, MEI e Simples com IBS/CBS. Regime normal: só esquema oficial;
  Tubarão pede a inscrição municipal no ambiente de testes (E0116).
- Prazos do IBS/CBS na NFS-e (Atos Conjuntos RFB/CGIBS 4, 7 e 27/2026): regime normal, serviços em geral da LC 116 = 01/10/2026;
  Simples fora do regime regular e MEI = 01/03/2027. Até 31/12/2026 a falta não gera rejeição (aviso do CGNFS-e de 07/08/2026).

## Rota de cancelamento

`POST /v1/nfse/cancelar` — `{emitente, chave | numero, justificativa (≥15),
codigo_motivo?, serie?, municipio?}`. Padrão Nacional usa `chave` (50 dígitos) e
`codigo_motivo` (1 erro na emissão — padrão, 2 serviço não prestado, 9 outros);
IPM usa `numero`. Responde 200 `{ok:true,status:"cancelado"}` ou 422
`{ok:false,status:"rejeitado",motivo}`.

## ⚠️ Verificar em homologação (produção restrita) antes de produção

- **Credenciamento**: o emitente precisa estar habilitado no ambiente nacional
  para o(s) município(s) — sem isso, rejeita.
- **URLs/endpoints**: confirmar as bases e caminhos vigentes no MOC
  (`sefin.producaorestrita.nfse.gov.br` p/ teste; `sefin.nfse.gov.br` p/ produção).
- **Leiaute do DPS**: versão do schema e obrigatoriedade dos campos (o builder
  cobre o caso simples de serviço; ISS retido, deduções, construção civil,
  cLocIncid especial, tributos federais retidos etc. ainda não).
- **cTribNac / item da lista (LC 116)**: confirmar o código correto por serviço
  com o contador — cada município pode ter particularidade.
- **Formato do Id do infDPS** e dos campos de resposta (`chaveAcesso`,
  `nfseXmlGZipB64`).

Referência: https://www.gov.br/nfse (MOC, esquemas XSD, ambiente de testes).

## Relação com a Reforma

A NFS-e nacional já nasce alinhada à Reforma (IBS/CBS entram no lugar do ISS na
transição). Ver [`REFORMA-IBS-CBS.md`](./REFORMA-IBS-CBS.md).

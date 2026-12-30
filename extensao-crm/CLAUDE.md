# CRM WhatsApp (extensão Chrome) — nome provisório

Extensão MV3 com **código próprio**, inspirada na WaSpeed (que é usada hoje, modificada, em `../waspeed-7.4.3.80/`).
Mesma ideia da migração Doma → HolyTech: reescrever os recursos, não remendar o build de terceiro.
IA com chave própria (Groq/Gemini/OpenAI/Claude): rascunhos nos editores e, desde a v0.6.0, atendimento automático (ver abaixo).

## Stack
- TypeScript + React 18, empacotado com **esbuild** (`build.mjs`) em `dist/`.
- **wa-js** do WPPConnect (`@wppconnect/wa-js`, Apache-2.0) faz a interação com o WhatsApp Web.
- Dados **só no navegador**: `chrome.storage.local` (`src/shared/dados.ts`), sem servidor. Backup = exportar/importar JSON nas Configurações.

## Como rodar
```powershell
cd extensao-crm
npm install
npm run build      # ou: npm run dev  (recompila ao salvar)
```
Chrome → `chrome://extensions` → Modo do desenvolvedor → **Carregar sem compactação** → pasta `extensao-crm/dist`.
Depois de cada build: ↻ no card da extensão e F5 no WhatsApp Web.
Não deixar a WaSpeed ligada junto (as duas mexem na lista de conversas).

## Arquitetura
| Parte | Arquivo | Mundo |
|---|---|---|
| wa-js + ponte | `vendor/wa-js.js`, `src/bridge/index.ts` | MAIN (página). Só executa a lista fixa de métodos de `src/shared/protocolo.ts` |
| Interface | `src/content/*` (React em Shadow DOM) | isolado; fala com a ponte por `window.postMessage` (`src/content/wa.ts`) |
| Service worker | `src/background/index.ts` | lembretes (alarme 1 min + notificação), abrir WhatsApp pelo ícone |

- Barra superior (40px) empurra o `#app` do WhatsApp para baixo; a ficha (340px) encolhe pela direita (classes `crmw-barra` / `crmw-ficha` no `<html>`).
- Filtro por etapa usa `WPP.chat.setChatList('custom', ids)` na própria lista do WhatsApp.
- Agendamentos são enviados pela aba do WhatsApp (`src/content/agendador.ts`, a cada 20s). Atraso > 6h ou envio interrompido vira "Falhou" (não reenvia sozinho).
- Fonte Archivo embutida como data URL (CSP do WhatsApp). Visual: tokens em `src/ui/estilo.css`, claro/escuro segue o WhatsApp.

## Fase 1 (feita, 22/10/2026)
Barra de etapas com contagem e filtro · ficha do contato (etapa, nome, valor com máscara, empresa, e-mail, etiquetas, anotações, lembretes) · funil em quadro com arrastar · respostas rápidas (texto/imagem/vídeo/áudio/arquivo, variáveis `{{nome}}` `{{primeiro_nome}}` `{{saudacao}}` `{{numero}}`, atalho `/` no campo de mensagem) · mensagens agendadas · configurações (etapas, backup).

## Fase 2 (feita, 22/10/2026, v0.2.0)
Vários funis (`funis`, contato guarda `posicoes[funilId] = etapaId`; migração automática da chave antiga `etapas` em `dados.ts`) · modo "Etiquetas do WhatsApp" (funil virtual `FUNIL_ETIQUETAS`, só conta Business) · abas fixas Não lidas/Individuais/Grupos (`setChatList` nativo) · ficha completa + lista de negócios · etiquetas do WhatsApp na ficha, criar/editar/apagar/ordenar nas Configurações · respostas com categorias, mais usadas, script (sequência), digitando/gravando, ações depois de enviar (arquivar, mover de etapa, etiqueta WA) · variáveis da ficha + `{{mencionar_todos}}` · agendamento recorrente + calendário · planilhas .xlsx no navegador (SheetJS 0.20.3, do cdn.sheetjs.com).
Registros antigos são normalizados na leitura (`normContato`, `normResposta`).

## Fase 5 parcial (22/10/2026, v0.3.0)
Nova conversa (`NovaConversa.tsx`), privacidade (`privacidade.ts`, CSS com seletores do WhatsApp: conferir ao vivo), notificações (`Notificacoes.tsx`), assinatura (`envio.ts` > prepararTexto), backup automático (`background`, permissão downloads, data URL base64), Google Agenda (link TEMPLATE na ficha).
**Fases 3 e 4 (disparo em massa e automação de mensagens) não serão feitas na extensão.**

## v0.4.0 (22/10/2026)
Status programado (`StatusProgramados.tsx`, aba em Agendadas; motor em `agendador.ts` > rodadaStatus) · notas com anexo · webhooks (`shared/webhook.ts` emite, background faz o POST; fallback no-cors) · IA (`shared/ia.ts` prompts + chamada no background; `AbaIA`, `BotoesIA`, `Assistente`). A IA nunca envia sozinha.

## v0.5.0 (23/10/2026)
Assinatura em TODAS as mensagens de texto, inclusive as digitadas no WhatsApp (src/content/assinador.ts intercepta Enter/botão enviar; assinar() em dados.ts; topo/rodapé, negrito/itálico). Respostas: tipo Fluxo com etapas próprias (PassoFluxo: texto/imagem/vídeo/áudio/arquivo, cada uma com digitando/gravando e espera); gravar áudio na extensão (MediaRecorder, onda sonora via waveform no wa-js); respostas marcadas como botão aparecem acima do campo (src/content/BotoesRapidos.tsx). Editor de conteúdo reusável: src/content/ConteudoPasso.tsx.

## v0.6.0 (17/11/2026): atendimento automático
`src/content/atendimento.ts` (motor) + `AbaAtendimento.tsx` (Configurações > Atendimento automático) + bloco na ficha + botão do robô na barra.
- Só reage a mensagem recebida em conversa individual, com menos de 15 min (não responde o atraso de quando o WhatsApp estava fechado). Junta mensagens picadas (espera aleatória esperaMin–esperaMax).
- Saudação: `atendimento.primeiroContato` ou `.retorno` (PassoFluxo[]); "conhecido" = mensagens antigas na conversa, ficha no CRM, estado salvo ou contato da agenda (`infoChat.salvo`). Conversa nova = N horas sem mensagem.
- IA: `pedirIA('atender', ...)` com as últimas 30 mensagens; `[SEM_RESPOSTA]` = não manda nada, `[ATENDENTE]` = manda o texto e passa para humano + notificação.
- Equipe assume: qualquer mensagem `deMim` cujo id não está em `doRobo` (ids que o próprio atendimento mandou) marca `atendimentoChats[chatId].humanoEm`. Respostas rápidas, agendamentos e texto digitado contam como equipe.
- Estado por conversa em `atendimentoChats`, gravado em fila (`mudarEstado`).

## v0.7.0 (17/11/2026): visual novo + atendimento explicado + testes
- Visual: destaque verde-azulado (no lugar do laranja), cantos 3/4px, abas com sublinhado, ícones da barra 21px (+15%), engrenagem nova. Tokens em `src/ui/estilo.css`.
- Configurações: rascunho + `BarraSalvar` (Salvar/Descartar) nas abas Atendimento, IA e Preferências; fechar/trocar de aba com alteração pendente pergunta antes (`SujoCtx`). Funis/Etiquetas/Integrações seguem salvando na hora.
- Atendimento automático: subabas Configurar/Acompanhar, passo a passo 1-2-3 com chave liga/desliga (`ui/Interruptor.tsx`), saudação "nunca falou / já falou" com prévia em balões, modelo de instruções, ajustes avançados recolhidos.
- Ficha: campos salvam enquanto digita (`EntradaAuto`), inclusive ao trocar de conversa.
- Variáveis com nomes simples ("Primeiro nome", "Bom dia / Boa tarde").
- Bug corrigido (v0.6.1): prompt antigo fazia a IA responder [SEM_RESPOSTA] a "oi" quando já tinha havido cumprimento.

## v0.8.0 (29/12/2026): Claude como provedor
Provedor `anthropic` na aba IA, pelo SDK oficial `@anthropic-ai/sdk` no service worker (`dangerouslyAllowBrowser`, a chave é do próprio usuário). Padrão `claude-opus-5-6`, esforço `low`, fallback automático do servidor quando o modelo recusa. Erros de chave/limite em português (`chamarClaude` em `src/shared/ia.ts`).

## Testes
- `npm test`: 23 cenários do atendimento automático rodando o código real contra um WhatsApp simulado (`testes/simulador.ts`, `testes/atendimento.teste.ts`).
- `node testes/previa.mjs`: gera `testes/.saida/previa.html` (interface com dados de exemplo, `?tema=claro`); servir a pasta (launch.json `crm-previa`, porta 8205).

## Próximas fases
Ver `ROADMAP.md` (inventário da WaSpeed → o que falta reescrever).

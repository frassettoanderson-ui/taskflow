# OX Show — telão, música, luz e luz ambiente da OXFITNESS num lugar só

Substitui a corrente frágil OBS + REAPER + loopMIDI + scripts Python + Advanced Scene Switcher por **um programa só** (Python stdlib + pyserial opcional) que roda no PC da academia (DESKTOP-NLQHNPL, 192.168.0.210; desde 16/11 também por SSH via Tailscale: `ssh usuario@100.122.133.22`, shell cmd). O Lumikit continua, minimizado, comandado pela API WebRemote.

## Arquivos (`oxshow/`)
- `oxshow.py` — servidor :8710. Painel `/` (PIN; localhost dispensa), telão `/telao` (só localhost), mídia `/midia/*` com Range, SSE `/telao/sse`.
  - **Telão**: página em Edge/Chrome `--kiosk` no monitor secundário (LED). Estado empurrado por SSE; vídeo uma vez volta para a "tela padrão". Vigia reabre o navegador se `telao.abrir_automatico`.
  - **Música**: playlists = pastas em `midia/musicas/`; programação por horário/dia/volume; tocada pelo `<audio>` da página do telão (rampa de volume).
  - **Luz**: Lumikit `/services/edmx_change_scene/p/i`, `timeline_play/i`, `main_set_blackout_on|off`.
  - **Ambiente**: COM25 bytes `B6 B6 01 01 03 00 00 0N A9` (1 = normal, 2 = show — hipótese, confirmar).
  - **Cenas** (passos imediatos), **Eventos** (passos com `em` segundos), **Agenda** (dia/hora, tolerância 120 s, verificação 5 min antes), **Registro** (`registro.json`).
- `config.json` (equipamentos, PIN, janela protegida) e `dados.json` (cenas/eventos/agenda/música/tela padrão — editado pelo painel). O instalador só copia esses dois na primeira vez.
- `instalar.ps1` — `C:\OXShow`, copia os 2 vídeos do OBS (renomeia p/ `Red Zone.mp4` e `telao int03.mp4`), PIN, firewall 8710 LocalSubnet, tarefa "OX Show" no logon.
- Teste local: launch.json `oxshow-teste` (:18720) = `teste/oxshow_teste.py` (Lumikit falso :15000) + mídia gerada com ffmpeg no scratchpad (`OXSHOW_TESTE`).

## Painel de qualquer rede: oxfitnesstrainingcenter.com.br/show
- Página própria `web/index.html` (login + barra de status + iframe do `painel.html`), login único do usuário (credenciais com o usuário; no `.env` da VPS OX como `SHOW_LOGIN_USUARIO` / `SHOW_LOGIN_SENHA` = `sal:hash` scrypt N=16384 r=8 p=1 dklen 64). Não fica mais dentro do OX Cloud (removido a pedido em 28/10).
- Hospedagem: o domínio do site ainda aponta para a **VPS antiga** (`root@89.117.79.163`): arquivos em `/var/www/oxshow-web/` (index.html + painel.html), nginx `sites-available/oxfitness-dominio` com `location /show/` (alias) e `/show/api/` → proxy `https://oxcloudbr.com.br/api/show/`. **Ao mudar `painel.html` ou `web/index.html`, copiar para lá (scp).** Se o domínio migrar para a VPS OX, levar essas duas locations.
- API/relay no repo raniandark-pdv: `server/src/modules/show/show.routes.ts` (`/show/login`, `/show/status`, `/show/proxy/*`, agente `/show/agente/fila|resposta`). Token do painel assinado com `JWT_SECRET + ":oxshow"` (não vale no OX Cloud).
- O `oxshow.py` abre conexão de SAÍDA (`laco_nuvem`, long-poll com `X-Agente-Token` = `SHOW_AGENTE_TOKEN` do `.env` da VPS OX / `nuvem.token` no `config.json` da academia) e repassa cada pedido para `127.0.0.1:8710` (só `/api/`), com `X-Usuario` → registro mostra "OX Cloud: usuário". Atualizar o PC: `atualizar.ps1` (zip com `token-nuvem.txt`, gitignored).

## Como funciona hoje
Levantamento completo de 19/11/2026 em `levantamento-pc-telao-2026-11-19.md` (agenda do Lumikit, evento das 21h peça por peça, Sonvra pelo OBS, NovaStar, liga 04:30 BIOS / desliga 00:00).

## Virada (27/11/2026): OX Show sozinho
OBS e REAPER fora da inicialização (atalhos em `C:\OXShow\desativados`) e fechados. `virada.py fazer|desfazer` (backups `config.json-antes-virada`, `dados.json-antes-virada`). Show das 21h = evento `evento-21h` na agenda (ag-21h ativo): COM25 2 → aos 3,5 s Red Zone em tela cheia com som + timecode MIDI próprio (25 qps, 94,5 s, loopMIDI) → aos 97 s COM25 1. O cue "Timeline" das 21:00 segue na agenda do Lumikit. Som: só o OX Show vai para a mesa (setSinkId "MBS16CH" no telão, no Vymber via CDP e no sorteio via `?saida=`); o padrão do Windows continua HDMI (usuário quer usar o PC sem som vazar). Vymber abre e toca sozinho (`vymber.abrir_automatico`). Restart: `schtasks /end` nem sempre mata o pythonw → conferir `Get-Process pythonw` e o log.

## Vigia do Lumikit (29/11/2026)
O Lumikit abre pela pasta Inicializar; em 29/11 o Windows travou na entrada (PerUserSetup 04:30→09:01) e a luz do dia das 07:30 não acendeu. `laco_lumikit` no `oxshow.py`: das 04:45 às 23:50, passados 10 min do boot, se o `LumikitSHOW.exe` não estiver rodando, abre; se a luz do dia da agenda dele já passou (seg-sex 04:40, sáb-dom 07:30), chama `luz_restaurar()`. Fica no Registro. `lumikit.vigia=false` desliga. Backup do anterior: `C:\OXShow\bak\oxshow.py-antes-vigia-lumikit-20261129`.

## Travada de 03/12/2026 e autovigia
- 03/12 06h57 → 08h28: OX Show travado (telão parado na mesma imagem, painel /show sem acesso). Causa: a tarefa agendada abre o pythonw em prioridade ABAIXO do normal e o render dos cortes da Bora Contá (`C:\render`, fila.py + Remotion + ffmpeg) rodava em prioridade normal no mesmo PC; o OX Show ficou sem vez (até `tasklist` estourava 15 s) e o servidor :8710 parou de responder.
- Correção: `prioridade_alta()` põe o OX Show ACIMA do normal ao abrir; `fila.py` do render baixa a própria prioridade (filhos herdam); `laco_autovigia` testa `GET /` a cada 30 s e, com 6 falhas seguidas (~3 min, fora de 20:57–21:03), grava `oxshow-travou-*.txt` (pilha de todas as threads) e reabre o OX Show direto pelo `pythonw.exe` do `sys.base_prefix` (o atalho `Python\bin\pythonw.exe` já ficou parado na abertura). `autovigia=false` no config desliga.
- Backup: `C:\OXShow\bak\oxshow.py-antes-autovigia-20261203`.

## 08/12/2026: vídeo travando e volume do Vymber
- Edge do telão pausava o vídeo (sem som) "to save power" achando a janela escondida → vigia da página recarregava a cada 1-5 min (tranco). `abrir_telao` agora passa `CalculateNativeWinOcclusion` desligado + `--disable-background-media-suspend` e afins. Backup `C:\OXShow\bak\oxshow.py-antes-edge-sem-pausa-20261208`.
- Vymber abre sempre em 100%: `laco_vymber_auto` grava o volume em uso a cada 30 s em `C:\OXShow\volume_musica.json` (só tocando, fora do sorteio, fora da restauração) e `abrir_vymber` chama `_vy_volume_restaurar` (aplica assim que o jPlayer existe e segura por 30 s). Backup `bak\oxshow.py-antes-volume-salvo-20261208`.
- Telão sempre na frente: `telao_na_frente()` no `laco_vigia` (5 s) acha a janela do telão (título "OX Show - Telão"/"Sorteio OX" ou o PID do Edge) e, se estiver atrás de outra janela ou fora do monitor do telão, põe TOPMOST cobrindo o monitor (sem roubar o foco). `telao.sempre_na_frente=false` desliga. Motivo: alguém pelo RustDesk mexeu na configuração de tela e abriu a mesa de som por cima do LED. Backup `bak\oxshow.py-antes-telao-na-frente-20261208`.
- Monitor do telão pelo aparelho: `monitores()` traz `saida` (\.\DISPLAYn) e `aparelho` (id do monitor); `monitor_do_telao()` escolhe o que tem `telao.monitor_aparelho` (padrão `NOVE45E` = NovaStar do LED) e só cai no "secundario" se não achar. Em 08/12 o PC tinha também um monitor HDMI genérico (XXX0000) e o LED virou o principal. Backup `bak\oxshow.py-antes-monitor-novastar-20261208`.
- Tela cheia por vídeo: na lista de vídeos do painel, "Na moldura"/"Tela cheia" (`video_cfg(arq)["cheia"]`); rodízio e "Passar agora" mandam `tela_cheia` e o template some só enquanto aquele vídeo passa.
- Transição moldura ↔ tela cheia (`telao.html`, `#troca` + `sincronizarTela()`): quando `template.ativo` muda, faixas diagonais fecham a tela com "OX" no meio (~0,6 s), a troca acontece por baixo e abre (~0,7 s). Respeita `prefers-reduced-motion`.
- YouTube no telão (08/12): o vídeo do YouTube entra NA LISTA de vídeos do telão (painel, aba Telão, "Vídeo do YouTube" > "Adicionar à lista"; `POST /api/videos/youtube`, guardado em `DADOS["videos"]["youtube:<id>"]` com título do oEmbed sem emoji). O mesmo vídeo pode entrar várias vezes (colar o link de novo ou botão "Duplicar", que copia as opções logo abaixo; `POST /api/videos/duplicar`): chaves `youtube:<id>`, `youtube:<id>~2`, `~3`... (`yt_vid()` tira o sufixo). Tem as mesmas opções de um vídeo da pasta (vezes por dia, loop/rodízio, moldura ou tela cheia) e mais o trecho: "Começa em" e "Termina em" (m:ss; `inicio`/`fim` em segundos, fim > início). SEMPRE sem som (pedido do dono: só a imagem; `mudo=True` forçado + `--mute-audio`). Quando o trecho acaba (fim escolhido ou fim do vídeo) segue a programação: repete (loop único), passa o rodízio ou volta à tela padrão.
  - Como aparece: o vídeo roda num Edge próprio em modo app (perfil `C:\OXShow	elao-youtube` = cópia do perfil Premium da música, porta CDP 9336), página normal do vídeo (o modo embed sem site de origem dá erro 153) com CSS que deixa só o player, em tela cheia ATRÁS do telão. O OX Show copia os quadros da página pelo protocolo de depuração (`Page.startScreencast`, JPEG ~30 quadros/s, com ack de cada quadro; `_ytt_transmitir`) e serve em `GET /telao/youtube.mjpg?id=<id do passo>` (só local, multipart/x-mixed-replace). O telão mostra num `<img id="yti" class="camada">`, dentro da moldura ou na tela inteira, e continua sempre por cima. Testado no LED 08/12: sem borda, sem barra, CPU ~24%.
  - NÃO VOLTAR para: janela do YouTube por cima do telão (Edge em modo app recusa TOPMOST e desenha moldura clara de 7 px que não sai com região/DWM/theme-color) nem captura de janela no telão (getDisplayMedia + `--auto-select-desktop-capture-source`: o Edge põe a barra "está compartilhando uma janela" por cima do LED e escurece a tela; e com `--auto-accept-camera-and-microphone-capture` o telão deixa de ver o nome das saídas de som, e o som do telão/sorteio sai no HDMI). O telão abre com `--use-fake-ui-for-media-stream`.
  - Perfil copiado com `robocopy C:\OXShow\youtube C:\OXShow	elao-youtube /E /XD Cache "Code Cache" GPUCache "Service Worker"` com o YouTube da música FECHADO. Se o login cair, recopiar. Backups `bak\*-antes-youtube-*-20261208`.
  - Som da academia: se o telão precisar abrir o microfone para achar a saída da mesa (mensagem "saída de som ok: ... (microfone)"), a interface USB da mesa muda de modo e o Vymber fica mudo; aí o OX Show reabre o Vymber sozinho (`vymber_refazer_som`, ~5 s de pausa). Com `--use-fake-ui-for-media-stream` isso não acontece. Depois de reiniciar o OX Show, conferir que a música está saindo.

## Show de 10/12/2026: LED preto e sem som
- O show rodou do lado do OX Show (agenda 20:59:57, luz, COM25, timecode) e a página do telão chegou a mandar `/telao/fim` do Red Zone, mas o LED ficou preto e a mesa sem som. Único fato fora do normal: o telão estava preso desde 19:17 na cópia `youtube:lzNrQ9s3D-s~2` ("Começa em" 14:50 num vídeo de 8:55: nunca terminava). Causa exata do preto não confirmada.
- Correções (11/12, backups `bak\*-antes-preparo-show-20261211`):
  - `laco_youtube_telao`: trecho que começa depois do fim do vídeo é pulado; sem `repetir`, nenhum vídeo do YouTube fica mais que o trecho + 120 s. Vai para o Registro.
  - `laco_preparar_show`: 4-5 min antes de evento da agenda com passo de telão, tira o YouTube, fecha a janela dele e reabre o telão (`abrir_telao`), confirmando a saída de som da mesa (`SAIDA_OK`). YouTube bloqueado até o fim do evento + 3 min (inserções do YouTube esperam na fila). `telao.preparar_show=false` desliga.
  - `telao.html` `conferirVideoComSom`: vídeo com som manda para o log quando começou e, 5 s depois, tamanho, quadros, pausado/tocando, mudo, saída (mesa ou fora), visível. Se não aparecer em 6 s, também avisa.
  - `/telao/youtube.mjpg` solta a linha quando o YouTube sai (antes ficava uma thread presa por vídeo).

## Template do telão (27/11/2026)
- O LED é 2816x960; o PC manda 1920x1080 e a NovaStar estica. O `#palco` do `telao.html` é desenhado em 2816x960 e comprimido com `scale(innerWidth/2816, innerHeight/960)`; no LED volta à proporção certa (a prévia do painel já mostra no formato do LED). Vídeo da moldura: 2072x792 com `object-fit:fill`.
- Coluna: logo, relógio (Archivo 900, dois-pontos em quadrados vermelhos), data, clima Open-Meteo (ícone pelo `weather_code`, mín/máx/chuva), "Anuncie aqui" revezando com os banners (`anuncio_titulo`/`anuncio_texto` no `telao_template`, opcionais).
- Faixa de baixo: parceiros 20 s, passa uma faixa vermelha inclinada e entram 3 notícias de 9 s cada. Notícias: `GET /telao/noticias` (só localhost) lê o RSS do ge e do g1 (grátis, sem chave), guarda 10 min e tira notícia pesada pelo filtro `NOTICIAS_FORA`.

## Sorteio no OX Show (27/11/2026)
- Página `oxshow/sorteio.html` servida em `/sorteio` (a cena "sorteio" aponta o telão para `http://127.0.0.1:8710/sorteio`). Palco 1920x1080 (o LED mostra o 16:9; o `led` 2816x976 do config não vale).
- Estilo do show das 21h (Red Zone): fumaça vermelha WebGL, letras de pedra, rolo 3D, lajes dos 5 finalistas, varredura e desmoronamento, final em duas lajes e contagem = trecho do próprio Red Zone (`contagem.mp4`, vencedor entra aos 4,74 s).
- Comandos e estado continuam no servidor do sorteio da VPS (`/opt/sorteio-remote`), via `/api/sorteio/sync` do OX Show. Ganhadores do sorteio geral ficam em `C:\OXShow\sorteio_ganhadores.json`.
- Luz: tela de espera ("Mostrar sorteio") = cena 12 "Fita RED ON". Durante o sorteio = cena 5 "SORTEIO" criada no show do Lumikit em 27/11 (cópia da cena 0 STROBO: PAR com dimmer + efeitos cor vermelha e strobo; + valores dos BEAN da cena 10 PAREDE; + Fita1 relé 1). Backup do show em `C:\OXShowk\lumikit_antes_sorteio_20261127.show`. PAR e moving só acendem com a cênica ligada (Izy, manual).
- Música (desde 29/11, pedido do dono): a música NUNCA para. Em "Mostrar sorteio" a música do dia cai para metade e a música de espera (`sorteio-espera.m4a`) toca por cima (passo `som` com `"musica": "abaixar"`, recolocado em 30/11; backup `C:\OXShow\bak\dados.json-antes-espera-20261130`); ela sai quando o sorteio começa. Quando o sorteio começa, o que estiver tocando (YouTube ou Vymber) cai para metade do volume (`sorteio_musica_baixar`); no ganhador a página chama `POST /api/sorteio/ganhou` e o volume volta ao de antes. Se o sorteio sair do telão por outro caminho, `telao_mostrar` também devolve o volume.
- Volume do sorteio (08/12, pedido do dono: "muito baixo"): +15% em `sorteio.html` (`VOLUME_SORTEIO = 1.15`), ganho depois do compressor e um limitador em -1 dB para não estourar; o vídeo da contagem também passa por ele (`createMediaElementSource`). Para mudar de novo, só essa constante.
- Fim: o nome do ganhador fica 30 s; depois a página chama `POST /api/sorteio/fim` e o OX Show roda a cena `normal` (telão na programação, luz pelo horário). Se começar outro sorteio ou voltarem ao início antes, não dispara.
- Mídia (fora do git) em `C:\OXShow\midia\sorteio\`: `abertura/fundo/contagem.mp4` (1920x1080, recorte 3200:1800:917:0 nos dois primeiros para esconder legenda queimada), `pedra.jpg`, `fontes/*.woff2`, `sons/*.mp3` (SFX Kit). Vídeos antigos 2816 em `bak-2816\`.
- Teste: `/sorteio?demo=40&atraso=300` ou `?demo=aovivo:3`.
- Botão "Sorteio de teste" no painel (aba Sorteio): `POST /api/sorteio/teste` põe um comando local que vai na próxima `/api/sorteio/sync` (vale 20 s); a página sorteia 40 nomes inventados com rótulo "Sorteio de teste", luz e volta automática normais, ganhador não é guardado.

## Regra de ouro (até a virada)
O **evento das 21h (seg-sex)** continua no REAPER até a migração. Por isso: agenda vem **desativada**, `telao.abrir_automatico=false`, e `janela_protegida` trava comandos manuais 20:58–21:03 em dias úteis. Migração = testar fora do horário → desligar REAPER/OBS do início do Windows (as tarefas `Mudar_Para_Cena_*` já não existem; ver levantamento) → ativar agenda e `abrir_automatico` → tirar `janela_protegida`.

## Pendências
- Instalar e testar no PC real (monitor do LED, autoplay com som, Lumikit `timeline_play` sem MTC — se não tocar, gerar MTC via winmm/loopMIDI).
- Confirmar o que a COM25 faz; índice da timeline do show no Lumikit.
- Música: cliente precisa licença ECAD; arquivos próprios (não Spotify).
- Mesa Duonn AXIOS16E: protocolo WebSocket binário (falta HAR).
- Fase 2: alerta WhatsApp (chip de avisos do OX Cloud); fase 3 opcional: DMX próprio sem Lumikit.

## 21/12/2026: blindagem do YouTube no telão (telão preto)
- Telão ficou preto ~18h43–19h42 com o vídeo "GYM MOTIVACION-CBUM" (8 h de duração) "tocando", sem erro no log. O vídeo tem imagem nesse trecho (conferido): causa exata não confirmada; suspeita = anúncio no meio (login Premium do telão), vídeo/cópia de imagem travados.
- `_ytt_vigia` (a cada ~1 s no `laco_youtube_telao`): anúncio no meio → sai na hora (pede refazer login Premium); "continuar assistindo?" → clica; vídeo parado 15 s → sai; página sem imagem 10 s → sai; vídeo preto 10 s (brilho medido num canvas 32x18 na própria página) → sai; quadros sem chegar 8 s com vídeo andando → reconecta a cópia, 15 s depois sai.
- `telao.html` mede a imagem que de fato está no LED (img #yti num canvas) e, preta 10 s, chama `POST /telao/yt-preto` → sai.
- Toda saída vai para o Registro com o motivo e segue a programação. Config `youtube_telao.vigia=false` desliga; limites `vigia_travado_s`, `vigia_preto_s`, `vigia_claro_min`.
- CBUM com "Termina em 10:00" e cópia `youtube:lzNrQ9s3D-s~2` removida (21/12). Backups `bak\*-antes-blindagem-youtube-20261221`, `bak\dados.json-antes-cbum-10min-20261221`.

## 22/12/2026: rodízio avança depois da inserção + Histórico completo
- Evandro: entre os personais ("X vezes por dia") passava sempre o mesmo vídeo do rodízio (voltava do zero). `laco_insercoes` agora avança `RODIZIO` ao interromper o rodízio: depois da inserção vem o PRÓXIMO.
- "telao int03" (renomeado "ANUNCIO TELAO" no painel; vídeo antigo de 5:44 com todas as propagandas antigas) saiu do rodízio (Só quando mandar), a pedido.
- Histórico (pedido do usuário): `historico/AAAA-MM-DD.jsonl` (120 dias). `historico(tipo, texto, quem)`; tipos telão / alteração / comando / registro / falha / sistema. `laco_historico_telao` anota cada troca do telão (inclusive cada volta do rodízio) com o motivo (`novo["origem"]` no `telao_mostrar`, vindo de `CTX.origem` thread-local: painel = `_origem()`, cena, evento, "X vezes por dia (Nª)"). PUT `/api/dados/<col>` grava o antes → depois (`historico_alteracao`; vídeos em texto: tipo, moldura/tela cheia, vezes, trecho, nome); avisa "(N itens mudaram de uma vez)" (sinal de aba velha do painel regravando a lista). Envio/apagar/YouTube e comandos POST também. `GET /api/historico?dia=&tipo=`. Painel: aba Registro › "Histórico completo" (dia, filtro, busca). painel.html também na VPS antiga (/var/www/oxshow-web).
- Pendente (não autorizado ainda): painel grava a lista INTEIRA de vídeos de quando a página abriu (`salvarVideo`), então uma aba velha desfaz mudanças de outra pessoa.
- Backups `bak\*-antes-historico-20261222`, `bak\dados.json-antes-int03-manual-20261222`; VPS `painel.html.antes-historico-20261222`.

"""OX Show - telão, música, luz e luz ambiente da OXFITNESS num lugar só.

Roda no PC da academia. Serve:
  /        painel de controle (PIN)
  /telao   página que vai em tela cheia no painel de LED (vídeo, site, imagem e a música do dia)
Só usa a biblioteca padrão do Python; pyserial é opcional (luz ambiente na COM).
"""
import base64
import hashlib
import ctypes
import unicodedata
import http.client
import queue
import datetime
import json
import logging
import mimetypes
import os
import random
import re
import socket
import struct
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from logging.handlers import RotatingFileHandler
from urllib.parse import quote, unquote, urlencode, urlparse, parse_qs

PASTA = os.path.dirname(os.path.abspath(__file__))
mimetypes.add_type("font/woff2", ".woff2")
CONFIG_PATH = os.environ.get("OX_CONFIG") or os.path.join(PASTA, "config.json")

log = logging.getLogger("oxshow")
log.setLevel(logging.INFO)
_h = RotatingFileHandler(os.path.join(PASTA, "oxshow.log"), maxBytes=2_000_000, backupCount=3, encoding="utf-8")
_h.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
log.addHandler(_h)
if sys.stderr:  # pythonw não tem console
    log.addHandler(logging.StreamHandler())


def ler_json(caminho, padrao=None):
    try:
        with open(caminho, encoding="utf-8-sig") as f:
            return json.load(f)
    except FileNotFoundError:
        return padrao


def gravar_json(caminho, obj):
    tmp = caminho + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=2)
    os.replace(tmp, caminho)


CFG = ler_json(CONFIG_PATH)
BASE = os.path.dirname(CONFIG_PATH)
MIDIA = os.path.abspath(os.path.join(BASE, CFG.get("pasta_midia", "midia")))
DADOS_PATH = os.path.join(BASE, CFG.get("arquivo_dados", "dados.json"))
REGISTRO_PATH = os.path.join(BASE, "registro.json")
DADOS_LOCK = threading.Lock()
DADOS = ler_json(DADOS_PATH, {})
for _k, _v in (("cenas", []), ("eventos", []), ("agenda", []), ("musica", {"programacao": []}),
               ("telao_padrao", {"modo": "preto"}), ("videos", {}),
               ("telao_template", {"ativo": False, "troca_banner": 12, "cidade": "Tubarão", "lat": -28.4667, "lon": -49.0069}),
               ("telao_config", {"funcionamento": {"0": ["05:00", "23:59"], "1": ["05:00", "23:59"], "2": ["05:00", "23:59"],
                                                   "3": ["05:00", "23:59"], "4": ["05:00", "23:59"], "5": ["08:00", "17:00"],
                                                   "6": ["08:00", "14:00"]},
                                 "volume_musica_com_video": 10})):
    DADOS.setdefault(_k, _v)

EXT_VIDEO = {".mp4", ".webm", ".mov", ".m4v"}
EXT_IMAGEM = {".jpg", ".jpeg", ".png", ".webp", ".gif"}
EXT_AUDIO = {".mp3", ".m4a", ".aac", ".ogg", ".wav", ".flac"}


def agora():
    return datetime.datetime.now()


# ================================================================ estado compartilhado com o telão

class Estado:
    """Estado que a página do telão espelha. Cada mudança acorda quem está ouvindo (SSE)."""

    def __init__(self):
        self.cond = threading.Condition()
        self.versao = 0
        self.telao = {"modo": "padrao", "id": 0}
        self.musica = {"faixa": None, "id": 0, "volume": 0, "tocando": False}
        self.controle = {"pausado": False, "volume": 100}
        self.som = {"arquivo": None, "id": 0, "repetir": False}  # som avulso (ex.: espera do sorteio), por cima de tudo
        self.clientes = 0
        self.ultimo_contato = 0.0

    def publicar(self):
        with self.cond:
            self.versao += 1
            self.cond.notify_all()

    def foto(self):
        t = self.telao_efetivo()
        if t.get("modo") == "youtube":  # o telão só captura a janela do YouTube depois que o vídeo já está rodando
            t["pronto"] = bool(YTT.get("pronto") and YTT.get("id") == t.get("id"))
        return {"telao": t, "musica": dict(self.musica), "controle": dict(self.controle), "som": dict(self.som),
                "template": {"ativo": False} if t.get("tela_cheia") else template_atual()}

    def telao_efetivo(self):
        t = dict(self.telao)
        if t.get("modo") == "padrao":
            p = dict(DADOS.get("telao_padrao") or {"modo": "preto"})
            if p.get("modo") == "rodizio":
                loops = videos_em_loop()
                if not loops:
                    return {"modo": "preto", "id": t["id"], "padrao": True, "rodizio": True}
                arq = loops[RODIZIO["i"] % len(loops)]
                return passo_video(arq, repetir=len(loops) == 1, id=t["id"] + RODIZIO["n"], padrao=True, rodizio=True)
            p["id"] = t["id"]
            p["padrao"] = True
            return p
        return t


ESTADO = Estado()
_seq = [0]


def proximo_id():
    _seq[0] += 1
    return int(time.time() * 1000) * 10 + _seq[0] % 10


RODIZIO = {"i": 0, "n": 0}


def video_cfg(arquivo):
    return (DADOS.get("videos") or {}).get(arquivo) or {}


# Vídeo do YouTube na lista do telão (08/12/2026): entra em DADOS["videos"] com a chave "youtube:<id>" e tem as
# mesmas opções de um vídeo enviado (loop, X vezes por dia, só quando mandar, moldura ou tela cheia). Sempre sem som.
YT_PREFIXO = "youtube:"


def e_youtube(arquivo):
    return str(arquivo or "").startswith(YT_PREFIXO)


def yt_vid(arquivo):
    """O mesmo vídeo pode estar várias vezes na lista (trechos diferentes): youtube:<id>, youtube:<id>~2, ~3..."""
    return str(arquivo)[len(YT_PREFIXO):].split("~", 1)[0]


def yt_chave_livre(vid):
    lista = DADOS.get("videos") or {}
    chave, n = YT_PREFIXO + vid, 1
    while chave in lista:
        n += 1
        chave = f"{YT_PREFIXO}{vid}~{n}"
    return chave


def videos_todos():
    """Vídeos da pasta + vídeos do YouTube da lista (na ordem em que foram adicionados)."""
    return listar("videos", EXT_VIDEO) + [k for k in (DADOS.get("videos") or {}) if e_youtube(k)]


def nome_video(arquivo):
    if e_youtube(arquivo):
        return video_cfg(arquivo).get("titulo") or "YouTube " + yt_vid(arquivo)
    return video_cfg(arquivo).get("titulo") or os.path.splitext(arquivo)[0]


def passo_video(arquivo, **extra):
    """O que o telão mostra para um vídeo da lista (arquivo da pasta ou YouTube), com as opções dele."""
    c = video_cfg(arquivo)
    if e_youtube(arquivo):
        vid = yt_vid(arquivo)
        d = {"modo": "youtube", "video": vid, "url": "https://youtu.be/" + vid, "arquivo": arquivo,
             "titulo": nome_video(arquivo), "mudo": True, "tela_cheia": bool(c.get("cheia")),
             "inicio": int(c.get("inicio") or 0), "fim": int(c.get("fim") or 0)}
    else:
        d = {"modo": "video", "arquivo": arquivo, "mudo": not c.get("som"), "tela_cheia": bool(c.get("cheia"))}
    d.update(extra)
    return d


def videos_em_loop():
    return [v for v in videos_todos() if video_cfg(v).get("tipo") == "loop"]


DUCK = {"ativo": False, "pausou_externa": False}


def atualizar_som_video():
    """Vídeo com som no telão: a música baixa (ou o rádio do navegador pausa) enquanto ele passa; depois volta."""
    t = ESTADO.telao_efetivo()
    quer = t.get("modo") == "video" and not t.get("mudo") and ESTADO.clientes > 0
    if quer == DUCK["ativo"]:
        return
    DUCK["ativo"] = quer
    MUSICA.publicar()
    if not ESTADO.musica.get("faixa"):  # música do dia ainda no navegador (Vymber): pausa e retoma
        if quer:
            def pausar():
                try:
                    if vymber_aberto():
                        vymber_comando({"tipo": "pausar"})
                    else:
                        midia_windows_comando("pausar")
                    DUCK["pausou_externa"] = True
                except Exception as e:
                    log.info("vídeo com som: não pausei o rádio (%s)", e)
            threading.Thread(target=pausar, daemon=True).start()
        elif DUCK["pausou_externa"]:
            DUCK["pausou_externa"] = False
            threading.Thread(target=lambda: vymber_comando({"tipo": "tocar"}) if vymber_aberto() else midia_windows_comando("retomar"),
                             daemon=True).start()


def telao_mostrar(passo):
    modo = passo.get("modo", "padrao")
    if modo == "video" and e_youtube(passo.get("arquivo")):  # vídeo do YouTube da lista
        if passo["arquivo"] not in (DADOS.get("videos") or {}):
            raise FileNotFoundError(f"Vídeo do YouTube não está mais na lista: {passo['arquivo']}")
        passo = passo_video(passo["arquivo"], **{k: passo[k] for k in ("tela_cheia", "repetir") if k in passo})
        modo = "youtube"
    novo = {"modo": modo, "id": proximo_id(), "origem": origem_atual()}
    if modo == "video":
        novo.update(arquivo=passo["arquivo"], repetir=bool(passo.get("repetir")), mudo=bool(passo.get("mudo")),
                    tela_cheia=bool(passo.get("tela_cheia")))
        if not os.path.isfile(caminho_midia("videos", passo["arquivo"])):
            raise FileNotFoundError(f"Vídeo não encontrado: {passo['arquivo']}")
    elif modo == "imagem":
        novo.update(arquivo=passo["arquivo"])
    elif modo == "site":
        # o sorteio ocupa o LED inteiro (fora da moldura do template)
        novo.update(url=passo["url"], tela_cheia=bool(passo.get("tela_cheia", "/sorteio" in passo["url"])))
    elif modo == "youtube":
        # só a imagem: o som do vídeo do YouTube nunca vai para a mesa (pedido 08/12)
        novo.update(video=ytt_video_id(passo.get("url") or passo.get("video") or ""), mudo=True,
                    tela_cheia=bool(passo.get("tela_cheia")), repetir=bool(passo.get("repetir")),
                    inicio=max(0, int(passo.get("inicio") or 0)), fim=max(0, int(passo.get("fim") or 0)))
        novo["url"] = "https://youtu.be/" + novo["video"]
        if passo.get("arquivo"):
            novo.update(arquivo=passo["arquivo"], titulo=passo.get("titulo") or nome_video(passo["arquivo"]))
    elif modo not in ("padrao", "preto"):
        raise ValueError(f"Modo de telão desconhecido: {modo}")
    ESTADO.telao = novo
    ESTADO.controle["pausado"] = False  # vídeo novo sempre começa tocando
    ESTADO.publicar()
    atualizar_som_video()
    if SORTEIO_MUSICA["volume"] is not None and not sorteio_no_telao():
        threading.Thread(target=sorteio_musica_voltar, daemon=True).start()


SOM_PAUSOU = {"musica": False}


def som_tocar(arquivo, repetir=True, pausar_musica=True):
    """Som avulso no telão (vai para a mesa como o resto). A música do dia pausa enquanto ele toca,
    a não ser que pausar_musica=False (música de espera do sorteio: toca por cima, a música só abaixa)."""
    if not os.path.isfile(caminho_midia("sons", arquivo)):
        raise FileNotFoundError(f"Som não encontrado: {arquivo}")
    if pausar_musica and not ESTADO.som.get("arquivo") and not SOM_PAUSOU["musica"]:
        try:
            executar_passo({"tipo": "musica", "acao": "pausar"})
            SOM_PAUSOU["musica"] = True
        except Exception as e:
            log.warning("som: não pausei a música (%s)", e)
    ESTADO.som = {"arquivo": arquivo, "id": proximo_id(), "repetir": bool(repetir)}
    ESTADO.publicar()


def som_parar(retomar=True):
    if ESTADO.som.get("arquivo"):
        ESTADO.som = {"arquivo": None, "id": proximo_id(), "repetir": False}
        ESTADO.publicar()
    if retomar and SOM_PAUSOU["musica"]:
        SOM_PAUSOU["musica"] = False
        try:
            executar_passo({"tipo": "musica", "acao": "retomar"})
        except Exception as e:
            log.warning("som: não retomei a música (%s)", e)


def telao_controle(p):
    a = p.get("acao")
    if a == "volume":
        ESTADO.controle["volume"] = max(0, min(100, int(p["volume"])))
    elif a in ("pausar", "tocar"):
        ESTADO.controle["pausado"] = a == "pausar"
    elif a in ("proximo", "anterior"):
        videos = videos_todos()
        if not videos:
            raise ValueError("Nenhum vídeo na pasta de vídeos")
        t = ESTADO.telao_efetivo()
        atual = t.get("arquivo") if t.get("modo") in ("video", "youtube") else None
        i = videos.index(atual) if atual in videos else -1
        i = (i + (1 if a == "proximo" else -1)) % len(videos)
        ESTADO.controle["pausado"] = False
        telao_mostrar({"modo": "video", "arquivo": videos[i]})
    else:
        raise ValueError(f"Ação de telão desconhecida: {a}")
    ESTADO.publicar()
    if ESTADO.clientes == 0:
        raise ValueError("Comando guardado, mas o telão ainda está no OBS: a janela do OX Show não está aberta no LED")


def caminho_midia(sub, nome):
    p = os.path.abspath(os.path.join(MIDIA, sub, nome))
    if not p.startswith(MIDIA + os.sep):
        raise ValueError("Caminho inválido")
    return p


def listar(sub, exts):
    pasta = os.path.join(MIDIA, sub)
    if not os.path.isdir(pasta):
        return []
    return sorted(f for f in os.listdir(pasta) if os.path.splitext(f)[1].lower() in exts)


def template_atual():
    """Moldura do telão: vídeo dentro + relógio, clima, banners (midia/template/banners) e parceiros (midia/template/parceiros)."""
    t = dict(DADOS.get("telao_template") or {})
    t["banners"] = listar(os.path.join("template", "banners"), EXT_IMAGEM)
    t["parceiros"] = listar(os.path.join("template", "parceiros"), EXT_IMAGEM | {".txt"})  # .txt = parceiro só com o nome
    t["logo"] = next((f for f in listar("template", EXT_IMAGEM) if f.lower().startswith("logo")), None)
    return t


# ---------------- notícias da faixa do telão (RSS grátis do g1/ge, sem chave; guardadas 10 min)
NOTICIAS_FEEDS = [("ge", "https://ge.globo.com/rss/ge/"), ("g1", "https://g1.globo.com/rss/g1/")]
# telão de academia: fora notícia pesada
NOTICIAS_FORA = re.compile(r"\b(morr\w*|mort[eoa]s?|mata\w*|matou|assassin\w*|estupr\w*|abus\w*|tiros?|balead\w*|crime\w*|pres[oa]s?|pris[ãa]o|"
                           r"pol[íi]cia\w*|acidente\w*|trag[ée]dia\w*|corpo|vel[óo]rio|enterr\w*|sequestr\w*|suic[íi]d\w*|viol[êe]ncia|guerra|"
                           r"faca\w*|esfaque\w*|afog\w*|v[íi]tima\w*|feminic\w*|homic\w*|drogas?|tr[áa]fico|ao vivo)\b", re.I)
_NOTICIAS = {"em": 0, "itens": []}
_NOTICIAS_TRAVA = threading.Lock()


def _baixar_feed(fonte, url):
    import xml.etree.ElementTree as ET
    from email.utils import parsedate_to_datetime
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (OX Show)"})
    with urllib.request.urlopen(req, timeout=8) as r:
        raiz = ET.fromstring(r.read())
    itens = []
    for it in raiz.iter("item"):
        titulo = re.sub(r"\s+", " ", (it.findtext("title") or "")).strip()
        titulo = re.sub(r"\s+-\s+globoesporte\.com$", "", titulo)
        if not titulo or len(titulo) < 25 or NOTICIAS_FORA.search(titulo):
            continue
        try:
            quando = parsedate_to_datetime(it.findtext("pubDate") or "").timestamp()
        except Exception:
            quando = 0
        itens.append({"fonte": fonte, "titulo": titulo, "quando": quando})
    return itens[:10]


def noticias():
    with _NOTICIAS_TRAVA:
        if time.time() - _NOTICIAS["em"] < 600 and _NOTICIAS["itens"]:
            return _NOTICIAS["itens"]
        listas = []
        for fonte, url in NOTICIAS_FEEDS:
            try:
                listas.append(_baixar_feed(fonte, url))
            except Exception as e:
                log.warning("notícias %s: %s", fonte, e)
        # intercala as fontes (ge, g1, ge, g1...)
        itens = [x for grupo in zip(*[l for l in listas if l]) for x in grupo] if listas else []
        resto = [x for l in listas for x in l if x not in itens]
        itens = (itens + resto)[:16]
        if itens:
            _NOTICIAS.update(em=time.time(), itens=itens)
        else:
            _NOTICIAS["em"] = time.time() - 480  # sem internet: tenta de novo em 2 min
        return _NOTICIAS["itens"]


def listar_midia():
    musicas = os.path.join(MIDIA, "musicas")
    playlists = {}
    if os.path.isdir(musicas):
        for nome in sorted(os.listdir(musicas)):
            if os.path.isdir(os.path.join(musicas, nome)):
                playlists[nome] = len(listar(os.path.join("musicas", nome), EXT_AUDIO))
    tpl = template_atual()
    return {"videos": listar("videos", EXT_VIDEO), "imagens": listar("imagens", EXT_IMAGEM), "playlists": playlists,
            "banners": tpl["banners"], "parceiros": tpl["parceiros"]}


# ================================================================ música do dia

class Musica:
    def __init__(self):
        self.lock = threading.RLock()
        self.playlist = None       # playlist tocando agora
        self.manual = None         # playlist escolhida na mão (vale até a próxima faixa de horário)
        self.faixa_horario = None  # índice da faixa de horário ativa
        self.volume_base = 60
        self.volume_manual = None
        self.pausada = False
        self.fila = []
        self.atual = None
        self.historico = []

    def faixa_ativa(self):
        hm = agora().strftime("%H:%M")
        for i, f in enumerate(DADOS["musica"].get("programacao", [])):
            if f.get("ativo", True) is False:
                continue
            dias = f.get("dias", [0, 1, 2, 3, 4, 5, 6])
            if agora().weekday() in dias and f["inicio"] <= hm < f["fim"]:
                return i, f
        return None, None

    def tick(self):
        with self.lock:
            i, f = self.faixa_ativa()
            if i != self.faixa_horario:
                self.faixa_horario = i
                self.manual, self.volume_manual = None, None
                if f:
                    self.volume_base = int(f.get("volume", 60))
                    self.trocar_playlist(f["playlist"])
                else:
                    self.trocar_playlist(None)

    def trocar_playlist(self, nome):
        self.playlist, self.fila, self.historico = nome, [], []
        self.proxima()

    def faixas(self, nome):
        return listar(os.path.join("musicas", nome), EXT_AUDIO) if nome else []

    def proxima(self):
        with self.lock:
            nome = self.manual or self.playlist
            if nome and not self.fila:
                self.fila = self.faixas(nome)
                random.shuffle(self.fila)
            if self.atual:
                self.historico = (self.historico + [self.atual])[-50:]
            self.atual = self.fila.pop(0) if nome and self.fila else None
            self.publicar(nova=True)

    def publicar(self, nova=False):
        nome = self.manual or self.playlist
        m = ESTADO.musica
        if nova:
            m["id"] = proximo_id()
        m["faixa"] = f"musicas/{nome}/{self.atual}" if self.atual else None
        m["nome"] = os.path.splitext(self.atual)[0] if self.atual else None
        m["playlist"] = nome
        m["volume"] = self.volume_manual if self.volume_manual is not None else self.volume_base
        if DUCK["ativo"]:
            m["volume"] = min(m["volume"], int((DADOS.get("telao_config") or {}).get("volume_musica_com_video", 10)))
        m["tocando"] = bool(self.atual) and not self.pausada
        ESTADO.publicar()

    def acao(self, passo):
        with self.lock:
            a = passo.get("acao")
            if a == "pausar":
                self.pausada = True
            elif a == "retomar":
                self.pausada = False
            elif a == "volume":
                self.volume_manual = max(0, min(100, int(passo["volume"])))
            elif a == "proxima":
                self.pausada = False
                self.proxima()
                return
            elif a == "anterior":
                if not self.historico:
                    raise ValueError("Não tem música anterior nesta playlist")
                if self.atual:
                    self.fila.insert(0, self.atual)
                self.atual = self.historico.pop()
                self.pausada = False
                self.publicar(nova=True)
                return
            elif a == "playlist":
                if passo["playlist"] not in listar_midia()["playlists"]:
                    raise ValueError(f"Playlist não encontrada: {passo['playlist']}")
                self.manual, self.fila = passo["playlist"], []
                self.pausada = False
                self.proxima()
                return
            elif a == "programacao":
                self.manual, self.volume_manual, self.fila = None, None, []
                self.faixa_horario = -1
                self.tick()
                return
            else:
                raise ValueError(f"Ação de música desconhecida: {a}")
            self.publicar()


MUSICA = Musica()


# ================================================================ Lumikit (luz do palco, pela API WebRemote)

def lumikit(caminho):
    url = CFG["lumikit"].get("url", "http://127.0.0.1:5000").rstrip("/") + "/services/" + caminho
    try:
        with urllib.request.urlopen(url, timeout=3) as r:
            return json.loads(r.read().decode("utf-8-sig")).get("data")
    except OSError as e:
        raise ConnectionError(f"Lumikit não respondeu ({e})")


def nome_item(x):
    return x.get("name", "") if isinstance(x, dict) else str(x)


def luz_info(pagina):
    cenas = lumikit(f"edmx_get_scenes_status/{int(pagina)}") or []
    ativa = (lumikit("edmx_get_active_scene") or [{}])[0]
    blackout = (lumikit("main_is_blackout_on") or [{}])[0].get("blackout")
    try:
        timelines = [nome_item(t) for t in (lumikit("timeline_get_names") or [])]
    except ConnectionError:
        timelines = []
    # cues do Lumikit (página 1): os programas de luz da agenda dele ("4:30", "19:00", "Timeline", "Fim")
    try:
        g = (lumikit("cues_get_page_status/0") or [{}])[0]
        cues = [{"indice": i, "nome": c.get("name", ""), "cor": c.get("color"), "ativo": str(c.get("active", "")).lower() == "true"}
                for i, c in enumerate(g.get("items") or []) if c.get("name")]
    except (ConnectionError, AttributeError, IndexError):
        cues = []
    try:
        tl = (lumikit("timeline_get_status") or [{}])[0]
    except ConnectionError:
        tl = {}
    return {
        "ok": True, "pagina": int(pagina),
        "cenas": [{"nome": c.get("name", ""), "cor": c.get("color")} for c in cenas],
        "ativa": {"pagina": int(ativa.get("activePage", -1)), "cena": int(ativa.get("activeScene", -1))},
        "blackout": str(blackout).lower() == "true",
        "timelines": timelines,
        "cues": cues,
        "timeline": {"tocando": tl.get("status") == "playing", "nome": tl.get("name"), "posicao": tl.get("position")},
    }


def luz_restaurar():
    """Volta a luz para a de agora pelo horário (depois do sorteio, por exemplo). Cues da página 1 do Lumikit:
    0 "4:30" (LED branco do dia), 1 "19:00" (moving na parede + LED branco), 4 "Moving" (só moving).
    Seg-sex depois do show das 21h: cena FIM (LED vermelho + PAR) e, das 21:15 às 23:55, moving 15 min a cada 30."""
    agora = datetime.datetime.now()
    hm = agora.hour * 60 + agora.minute
    lumikit("main_set_blackout_off")
    if agora.weekday() < 5 and hm >= 21 * 60:
        lumikit("edmx_change_scene/0/11")
        if 21 * 60 + 15 <= hm < 23 * 60 + 55 and agora.minute % 30 >= 15:
            lumikit("cues_press/0/4")
        else:
            lumikit("cues_release_all")
    else:
        lumikit("edmx_change_scene/0/8")
        lumikit("cues_press/0/" + ("1" if hm >= 19 * 60 else "0"))


# ================================================================ luz ambiente (COM)

COM_LOCK = threading.Lock()


def ambiente_enviar(cena_id):
    amb = CFG["ambiente"]
    cena = next((c for c in amb["cenas"] if str(c["id"]) == str(cena_id)), None)
    if not cena:
        raise ValueError(f"Cena de ambiente {cena_id} não cadastrada")
    try:
        import serial
    except ImportError:
        raise ConnectionError("pyserial não instalado (luz ambiente indisponível)")
    dados = bytes.fromhex(cena["bytes"])
    erros = []
    with COM_LOCK:
        for vel in amb.get("velocidades", [9600, 115200]):
            try:
                with serial.Serial(amb["porta"], vel, timeout=1) as ser:
                    time.sleep(0.5)
                    ser.write(dados)
                return
            except Exception as e:
                erros.append(f"{vel}: {e}")
    raise ConnectionError(f"Não consegui usar a {amb['porta']} ({'; '.join(erros)})")


def porta_com_existe():
    try:
        from serial.tools import list_ports
        return any(p.device.upper() == CFG["ambiente"]["porta"].upper() for p in list_ports.comports())
    except ImportError:
        return False


# ================================================================ MIDI timecode (luz do show das 21h)
# O Lumikit roda a timeline do show presa ao timecode que chega pelo loopMIDI. Antes vinha do REAPER
# (projeto RP OX: gerador de 94,5 s, 25 quadros/s, começando em 00:00:00:00). Aqui: quarter-frames F1 + full frame.

MTC = {"t": None, "parar": threading.Event(), "estado": "parado"}


def _midi_porta(trecho):
    w = ctypes.windll.winmm

    class CAPS(ctypes.Structure):
        _fields_ = [("wMid", ctypes.c_ushort), ("wPid", ctypes.c_ushort), ("v", ctypes.c_uint), ("nome", ctypes.c_wchar * 32),
                    ("t", ctypes.c_ushort), ("vo", ctypes.c_ushort), ("no", ctypes.c_ushort), ("cm", ctypes.c_ushort), ("sup", ctypes.c_uint)]
    for i in range(w.midiOutGetNumDevs()):
        c = CAPS()
        w.midiOutGetDevCapsW(i, ctypes.byref(c), ctypes.sizeof(c))
        if trecho.lower() in c.nome.lower():
            return i, c.nome
    raise ConnectionError(f"Porta MIDI '{trecho}' não encontrada (o loopMIDI está aberto?)")


def _mtc_rodar(segundos, fps, porta, zerar=0.0):
    w = ctypes.windll.winmm
    idx, nome = _midi_porta(porta)
    h = ctypes.c_void_p()
    r = w.midiOutOpen(ctypes.byref(h), idx, None, None, 0)
    if r:
        raise ConnectionError(f"Não abri a porta MIDI {nome} (erro {r})")
    taxa = {24: 0, 25: 1, 29: 2, 30: 3}.get(fps, 1)
    w.timeBeginPeriod(1)
    try:
        # full frame 00:00:00:00 (posiciona o receptor)
        sx = (ctypes.c_ubyte * 10)(0xF0, 0x7F, 0x7F, 0x01, 0x01, taxa << 5, 0, 0, 0, 0xF7)

        class HDR(ctypes.Structure):
            _fields_ = [("lpData", ctypes.c_void_p), ("len", ctypes.c_ulong), ("rec", ctypes.c_ulong), ("user", ctypes.c_void_p),
                        ("flags", ctypes.c_ulong), ("next", ctypes.c_void_p), ("res", ctypes.c_void_p), ("off", ctypes.c_ulong),
                        ("resv", ctypes.c_void_p * 8)]
        hd = HDR(ctypes.cast(sx, ctypes.c_void_p), 10)

        def full_frame():
            if not w.midiOutPrepareHeader(h, ctypes.byref(hd), ctypes.sizeof(hd)):
                w.midiOutLongMsg(h, ctypes.byref(hd), ctypes.sizeof(hd))
                time.sleep(0.02)
                w.midiOutUnprepareHeader(h, ctypes.byref(hd), ctypes.sizeof(hd))
        # segura a timeline no começo (00:00:00:00) antes de rodar: o cue "Timeline" do Lumikit entra às 21:00:00 e,
        # sem isso, mostra o último quadro do show anterior (LED vermelho do fim) até o timecode começar
        fim_zero = time.perf_counter() + max(0.0, zerar)
        MTC["estado"] = "zerado" if zerar > 0 else MTC["estado"]
        while time.perf_counter() < fim_zero and not MTC["parar"].is_set():
            full_frame()
            time.sleep(0.1)
        full_frame()
        dt = 1.0 / (fps * 4)
        t0 = time.perf_counter()
        k = 0
        total = int(segundos * fps * 4)
        MTC["estado"] = "tocando"
        while k < total and not MTC["parar"].is_set():
            espera = t0 + k * dt - time.perf_counter()
            if espera > 0.002:
                time.sleep(espera - 0.001)
            while time.perf_counter() < t0 + k * dt:
                pass
            quadro = (k // 8) * 2
            ff, ss = quadro % fps, (quadro // fps) % 60
            mm, hh = (quadro // (fps * 60)) % 60, quadro // (fps * 3600)
            peca = k % 8
            val = [ff & 15, ff >> 4, ss & 15, ss >> 4, mm & 15, mm >> 4, hh & 15, (taxa << 1) | ((hh >> 4) & 1)][peca]
            w.midiOutShortMsg(h, 0xF1 | (((peca << 4) | val) << 8))
            k += 1
        log.info("timecode: %.1f s enviados em %s", k * dt, nome)
    finally:
        w.timeEndPeriod(1)
        w.midiOutReset(h)
        w.midiOutClose(h)
        MTC["estado"] = "parado"


def mtc_iniciar(segundos, fps=25, porta="loopMIDI", zerar=0.0):
    if os.name != "nt":
        raise ValueError("Timecode só no Windows")
    t = MTC["t"]
    if t and t.is_alive():
        MTC["parar"].set()
        t.join(2)
    _midi_porta(porta)  # falha já aqui (aparece no registro) se o loopMIDI não estiver aberto
    MTC["parar"] = threading.Event()

    def rodar():
        try:
            _mtc_rodar(segundos, fps, porta, zerar)
        except Exception:
            log.exception("timecode")
    MTC["t"] = threading.Thread(target=rodar, daemon=True, name="mtc")
    MTC["t"].start()


# ================================================================ passos, cenas e eventos

def executar_passo(p, profundidade=0):
    tipo = p.get("tipo")
    if tipo == "telao":
        telao_mostrar(p)
    elif tipo == "musica":
        if not ESTADO.musica.get("faixa") and p.get("acao") in ("pausar", "retomar") and youtube_aberto():
            # YouTube tocando: pausa/retoma ele mesmo (mandar "tocar" ao Vymber fecharia o YouTube)
            youtube_comando({"tipo": "pausar" if p["acao"] == "pausar" else "tocar"})
        elif not ESTADO.musica.get("faixa") and p.get("acao") in ("pausar", "retomar") and vymber_aberto():
            # música do dia = Vymber: pausa/retoma pelo próprio player (sem tecla de mídia do Windows)
            vymber_comando({"tipo": "pausar" if p["acao"] == "pausar" else "tocar"})
        elif not ESTADO.musica.get("faixa") and p.get("acao") in ("pausar", "retomar", "proxima", "anterior"):
            midia_windows_comando(p["acao"])  # música do dia ainda vem do rádio no navegador
        else:
            MUSICA.acao(p)
    elif tipo == "telao_controle":
        telao_controle(p)
    elif tipo == "luz":
        if p.get("soltar_cues"):
            lumikit("cues_release_all")  # um cue ativo (ex. "4:30" em repetição) rodaria por cima da cena
        lumikit(f"edmx_change_scene/{int(p.get('pagina', 0))}/{int(p['cena'])}")
    elif tipo == "luz_cue":
        if p.get("acao") == "soltar_todos":
            lumikit("cues_release_all")
        else:
            acao = "release" if p.get("acao") == "soltar" else "press"
            lumikit(f"cues_{acao}/{int(p.get('pagina', 0))}/{int(p['indice'])}")
    elif tipo == "som":
        if p.get("acao") == "parar":
            som_parar()
        else:
            if p.get("musica") == "abaixar":  # música de espera do sorteio: a música do dia não para, só abaixa
                sorteio_musica_baixar(parar_som=False)
            som_tocar(p["arquivo"], p.get("repetir", True), pausar_musica=p.get("musica") != "abaixar")
    elif tipo == "luz_restaurar":
        luz_restaurar()
    elif tipo == "luz_timeline":
        if p.get("acao") == "parar":
            lumikit("timeline_stop")
        else:
            lumikit(f"timeline_play/{int(p.get('indice', 0))}")
    elif tipo == "timecode":
        mtc_iniciar(float(p.get("segundos", 94.5)), int(p.get("fps", 25)), p.get("porta") or "loopMIDI", float(p.get("zerar", 0)))
    elif tipo == "blackout":
        lumikit("main_set_blackout_" + ("on" if p.get("ligar", True) else "off"))
    elif tipo == "ambiente":
        ambiente_enviar(p["cena"])
    elif tipo == "espera":
        time.sleep(min(float(p.get("segundos", 1)), 60))
    elif tipo == "cena":
        if profundidade > 3:
            raise ValueError("Cenas chamando cenas demais")
        rodar_cena(p["id"], profundidade + 1)
    else:
        raise ValueError(f"Passo desconhecido: {tipo}")


def achar(colecao, iid):
    item = next((x for x in DADOS.get(colecao, []) if x.get("id") == iid), None)
    if not item:
        raise ValueError(f"Não encontrei '{iid}' em {colecao}")
    return item


CENA_ATUAL = {"id": None}


def rodar_cena(iid, profundidade=0, origem=""):
    cena = achar("cenas", iid)
    falhas = []
    antes = getattr(CTX, "origem", None)
    CTX.origem = f"cena {cena['nome']}" + (f" ({origem})" if origem else "") if profundidade == 0 else antes
    try:
        for p in cena.get("passos", []):
            try:
                executar_passo(p, profundidade)
            except Exception as e:
                falhas.append(str(e))
    finally:
        CTX.origem = antes
    registrar("cena", cena["nome"], falhas, origem)
    if profundidade == 0 and not falhas:
        CENA_ATUAL["id"] = iid
    return falhas


class Execucao(threading.Thread):
    def __init__(self, evento, origem):
        super().__init__(daemon=True)
        self.evento, self.origem = evento, origem
        self.parar = threading.Event()
        self.inicio = time.time()
        self.feitos, self.falhas = 0, []
        passos = self.evento.get("passos", [])
        self.duracao = max([float(p.get("em", 0)) for p in passos] or [0])

    def run(self):
        log.info("evento '%s' começou (%s)", self.evento["nome"], self.origem)
        CTX.origem = f"evento {self.evento['nome']} ({self.origem})"
        historico("registro", f"evento: {self.evento['nome']} começou", self.origem)
        for p in sorted(self.evento.get("passos", []), key=lambda p: float(p.get("em", 0))):
            espera = self.inicio + float(p.get("em", 0)) - time.time()
            if espera > 0 and self.parar.wait(espera):
                break
            try:
                executar_passo(p)
            except Exception as e:
                self.falhas.append(f"{p.get('em', 0)}s {p.get('tipo')}: {e}")
                log.warning("evento '%s' passo falhou: %s", self.evento["nome"], e)
            self.feitos += 1
        situacao = "interrompido" if self.parar.is_set() else "concluído"
        registrar("evento", self.evento["nome"], self.falhas, f"{situacao} ({self.origem})")

    def info(self):
        return {"id": self.evento["id"], "nome": self.evento["nome"], "origem": self.origem,
                "decorrido": round(time.time() - self.inicio, 1), "duracao": self.duracao,
                "feitos": self.feitos, "total": len(self.evento.get("passos", [])), "falhas": self.falhas}


EXEC = {"atual": None}
EXEC_LOCK = threading.Lock()


def iniciar_evento(iid, origem):
    evento = achar("eventos", iid)
    with EXEC_LOCK:
        atual = EXEC["atual"]
        if atual and atual.is_alive():
            if origem == "agenda":
                atual.parar.set()
            else:
                raise RuntimeError(f"Já tem um evento rodando: {atual.evento['nome']}")
        ex = Execucao(evento, origem)
        EXEC["atual"] = ex
        ex.start()


def parar_evento():
    MTC["parar"].set()
    atual = EXEC["atual"]
    if atual and atual.is_alive():
        atual.parar.set()


# ================================================================ registro (histórico)

REGISTRO = ler_json(REGISTRO_PATH, []) or []
REG_LOCK = threading.Lock()


# ================================================================ histórico (22/12/2026)
# Pedido do dono: um registro de TUDO o que é feito no telão/painel. Um arquivo por dia em historico/AAAA-MM-DD.jsonl
# (guarda 120 dias): cada vídeo/tela que entra no telão (com o motivo: rodízio, X vezes por dia, painel, evento...),
# cada alteração salva no painel com o antes e o depois, envios/exclusões de vídeo, comandos e tudo do Registro.
# "quem" = quem pediu (OX Cloud: usuário / manual no PC / automático).
HIST_DIR = os.path.join(BASE, "historico")
HIST_LOCK = threading.Lock()
CTX = threading.local()  # CTX.origem: quem/o que pediu a ação em andamento nesta thread


def origem_atual(padrao="automático"):
    return getattr(CTX, "origem", None) or padrao


def historico(tipo, texto, quem=None, detalhe=None):
    item = {"t": agora().strftime("%Y-%m-%d %H:%M:%S"), "tipo": tipo, "texto": texto, "quem": quem or origem_atual()}
    if detalhe:
        item["detalhe"] = detalhe
    try:
        with HIST_LOCK:
            os.makedirs(HIST_DIR, exist_ok=True)
            with open(os.path.join(HIST_DIR, item["t"][:10] + ".jsonl"), "a", encoding="utf-8") as f:
                f.write(json.dumps(item, ensure_ascii=False) + "\n")
    except OSError as e:
        log.info("histórico: não gravou (%s)", e)


def historico_dia(dia, tipo=""):
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", dia or ""):
        raise ValueError("Dia inválido")
    caminho = os.path.join(HIST_DIR, dia + ".jsonl")
    if not os.path.isfile(caminho):
        return []
    itens = []
    with open(caminho, encoding="utf-8") as f:
        for linha in f:
            try:
                x = json.loads(linha)
            except ValueError:
                continue
            if not tipo or x.get("tipo") == tipo:
                itens.append(x)
    return itens[::-1][:5000]


def historico_limpar():
    try:
        limite = (agora() - datetime.timedelta(days=120)).strftime("%Y-%m-%d")
        for nome in os.listdir(HIST_DIR):
            if nome.endswith(".jsonl") and nome[:10] < limite:
                os.remove(os.path.join(HIST_DIR, nome))
    except OSError:
        pass


ROT_TIPO = {"loop": "Em loop (rodízio)", "vezes": "X vezes por dia", "manual": "Só quando mandar"}


def _seg_txt(v):
    v = int(v or 0)
    return f"{v // 60}:{v % 60:02d}"


def _video_cfg_txt(c):
    c = c or {}
    partes = [ROT_TIPO.get(c.get("tipo"), c.get("tipo") or "Só quando mandar")]
    if c.get("tipo") == "vezes":
        partes.append(f"{c.get('vezes')} vezes")
    partes.append("tela cheia" if c.get("cheia") else "na moldura")
    if c.get("inicio") or c.get("fim"):
        partes.append(f"trecho {_seg_txt(c.get('inicio'))} a {_seg_txt(c.get('fim')) if c.get('fim') else 'o fim'}")
    return ", ".join(partes)


def historico_alteracao(colecao, antes, depois):
    """Texto do que mudou ao salvar uma coleção pelo painel (antes x depois)."""
    linhas = []
    if colecao == "videos":
        antes, depois = antes or {}, depois or {}
        for k in list(antes) + [k for k in depois if k not in antes]:
            a, d = antes.get(k), depois.get(k)
            if a == d:
                continue
            nome = (d or a or {}).get("titulo") or (("YouTube " + yt_vid(k)) if e_youtube(k) else os.path.splitext(k)[0])
            if a is None:
                linhas.append(f"{nome}: entrou na lista ({_video_cfg_txt(d)})")
            elif d is None:
                linhas.append(f"{nome}: saiu da lista")
            else:
                mud = []
                if (a.get("tipo") or "manual") != (d.get("tipo") or "manual"):
                    mud.append(f"{ROT_TIPO.get(a.get('tipo'), a.get('tipo'))} → {ROT_TIPO.get(d.get('tipo'), d.get('tipo'))}")
                if bool(a.get("cheia")) != bool(d.get("cheia")):
                    mud.append(("na moldura → tela cheia") if d.get("cheia") else "tela cheia → na moldura")
                if d.get("tipo") == "vezes" and a.get("vezes") != d.get("vezes"):
                    mud.append(f"vezes por dia {a.get('vezes')} → {d.get('vezes')}")
                if (a.get("inicio") or 0) != (d.get("inicio") or 0):
                    mud.append(f"começa em {_seg_txt(a.get('inicio'))} → {_seg_txt(d.get('inicio'))}")
                if (a.get("fim") or 0) != (d.get("fim") or 0):
                    mud.append(f"termina em {_seg_txt(a.get('fim')) if a.get('fim') else 'o fim'} → {_seg_txt(d.get('fim')) if d.get('fim') else 'o fim'}")
                if a.get("titulo") != d.get("titulo"):
                    mud.append(f"nome \"{a.get('titulo') or os.path.splitext(k)[0]}\" → \"{d.get('titulo')}\"")
                if bool(a.get("som")) != bool(d.get("som")):
                    mud.append("com som" if d.get("som") else "sem som")
                linhas.append(f"{nome}: " + ("; ".join(mud) if mud else "opções alteradas"))
    elif isinstance(antes, list) or isinstance(depois, list):
        ia = {str(x.get("id")): x for x in (antes or []) if isinstance(x, dict)}
        idp = {str(x.get("id")): x for x in (depois or []) if isinstance(x, dict)}
        for k, x in idp.items():
            if k not in ia:
                linhas.append(f"{x.get('nome') or k}: criado")
            elif ia[k] != x:
                linhas.append(f"{x.get('nome') or k}: alterado" + (" (desativado)" if x.get("ativo") is False and ia[k].get("ativo") is not False
                                                                    else " (ativado)" if x.get("ativo") is not False and ia[k].get("ativo") is False else ""))
        for k, x in ia.items():
            if k not in idp:
                linhas.append(f"{x.get('nome') or k}: apagado")
    else:
        a, d = antes or {}, depois or {}
        for k in sorted(set(a) | set(d)):
            if a.get(k) != d.get(k):
                linhas.append(f"{k}: {json.dumps(a.get(k), ensure_ascii=False)[:60]} → {json.dumps(d.get(k), ensure_ascii=False)[:60]}")
    return linhas


HIST_SEM_COMANDO = {"/api/sorteio/sync", "/api/videos/enviar", "/api/sorteio/luz", "/api/sorteio/ganhadores", "/api/vymber/comando",
                    "/api/youtube/comando"}
HIST_COMANDOS = {"/api/executar": "rodar cena/evento", "/api/passo": "comando direto (ex.: Passar agora)", "/api/parar": "parar evento",
                 "/api/videos/youtube": "colocar vídeo do YouTube na lista", "/api/videos/duplicar": "duplicar vídeo do YouTube",
                 "/api/videos/apagar": "apagar/tirar vídeo", "/api/telao/abrir": "abrir janela do telão",
                 "/api/telao/fechar": "fechar janela do telão", "/api/vymber/abrir": "abrir Vymber", "/api/vymber/fechar": "fechar Vymber",
                 "/api/youtube/tocar": "tocar YouTube no som", "/api/youtube/parar": "parar YouTube do som",
                 "/api/youtube-telao/abrir": "abrir login do YouTube", "/api/youtube-telao/fechar": "fechar login do YouTube",
                 "/api/sorteio/teste": "sorteio de teste", "/api/sorteio/ganhou": "sorteio: saiu o ganhador",
                 "/api/sorteio/fim": "sorteio: fim"}
ROT_COLECAO = {"videos": "Vídeos do telão", "cenas": "Cenas", "eventos": "Eventos", "agenda": "Agenda", "musica": "Música",
               "telao_padrao": "Tela padrão", "telao_template": "Template do telão"}


def _telao_txt(t):
    """Nome do que está no telão + moldura/tela cheia + motivo, para o histórico."""
    modo = t.get("modo")
    if modo in ("video", "youtube") and t.get("arquivo"):
        nome = nome_video(t["arquivo"])
    elif modo == "youtube":
        nome = t.get("titulo") or "YouTube " + str(t.get("video"))
    elif modo == "imagem":
        nome = "imagem " + os.path.splitext(str(t.get("arquivo")))[0]
    elif modo == "site":
        nome = "Sorteio" if "/sorteio" in str(t.get("url")) else "site " + str(t.get("url"))
    elif modo == "preto":
        nome = "tela preta"
    else:
        nome = str(modo)
    if modo in ("video", "youtube", "imagem"):
        nome += " (tela cheia)" if t.get("tela_cheia") else " (na moldura)"
    if t.get("rodizio"):
        motivo = "rodízio da tela padrão"
    elif t.get("padrao"):
        motivo = "tela padrão"
    else:
        motivo = t.get("origem") or "automático"
    return nome, motivo


def laco_historico_telao():
    """Anota cada troca do que está no telão (inclusive cada volta do rodízio, que o Registro não guarda)."""
    ultimo, aberto, dia = None, None, None
    while True:
        time.sleep(1)
        try:
            hoje = agora().date()
            if dia != hoje:
                dia = hoje
                historico_limpar()
            ab = ESTADO.clientes > 0
            if ab != aberto:
                if aberto is not None:
                    historico("sistema", "janela do telão " + ("aberta" if ab else "fechada"), "automático")
                aberto = ab
            t = ESTADO.telao_efetivo()
            chave = (t.get("id"), t.get("modo"), t.get("arquivo"))
            if chave != ultimo:
                ultimo = chave
                nome, motivo = _telao_txt(t)
                historico("telão", nome, motivo)
        except Exception as e:
            log.info("histórico do telão: %s", e)


def registrar(tipo, nome, falhas, obs=""):
    item = {"quando": agora().strftime("%d/%m %H:%M:%S"), "tipo": tipo, "nome": nome,
            "ok": not falhas, "falhas": falhas, "obs": obs}
    with REG_LOCK:
        REGISTRO.insert(0, item)
        del REGISTRO[200:]
        try:
            gravar_json(REGISTRO_PATH, REGISTRO)
        except OSError:
            pass
    (log.warning if falhas else log.info)("%s '%s' %s %s", tipo, nome, obs, falhas or "ok")
    if tipo != "telão" or falhas:  # as entradas no telão o laco_historico_telao já anota
        historico("falha" if falhas else "registro", f"{tipo}: {nome}" + (f" · {obs}" if obs else "") +
                  (" · " + "; ".join(falhas) if falhas else ""))


# ================================================================ agenda

DISPAROS_PATH = os.path.join(BASE, "disparos.json")
DISPAROS = ler_json(DISPAROS_PATH, {}) or {}
TOLERANCIA = 120  # segundos: se o PC engasgar, o evento ainda roda dentro dessa janela
VERIFICACAO = {"quando": None, "item": None, "ok": True, "falhas": []}


def hora_do_dia(txt):
    partes = [int(x) for x in txt.split(":")] + [0, 0]
    return partes[0] * 3600 + partes[1] * 60 + partes[2]


def verificar_antes(item):
    falhas = []
    if item.get("tipo") == "evento":
        try:
            ev = achar("eventos", item["alvo"])
        except ValueError as e:
            ev, falhas = None, [str(e)]
        passos = ev.get("passos", []) if ev else []
        tipos = {p.get("tipo") for p in passos}
        for p in passos:
            if p.get("tipo") == "telao" and p.get("modo") == "video" and not (
                    (DADOS.get("videos") or {}).get(p["arquivo"]) if e_youtube(p["arquivo"]) else os.path.isfile(caminho_midia("videos", p["arquivo"]))):
                falhas.append(f"vídeo sumiu: {p['arquivo']}")
        if tipos & {"luz", "luz_timeline", "blackout"}:
            try:
                lumikit("edmx_get_active_scene")
            except ConnectionError as e:
                falhas.append(str(e))
        if "ambiente" in tipos and not porta_com_existe():
            falhas.append(f"porta {CFG['ambiente']['porta']} não encontrada")
        if tipos & {"telao", "musica"} and ESTADO.clientes == 0:
            falhas.append("telão desconectado")
    VERIFICACAO.update(quando=agora().strftime("%d/%m %H:%M:%S"), item=item["nome"], ok=not falhas, falhas=falhas)
    if falhas:
        registrar("verificação", item["nome"], falhas, "5 min antes")


def disparar(item):
    try:
        if item["tipo"] == "evento":
            iniciar_evento(item["alvo"], "agenda")
        else:
            threading.Thread(target=rodar_cena, args=(item["alvo"],), daemon=True).start()
    except Exception as e:
        registrar("agenda", item["nome"], [str(e)])


def proximos(limite=6):
    agora_ = agora()
    lista = []
    for item in DADOS["agenda"]:
        if not item.get("ativo"):
            continue
        for d in range(8):
            dia = agora_.date() + datetime.timedelta(days=d)
            if dia.weekday() not in item.get("dias", []):
                continue
            quando = datetime.datetime.combine(dia, datetime.time()) + datetime.timedelta(seconds=hora_do_dia(item["hora"]))
            if quando > agora_:
                lista.append((quando, item))
                break
    lista.sort(key=lambda x: x[0])
    dias = ["seg", "ter", "qua", "qui", "sex", "sáb", "dom"]
    return [{"quando": f"{dias[q.weekday()]} {q:%d/%m %H:%M:%S}", "nome": i["nome"], "tipo": i.get("tipo"), "alvo": i.get("alvo"),
             "dia": dias[q.weekday()], "hora": f"{q:%H:%M}", "faltam": int((q - agora_).total_seconds())} for q, i in lista[:limite]]


def laco_agenda():
    while True:
        try:
            agora_ = agora()
            seg = agora_.hour * 3600 + agora_.minute * 60 + agora_.second
            hoje = agora_.date().isoformat()
            for item in list(DADOS["agenda"]):
                if not item.get("ativo") or agora_.weekday() not in item.get("dias", []):
                    continue
                alvo = hora_do_dia(item["hora"])
                chave = f"{item['id']}@{hoje}"
                if 0 < alvo - seg <= 300 and DISPAROS.get("v:" + chave) is None:
                    DISPAROS["v:" + chave] = True
                    threading.Thread(target=verificar_antes, args=(item,), daemon=True).start()
                if 0 <= seg - alvo <= TOLERANCIA and not DISPAROS.get(chave):
                    DISPAROS[chave] = agora_.strftime("%H:%M:%S")
                    for k in [k for k in DISPAROS if not k.endswith(hoje)]:
                        DISPAROS.pop(k, None)
                    gravar_json(DISPAROS_PATH, DISPAROS)
                    atraso = seg - alvo
                    log.info("agenda: %s (atraso %ss)", item["nome"], atraso)
                    disparar(item)
            MUSICA.tick()
        except Exception:
            log.exception("erro no laço da agenda")
        time.sleep(0.25)


# ================================================================ janela do telão (navegador em tela cheia)

def monitores():
    if os.name != "nt":
        return []
    from ctypes import wintypes
    user32 = ctypes.windll.user32
    try:
        user32.SetProcessDPIAware()
    except Exception:
        pass

    class MONITORINFOEX(ctypes.Structure):
        _fields_ = [("cbSize", wintypes.DWORD), ("rcMonitor", wintypes.RECT),
                    ("rcWork", wintypes.RECT), ("dwFlags", wintypes.DWORD), ("szDevice", wintypes.WCHAR * 32)]

    class DISPLAY_DEVICE(ctypes.Structure):
        _fields_ = [("cb", wintypes.DWORD), ("DeviceName", wintypes.WCHAR * 32), ("DeviceString", wintypes.WCHAR * 128),
                    ("StateFlags", wintypes.DWORD), ("DeviceID", wintypes.WCHAR * 128), ("DeviceKey", wintypes.WCHAR * 128)]

    def aparelho(dev):
        """Id do monitor ligado na saída (ex.: MONITOR\\NOVE45E\\... = NovaStar do LED)."""
        ids = []
        for i in range(4):
            dd = DISPLAY_DEVICE()
            dd.cb = ctypes.sizeof(DISPLAY_DEVICE)
            if not user32.EnumDisplayDevicesW(dev, i, ctypes.byref(dd), 0):
                break
            ids.append(dd.DeviceID)
        return " ".join(ids)

    lista = []
    PROC = ctypes.WINFUNCTYPE(ctypes.c_int, wintypes.HMONITOR, wintypes.HDC, ctypes.POINTER(wintypes.RECT), wintypes.LPARAM)

    def cb(h, _hdc, _r, _lp):
        mi = MONITORINFOEX()
        mi.cbSize = ctypes.sizeof(MONITORINFOEX)
        user32.GetMonitorInfoW(h, ctypes.byref(mi))
        rc = mi.rcMonitor
        try:
            ap = aparelho(mi.szDevice)
        except Exception:
            ap = ""
        lista.append({"x": rc.left, "y": rc.top, "w": rc.right - rc.left, "h": rc.bottom - rc.top,
                      "principal": bool(mi.dwFlags & 1), "saida": mi.szDevice, "aparelho": ap})
        return 1

    user32.EnumDisplayMonitors(None, None, PROC(cb), 0)
    return lista


def achar_navegador():
    candidatos = [CFG["telao"].get("navegador") or "",
                  r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
                  r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
                  r"C:\Program Files\Google\Chrome\Application\chrome.exe",
                  os.path.join(os.environ.get("LOCALAPPDATA", ""), r"Google\Chrome\Application\chrome.exe")]
    return next((c for c in candidatos if c and os.path.isfile(c)), None)


TELAO_PROC = {"p": None}


def abrir_telao():
    nav = achar_navegador()
    if not nav:
        raise RuntimeError("Não achei o Edge nem o Chrome")
    m = monitor_do_telao() or {"x": 0, "y": 0}
    saida = CFG["telao"].get("saida_som", "MBS16CH")
    url = f"http://127.0.0.1:{CFG.get('porta_painel', 8710)}/telao" + (f"?saida={quote(saida)}" if saida else "")
    args = [nav, f"--kiosk", url, "--edge-kiosk-type=fullscreen", "--no-first-run", "--no-default-browser-check",
            # libera a lista de saídas de som (para o telão e o sorteio tocarem na mesa) sem abrir o microfone.
            # Não trocar por --auto-accept-camera-and-microphone-capture: com ela o Edge esconde os nomes das saídas.
            "--use-fake-ui-for-media-stream",
            "--autoplay-policy=no-user-gesture-required",
            # o Edge pausava o vídeo (sem som) achando que a janela estava escondida: tranco + recarga
            "--disable-features=Translate,TranslateUI,CalculateNativeWinOcclusion",
            "--disable-background-media-suspend", "--disable-backgrounding-occluded-windows",
            "--disable-renderer-backgrounding", "--disable-background-timer-throttling",
            "--noerrdialogs", "--disable-session-crashed-bubble", "--disable-infobars",
            f"--user-data-dir={os.path.join(BASE, 'navegador')}", f"--window-position={m['x']},{m['y']}"]
    fechar_telao()
    TELAO_PROC["p"] = subprocess.Popen(args)
    log.info("telão aberto no monitor %s", m)


def fechar_telao():
    p = TELAO_PROC["p"]
    if p and p.poll() is None:
        p.terminate()
    TELAO_PROC["p"] = None
    if os.name == "nt":  # o Edge pode ter deixado filhos com o nosso perfil
        perfil = os.path.join(BASE, "navegador")
        subprocess.run(["powershell", "-NoProfile", "-Command",
                        "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*" + perfil.replace("'", "''") +
                        "*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"],
                       capture_output=True, timeout=20, creationflags=0x08000000)


# ---------------------------------------------------------- VYMBER (janela própria, espelhada no painel)
# O OX Show abre o Vymber num Edge só dele (perfil em C:\OXShow\vymber) com a porta de depuração
# presa ao 127.0.0.1. O painel vê a tela por captura e manda cliques, rolagem e teclas por ela.
VYMBER = {"p": None, "ws": None, "alvo": None, "trava": threading.Lock(), "foto": None, "foto_t": 0.0, "n": 0,
          "porta": lambda: vymber_cfg()["porta"], "filtro": "vymber"}


def vymber_cfg():
    c = CFG.get("vymber") or {}
    return {"url": c.get("url") or "https://play.vymber.com.br/", "porta": int(c.get("porta_cdp") or 9334),
            "largura": int(c.get("largura") or 1280), "altura": int(c.get("altura") or 800)}


def _cdp_http(caminho, timeout=2, s=None):
    s = s or VYMBER
    with urllib.request.urlopen(f"http://127.0.0.1:{s['porta']()}{caminho}", timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8"))


def vymber_aberto():
    try:
        _cdp_http("/json/version", 1)
        return True
    except Exception:
        return False


def abrir_vymber():
    if vymber_aberto():
        return
    nav = achar_navegador()
    if not nav:
        raise RuntimeError("Não achei o Edge nem o Chrome")
    c = vymber_cfg()
    principal = next((m for m in monitores() if m["principal"]), None) or {"x": 0, "y": 0}
    args = [nav, f"--app={c['url']}", f"--user-data-dir={os.path.join(BASE, 'vymber')}",
            f"--remote-debugging-port={c['porta']}", "--remote-debugging-address=127.0.0.1",
            "--autoplay-policy=no-user-gesture-required", "--no-first-run", "--no-default-browser-check",
            "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding",
            "--disable-background-timer-throttling", "--disable-features=Translate,TranslateUI,CalculateNativeWinOcclusion",
            "--disable-session-crashed-bubble", "--noerrdialogs",
            f"--window-size={c['largura']},{c['altura']}", f"--window-position={principal['x'] + 40},{principal['y'] + 40}"]
    VYMBER["p"] = subprocess.Popen(args)
    VYMBER["restaurando"] = True  # até devolver o volume salvo, não grava o volume da página
    for _ in range(40):
        if vymber_aberto():
            break
        time.sleep(0.25)
    threading.Thread(target=_vy_volume_restaurar, daemon=True).start()
    registrar("música", "Vymber aberto no OX Show", [])


def laco_vymber_auto():
    """vymber.abrir_automatico: ao ligar o PC (sem o OBS), o OX Show abre o Vymber e dá play; se a janela
    fechar ou cair, abre de novo e volta a tocar. Pausa feita de propósito (painel, vídeo com som, YouTube) é respeitada."""
    time.sleep(20)
    while True:
        try:
            if (CFG.get("vymber") or {}).get("abrir_automatico") and not vymber_aberto() and not youtube_aberto():
                abrir_vymber()
                for _ in range(30):  # a página demora a montar o player
                    time.sleep(2)
                    try:
                        e = vymber_estado()
                        if e.get("tocando"):
                            break
                        if e.get("logado") and e.get("faixa"):
                            vymber_comando({"tipo": "tocar"})
                    except Exception:
                        pass
                registrar("música", "Vymber aberto e tocando (automático)", [])
            _vy_volume_guardar()
        except Exception:
            log.exception("vymber automático")
        time.sleep(30)


# Volume da música: o Vymber abre sempre em 100%. O OX Show guarda o volume em uso (a cada 30 s, só com a
# música tocando e fora do sorteio) e devolve esse volume quando o Vymber abre de novo (ligar o PC de manhã).
VOLUME_ARQ = os.path.join(BASE, "volume_musica.json")


def _volume_salvo():
    try:
        with open(VOLUME_ARQ, encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {}


def _vy_volume_guardar():
    if VYMBER.get("restaurando") or SORTEIO_MUSICA["volume"] is not None or not vymber_aberto():
        return
    e = _vy_js("(() => { const jp = window.jQuery && jQuery('.player').data('jPlayer'); if (!jp) return null;"
               " return { v: Math.round(jp.options.volume * 100), tocando: typeof statusPlayer === 'function' && statusPlayer() === 'playing' }; })()")
    if not e or not e.get("tocando") or e.get("v") is None:
        return
    d = _volume_salvo()
    if d.get("vymber") == e["v"]:
        return
    d["vymber"] = e["v"]
    tmp = VOLUME_ARQ + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(d, f)
    os.replace(tmp, VOLUME_ARQ)


def _vy_volume_restaurar():
    """Assim que o player do Vymber existir, põe o volume salvo; repete por 30 s porque a página
    pode voltar o volume para 100% quando começa a tocar."""
    try:
        v = _volume_salvo().get("vymber")
        if v is None:
            return
        fim, aplicado = time.time() + 120, None
        while time.time() < fim:
            try:
                atual = _vy_js("(() => { const jp = window.jQuery && jQuery('.player').data('jPlayer');"
                               " return jp ? Math.round(jp.options.volume * 100) : null; })()")
                if atual is not None:
                    if atual != v:
                        vymber_comando({"tipo": "volume", "volume": v})
                        log.info("Vymber abriu em %s%%, volume de volta para %s%%", atual, v)
                    if aplicado is None:
                        aplicado = time.time()
                    elif time.time() - aplicado > 30:
                        return
            except Exception:
                pass
            time.sleep(0.3)
        log.warning("Vymber: não consegui devolver o volume salvo (%s%%)", v)
    finally:
        VYMBER["restaurando"] = False


def fechar_vymber():
    _ws_fechar()
    p = VYMBER["p"]
    if p and p.poll() is None:
        p.terminate()
    VYMBER["p"] = None
    if os.name == "nt":
        perfil = os.path.join(BASE, "vymber")
        subprocess.run(["powershell", "-NoProfile", "-Command",
                        "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*" + perfil.replace("'", "''") +
                        "*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"],
                       capture_output=True, timeout=20, creationflags=0x08000000)
    registrar("música", "Vymber do OX Show fechado", [])


# --- websocket mínimo (cliente) só para o protocolo de depuração do navegador
def _ws_fechar(sess=None):
    sess = sess or VYMBER
    s = sess.get("ws")
    sess["ws"] = None
    sess["alvo"] = None
    if s:
        try:
            s.close()
        except Exception:
            pass


def _ws_ler_exato(s, n):
    buf = b""
    while len(buf) < n:
        parte = s.recv(n - len(buf))
        if not parte:
            raise ConnectionError("conexão fechada")
        buf += parte
    return buf


def _ws_enviar(s, texto):
    dados = texto.encode("utf-8")
    cab = bytearray([0x81])
    n = len(dados)
    if n < 126:
        cab.append(0x80 | n)
    elif n < 65536:
        cab.append(0x80 | 126)
        cab += struct.pack(">H", n)
    else:
        cab.append(0x80 | 127)
        cab += struct.pack(">Q", n)
    mascara = os.urandom(4)
    cab += mascara
    s.sendall(bytes(cab) + bytes(b ^ mascara[i % 4] for i, b in enumerate(dados)))


def _ws_receber(s):
    msg = b""
    while True:
        b1, b2 = _ws_ler_exato(s, 2)
        op, n = b1 & 0x0F, b2 & 0x7F
        if n == 126:
            n = struct.unpack(">H", _ws_ler_exato(s, 2))[0]
        elif n == 127:
            n = struct.unpack(">Q", _ws_ler_exato(s, 8))[0]
        mascara = _ws_ler_exato(s, 4) if b2 & 0x80 else None
        dados = _ws_ler_exato(s, n)
        if mascara:
            dados = bytes(b ^ mascara[i % 4] for i, b in enumerate(dados))
        if op == 0x8:
            raise ConnectionError("conexão fechada")
        if op == 0x9:  # ping
            continue
        if op in (0x0, 0x1, 0x2):
            msg += dados
            if b1 & 0x80:
                return msg.decode("utf-8")


def _ws_conectar(sess=None):
    sess = sess or VYMBER
    paginas = [p for p in _cdp_http("/json/list", s=sess) if p.get("type") == "page"]
    if not paginas:
        raise RuntimeError("A janela não tem página aberta")
    pag = next((p for p in paginas if sess["filtro"] in (p.get("url") or "")), paginas[0])
    u = urlparse(pag["webSocketDebuggerUrl"])
    s = socket.create_connection((u.hostname, u.port), timeout=8)
    chave = base64.b64encode(os.urandom(16)).decode()
    s.sendall((f"GET {u.path} HTTP/1.1\r\nHost: {u.hostname}:{u.port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
               f"Sec-WebSocket-Key: {chave}\r\nSec-WebSocket-Version: 13\r\n\r\n").encode())
    resp = b""
    while b"\r\n\r\n" not in resp:
        parte = s.recv(4096)
        if not parte:
            raise ConnectionError("o navegador recusou a conexão")
        resp += parte
    esperado = base64.b64encode(hashlib.sha1((chave + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest()).decode()
    if b" 101 " not in resp.split(b"\r\n", 1)[0] or esperado.encode() not in resp:
        s.close()
        raise ConnectionError("o navegador recusou a conexão")
    sess["ws"], sess["alvo"] = s, pag["id"]


def cdp(metodo, params=None, tentativa=True, sess=None):
    sess = sess or VYMBER
    with sess["trava"]:
        try:
            if not sess["ws"]:
                _ws_conectar(sess)
            s = sess["ws"]
            sess["n"] += 1
            n = sess["n"]
            _ws_enviar(s, json.dumps({"id": n, "method": metodo, "params": params or {}}))
            fim = time.time() + 8
            while time.time() < fim:
                m = json.loads(_ws_receber(s))
                if m.get("id") == n:
                    if "error" in m:
                        raise RuntimeError(m["error"].get("message", "erro do navegador"))
                    return m.get("result") or {}
            raise TimeoutError("a janela não respondeu")
        except (OSError, ConnectionError, TimeoutError, ValueError):
            _ws_fechar(sess)
            if not tentativa:
                raise
    return cdp(metodo, params, tentativa=False, sess=sess)


def _vy_desminimizar(sess=None):
    """Minimizada, a página para de desenhar e cada foto leva ~2,5 s. Ao olhar a tela, volta ao normal."""
    sess = sess or VYMBER
    if time.time() - sess.get("janela_t", 0) < 3 or not sess.get("alvo"):
        return
    sess["janela_t"] = time.time()
    try:
        w = cdp("Browser.getWindowForTarget", {"targetId": sess["alvo"]}, sess=sess)
        if (w.get("bounds") or {}).get("windowState") == "minimized":
            cdp("Browser.setWindowBounds", {"windowId": w["windowId"], "bounds": {"windowState": "normal"}}, sess=sess)
            time.sleep(0.3)
    except Exception as e:
        log.info("Vymber: não consegui desminimizar (%s)", e)


VY_MUDOU = threading.Event()


def vymber_tela(v=None, esperar=0):
    """Foto da janela do Vymber + tamanho da página (para mapear os cliques).
    Com `v` (versão que o painel já tem): espera até `esperar` s a tela mudar; se não mudar, volta sem a foto."""
    return tela_remota(VYMBER, vymber_aberto, v, esperar)


def tela_remota(sess, aberto, v=None, esperar=0):
    """Tela remota de uma janela do Edge com depuração (Vymber; login do YouTube do telão, 14/12/2026)."""
    mudou = sess.setdefault("mudou", VY_MUDOU if sess is VYMBER else threading.Event())
    limite = time.time() + min(max(float(esperar or 0), 0), 8)
    while True:
        r = _tela_foto(sess, aberto)
        if not v or not r.get("aberto") or r.get("v") != v:
            return r
        if time.time() >= limite:
            return {"aberto": True, "igual": True, "v": v}
        mudou.wait(0.35)
        if mudou.is_set():
            mudou.clear()
            time.sleep(0.15)  # dá tempo da página reagir ao clique


def _tela_foto(sess, aberto):
    if not aberto():
        return {"aberto": False}
    agora = time.time()
    if sess.get("foto") and agora - sess.get("foto_t", 0) < 0.25:
        return sess["foto"]
    m = cdp("Page.getLayoutMetrics", sess=sess)
    _vy_desminimizar(sess)
    v = m.get("cssVisualViewport") or m.get("visualViewport") or {}
    w, h = v.get("clientWidth") or 1280, v.get("clientHeight") or 800
    escala = min(1.0, 1000 / max(w, 1))
    r = cdp("Page.captureScreenshot", {"format": "webp", "quality": 50, "fromSurface": True,
                                       "clip": {"x": v.get("pageX", 0), "y": v.get("pageY", 0), "width": w, "height": h, "scale": escala}}, sess=sess)
    info = cdp("Runtime.evaluate", {"expression": "[location.href, document.title]", "returnByValue": True}, sess=sess)
    href, titulo = ((info.get("result") or {}).get("value") or ["", ""])
    foto = r.get("data") or ""
    sess["foto"] = {"aberto": True, "foto": foto, "tipo": "webp", "largura": w, "altura": h, "url": href, "titulo": titulo,
                    "v": hashlib.md5((foto + href).encode()).hexdigest()[:12]}
    sess["foto_t"] = agora
    return sess["foto"]


TECLAS_CDP = {"Enter": 13, "Backspace": 8, "Tab": 9, "Escape": 27, "Delete": 46, "ArrowLeft": 37, "ArrowUp": 38,
              "ArrowRight": 39, "ArrowDown": 40, "Home": 36, "End": 35, "PageUp": 33, "PageDown": 34, " ": 32}


_VY_SELECT = r"""(x, y) => {
  const e = document.elementFromPoint(x, y);
  const s = e && e.closest ? e.closest("select") : null;
  if (!s || s.disabled) return null;
  s.focus(); window.__oxSelect = s;
  const lab = s.id && document.querySelector(`label[for="${s.id}"]`);
  let rot = lab ? lab.textContent : "";
  if (!rot) { let p = s.previousElementSibling; while (p && !rot) { rot = p.textContent; p = p.previousElementSibling; } }
  return { rotulo: (rot || "").replace(/[*\s]+/g, " ").trim(), atual: s.selectedIndex,
           opcoes: [...s.options].map((o, i) => ({ i, t: o.text.replace(/\s+/g, " ").trim(), off: o.disabled })) };
}"""
_VY_ESCOLHER = r"""(i) => {
  const s = window.__oxSelect;
  if (!s || !s.isConnected || i < 0 || i >= s.options.length) return false;
  s.selectedIndex = i;
  s.dispatchEvent(new Event("input", { bubbles: true }));
  s.dispatchEvent(new Event("change", { bubbles: true }));
  return true;
}"""


def vymber_acao(c):
    if not vymber_aberto():
        raise RuntimeError("O Vymber não está aberto no OX Show")
    return tela_acao(VYMBER, vymber_aberto, c, vymber_cfg()["url"])


def tela_acao(sess, aberto, c, inicio):
    tipo = c.get("tipo")
    sess["foto_t"] = 0
    sess.setdefault("mudou", VY_MUDOU if sess is VYMBER else threading.Event()).set()
    cdp_ = lambda metodo, params=None: cdp(metodo, params, sess=sess)  # noqa: E731
    if tipo in ("clique", "rolar", "mover"):
        tela = sess.get("foto") or tela_remota(sess, aberto)
        x = max(0.0, min(1.0, float(c.get("x", 0)))) * tela["largura"]
        y = max(0.0, min(1.0, float(c.get("y", 0)))) * tela["altura"]
        if tipo == "rolar":
            cdp_("Input.dispatchMouseEvent", {"type": "mouseWheel", "x": x, "y": y, "deltaX": 0,
                                             "deltaY": max(-3000, min(3000, float(c.get("dy", 0))))})
        elif tipo == "mover":
            cdp_("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": x, "y": y})
        else:
            # caixa de seleção (<select>): a lista que ela abre é uma janela do Windows e não aparece na foto da
            # tela; o painel mostra as opções ele mesmo e a escolha volta por "escolher" (14/12/2026)
            sel = (cdp_("Runtime.evaluate", {"expression": f"({_VY_SELECT})({x}, {y})", "returnByValue": True}).get("result") or {}).get("value")
            if sel:
                return {"ok": True, "select": sel}
            cdp_("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": x, "y": y})
            for t in ("mousePressed", "mouseReleased"):
                cdp_("Input.dispatchMouseEvent", {"type": t, "x": x, "y": y, "button": "left", "buttons": 1 if t == "mousePressed" else 0,
                                                 "clickCount": 1})
    elif tipo == "escolher":
        i = int(c.get("indice", -1))
        ok = (cdp_("Runtime.evaluate", {"expression": f"({_VY_ESCOLHER})({i})", "returnByValue": True}).get("result") or {}).get("value")
        if not ok:
            raise RuntimeError("A caixa de seleção não está mais na tela; clique nela de novo")
    elif tipo == "texto":
        texto = str(c.get("texto") or "")[:500]
        if texto:
            cdp_("Input.insertText", {"text": texto})
    elif tipo == "tecla":
        tecla = str(c.get("tecla") or "")
        if tecla not in TECLAS_CDP:
            raise ValueError("Tecla não suportada")
        base = {"key": tecla, "code": "Space" if tecla == " " else tecla, "windowsVirtualKeyCode": TECLAS_CDP[tecla],
                "nativeVirtualKeyCode": TECLAS_CDP[tecla]}
        cdp_("Input.dispatchKeyEvent", {"type": "rawKeyDown", **base})
        if tecla in ("Enter", " "):
            cdp_("Input.dispatchKeyEvent", {"type": "char", "text": "\r" if tecla == "Enter" else " ", **base})
        cdp_("Input.dispatchKeyEvent", {"type": "keyUp", **base})
    elif tipo == "voltar":
        cdp_("Runtime.evaluate", {"expression": "history.back()"})
    elif tipo == "recarregar":
        cdp_("Page.reload")
    elif tipo == "inicio":
        cdp_("Page.navigate", {"url": inicio})
    else:
        raise ValueError("Ação inválida")
    return {"ok": True}


# --- controle nativo do Vymber: lê o player da página e chama as funções dele (sem espelhar a tela)
_VY_LER = r"""(() => {
  const tx = e => (e ? e.textContent : "").replace(/\s+/g, " ").trim();
  const q = s => tx(document.querySelector(s));
  const logado = !!document.querySelector(".player-controls");
  if (!logado) return { logado: false };
  const jp = window.jQuery && jQuery(".player").data("jPlayer");
  const itens = [...document.querySelectorAll(".playlist-musicas .itens")];
  const ia = itens.findIndex(e => e.classList.contains("active"));
  const fila = (ia >= 0 ? itens.slice(ia + 1, ia + 11) : itens.slice(0, 10)).map(e => ({
    item: String(e.dataset.item), nome: tx(e.querySelector(".track")) || e.title || tx(e), tempo: tx(e.querySelector(".time")), spot: e.classList.contains("spot") }));
  const pls = [], vistos = new Set();
  for (const e of document.querySelectorAll("[onclick]")) {
    const oc = e.getAttribute("onclick") || ""; let m, k = null;
    if ((m = oc.match(/setMinhaPlaylist\((\d+)\)/))) k = { tipo: "minha", id: +m[1], setor: "" };
    else if ((m = oc.match(/setPlaylistPadrao\((\d+),\s*'(sugeridas|livres|tematicas)'\)/))) k = { tipo: "padrao", id: +m[1], setor: m[2] };
    else if ((m = oc.match(/setGenero\((\d+)\)/))) k = { tipo: "genero", id: +m[1], setor: "" };
    if (!k) continue;
    const ch = k.tipo + ":" + k.id + ":" + k.setor; if (vistos.has(ch)) continue; vistos.add(ch);
    const d = e.closest(".descricao-playlists-lista");
    k.nome = tx(d ? d.querySelector("p") : e.parentElement).slice(0, 70);
    if (k.nome) pls.push(k);
  }
  return { logado: true, tocando: typeof statusPlayer === "function" && statusPlayer() === "playing",
    faixa: q(".player-current-track"), tempo: q(".jp-current-time"), duracao: q(".jp-duration"),
    spot: ia >= 0 && itens[ia].classList.contains("spot"), playlist: q(".titulo-playlist-execucao"),
    volume: jp ? Math.round(jp.options.volume * 100) : null, fila, playlists: pls };
})()"""


def _vy_js(expr):
    r = cdp("Runtime.evaluate", {"expression": expr, "returnByValue": True})
    if r.get("exceptionDetails"):
        raise RuntimeError("O Vymber não aceitou o comando")
    return (r.get("result") or {}).get("value")


def vymber_estado():
    if not vymber_aberto():
        return {"aberto": False}
    e = _vy_js(_VY_LER) or {"logado": False}
    # a página do Vymber só mostra parte das playlists de cada vez (a tela inicial tem os cartões royalty free,
    # gêneros e temáticas): junta tudo o que já foi visto para o painel ter a lista completa
    vistas = VYMBER.setdefault("playlists", {})
    lidas = e.get("playlists") or []
    # "Minhas playlists" ficam sempre na barra lateral: a leitura atual manda (some a que foi apagada no Vymber)
    if any(p["tipo"] == "minha" for p in lidas):
        for k in [k for k in vistas if k[0] == "minha"]:
            del vistas[k]
    for p in lidas:
        vistas[(p["tipo"], p["id"], p["setor"])] = p
    if e.get("logado"):
        e["playlists"] = list(vistas.values())
    e["aberto"] = True
    return e


def vymber_comando(c):
    if not vymber_aberto():
        raise RuntimeError("O Vymber não está aberto no PC")
    tipo = c.get("tipo")
    botoes = {"tocar": ".player-play", "pausar": ".player-pause", "proxima": ".player-next", "anterior": ".player-prev"}
    if tipo in botoes:
        js = f"(() => {{ const b = document.querySelector('{botoes[tipo]}'); if (!b) return false; b.click(); return true; }})()"
    elif tipo == "faixa":
        js = f"setCurrent('{int(c.get('item'))}')"
    elif tipo == "volume":
        v = max(0, min(100, int(c.get("volume", 0))))
        js = f"(() => {{ jQuery('.player').jPlayer('volume', {v / 100}); try {{ jQuery('.bar-volume').slider('value', {v}); }} catch (e) {{}} return true; }})()"
    elif tipo == "embaralhar":
        js = "embaralharPlaylist()"
    elif tipo == "playlist":
        pid, qual = int(c.get("id")), c.get("qual")
        if qual == "minha":
            js = f"setMinhaPlaylist({pid})"
        elif qual == "genero":
            js = f"setGenero({pid})"
        elif qual == "padrao" and c.get("setor") in ("sugeridas", "livres", "tematicas"):
            js = f"setPlaylistPadrao({pid},'{c['setor']}')"
        else:
            raise ValueError("Playlist inválida")
    else:
        raise ValueError("Comando inválido")
    if tipo == "tocar" and youtube_aberto():  # o Vymber volta: o YouTube para
        fechar_youtube(retomar_vymber=False)
    if _vy_js(js) is False:
        raise RuntimeError("O botão não está disponível agora no Vymber")
    if tipo in ("playlist", "embaralhar"):
        registrar("música", f"Vymber: playlist {c.get('nome') or c.get('id') or 'embaralhada'}", [])
    VYMBER["foto_t"] = 0
    return {"ok": True}


# ---------------------------------------------------------- YOUTUBE (vídeo ou playlist no som da academia)
# Janela própria do Edge (perfil C:\OXShow\youtube, depuração na 9335). Enquanto toca, o Vymber fica pausado;
# ao parar (ou se a janela for fechada), o Vymber volta. Quando começa o show das 21h, o YouTube pausa sozinho.
YT = {"p": None, "ws": None, "alvo": None, "trava": threading.Lock(), "n": 0, "filtro": "youtube",
      "porta": lambda: int((CFG.get("youtube") or {}).get("porta_cdp") or 9335), "pausou_vymber": False, "protegido": False}
HOSTS_YT = {"youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be"}


def youtube_aberto():
    try:
        _cdp_http("/json/version", 1, YT)
        return True
    except Exception:
        return False


def _yt_link(u):
    """Aceita link de vídeo, playlist, youtu.be e YouTube Music; devolve (url para abrir, tem_video)."""
    u = (u or "").strip()
    if not u.startswith("http"):
        u = "https://" + u
    pu = urlparse(u)
    host = (pu.hostname or "").lower()
    if host not in HOSTS_YT:
        raise ValueError("Cole um link do YouTube (youtube.com ou youtu.be)")
    q = parse_qs(pu.query)
    lista = re.sub(r"[^\w-]", "", (q.get("list") or [""])[0])
    video = re.sub(r"[^\w-]", "", pu.path.strip("/") if host == "youtu.be" else (q.get("v") or [""])[0])
    if not lista and not video:
        raise ValueError("Esse link não tem vídeo nem playlist")
    if video:
        return f"https://www.youtube.com/watch?v={video}" + (f"&list={lista}" if lista else ""), True
    return f"https://www.youtube.com/playlist?list={lista}", False


def _yt_js(expr):
    r = cdp("Runtime.evaluate", {"expression": expr, "returnByValue": True, "awaitPromise": True}, sess=YT)
    if r.get("exceptionDetails"):
        raise RuntimeError("O YouTube não aceitou o comando")
    return (r.get("result") or {}).get("value")


def _yt_saida():
    """O padrão do Windows é o HDMI do telão; a mesa (MBS16CH) só recebe o Vymber via OBS.
    Então o som do YouTube vai direto para a placa da mesa."""
    nome = (CFG.get("youtube") or {}).get("saida") or "MBS16CH"
    for perm in ("audioCapture", "speakerSelection"):
        try:
            cdp("Browser.grantPermissions", {"origin": "https://www.youtube.com", "permissions": [perm]}, sess=YT)
        except Exception:
            pass
    return _yt_js("""(async () => {
  const d = (await navigator.mediaDevices.enumerateDevices()).find(x => x.kind == 'audiooutput'
    && x.deviceId != 'default' && x.deviceId != 'communications' && x.label.includes(%s));
  if (!d) return 'sem saída';
  const m = [...document.querySelectorAll('video, audio')];
  if (!m.length) return 'sem player';
  for (const e of m) if (e.sinkId !== d.deviceId) await e.setSinkId(d.deviceId);
  return 'ok';
})()""" % json.dumps(nome))


def _vy_saida():
    """Sem o OBS: o som do Vymber vai direto para a mesa (vymber.saida, ex. "MBS16CH"), e só ele;
    o resto do PC continua no padrão do Windows. Vazio = não mexe (fase em que o OBS ainda captura o Vymber)."""
    nome = (CFG.get("vymber") or {}).get("saida")
    if not nome or not vymber_aberto():
        return None
    for perm in ("audioCapture", "speakerSelection"):
        try:
            cdp("Browser.grantPermissions", {"origin": "/".join(vymber_cfg()["url"].split("/")[:3]), "permissions": [perm]})
        except Exception:
            pass
    r = cdp("Runtime.evaluate", {"returnByValue": True, "awaitPromise": True, "expression": """(async () => {
  let ds = await navigator.mediaDevices.enumerateDevices();
  if (!ds.some(x => x.label)) { try { const st = await navigator.mediaDevices.getUserMedia({audio: true}); st.getTracks().forEach(t => t.stop()); } catch (e) {} ds = await navigator.mediaDevices.enumerateDevices(); }
  const d = ds.find(x => x.kind == 'audiooutput' && x.deviceId != 'default' && x.deviceId != 'communications' && x.label.includes(%s));
  if (!d) return 'sem saída';
  const m = [...document.querySelectorAll('video, audio')];
  if (!m.length) return 'sem player';
  for (const e of m) if (e.sinkId !== d.deviceId) await e.setSinkId(d.deviceId);
  return 'ok';
})()""" % json.dumps(nome)})
    return (r.get("result") or {}).get("value")


def vymber_refazer_som():
    """08/12/2026: se a janela do telão precisou ligar o microfone (para ler o nome da saída da mesa), a
    interface USB da mesa (MBS16CH) muda de modo: o som do Vymber que já estava tocando fica mudo até a faixa trocar.
    Reabrir o Vymber recria o som (uns 5 s de pausa; volta no volume salvo)."""
    time.sleep(3)
    if not vymber_aberto() or janela_protegida() or sorteio_no_telao():
        return
    log.info("telão abriu: reabrindo o Vymber para o som não ficar mudo")
    try:
        fechar_vymber()
        time.sleep(2)
        abrir_vymber()
    except Exception as e:
        log.warning("Vymber: não reabri depois do telão (%s)", e)


def laco_saida_som():
    """Confere a cada 10 s que o Vymber continua saindo na mesa (a página pode recarregar e perder a escolha)."""
    ultimo = None
    while True:
        time.sleep(10)
        try:
            r = _vy_saida()
        except Exception as e:
            r = f"erro: {e}"
        if r != ultimo and r is not None:
            log.info("saída de som do Vymber: %s", r)
        ultimo = r


def _yt_garantir_saida():
    r = None
    for _ in range(40):
        try:
            r = _yt_saida()
            if r == "ok":
                return
        except Exception as e:
            r = str(e)
        time.sleep(0.5)
    log.warning("YouTube: não consegui mandar o som para a mesa (%s)", r)


def _yt_comecar(sem_video):
    """Link só de playlist: espera a página e entra no primeiro vídeo dela (aí toca a lista inteira)."""
    if not sem_video:
        return
    for _ in range(40):
        time.sleep(0.5)
        try:
            href = _yt_js("(() => { const a = document.querySelector('a[href*=\"/watch?v=\"][href*=\"list=\"]'); return a ? a.href : null; })()")
        except Exception:
            href = None
        if href:
            cdp("Page.navigate", {"url": href}, sess=YT)
            return


def _pausar_vymber_pelo_youtube():
    try:
        if vymber_aberto() and (_vy_js(_VY_LER) or {}).get("tocando"):
            vymber_comando({"tipo": "pausar"})
            YT["pausou_vymber"] = True
    except Exception as e:
        log.info("YouTube: não pausei o Vymber (%s)", e)


def abrir_youtube(link):
    if janela_protegida():
        raise PermissionError("Evento das 21h (REAPER) em andamento: comandos travados alguns minutos.")
    url, tem_video = _yt_link(link)
    if ytl_aberto() and YTL["perfil"] == "youtube":
        raise RuntimeError("A janela de login do YouTube da música está aberta no painel: feche antes de tocar")
    if youtube_aberto():
        cdp("Page.navigate", {"url": url}, sess=YT)
    else:
        nav = achar_navegador()
        if not nav:
            raise RuntimeError("Não achei o Edge nem o Chrome")
        principal = next((m for m in monitores() if m["principal"]), None) or {"x": 0, "y": 0}
        args = [nav, f"--app={url}", f"--user-data-dir={os.path.join(BASE, 'youtube')}",
                f"--remote-debugging-port={YT['porta']()}", "--remote-debugging-address=127.0.0.1",
                "--autoplay-policy=no-user-gesture-required", "--no-first-run", "--no-default-browser-check",
                "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding",
                "--disable-background-timer-throttling", "--disable-features=Translate,TranslateUI,CalculateNativeWinOcclusion",
                "--disable-session-crashed-bubble", "--noerrdialogs",
                "--window-size=1280,800", f"--window-position={principal['x'] + 80},{principal['y'] + 80}"]
        YT["p"] = subprocess.Popen(args)
        for _ in range(40):
            if youtube_aberto():
                break
            time.sleep(0.25)
    _pausar_vymber_pelo_youtube()
    threading.Thread(target=_yt_garantir_saida, daemon=True).start()
    threading.Thread(target=_yt_comecar, args=(not tem_video,), daemon=True).start()
    registrar("música", "YouTube tocando no som da academia", [], obs=url)
    return {"ok": True}


def _matar_perfil(pasta):
    if os.name == "nt":
        perfil = os.path.join(BASE, pasta)
        subprocess.run(["powershell", "-NoProfile", "-Command",
                        "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*" + perfil.replace("'", "''") +
                        "*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"],
                       capture_output=True, timeout=20, creationflags=0x08000000)


def fechar_youtube(retomar_vymber=True):
    _ws_fechar(YT)
    p = YT["p"]
    if p and p.poll() is None:
        p.terminate()
    YT["p"] = None
    _matar_perfil("youtube")
    voltar = retomar_vymber and YT["pausou_vymber"]
    YT["pausou_vymber"] = False
    if voltar:
        try:
            vymber_comando({"tipo": "tocar"})
        except Exception as e:
            log.info("YouTube parou mas o Vymber não voltou (%s)", e)
    registrar("música", "YouTube parado" + (", Vymber de volta" if voltar else ""), [])
    return {"ok": True}


# ---------------------------------------------------------- YOUTUBE NO TELÃO (08/12/2026)
# Vídeo do YouTube da lista do telão (moldura ou tela cheia), pela conta Premium (sem anúncio) e sempre sem som.
# A janela do telão é InPrivate (kiosk) e não tem login; por isso o vídeo roda num Edge próprio (perfil
# telao-youtube, cópia do perfil logado do YouTube da música), em tela cheia, ESCONDIDO ATRÁS do telão. O telão
# continua "sempre por cima": o OX Show copia os quadros da página do YouTube pelo protocolo de depuração
# (Page.startScreencast) e manda para o telão como imagens em sequência (/telao/youtube.mjpg), que entram na
# moldura ou na tela inteira como um vídeo qualquer.
# Tentativas anteriores no mesmo dia: janela do YouTube por cima do telão (o Edge em modo app recusa TOPMOST e
# desenha uma moldura clara de 7 px que não sai) e captura de janela no telão (getDisplayMedia: o Edge mostra a
# barra "compartilhando uma janela" por cima do LED e escurece a tela). Ver CLAUDE.md.
YTT = {"p": None, "ws": None, "alvo": None, "trava": threading.Lock(), "n": 0, "filtro": "youtube",
       "porta": lambda: int((CFG.get("youtube_telao") or {}).get("porta_cdp") or 9336), "id": None, "aberto_em": 0.0}
# último quadro da página do YouTube (JPEG) para o /telao/youtube.mjpg
QUADRO = {"jpg": None, "id": None, "n": 0, "t": 0.0, "cond": threading.Condition()}
YTT_CSS = """
html,body{overflow:hidden!important;background:#000!important;margin:0!important}
#movie_player,.html5-video-player{position:fixed!important;inset:0!important;width:100vw!important;height:100vh!important;
  z-index:2147483646!important;background:#000!important}
.html5-video-container{position:absolute!important;inset:0!important;width:100vw!important;height:100vh!important}
video.html5-main-video,video{position:absolute!important;left:0!important;top:0!important;width:100vw!important;height:100vh!important;
  object-fit:contain!important}
.ytp-chrome-top,.ytp-chrome-bottom,.ytp-gradient-top,.ytp-gradient-bottom,.ytp-ce-element,.ytp-pause-overlay,.ytp-watermark,
.ytp-paid-content-overlay,.ytp-cards-teaser,.iv-branding,.ytp-autonav-endscreen-countdown-overlay,.html5-endscreen,
.ytp-show-cards-title,.ytp-spinner,.ytp-contextmenu,#masthead-container,ytd-masthead,ytd-popup-container,
tp-yt-iron-overlay-backdrop,.ytp-autonav-endscreen,.ytp-fullerscreen-edu-button,.ytp-overlays-container,
.ytp-player-content,.ytp-iv-player-content,.ytp-suggested-action,#chat,#secondary,#below,
.ytp-caption-window-container,.ytp-tooltip,.ytp-bezel,.ytp-bezel-text-wrapper{display:none!important}
"""
# %(css)s, %(inicio)s
YTT_PREPARAR = """(() => {
  if (!document.getElementById('oxshow-css')) {
    const s = document.createElement('style'); s.id = 'oxshow-css'; s.textContent = %(css)s;
    (document.head || document.documentElement).appendChild(s);
    dispatchEvent(new Event('resize'));
  }
  if (!window.__oxOuvindo) { window.__oxOuvindo = true; document.addEventListener('ended', () => { window.__oxFim = true; }, true); }
  const p = document.getElementById('movie_player'), v = document.querySelector('video');
  const erro = document.querySelector('.ytp-error');
  if (erro && erro.offsetParent !== null) return 'erro';
  if (!v || !p) return 'sem video';
  if (p.mute && p.isMuted && !p.isMuted()) p.mute();
  v.muted = true;
  if (document.querySelector('.ad-showing')) return 'anuncio';
  const ini = %(inicio)s;
  if (ini > 0 && !window.__oxIni && v.readyState > 0) { window.__oxIni = true; if (v.currentTime < ini - 1) { if (p.seekTo) p.seekTo(ini, true); else v.currentTime = ini; } }
  if (v.paused && !window.__oxFim) { if (p.playVideo) p.playVideo(); else v.play().catch(() => {}); }
  return v.currentTime > 0 && !v.paused ? 'ok' : 'carregando';
})()"""


def ytt_aberto():
    try:
        _cdp_http("/json/version", 1, YTT)
        return True
    except Exception:
        return False


def _ytt_js(expr):
    r = cdp("Runtime.evaluate", {"expression": expr, "returnByValue": True, "awaitPromise": True}, sess=YTT)
    if r.get("exceptionDetails"):
        raise RuntimeError("O YouTube do telão não aceitou o comando")
    return (r.get("result") or {}).get("value")


def _ytt_preparar(t):
    return _ytt_js(YTT_PREPARAR % {"css": json.dumps(YTT_CSS), "inicio": int(t.get("inicio") or 0)})


def _ytt_transmitir(id_, w, h):
    """Copia os quadros da página do YouTube enquanto esse vídeo estiver aberto. Se cair (página ainda carregando,
    YouTube trocou de página), conecta de novo."""
    falhas = 0
    while YTT["id"] == id_ and falhas < 60:
        if _ytt_transmitir_uma(id_, w, h):
            falhas = 0
        falhas += 1
        time.sleep(1)


def _ytt_transmitir_uma(id_, w, h):
    """Uma conexão própria (separada dos comandos). Cada quadro precisa de "recebido" (ack), senão o navegador para
    de mandar. Devolve True se chegou a mandar algum quadro."""
    sess = {"ws": None, "alvo": None, "filtro": "youtube", "porta": YTT["porta"]}
    chegou = False
    YTT["tx"] = sess
    n = 0
    try:
        _ws_conectar(sess)
        s = sess["ws"]
        s.settimeout(None)  # vídeo parado não manda quadro: esperar sem limite (fechar_ytt fecha a conexão)

        def enviar(metodo, params):
            nonlocal n
            n += 1
            _ws_enviar(s, json.dumps({"id": n, "method": metodo, "params": params}))
        enviar("Page.enable", {})
        enviar("Page.startScreencast", {"format": "jpeg", "quality": 85, "maxWidth": w, "maxHeight": h, "everyNthFrame": 1})
        while YTT["id"] == id_:
            m = json.loads(_ws_receber(s))
            if m.get("method") == "Page.screencastFrame":
                p = m["params"]
                enviar("Page.screencastFrameAck", {"sessionId": p["sessionId"]})
                jpg = base64.b64decode(p["data"])
                chegou = True
                with QUADRO["cond"]:
                    QUADRO["jpg"], QUADRO["id"], QUADRO["t"] = jpg, id_, time.time()
                    QUADRO["n"] += 1
                    QUADRO["cond"].notify_all()
            elif m.get("error"):
                raise RuntimeError(m["error"].get("message", "erro do navegador"))
    except Exception as e:
        if YTT["id"] == id_:
            log.info("YouTube no telão: a cópia da imagem parou (%s)", e)
    finally:
        _ws_fechar(sess)
        if YTT.get("tx") is sess:
            YTT["tx"] = None
    return chegou


def ytt_video_id(link):
    url, tem_video = _yt_link(link)
    q = parse_qs(urlparse(url).query)
    vid = (q.get("v") or [""])[0]
    if not tem_video or not vid:
        raise ValueError("Cole o link de um vídeo do YouTube (não de uma playlist)")
    return vid


def fechar_ytt():
    YTT["id"] = None  # antes de fechar a cópia dos quadros (ela confere o id para saber que foi de propósito)
    _ws_fechar(YTT)
    if YTT.get("tx"):
        _ws_fechar(YTT["tx"])
    with QUADRO["cond"]:
        QUADRO["jpg"], QUADRO["id"] = None, None
        QUADRO["cond"].notify_all()
    p = YTT["p"]
    if p and p.poll() is None:
        p.terminate()
    if YTT.get("pronto"):
        YTT["pronto"] = False
        ESTADO.publicar()  # o telão para a captura
    YTT["p"], YTT["id"], YTT["pronto"] = None, None, False
    _matar_perfil("telao-youtube")


# Login do YouTube do telão (14/12/2026): o perfil telao-youtube era cópia do perfil da música e o Google derrubou
# o login copiado (vídeo com anúncio = não abre). Pelo painel abre esse perfil numa janela no monitor principal do PC
# e a tela aparece no painel (como a do Vymber) para entrar na conta Premium. Enquanto ela está aberta, vídeo do
# YouTube no telão não abre (é o mesmo perfil).
# 17/12/2026: a mesma tela entra também na conta do YouTube da MÚSICA (perfil youtube), que estava logado só no
# Google e tocava com anúncio. YTL["perfil"] diz qual perfil a janela aberta usa.
YTL = {"p": None, "ws": None, "alvo": None, "trava": threading.Lock(), "n": 0, "filtro": "", "foto": None, "foto_t": 0.0,
       "perfil": "telao-youtube",
       "porta": lambda: int((CFG.get("youtube_telao") or {}).get("porta_login") or 9337)}
YTL_URL = "https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2F"


def ytl_aberto():
    try:
        _cdp_http("/json/version", 1, YTL)
        return True
    except Exception:
        return False


def ytl_tela(v=None, esperar=0):
    r = tela_remota(YTL, ytl_aberto, v, esperar)
    if r.get("aberto") and not r.get("igual"):
        r = dict(r, conta=ytl_conta())
    return dict(r, perfil="musica" if YTL["perfil"] == "youtube" else "telao")


def _ytl_nome():
    return "da música" if YTL["perfil"] == "youtube" else "do telão"


def ytl_conta():
    """Logado no YouTube? (só dá para saber numa página do youtube.com)"""
    try:
        v = (cdp("Runtime.evaluate", {"expression": "location.hostname.endsWith('youtube.com') && window.ytcfg ? !!ytcfg.get('LOGGED_IN') : null",
                                       "returnByValue": True}, sess=YTL).get("result") or {}).get("value")
        return v
    except Exception:
        return None


def ytl_acao(c):
    if not ytl_aberto():
        raise RuntimeError("A tela de login do YouTube do telão não está aberta")
    return tela_acao(YTL, ytl_aberto, c, "https://www.youtube.com/")


def abrir_ytl(perfil=None):
    pasta = "youtube" if perfil == "musica" else "telao-youtube"
    if ytl_aberto():
        if YTL["perfil"] == pasta:
            return {"ok": True}
        raise RuntimeError(f"Feche antes a janela de login do YouTube {_ytl_nome()}")
    # o mesmo perfil não abre em duas janelas
    if pasta == "telao-youtube":
        fechar_ytt()
    else:
        if janela_protegida():
            raise PermissionError("Evento das 21h (REAPER) em andamento: comandos travados alguns minutos.")
        if youtube_aberto() or (YT["p"] and YT["p"].poll() is None):
            fechar_youtube()
    YTL["perfil"] = pasta
    nav = achar_navegador()
    if not nav:
        raise RuntimeError("Não achei o Edge nem o Chrome")
    principal = next((m for m in monitores() if m["principal"]), None) or {"x": 0, "y": 0}
    args = [nav, f"--app={YTL_URL}", f"--user-data-dir={os.path.join(BASE, pasta)}",
            f"--remote-debugging-port={YTL['porta']()}", "--remote-debugging-address=127.0.0.1",
            "--no-first-run", "--no-default-browser-check", "--disable-session-crashed-bubble", "--noerrdialogs",
            # o monitor principal é o LED: a janela fica atrás do telão (sempre por cima) e continua desenhando para a foto
            "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding",
            "--disable-features=Translate,TranslateUI,CalculateNativeWinOcclusion",
            "--window-size=1100,820", f"--window-position={principal['x'] + 60},{principal['y'] + 60}"]
    YTL["p"] = subprocess.Popen(args)
    for _ in range(40):
        if ytl_aberto():
            break
        time.sleep(0.5)
    registrar("telão", f"Login do YouTube {_ytl_nome()} aberto", [])
    return {"ok": ytl_aberto()}


def fechar_ytl():
    # fecha o Edge do jeito normal antes de matar: fechado à força logo depois do login, ele perdia a conta
    try:
        cdp("Browser.close", sess=YTL)
    except Exception:
        pass
    for _ in range(30):
        if not ytl_aberto():
            break
        time.sleep(0.5)
    time.sleep(2)  # o Edge termina de gravar o perfil
    _ws_fechar(YTL)
    p = YTL["p"]
    if p and p.poll() is None:
        p.terminate()
    YTL["p"], YTL["foto"] = None, None
    _matar_perfil(YTL["perfil"])
    registrar("telão", f"Login do YouTube {_ytl_nome()} fechado", [])
    return {"ok": True}


def abrir_ytt(t):
    """Abre a página normal do vídeo (o modo "embed" sem site de origem dá erro 153), em tela cheia no monitor do
    LED, atrás do telão. Quando o vídeo já está rodando e os quadros chegando, avisa o telão para mostrar."""
    if ytl_aberto() and YTL["perfil"] == "telao-youtube":
        raise RuntimeError("a tela de login do YouTube do telão está aberta no painel")
    fechar_ytt()
    YTT["id"] = t["id"]
    nav = achar_navegador()
    if not nav:
        raise RuntimeError("Não achei o Edge nem o Chrome")
    vid = t["video"]
    m = monitor_do_telao() or {"x": 0, "y": 0, "w": 1920, "h": 1080}
    ini = int(t.get("inicio") or 0)
    url = f"https://www.youtube.com/watch?v={vid}" + (f"&t={ini}s" if ini else "")
    args = [nav, f"--app={url}", f"--user-data-dir={os.path.join(BASE, 'telao-youtube')}",
            f"--remote-debugging-port={YTT['porta']()}", "--remote-debugging-address=127.0.0.1",
            "--autoplay-policy=no-user-gesture-required", "--no-first-run", "--no-default-browser-check",
            "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", "--disable-background-media-suspend",
            "--disable-background-timer-throttling", "--disable-features=Translate,TranslateUI,CalculateNativeWinOcclusion",
            "--disable-session-crashed-bubble", "--noerrdialogs", "--hide-scrollbars", "--mute-audio",
            f"--window-size={m['w']},{m['h']}", f"--window-position={m['x']},{m['y']}"]
    YTT["p"] = subprocess.Popen(args)
    YTT["aberto_em"], YTT["pronto"] = time.time(), False
    for _ in range(60):
        if ytt_aberto():
            break
        time.sleep(0.25)
    cheia_em, r = None, None
    for _ in range(120):  # até ~30 s para o vídeo começar
        if YTT["id"] != t["id"]:
            return
        try:
            if cheia_em is None:
                # tela cheia do próprio Edge: a página fica do tamanho exato do LED (sem barra de título)
                jan = cdp("Browser.getWindowForTarget", {}, sess=YTT)["windowId"]
                cdp("Browser.setWindowBounds", {"windowId": jan, "bounds": {"windowState": "fullscreen"}}, sess=YTT)
                cheia_em = time.time()
                threading.Thread(target=_ytt_transmitir, args=(t["id"], m["w"], m["h"]), daemon=True).start()
            r = _ytt_preparar(t)
            if r == "erro":
                break
            # 1,5 s depois da tela cheia (a página já no tamanho final) e com quadro chegando
            if r == "ok" and time.time() - cheia_em > 1.5 and QUADRO["id"] == t["id"]:
                YTT["pronto"] = True
                ESTADO.publicar()
                break
        except Exception:
            pass
        time.sleep(0.25)
    nome = t.get("titulo") or "YouTube no telão"
    obs = f"https://youtu.be/{vid}" + (" (tela cheia)" if t.get("tela_cheia") else "")
    if not YTT.get("pronto"):
        if YTT["id"] != t["id"]:
            return
        log.info("YouTube no telão: o vídeo %s não abriu (%s)", vid, r)
        registrar("telão", nome, ["o vídeo do YouTube não abriu (removido, privado, bloqueado ou sem internet)"], obs=obs)
        ytt_seguir(t, repetir=False)
        return
    if not t.get("rodizio"):  # o rodízio não registra cada volta (igual aos vídeos da pasta)
        registrar("telão", nome, [], obs=obs)


def ytt_seguir(t, repetir=None):
    """O trecho do vídeo acabou: repete (vídeo único em loop), passa o rodízio ou volta para a tela padrão."""
    if (t.get("repetir") if repetir is None else repetir) and ytt_aberto():
        _ytt_js("(() => { window.__oxFim = false; const p = document.getElementById('movie_player'); const ini = %d;"
                " if (p && p.seekTo) { p.seekTo(ini, true); p.playVideo(); } else { const v = document.querySelector('video');"
                " v.currentTime = ini; v.play(); } return true; })()" % int(t.get("inicio") or 0))
        return
    if ESTADO.telao.get("modo") == "youtube" and ESTADO.telao.get("id") == t["id"]:
        telao_mostrar({"modo": "padrao"})
    elif t.get("rodizio") and ESTADO.telao.get("modo") == "padrao" and ESTADO.telao_efetivo().get("id") == t["id"]:
        RODIZIO["i"] += 1
        RODIZIO["n"] += 1
        ESTADO.publicar()
        atualizar_som_video()


# Blindagem (21/12/2026): o telão ficou preto quase 1 h com um vídeo do YouTube "tocando" (sem erro no log).
# Enquanto um vídeo do YouTube está no telão, a cada segundo confere: anúncio no meio do vídeo (login Premium do
# telão caiu), aviso "continuar assistindo?", vídeo travado, vídeo sem imagem (preto, medido na própria página),
# cópia dos quadros parada e, pelo próprio telão, a imagem que chega preta (/telao/yt-preto). Em qualquer caso,
# registra o motivo no Registro e passa para o próximo da programação. Limites em config youtube_telao.vigia_*.
YTT_VIGIA_JS = """(() => {
  const v = document.querySelector('video'), p = document.getElementById('movie_player');
  const ad = !!document.querySelector('.ad-showing');
  const pular = document.querySelector('.ytp-skip-ad-button, .ytp-ad-skip-button-modern, .ytp-ad-skip-button');
  if (ad && pular) pular.click();
  const conf = document.querySelector('yt-confirm-dialog-renderer #confirm-button button, yt-confirm-dialog-renderer #confirm-button');
  let continuar = false;
  if (conf && conf.offsetParent !== null) { conf.click(); continuar = true; }
  let claro = -1;
  try {
    if (v && v.readyState >= 2 && v.videoWidth) {
      const c = window.__oxC || (window.__oxC = document.createElement('canvas')); c.width = 32; c.height = 18;
      const g = c.getContext('2d', {willReadFrequently: true}); g.drawImage(v, 0, 0, 32, 18);
      const d = g.getImageData(0, 0, 32, 18).data; let s = 0;
      for (let i = 0; i < d.length; i += 4) s += d[i] * .3 + d[i + 1] * .59 + d[i + 2] * .11;
      claro = s / (d.length / 4);
    }
  } catch (e) { claro = -2; }
  const r = v ? v.getBoundingClientRect() : {width: 0, height: 0};
  return {ad, continuar, t: v ? v.currentTime : 0, pausado: v ? v.paused : true, fim: !!(v && v.ended),
          w: v ? v.videoWidth : 0, area: r.width * r.height, claro};
})()"""


def _ytt_vigia(t):
    """Devolve o motivo para tirar o vídeo do ar (ou None). Chamado a cada ~1 s pelo laco_youtube_telao."""
    cfg = CFG.get("youtube_telao") or {}
    if cfg.get("vigia") is False:
        return None
    agora = time.time()
    v = YTT.get("vig")
    if not v or v.get("id") != t["id"]:
        v = YTT["vig"] = {"id": t["id"], "ult_t": -1.0, "mudou": agora, "preto": None, "sem_img": None, "tx_reset": 0.0}
    if YTT.get("preto_telao") == t["id"]:
        YTT["preto_telao"] = None
        return "o telão recebeu imagem preta do YouTube por vários segundos"
    e = _ytt_js(YTT_VIGIA_JS) or {}
    if e.get("continuar"):
        log.info("YouTube no telão: cliquei em 'continuar assistindo'")
    if e.get("ad"):
        return "entrou anúncio no meio do vídeo (o login Premium do YouTube do telão pode ter caído: refazer no painel)"
    if e.get("fim"):
        return None
    lim_travado = float(cfg.get("vigia_travado_s") or 15)
    lim_preto = float(cfg.get("vigia_preto_s") or 10)
    tv = float(e.get("t") or 0)
    if abs(tv - v["ult_t"]) > 0.05:
        v["ult_t"], v["mudou"] = tv, agora
    elif agora - v["mudou"] > lim_travado:
        return f"o vídeo parou em {int(tv) // 60}:{int(tv) % 60:02d} e não andou por {int(lim_travado)} s"
    if not e.get("w") or not e.get("area"):
        v["sem_img"] = v["sem_img"] or agora
        if agora - v["sem_img"] > lim_preto:
            return "a página do YouTube ficou sem imagem do vídeo"
    else:
        v["sem_img"] = None
    claro = float(e.get("claro") if e.get("claro") is not None else -1)
    if 0 <= claro < float(cfg.get("vigia_claro_min") or 6):
        v["preto"] = v["preto"] or agora
        if agora - v["preto"] > lim_preto:
            return f"o vídeo ficou preto por {int(lim_preto)} s"
    else:
        v["preto"] = None
    # quadros parados com o vídeo andando: a cópia da imagem travou (o telão congela). Reconecta; se não voltar, segue.
    if QUADRO.get("id") == t["id"] and agora - float(QUADRO.get("t") or 0) > 8 and agora - v["mudou"] < 3:
        if not v["tx_reset"]:
            v["tx_reset"] = agora
            log.info("YouTube no telão: a cópia da imagem parou, reconectando")
            if YTT.get("tx"):
                _ws_fechar(YTT["tx"])
        elif agora - v["tx_reset"] > 15:
            return "a imagem do YouTube parou de chegar ao telão"
    elif agora - float(QUADRO.get("t") or 0) < 2:
        v["tx_reset"] = 0.0
    return None


def _ytt_abrir_seguro(t):
    try:
        abrir_ytt(t)
    except Exception as e:
        log.info("YouTube no telão: não abriu (%s)", e)
        registrar("telão", t.get("titulo") or "YouTube no telão", [f"não abriu: {e}"])
        ytt_seguir(t, repetir=False)
    finally:
        YTT["abrindo"] = False


def laco_youtube_telao():
    """Abre a janela do vídeo do YouTube que estiver no telão (comando, inserção do dia ou rodízio), confere o fim
    do trecho (fim do vídeo ou o segundo "fim" escolhido) e segue a programação."""
    if ytt_aberto():  # sobra de antes de reiniciar o OX Show
        fechar_ytt()
    while True:
        time.sleep(1)
        try:
            t = ESTADO.telao_efetivo()
            if t.get("modo") == "youtube" and youtube_bloqueado():  # show em minutos: nada de YouTube no telão
                if YTT["p"] and not YTT.get("abrindo"):
                    fechar_ytt()
                ytt_seguir(t, repetir=False)
                continue
            if t.get("modo") != "youtube" or ESTADO.clientes == 0:
                if YTT["p"] and not YTT.get("abrindo"):
                    fechar_ytt()
                continue
            if YTT["id"] != t["id"]:
                if not YTT.get("abrindo"):
                    YTT["abrindo"] = True
                    threading.Thread(target=_ytt_abrir_seguro, args=(dict(t),), daemon=True).start()
                continue
            if YTT.get("abrindo") or not YTT.get("pronto"):
                continue
            if YTT.get("desistiu") == t["id"]:
                continue
            fim = not ytt_aberto()
            if not fim:
                _ytt_preparar(t)
                ate = int(t.get("fim") or 0)
                r = _ytt_js("(() => { const v = document.querySelector('video'); const ate = %d;"
                            " return {fim: !!window.__oxFim || !!(v && (v.ended || (ate > 0 && v.currentTime >= ate))),"
                            " d: v && isFinite(v.duration) ? v.duration : 0}; })()" % ate) or {}
                fim = bool(r.get("fim"))
                # 11/12/2026: um vídeo de 8:55 com "Começa em 14:50" nunca terminava e prendeu o telão das 19:17 até o
                # show das 21h. Trecho que começa depois do fim do vídeo: pula. E nenhum vídeo fica mais que o trecho.
                dur, ini = float(r.get("d") or 0), int(t.get("inicio") or 0)
                motivo = None
                if not fim and dur > 0 and ini >= dur - 1:
                    motivo = f"o trecho começa em {ini // 60}:{ini % 60:02d}, mas o vídeo tem só {int(dur) // 60}:{int(dur) % 60:02d}"
                elif not fim and dur > 0 and not t.get("repetir"):
                    trecho = (min(ate, dur) if ate > ini else dur) - ini
                    if time.time() - YTT["aberto_em"] > trecho + 120:
                        motivo = f"passou do tempo do trecho ({int(trecho)} s) e não terminou"
                if not motivo and not fim:
                    motivo = _ytt_vigia(t)
                if motivo:
                    YTT["desistiu"] = t["id"]
                    log.warning("YouTube no telão: %s (%s), seguindo", motivo, t.get("titulo") or t.get("video"))
                    registrar("telão", t.get("titulo") or "YouTube no telão", [motivo + "; passei para o próximo"])
                    ytt_seguir(t, repetir=False)
                    continue
            if fim:
                ytt_seguir(t, repetir=None if ytt_aberto() else False)
        except Exception as e:
            log.info("YouTube no telão: %s", e)


_YT_LER = r"""(() => {
  const p = document.getElementById("movie_player"), v = document.querySelector("video");
  const d = p && p.getVideoData ? p.getVideoData() : {};
  const lista = p && p.getPlaylist ? p.getPlaylist() : null;
  const tit = s => (document.querySelector(s)?.textContent || "").replace(/\s+/g, " ").trim();
  return { url: location.href, assistindo: location.pathname === "/watch", titulo: d.title || document.title.replace(/ - YouTube$/, ""),
    autor: d.author || "", tocando: !!(v && !v.paused && !v.ended), tempo: v ? v.currentTime : 0, duracao: v && isFinite(v.duration) ? v.duration : 0,
    volume: p && p.getVolume ? p.getVolume() : null, mudo: p && p.isMuted ? p.isMuted() : false,
    anuncio: !!document.querySelector(".ad-showing"), pular: !!document.querySelector(".ytp-skip-ad-button, .ytp-ad-skip-button-modern, .ytp-ad-skip-button"),
    posicao: p && p.getPlaylistIndex ? p.getPlaylistIndex() : -1, total: lista ? lista.length : 0,
    playlist: tit("ytd-playlist-panel-renderer #header-description h3") || tit("ytd-playlist-panel-renderer .title") };
})()"""


def youtube_estado():
    if not youtube_aberto():
        return {"aberto": False}
    e = _yt_js(_YT_LER) or {}
    e["aberto"] = True
    e["vymberPausado"] = YT["pausou_vymber"]
    return e


def youtube_comando(c):
    if not youtube_aberto():
        raise RuntimeError("O YouTube não está tocando no PC")
    tipo = c.get("tipo")
    acoes = {"tocar": "movie_player.playVideo()", "pausar": "movie_player.pauseVideo()",
             "proxima": "movie_player.nextVideo()", "anterior": "movie_player.previousVideo()",
             "pular": "(() => { const b = document.querySelector('.ytp-skip-ad-button, .ytp-ad-skip-button-modern, .ytp-ad-skip-button'); if (!b) return false; b.click(); return true; })()"}
    if tipo in acoes:
        js = acoes[tipo]
    elif tipo == "volume":
        v = max(0, min(100, int(c.get("volume", 0))))
        js = f"(() => {{ movie_player.unMute(); movie_player.setVolume({v}); return true; }})()"
    else:
        raise ValueError("Comando inválido")
    if tipo == "tocar" and janela_protegida():
        raise PermissionError("Evento das 21h (REAPER) em andamento: comandos travados alguns minutos.")
    if _yt_js(js) is False:
        raise RuntimeError("Não deu para fazer isso agora no YouTube")
    if tipo == "tocar" and not YT["pausou_vymber"]:
        _pausar_vymber_pelo_youtube()
    return {"ok": True}


def laco_youtube():
    """Janela do YouTube fechada por fora: o Vymber volta. Show das 21h começando: o YouTube pausa."""
    while True:
        time.sleep(5)
        try:
            prot = janela_protegida()
            if prot and not YT["protegido"] and youtube_aberto():
                _yt_js("movie_player.pauseVideo()")
                registrar("música", "YouTube pausado para o show das 21h", [])
            YT["protegido"] = prot
            if youtube_aberto():
                _yt_saida()
            if YT["pausou_vymber"] and not youtube_aberto():
                YT["pausou_vymber"] = False
                vymber_comando({"tipo": "tocar"})
                registrar("música", "YouTube fechado, Vymber de volta", [])
        except Exception as e:
            log.info("laço do YouTube: %s", e)


TELAO_TITULOS = ("OX Show - Telão", "Sorteio OX")


def telao_na_frente():
    """08/12/2026: alguém mexeu na configuração de tela e abriu janelas (mesa de som, Configurações) no monitor
    do LED; o telão ficou atrás ou fora do lugar. Daqui: a janela do telão fica sempre por cima de tudo e
    cobrindo o monitor do telão inteiro. Só mexe quando está fora disso (sem piscar)."""
    if os.name != "nt" or not CFG["telao"].get("sempre_na_frente", True):
        return
    from ctypes import wintypes
    user32 = ctypes.windll.user32
    p = TELAO_PROC["p"]
    pid_telao = p.pid if p and p.poll() is None else None
    achadas = []
    PROC = ctypes.WINFUNCTYPE(ctypes.c_int, wintypes.HWND, wintypes.LPARAM)

    def cb(h, _lp):
        if not user32.IsWindowVisible(h):
            return 1
        pid = wintypes.DWORD()
        user32.GetWindowThreadProcessId(h, ctypes.byref(pid))
        n = user32.GetWindowTextLengthW(h)
        buf = ctypes.create_unicode_buffer(n + 1)
        user32.GetWindowTextW(h, buf, n + 1)
        if buf.value.startswith(TELAO_TITULOS) or (pid_telao and pid.value == pid_telao and buf.value):
            achadas.append(h)
        return 1

    user32.EnumWindows(PROC(cb), 0)
    if not achadas:
        return
    m = monitor_do_telao()
    if not m:
        return
    h = achadas[0]
    r = wintypes.RECT()
    user32.GetWindowRect(h, ctypes.byref(r))
    # o Edge em tela cheia às vezes fica 1 px menor: folga de alguns pixels para não ficar ajustando sem parar
    no_lugar = all(abs(a - b) <= 8 for a, b in zip((r.left, r.top, r.right - r.left, r.bottom - r.top),
                                                    (m["x"], m["y"], m["w"], m["h"])))
    por_cima = bool(user32.GetWindowLongW(h, -20) & 0x8)  # WS_EX_TOPMOST
    if no_lugar and por_cima:
        return
    if user32.IsIconic(h):
        user32.ShowWindow(h, 9)  # SW_RESTORE
    # HWND_TOPMOST; SWP_NOACTIVATE | SWP_SHOWWINDOW: não rouba o foco de quem está usando o PC
    user32.SetWindowPos(h, wintypes.HWND(-1), m["x"], m["y"], m["w"], m["h"], 0x0010 | 0x0040)
    log.info("telão trazido para a frente no monitor %s (estava %s,%s %sx%s%s)", m, r.left, r.top,
             r.right - r.left, r.bottom - r.top, "" if por_cima else ", atrás de outra janela")


def laco_vigia():
    """Se o telão sumir (navegador fechado/travado), abre de novo."""
    while True:
        time.sleep(5)
        try:
            telao_na_frente()
        except Exception:
            log.exception("telão na frente")
        try:
            if not CFG["telao"].get("abrir_automatico") or em_janela_21h():
                continue
            sem_contato = time.time() - ESTADO.ultimo_contato > 20
            if ESTADO.clientes == 0 and sem_contato:
                log.warning("telão sem contato, abrindo de novo")
                abrir_telao()
                time.sleep(25)
        except Exception:
            log.exception("vigia do telão")


LUMIKIT_EXE = r"C:\Program Files\Lumikit\LumikitSHOW.exe"


def lumikit_rodando():
    try:
        r = subprocess.run(["tasklist", "/FI", "IMAGENAME eq LumikitSHOW.exe", "/NH"], capture_output=True, text=True,
                           timeout=30, creationflags=0x08000000)
    except subprocess.TimeoutExpired:
        return True  # PC ocupado: na dúvida não abre outro Lumikit (tenta de novo no próximo minuto)
    return "lumikitshow.exe" in (r.stdout or "").lower()


def prioridade_alta():
    """A tarefa agendada do Windows abre o OX Show em prioridade ABAIXO do normal. Em 02-03/12/2026 o render dos
    cortes (prioridade normal) ocupou o PC, o OX Show ficou sem vez e travou (telão parado, painel sem acesso).
    Daqui: o próprio OX Show sobe para ACIMA do normal ao abrir."""
    try:
        k = ctypes.WinDLL("kernel32", use_last_error=True)
        k.GetCurrentProcess.restype = ctypes.c_void_p
        k.SetPriorityClass.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
        if k.SetPriorityClass(k.GetCurrentProcess(), 0x00008000):  # ABOVE_NORMAL_PRIORITY_CLASS
            log.info("OX Show em prioridade acima do normal")
        else:
            log.warning("não deu para subir a prioridade do OX Show (erro %s)", ctypes.get_last_error())
    except Exception:
        log.exception("prioridade do OX Show")


def laco_autovigia():
    """Se o próprio servidor (:8710) parar de responder por ~3 min, grava onde cada parte do programa estava
    (oxshow-travou-*.txt) e reabre o OX Show. Não age na janela do show das 21h."""
    import faulthandler
    porta = int(CFG.get("porta_painel", 8710))
    time.sleep(180)
    falhas = 0
    while True:
        time.sleep(30)
        if not CFG.get("autovigia", True):
            continue
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{porta}/", timeout=20) as r:
                r.read(64)
            falhas = 0
            continue
        except Exception as e:
            falhas += 1
            log.warning("autovigia: o OX Show não respondeu (%s/6): %s", falhas, e)
        if falhas < 6 or em_janela_21h():
            continue
        try:
            nome = os.path.join(PASTA, "oxshow-travou-" + datetime.datetime.now().strftime("%Y%m%d-%H%M%S") + ".txt")
            with open(nome, "w", encoding="utf-8") as f:
                faulthandler.dump_traceback(file=f, all_threads=True)
        except Exception:
            pass
        log.error("autovigia: OX Show travado há ~3 min, reabrindo")
        try:
            registrar("sistema", "OX Show travou e foi reiniciado sozinho", ["servidor sem resposta por ~3 min"])
        except Exception:
            pass
        # abre direto o Python de verdade (o atalho Python\bin\pythonw.exe já ficou parado na abertura em 03/12)
        exe = os.path.join(sys.base_prefix, "pythonw.exe")
        alvo = f'"{exe}" "{os.path.abspath(__file__)}"' if os.path.exists(exe) else 'schtasks /run /tn "OX Show"'
        cmd = f'ping -n 7 127.0.0.1 >nul & start "" {alvo}'  # timeout.exe não roda sem console
        for flags in (0x01000000 | 0x00000008 | 0x00000200, 0x00000008 | 0x00000200):  # fora do job da tarefa, se der
            try:
                # linha pronta: em lista o Python troca as aspas por \" e o cmd não entende
                subprocess.Popen(f'cmd /s /c "{cmd}"', creationflags=flags, close_fds=True)
                break
            except OSError:
                continue
        logging.shutdown()
        os._exit(3)


def laco_lumikit():
    """O Lumikit abre pela pasta Inicializar do Windows. Em 29/11/2026 o Windows travou na entrada (PerUserSetup
    das 04:30 às 09:01) e não abriu nada da inicialização: a agenda do Lumikit perdeu a luz do dia das 07:30.
    Daqui: das 04:45 às 23:50 (o "Desligar Soft" fecha o Lumikit às 23:55), se ele não estiver aberto, abre; e se o
    horário da luz do dia da agenda dele já passou (seg-sex 04:40, sáb-dom 07:30), acende a luz de agora pelo horário.
    lumikit.vigia=false desliga."""
    while True:
        time.sleep(60)
        try:
            if not CFG["lumikit"].get("vigia", True) or not os.path.exists(LUMIKIT_EXE):
                continue
            if not CFG["lumikit"].get("url", "http://127.0.0.1:5000").startswith("http://127.0.0.1:5000"):
                continue  # Lumikit de teste (falso): não é o desta máquina
            agora = datetime.datetime.now()
            hm = agora.hour * 60 + agora.minute
            if not (4 * 60 + 45 <= hm < 23 * 60 + 50) or em_janela_21h():
                continue
            if ctypes.windll.kernel32.GetTickCount64() < 10 * 60 * 1000:
                continue  # logo depois de ligar, a inicialização do Windows ainda deve abrir o Lumikit
            if lumikit_rodando():
                continue
            log.warning("Lumikit fechado: abrindo pelo OX Show")
            subprocess.Popen([LUMIKIT_EXE], cwd=os.path.dirname(LUMIKIT_EXE))
            pronto = False
            for _ in range(36):  # até 3 min para a API responder
                time.sleep(5)
                try:
                    lumikit("main_is_blackout_on")
                    pronto = True
                    break
                except ConnectionError:
                    pass
            if not pronto:
                registrar("luz", "Lumikit estava fechado: aberto pelo OX Show, mas não respondeu", ["API do Lumikit sem resposta em 3 min"])
                time.sleep(240)
                continue
            time.sleep(10)  # deixa o show carregar
            luz_dia = 4 * 60 + 40 if agora.weekday() < 5 else 7 * 60 + 30
            agora = datetime.datetime.now()
            hm = agora.hour * 60 + agora.minute
            if hm >= luz_dia and not em_janela_21h():
                try:
                    luz_restaurar()
                    registrar("luz", "Lumikit estava fechado: aberto pelo OX Show e luz acesa pelo horário", [])
                except ConnectionError as e:
                    registrar("luz", "Lumikit estava fechado: aberto pelo OX Show, luz não acendeu", [str(e)])
            else:
                registrar("luz", "Lumikit estava fechado: aberto pelo OX Show", [], "a agenda dele acende a luz no horário")
        except Exception:
            log.exception("vigia do Lumikit")


def em_janela_21h():
    """Seg-sex 20:57-21:03, enquanto o show das 21h ainda é do REAPER/OBS (telao.ceder_21h)."""
    if not CFG["telao"].get("ceder_21h", True):
        return False
    agora = datetime.datetime.now()
    m = agora.hour * 60 + agora.minute
    return agora.weekday() < 5 and 20 * 60 + 57 <= m < 21 * 60 + 3


def laco_ceder_21h():
    """Enquanto o show das 21h ainda é do REAPER/OBS: a janela do OX Show sai do LED das 20:57 às 21:03
    (seg-sex) para não tampar o vídeo do OBS, e volta depois se estava aberta. telao.ceder_21h=false desliga."""
    cedido = False
    while True:
        time.sleep(10)
        try:
            janela = em_janela_21h()
            p = TELAO_PROC["p"]
            aberto = (p is not None and p.poll() is None) or ESTADO.clientes > 0
            if janela and aberto:
                log.info("show das 21h: telão do OX Show sai do LED (OBS assume)")
                fechar_telao()
                cedido = True
            elif cedido and not janela:
                log.info("show das 21h acabou: telão do OX Show volta ao LED")
                abrir_telao()
                cedido = False
        except Exception:
            log.exception("ceder 21h")


# ================================================================ preparo do show (11/12/2026)
# 10/12/2026: o show das 21h rodou (luz, COM25, timecode, e a página do telão tocou o Red Zone até o fim), mas o LED
# ficou preto e a mesa sem som. Era o único dia com o telão preso 1h43 num vídeo do YouTube antes do show. Agora,
# 5 min antes de um evento da agenda que usa o telão: tira o YouTube, fecha a janela dele e reabre o telão do zero;
# YouTube fica fora do telão até o evento acabar. telao.preparar_show=false desliga.
PREPARO = {"feito": set(), "sem_youtube_ate": 0.0}
SAIDA_OK = {"em": 0.0}


def youtube_bloqueado():
    return time.time() < PREPARO["sem_youtube_ate"]


def _evento_com_telao(item):
    try:
        ev = achar("eventos", item["alvo"])
    except (ValueError, KeyError):
        return None
    return ev if any(p.get("tipo") == "telao" for p in ev.get("passos", [])) else None


def laco_preparar_show():
    while True:
        time.sleep(5)
        try:
            if not CFG["telao"].get("preparar_show", True):
                continue
            a = agora()
            seg = a.hour * 3600 + a.minute * 60 + a.second
            hoje = a.date().isoformat()
            for item in list(DADOS.get("agenda") or []):
                if item.get("tipo") != "evento" or not item.get("ativo") or a.weekday() not in item.get("dias", []):
                    continue
                falta = hora_do_dia(item["hora"]) - seg
                chave = f"{item['id']}@{hoje}"
                if not (240 <= falta <= 300) or chave in PREPARO["feito"]:
                    continue
                ev = _evento_com_telao(item)
                if not ev:
                    continue
                PREPARO["feito"].add(chave)
                dur = max([float(p.get("em", 0)) for p in ev.get("passos", [])] or [0])
                PREPARO["sem_youtube_ate"] = time.time() + falta + dur + 180
                threading.Thread(target=preparar_show, args=(item.get("nome") or ev["nome"],), daemon=True).start()
        except Exception:
            log.exception("preparo do show")


def preparar_show(nome):
    log.info("%s em 5 min: preparando o telão", nome)
    feito, falhas = [], []
    try:
        if ESTADO.telao.get("modo") == "youtube":
            telao_mostrar({"modo": "padrao"})
        if YTT.get("p") or YTT.get("id"):
            fechar_ytt()
            feito.append("YouTube fechado")
        ex = EXEC["atual"]
        if ESTADO.telao.get("modo") == "site" or (ex and ex.is_alive()):
            feito.append("telão ocupado (sorteio ou evento): não reabri")
        elif CFG["telao"].get("abrir_automatico") and (ESTADO.clientes > 0 or TELAO_PROC["p"]):
            t0 = time.time()
            ESTADO.ultimo_contato = t0  # o vigia não abre outro enquanto este reabre
            abrir_telao()
            ESTADO.ultimo_contato = time.time()
            while time.time() - t0 < 60 and SAIDA_OK["em"] < t0:
                time.sleep(1)
            if SAIDA_OK["em"] >= t0:
                feito.append(f"telão reaberto (som na mesa em {SAIDA_OK['em'] - t0:.0f} s)")
            else:
                falhas.append("telão reaberto, mas a saída de som da mesa não confirmou em 60 s")
    except Exception as e:
        falhas.append(f"preparo: {e}")
    log.info("preparo do show: %s %s", "; ".join(feito) or "nada a fazer", "; ".join(falhas))
    registrar("telão", f"Preparo: {nome}", falhas, "; ".join(feito) or "nada a fazer")


# ================================================================ prévia do telão (foto do monitor do LED + música)
# O painel mostra quase ao vivo o que está no LED: uma foto pequena do monitor a cada ~1 s.
# Funciona com o OBS ainda no comando (é foto da tela, não depende de quem desenha nela).

def monitor_do_telao():
    mons = monitores()
    # 08/12/2026: com um segundo monitor ligado e a configuração de tela mexida, "secundário" passou a ser o
    # monitor errado. O LED é o que tem a NovaStar (id NOVE45E): ele manda, venha na posição que vier.
    ap = (CFG["telao"].get("monitor_aparelho") or "NOVE45E").upper()
    led = next((x for x in mons if ap and ap in (x.get("aparelho") or "").upper()), None)
    if led:
        return led
    escolha = CFG["telao"].get("monitor", "secundario")
    if isinstance(escolha, int) and 1 <= escolha <= len(mons):
        return mons[escolha - 1]
    return next((x for x in mons if not x["principal"]), mons[0] if mons else None)


class _GUID(ctypes.Structure):
    _fields_ = [("d1", ctypes.c_uint32), ("d2", ctypes.c_uint16), ("d3", ctypes.c_uint16), ("d4", ctypes.c_ubyte * 8)]

    @classmethod
    def de(cls, texto):
        import uuid
        return cls.from_buffer_copy(uuid.UUID(texto).bytes_le)


_GDIP = {"token": None}


def _jpeg_gdiplus(hbmp, qualidade=72):
    """HBITMAP -> bytes JPEG pelo GDI+ do Windows (sem Pillow)."""
    import tempfile
    from ctypes import wintypes
    gp = ctypes.windll.gdiplus
    if _GDIP["token"] is None:
        class Entrada(ctypes.Structure):
            _fields_ = [("versao", ctypes.c_uint32), ("cb", ctypes.c_void_p), ("sem_thread", wintypes.BOOL), ("sem_codecs", wintypes.BOOL)]
        tok = ctypes.c_size_t()
        if gp.GdiplusStartup(ctypes.byref(tok), ctypes.byref(Entrada(1, None, False, False)), None) != 0:
            raise OSError("GDI+ não iniciou")
        _GDIP["token"] = tok

    class Param(ctypes.Structure):
        _fields_ = [("guid", _GUID), ("n", ctypes.c_ulong), ("tipo", ctypes.c_ulong), ("valor", ctypes.c_void_p)]

    class Params(ctypes.Structure):
        _fields_ = [("qtd", ctypes.c_uint), ("p", Param * 1)]

    img = ctypes.c_void_p()
    if gp.GdipCreateBitmapFromHBITMAP(ctypes.c_void_p(hbmp), None, ctypes.byref(img)) != 0:
        raise OSError("GDI+ não leu a imagem")
    q = ctypes.c_ulong(qualidade)
    ps = Params(1, (Param * 1)(Param(_GUID.de("1d5be4b5-fa4a-452d-9cdd-5db35105e7eb"), 1, 4, ctypes.cast(ctypes.byref(q), ctypes.c_void_p))))
    clsid = _GUID.de("557cf401-1a04-11d3-9a73-0000f81ef32e")  # codificador JPEG
    fd, arq = tempfile.mkstemp(suffix=".jpg", prefix="oxshow-previa-")
    os.close(fd)
    try:
        st = gp.GdipSaveImageToFile(img, ctypes.c_wchar_p(arq), ctypes.byref(clsid), ctypes.byref(ps))
        if st != 0:
            raise OSError(f"GDI+ não gravou o JPEG ({st})")
        with open(arq, "rb") as f:
            return f.read()
    finally:
        gp.GdipDisposeImage(img)
        try:
            os.remove(arq)
        except OSError:
            pass


def capturar_monitor(m, largura=640):
    from ctypes import wintypes
    u, g = ctypes.windll.user32, ctypes.windll.gdi32
    H = ctypes.c_void_p
    u.GetDC.restype = H
    u.GetDC.argtypes = [H]
    u.ReleaseDC.argtypes = [H, H]
    g.CreateCompatibleDC.restype = H
    g.CreateCompatibleDC.argtypes = [H]
    g.CreateCompatibleBitmap.restype = H
    g.CreateCompatibleBitmap.argtypes = [H, ctypes.c_int, ctypes.c_int]
    g.SelectObject.restype = H
    g.SelectObject.argtypes = [H, H]
    g.SetStretchBltMode.argtypes = [H, ctypes.c_int]
    g.SetBrushOrgEx.argtypes = [H, ctypes.c_int, ctypes.c_int, H]
    g.StretchBlt.argtypes = [H, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, H,
                             ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wintypes.DWORD]
    g.DeleteObject.argtypes = [H]
    g.DeleteDC.argtypes = [H]
    w, h = m["w"], m["h"]
    lw = min(largura, w)
    lh = max(1, round(h * lw / w))
    tela = u.GetDC(None)
    mem = g.CreateCompatibleDC(tela)
    bmp = g.CreateCompatibleBitmap(tela, lw, lh)
    antigo = g.SelectObject(mem, bmp)
    try:
        g.SetStretchBltMode(mem, 4)  # HALFTONE: reduz sem serrilhar
        g.SetBrushOrgEx(mem, 0, 0, None)
        if not g.StretchBlt(mem, 0, 0, lw, lh, tela, m["x"], m["y"], w, h, 0x00CC0020):
            raise OSError("não consegui copiar a tela")
        g.SelectObject(mem, antigo)
        return _jpeg_gdiplus(bmp), lw, lh
    finally:
        g.DeleteObject(bmp)
        g.DeleteDC(mem)
        u.ReleaseDC(None, tela)


def titulos_janelas():
    if os.name != "nt":
        return []
    from ctypes import wintypes
    u = ctypes.windll.user32
    titulos = []
    PROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

    def cb(hwnd, _lp):
        if u.IsWindowVisible(hwnd):
            n = u.GetWindowTextLengthW(hwnd)
            if n:
                buf = ctypes.create_unicode_buffer(n + 1)
                u.GetWindowTextW(hwnd, buf, n + 1)
                titulos.append(buf.value)
        return True

    u.EnumWindows(PROC(cb), 0)
    return titulos


# Música tocando fora do OX Show (rádio indoor no Edge: Vymber, Sonvra...). O Windows sabe o que está
# tocando (controle de mídia do sistema, o mesmo da tecla de música); lemos por um PowerShell rápido.
_PS_MIDIA = r"""
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1
function Esperar($op, $tipo) { $t = $asTask.MakeGenericMethod($tipo).Invoke($null, @($op)); $t.Wait(5000) | Out-Null; $t.Result }
$M = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
$P = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType = WindowsRuntime]
$ger = Esperar ($M::RequestAsync()) $M
$lista = @(foreach ($s in $ger.GetSessions()) {
  $p = Esperar ($s.TryGetMediaPropertiesAsync()) $P
  [pscustomobject]@{ app = $s.SourceAppUserModelId; titulo = $p.Title; artista = $p.Artist; status = [string]$s.GetPlaybackInfo().PlaybackStatus }
})
ConvertTo-Json -Compress -InputObject $lista
"""
_MIDIA_WIN = {"t": 0.0, "lista": [], "rodando": False}


def _ler_midia_windows():
    try:
        import base64 as b64
        cod = b64.b64encode(_PS_MIDIA.encode("utf-16-le")).decode("ascii")
        r = subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-EncodedCommand", cod], capture_output=True,
                           timeout=20, creationflags=0x08000000)  # sem janela piscando no telão
        txt = r.stdout.decode("utf-8", "replace").strip()
        inicio = txt.find("[")
        _MIDIA_WIN["lista"] = json.loads(txt[inicio:]) if inicio >= 0 else []
    except Exception as e:
        log.warning("mídia do Windows: %s", e)
    finally:
        _MIDIA_WIN["t"] = time.time()
        _MIDIA_WIN["rodando"] = False


_PS_COMANDO = r"""
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1
function Esperar($op, $tipo) { $t = $asTask.MakeGenericMethod($tipo).Invoke($null, @($op)); $t.Wait(5000) | Out-Null; $t.Result }
$M = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
$ger = Esperar ($M::RequestAsync()) $M
$s = @($ger.GetSessions()) | Sort-Object { $_.SourceAppUserModelId -notmatch 'Edge' } | Select-Object -First 1
if (-not $s) { 'SEM'; exit }
$op = switch ('ACAO') { 'pausar' { $s.TryPauseAsync() } 'retomar' { $s.TryPlayAsync() } 'proxima' { $s.TrySkipNextAsync() } 'anterior' { $s.TrySkipPreviousAsync() } }
if (Esperar $op ([bool])) { 'OK' } else { 'NAO' }
"""


def midia_windows_comando(acao):
    if os.name != "nt":
        raise ValueError("Sem música tocando")
    cod = base64.b64encode(_PS_COMANDO.replace("ACAO", acao).encode("utf-16-le")).decode("ascii")
    r = subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-EncodedCommand", cod], capture_output=True,
                       timeout=20, creationflags=0x08000000)
    saida = r.stdout.decode("utf-8", "replace").strip().splitlines()
    res = saida[-1].strip() if saida else ""
    _MIDIA_WIN["t"] = 0  # relê o que está tocando
    site = site_de_musica() or "rádio do navegador"
    if res == "SEM":
        raise ValueError("Nenhuma música tocando no PC")
    if res != "OK":
        nomes = {"pausar": "pausar", "retomar": "dar play", "proxima": "avançar", "anterior": "voltar"}
        raise ValueError(f"O {site} não aceitou {nomes.get(acao, acao)}")


def midia_windows():
    """Último resultado (no máximo ~5 s de atraso); a leitura roda por fora para não segurar o painel."""
    if os.name == "nt" and not _MIDIA_WIN["rodando"] and time.time() - _MIDIA_WIN["t"] > 4:
        _MIDIA_WIN["rodando"] = True
        threading.Thread(target=_ler_midia_windows, daemon=True).start()
    return _MIDIA_WIN["lista"]


def site_de_musica():
    """Nome do site de rádio aberto no navegador (para mostrar a fonte)."""
    chaves = (CFG.get("musica_externa") or {}).get("sites") or ["Vymber", "Sonvra"]
    for t in titulos_janelas():
        for c in chaves:
            if c.lower() in t.lower():
                return c
    return None


def musica_externa():
    lista = [x for x in midia_windows() if isinstance(x, dict) and (x.get("titulo") or "").strip()]
    lista.sort(key=lambda x: (x.get("status") != "Playing", "edge" not in (x.get("app") or "").lower()))
    site = site_de_musica()
    if site:  # o site manda só o nome dele no lugar da música: não serve como nome de música
        lista = [x for x in lista if site.lower() not in x["titulo"].lower()]
    if lista:
        x = lista[0]
        nome = x["titulo"].strip() + (" · " + x["artista"].strip() if (x.get("artista") or "").strip() else "")
        return {"atual": nome, "tocando": x.get("status") == "Playing", "site": site}
    if site:
        return {"atual": None, "tocando": any(x.get("status") == "Playing" for x in midia_windows()), "site": site}
    return None


def _videos_dos_passos(passos, prof=0):
    for p in passos or []:
        if p.get("tipo") == "telao" and p.get("modo") == "video" and p.get("arquivo"):
            yield p["arquivo"]
        elif p.get("tipo") == "cena" and prof < 3:
            c = next((x for x in DADOS.get("cenas", []) if x.get("id") == p.get("id")), None)
            if c:
                yield from _videos_dos_passos(c.get("passos"), prof + 1)


def proximo_video():
    for p in proximos(12):
        col = "eventos" if p.get("tipo") == "evento" else "cenas"
        item = next((x for x in DADOS.get(col, []) if x.get("id") == p.get("alvo")), None)
        arq = next(_videos_dos_passos(item.get("passos")), None) if item else None
        if arq:
            return {"nome": os.path.splitext(arq)[0], "dia": p["dia"], "hora": p["hora"], "faltam": p["faltam"], "origem": p["nome"]}
    return None


_PREVIA = {"t": 0.0, "foto": None, "erro": None, "lock": threading.Lock()}


def foto_do_telao():
    with _PREVIA["lock"]:
        if time.time() - _PREVIA["t"] < 0.8:
            return _PREVIA["foto"], _PREVIA["erro"]
        _PREVIA["t"] = time.time()
        try:
            if os.name != "nt":
                raise OSError("prévia só no Windows")
            m = monitor_do_telao()
            if not m:
                raise OSError("monitor do telão não encontrado")
            jpg, w, h = capturar_monitor(m)
            _PREVIA["foto"] = {"src": "data:image/jpeg;base64," + base64.b64encode(jpg).decode("ascii"), "w": w, "h": h,
                               "hora": agora().strftime("%H:%M:%S")}
            _PREVIA["erro"] = None
        except Exception as e:
            _PREVIA["foto"], _PREVIA["erro"] = None, str(e)
        return _PREVIA["foto"], _PREVIA["erro"]


def previa(com_foto=True, janelas=False):
    foto, erro = foto_do_telao() if com_foto else (None, None)
    m = dict(ESTADO.musica)
    with MUSICA.lock:
        prox_faixa = os.path.splitext(MUSICA.fila[0])[0] if (m.get("playlist") and MUSICA.fila) else None
    if m.get("nome"):
        musica = {"atual": m["nome"], "fonte": "Playlist " + m["playlist"], "externa": False, "tocando": bool(m.get("tocando")), "volume": m.get("volume"),
                  "proxima": prox_faixa, "proxima_obs": None if prox_faixa else "A playlist recomeça embaralhada"}
    else:
        ext = musica_externa() or {}
        site = ext.get("site")
        musica = {"atual": ext.get("atual"), "site": site, "externa": bool(site or ext.get("atual")),
                  "fonte": site or ("Player do Windows" if ext.get("atual") else None),
                  "volume": m.get("volume"),
                  "tocando": bool(ext.get("tocando")),
                  "proxima": None, "proxima_obs": f"O {site} não informa a próxima música" if site else None}
    if ESTADO.clientes > 0:
        t = ESTADO.telao_efetivo()
        nome = os.path.splitext(t.get("arquivo") or "")[0]
        atual = {"video": "Vídeo " + nome, "imagem": "Imagem " + nome, "site": "Site " + str(t.get("url", "")),
                 "preto": "Tela preta"}.get(t.get("modo"), "Tela padrão")
        quem = "OX Show"
    else:
        atual, quem = "Vídeo do dia em loop", "OBS"
    led = CFG["telao"].get("led") or {"largura": 2816, "altura": 976}
    r = {"foto": foto, "foto_erro": erro, "telao": {"atual": atual, "quem": quem, **ESTADO.controle}, "led": led,
         "proximo_video": proximo_video(),
         "musica": musica, "relogio": agora().strftime("%H:%M:%S")}
    if janelas:
        r["janelas"] = titulos_janelas()
    return r


# ================================================================ vídeos do telão: envio, configuração e "X vezes por dia"
def minutos(hhmm):
    h, m = hhmm.split(":")
    return int(h) * 60 + int(m)


def horarios_do_dia(vezes, dia, ordem=0, total=1):
    """Espalha N passagens no horário da academia daquele dia. 'ordem' desloca um pouco cada vídeo para não baterem juntos."""
    func = ((DADOS.get("telao_config") or {}).get("funcionamento") or {}).get(str(dia.weekday()))
    if not func or not vezes:
        return []
    ini, fim = minutos(func[0]), minutos(func[1])
    if fim <= ini:
        return []
    passo = (fim - ini) / vezes
    desloc = passo * ordem / max(total, 1) / 2
    lista = []
    for i in range(int(vezes)):
        m = int(ini + passo * i + passo / 2 + desloc) % (24 * 60)
        lista.append(f"{m // 60:02d}:{m % 60:02d}")
    return lista


def videos_vezes():
    return [v for v in videos_todos() if video_cfg(v).get("tipo") == "vezes" and int(video_cfg(v).get("vezes") or 0) > 0]


def agenda_insercoes(dia):
    vs = videos_vezes()
    lista = []
    for ordem, v in enumerate(vs):
        for i, h in enumerate(horarios_do_dia(int(video_cfg(v)["vezes"]), dia, ordem, len(vs))):
            lista.append((h, v, i))
    return sorted(lista)


INSERCOES = {"dia": None, "feitas": set(), "fila": []}


def telao_livre():
    ex = EXEC["atual"]
    return (ESTADO.telao.get("modo") == "padrao" and not (ex and ex.is_alive()) and not janela_protegida())


def laco_insercoes():
    while True:
        time.sleep(10)
        try:
            if ESTADO.clientes == 0:  # o telão ainda está no OBS: o OX Show não mexe em nada
                continue
            hoje = agora().date()
            if INSERCOES["dia"] != hoje:
                INSERCOES.update(dia=hoje, feitas=set(), fila=[])
            hm = agora().strftime("%H:%M")
            agora_min = minutos(hm)
            for h, v, i in agenda_insercoes(hoje):
                chave = f"{v}|{i}"
                if h <= hm and chave not in INSERCOES["feitas"] and 0 <= agora_min - minutos(h) <= 15:
                    INSERCOES["feitas"].add(chave)
                    INSERCOES["fila"].append((time.time(), v, i))
            INSERCOES["fila"] = [x for x in INSERCOES["fila"] if time.time() - x[0] < 15 * 60]
            # perto do show o YouTube espera na fila (vale 15 min); vídeo da pasta passa na frente
            pode = [x for x in INSERCOES["fila"] if not (e_youtube(x[1]) and youtube_bloqueado())]
            if pode and telao_livre():
                INSERCOES["fila"].remove(pode[0])
                _t, v, i = pode[0]
                # 22/12/2026 (Evandro): o vídeo do rodízio interrompido voltava do zero depois de cada inserção (entre os
                # personais passava sempre o mesmo). Agora a inserção conta como a vez dele: depois segue o PRÓXIMO.
                if ESTADO.telao.get("modo") == "padrao" and (DADOS.get("telao_padrao") or {}).get("modo") == "rodizio":
                    RODIZIO["i"] += 1
                    RODIZIO["n"] += 1
                CTX.origem = f"X vezes por dia ({i + 1}ª passagem)"
                telao_mostrar(passo_video(v))
                registrar("telão", nome_video(v), [], f"{i + 1}ª passagem do dia")
        except Exception:
            log.exception("inserções do telão")


def nome_seguro(nome):
    base, ext = os.path.splitext(os.path.basename(str(nome or "")))
    base = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', " ", base).strip(" .")[:80] or "video"
    ext = ext.lower()
    if ext not in EXT_VIDEO:
        raise ValueError("Formato de vídeo não aceito (use mp4, webm, mov ou m4v)")
    return base, ext


ENVIOS = {}


def receber_parte(corpo):
    eid = str(corpo.get("id") or "")
    if not re.fullmatch(r"[A-Za-z0-9]{6,40}", eid):
        raise ValueError("Envio inválido")
    base, ext = nome_seguro(corpo.get("nome"))
    parte, total = int(corpo.get("parte", -1)), int(corpo.get("total", 0))
    if not (0 <= parte < total):
        raise ValueError("Parte inválida")
    pasta = os.path.join(MIDIA, "videos")
    tmp = os.path.join(pasta, f".envio-{eid}.part")
    esperado = ENVIOS.get(eid, 0)
    if parte == esperado - 1:  # repetição da última parte (a rede caiu na resposta): já está gravada
        return {"ok": True, "parte": parte}
    if parte != esperado:
        raise ValueError(f"Parte fora de ordem (esperava {esperado + 1}, veio {parte + 1})")
    dados = base64.b64decode(corpo.get("dados") or "")
    with open(tmp, "wb" if parte == 0 else "ab") as f:
        f.write(dados)
    ENVIOS[eid] = parte + 1
    if parte + 1 < total:
        return {"ok": True, "parte": parte}
    ENVIOS.pop(eid, None)
    final, n = base + ext, 2
    while os.path.exists(os.path.join(pasta, final)):
        final, n = f"{base} ({n}){ext}", n + 1
    os.replace(tmp, os.path.join(pasta, final))
    with DADOS_LOCK:
        DADOS.setdefault("videos", {})[final] = {"tipo": "manual", "vezes": 4, "som": False}
        gravar_json(DADOS_PATH, DADOS)
    log.info("vídeo recebido: %s (%s bytes)", final, os.path.getsize(os.path.join(pasta, final)))
    historico("alteração", f"Vídeo enviado: {os.path.splitext(final)[0]} (entra como Só quando mandar)")
    return {"ok": True, "arquivo": final}


def adicionar_youtube(link):
    """Põe um vídeo do YouTube na lista do telão (título pelo oEmbed público do YouTube, sem chave)."""
    vid = ytt_video_id(link)
    titulo = ""
    try:
        q = urlencode({"url": "https://www.youtube.com/watch?v=" + vid, "format": "json"})
        req = urllib.request.Request("https://www.youtube.com/oembed?" + q, headers={"User-Agent": "OXShow/" + VERSAO})
        with urllib.request.urlopen(req, timeout=8) as r:
            titulo = (json.loads(r.read().decode("utf-8")).get("title") or "")
        # sem emoji/símbolos no painel (padrão visual): tira tudo que não é letra, número ou pontuação comum
        titulo = re.sub(r"\s+", " ", "".join(ch for ch in titulo if not unicodedata.category(ch).startswith(("So", "Sk", "Cs", "Co"))
                                              and ch not in "️‍")).strip(" |-")
    except urllib.error.HTTPError as e:
        if e.code in (401, 403, 404):
            raise ValueError("Esse vídeo não abre fora do YouTube (removido, privado ou bloqueado pelo dono)")
    except Exception as e:
        log.info("YouTube: título de %s não veio (%s)", vid, e)
    with DADOS_LOCK:
        chave = yt_chave_livre(vid)  # já na lista: entra de novo (outro trecho, outro horário)
        DADOS.setdefault("videos", {})[chave] = {"tipo": "manual", "vezes": 4, "som": False, "cheia": False,
                                                 "titulo": titulo[:120] or "YouTube " + vid, "url": "https://youtu.be/" + vid}
        gravar_json(DADOS_PATH, DADOS)
    log.info("vídeo do YouTube na lista: %s (%s)", vid, titulo)
    historico("alteração", f"Vídeo do YouTube na lista: {titulo or vid} (entra como Só quando mandar)")
    return {"ok": True, "arquivo": chave, "titulo": titulo}


def duplicar_youtube(arquivo):
    """Cópia de um vídeo do YouTube da lista, com as mesmas opções, logo abaixo dele (para mudar o trecho/horário)."""
    with DADOS_LOCK:
        lista = DADOS.get("videos") or {}
        if not e_youtube(arquivo) or arquivo not in lista:
            raise FileNotFoundError("Vídeo não encontrado")
        chave = yt_chave_livre(yt_vid(arquivo))
        novo = {}
        for k, v in lista.items():
            novo[k] = v
            if k == arquivo:
                novo[chave] = json.loads(json.dumps(v))
        DADOS["videos"] = novo
        gravar_json(DADOS_PATH, DADOS)
    log.info("vídeo do YouTube duplicado: %s -> %s", arquivo, chave)
    historico("alteração", f"Vídeo do YouTube duplicado: {nome_video(arquivo)}")
    return {"ok": True, "arquivo": chave}


def apagar_video(arquivo):
    if e_youtube(arquivo):
        t = ESTADO.telao_efetivo()
        if t.get("arquivo") == arquivo:
            raise ValueError("Esse vídeo está no ar agora. Troque o telão antes de tirar da lista.")
        with DADOS_LOCK:
            if (DADOS.get("videos") or {}).pop(arquivo, None) is None:
                raise FileNotFoundError("Vídeo não encontrado")
            gravar_json(DADOS_PATH, DADOS)
        log.info("vídeo do YouTube fora da lista: %s", arquivo)
        historico("alteração", f"Vídeo do YouTube tirado da lista: {arquivo}")
        return
    origem = caminho_midia("videos", arquivo)
    if not os.path.isfile(origem):
        raise FileNotFoundError("Vídeo não encontrado")
    t = ESTADO.telao_efetivo()
    if t.get("modo") == "video" and t.get("arquivo") == arquivo:
        raise ValueError("Esse vídeo está no ar agora. Troque o telão antes de apagar.")
    lixeira = os.path.join(MIDIA, "lixeira")
    os.makedirs(lixeira, exist_ok=True)
    destino = os.path.join(lixeira, agora().strftime("%Y%m%d-%H%M%S ") + arquivo)
    os.replace(origem, destino)  # vai para a lixeira, não some de vez
    historico("alteração", f"Vídeo apagado: {nome_video(arquivo)} (foi para a lixeira)")
    with DADOS_LOCK:
        (DADOS.get("videos") or {}).pop(arquivo, None)
        gravar_json(DADOS_PATH, DADOS)
    log.info("vídeo para a lixeira: %s", arquivo)


def lista_videos():
    hoje = agora().date()
    hm = agora().strftime("%H:%M")
    agenda = agenda_insercoes(hoje)
    r = []
    for v in videos_todos():
        c = video_cfg(v)
        horas = [h for h, a, _i in agenda if a == v]
        yt = e_youtube(v)
        r.append({"arquivo": v, "youtube": yt, "titulo": nome_video(v), "url": c.get("url") if yt else None,
                  "tamanho": 0 if yt else os.path.getsize(caminho_midia("videos", v)), "tipo": c.get("tipo", "manual"),
                  "vezes": int(c.get("vezes") or 4), "som": bool(c.get("som")), "cheia": bool(c.get("cheia")), "horarios": horas,
                  "proximos": [h for h in horas if h > hm][:4]})
    return r


# ================================================================ sorteio (ponte para o servidor do sorteio no OX Cloud)
# O painel fala só com o OX Show; a chave do sorteio fica no config.json deste PC e nunca vai para o navegador.
SORTEIO_ROTAS = {"state": "GET", "treinando": "GET", "participantes": "GET", "cmd": "POST", "excluir": "POST", "restaurar": "POST"}
SORTEIO_CMDS = {"geral", "aovivo", "next", "mute", "fullscreen", "home", "reset"}


def sorteio_no_telao():
    t = ESTADO.telao_efetivo()
    return t.get("modo") == "site" and "/sorteio" in str(t.get("url", ""))


def sorteio_api(ep, metodo, params):
    if SORTEIO_ROTAS.get(ep) != metodo:
        raise ValueError("Comando de sorteio inválido")
    if ep == "cmd" and params.get("c") not in SORTEIO_CMDS:
        raise ValueError("Comando de sorteio inválido")
    if ep == "cmd" and params.get("c") in ("geral", "aovivo") and not sorteio_no_telao():
        raise ValueError("Primeiro toque em \"Mostrar sorteio no telão\"")
    link = (CFG.get("sorteio") or {}).get("controle") or ""
    if not link:
        raise ValueError("O sorteio não está configurado neste PC")
    u = urlparse(link)
    chave = parse_qs(u.query).get("k", [""])[0]
    q = {k: str(v) for k, v in params.items() if k in ("c", "nome")}
    q["k"] = chave
    url = f"{u.scheme}://{u.netloc}/sorteio/api/{ep}?{urlencode(q)}"
    req = urllib.request.Request(url, data=b"" if metodo == "POST" else None, method=metodo,
                                 headers={"User-Agent": "OXShow/" + VERSAO, "Cache-Control": "no-store"})
    try:
        with urllib.request.urlopen(req, timeout=14) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()
    except OSError as e:
        return 502, json.dumps({"ok": False, "erro": f"Servidor do sorteio não respondeu ({e})"}).encode("utf-8")


def sorteio_sync(corpo):
    """A página do sorteio (rodando aqui no PC) troca estado/comandos com o servidor do sorteio no OX Cloud."""
    link = (CFG.get("sorteio") or {}).get("controle") or ""
    if not link:
        return 502, json.dumps({"ok": False, "erro": "O sorteio não está configurado neste PC"}).encode("utf-8")
    u = urlparse(link)
    dados = json.dumps({"since": corpo.get("since"), "state": corpo.get("state") or {}}, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(f"{u.scheme}://{u.netloc}/sorteio/api/sync", data=dados, method="POST",
                                 headers={"User-Agent": "OXShow/" + VERSAO, "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=8) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()
    except OSError as e:
        return 502, json.dumps({"ok": False, "erro": f"Servidor do sorteio não respondeu ({e})"}).encode("utf-8")


# Luz do sorteio (Lumikit): cena 5 "SORTEIO" da página 0 = PAR LED com strobo vermelho (como a cena 0 STROBO)
# + movings acesos na parede (valores da cena 10 PAREDE) + fita LED vermelha (Fita1 relé 1). Solta os cues para o
# LED branco do "4:30"/"19:00" não ficar por cima. PAR e moving só acendem com a cênica ligada (Izy, manual).
# No fim volta pelo horário (cena "normal").
SORTEIO_LUZ = {
    "vermelho": ["main_set_blackout_off", "cues_release_all", "edmx_change_scene/0/5"],
}

# Música durante o sorteio: não para, só abaixa; volta ao volume de antes quando sai o ganhador
SORTEIO_MUSICA = {"volume": None}
SORTEIO_MUSICA_LOCK = threading.Lock()
SORTEIO_MUSICA_FRACAO = 0.5  # volume durante o sorteio = metade do normal


def _musica_tocando_volume():
    """Quem está tocando a música da academia agora e o volume dele: ("youtube", v) ou ("vymber", v)."""
    if youtube_aberto():
        v = _yt_js("(() => { const p = document.getElementById('movie_player'); return p && p.getVolume ? Math.round(p.getVolume()) : null; })()")
        return "youtube", (int(v) if isinstance(v, (int, float)) else None)
    if vymber_aberto():
        v = _vy_js("(() => { const jp = jQuery('.player').data('jPlayer'); return jp ? Math.round(jp.options.volume * 100) : null; })()")
        return "vymber", (int(v) if isinstance(v, (int, float)) else None)
    return None, None


def _musica_volume(onde, v):
    (youtube_comando if onde == "youtube" else vymber_comando)({"tipo": "volume", "volume": v})


def sorteio_musica_baixar(parar_som=True):
    """Sorteio na tela/começou: a música que está tocando (YouTube ou Vymber) NÃO para, só abaixa (pedido 29/11).
    parar_som=False na tela de espera (a música de espera toca por cima); quando o sorteio começa ela sai."""
    with SORTEIO_MUSICA_LOCK:
        if parar_som:
            som_parar(retomar=False)  # som avulso (se houver) sai; a música não é mexida
        try:
            onde, atual = _musica_tocando_volume()
            if not onde:
                return
            if SORTEIO_MUSICA["volume"] is None or SORTEIO_MUSICA.get("onde") != onde:
                SORTEIO_MUSICA.update(volume=atual if atual is not None else 50, onde=onde)
            novo = max(3, round(SORTEIO_MUSICA["volume"] * SORTEIO_MUSICA_FRACAO))
            _musica_volume(onde, novo)
            log.info("sorteio: música (%s) abaixada (%s -> %s)", onde, SORTEIO_MUSICA["volume"], novo)
        except Exception as e:
            log.warning("sorteio: não abaixei a música (%s)", e)


def sorteio_musica_voltar():
    with SORTEIO_MUSICA_LOCK:
        som_parar(retomar=False)
        v, onde = SORTEIO_MUSICA["volume"], SORTEIO_MUSICA.get("onde")
        if v is None:
            return
        try:
            agora_onde, _ = _musica_tocando_volume()
            if agora_onde == onde:
                _musica_volume(onde, v)
                log.info("sorteio: música (%s) de volta ao volume %s", onde, v)
            SORTEIO_MUSICA.update(volume=None, onde=None)
        except Exception as e:
            log.warning("sorteio: não voltei o volume da música (%s)", e)
SORTEIO_LUZ_LOCK = threading.Lock()
SORTEIO_LOCAL = []  # comandos do próprio OX Show para a página do sorteio (sorteio de teste); vão na próxima sincronização
SORTEIO_LOCAL_LOCK = threading.Lock()


def sorteio_luz(fase):
    cmds = SORTEIO_LUZ.get(fase)
    if not cmds:
        raise ValueError("Fase de luz inválida")

    def rodar():
        with SORTEIO_LUZ_LOCK:
            for c in cmds:
                try:
                    lumikit(c)
                except ConnectionError as e:
                    log.warning("sorteio luz %s: %s", fase, e)
                    return
    threading.Thread(target=rodar, daemon=True).start()


SORTEIO_GANHADORES = os.path.join(BASE, "sorteio_ganhadores.json")


def sorteio_ganhadores(nova=None):
    """Ganhadores do sorteio geral (ficam de fora dos próximos). Guardados neste PC."""
    if nova is not None:
        lista = [str(n)[:80] for n in nova if str(n).strip()][:200]
        with open(SORTEIO_GANHADORES + ".tmp", "w", encoding="utf-8") as f:
            json.dump(lista, f, ensure_ascii=False)
        os.replace(SORTEIO_GANHADORES + ".tmp", SORTEIO_GANHADORES)
        return lista
    try:
        with open(SORTEIO_GANHADORES, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return []


# ================================================================ trava enquanto o REAPER ainda faz o evento

def janela_protegida():
    ev = CFG.get("janela_protegida") or {}
    if not ev.get("ativo"):
        return False
    a = agora()
    return a.weekday() in ev.get("dias", []) and ev["inicio"] <= a.strftime("%H:%M:%S") <= ev["fim"]


# ================================================================ HTTP

COLECOES = {"cenas", "eventos", "agenda", "musica", "telao_padrao", "videos", "telao_config", "telao_template"}


def validar(colecao, valor):
    if colecao in ("cenas", "eventos", "agenda"):
        if not isinstance(valor, list) or any(not isinstance(x, dict) or not x.get("id") or not x.get("nome") for x in valor):
            raise ValueError("Lista inválida")
        if len({x["id"] for x in valor}) != len(valor):
            raise ValueError("Ids repetidos")
        if colecao == "agenda":
            for x in valor:
                if not re.fullmatch(r"\d{2}:\d{2}(:\d{2})?", x.get("hora", "")):
                    raise ValueError(f"Hora inválida em '{x['nome']}'")
                if x.get("tipo") not in ("evento", "cena"):
                    raise ValueError(f"Tipo inválido em '{x['nome']}'")
    elif colecao == "musica":
        if not isinstance(valor, dict) or not isinstance(valor.get("programacao"), list):
            raise ValueError("Programação inválida")
        for f in valor["programacao"]:
            if not (re.fullmatch(r"\d{2}:\d{2}", f.get("inicio", "")) and re.fullmatch(r"\d{2}:\d{2}", f.get("fim", ""))):
                raise ValueError("Horário de música inválido (use HH:MM)")
    elif colecao == "telao_padrao":
        if not isinstance(valor, dict) or valor.get("modo") not in ("video", "imagem", "site", "preto", "rodizio"):
            raise ValueError("Telão padrão inválido")
    elif colecao == "videos":
        if not isinstance(valor, dict):
            raise ValueError("Lista de vídeos inválida")
        for nome, c in valor.items():
            if not isinstance(c, dict) or c.get("tipo") not in ("loop", "vezes", "manual"):
                raise ValueError(f"Tipo inválido em '{nome}'")
            if c.get("tipo") == "vezes" and not (1 <= int(c.get("vezes") or 0) <= 96):
                raise ValueError(f"Número de vezes inválido em '{nome}' (1 a 96)")
            ini, fim = int(c.get("inicio") or 0), int(c.get("fim") or 0)
            if ini < 0 or fim < 0 or (fim and fim <= ini):
                raise ValueError(f"Trecho inválido em '{nome}': o fim precisa ser depois do início")
    elif colecao == "telao_template":
        if not isinstance(valor, dict) or not isinstance(valor.get("ativo"), bool):
            raise ValueError("Template inválido")
        if not (4 <= int(valor.get("troca_banner") or 12) <= 120):
            raise ValueError("Troca do banner: de 4 a 120 segundos")
    elif colecao == "telao_config":
        func = (valor or {}).get("funcionamento")
        if not isinstance(func, dict):
            raise ValueError("Horário inválido")
        for d, h in func.items():
            if h and not (isinstance(h, list) and len(h) == 2 and all(re.fullmatch(r"\d{2}:\d{2}", x or "") for x in h)):
                raise ValueError("Horário da academia inválido (use HH:MM)")
        if not (0 <= int(valor.get("volume_musica_com_video", 10)) <= 100):
            raise ValueError("Volume inválido")


def estado_painel():
    ex = EXEC["atual"]
    luz = None
    try:
        lumikit("edmx_get_active_scene")
        luz = {"ok": True}
    except ConnectionError as e:
        luz = {"ok": False, "erro": str(e)}
    return {
        "telao": {**ESTADO.telao_efetivo(), "conectado": ESTADO.clientes > 0},
        "musica": dict(ESTADO.musica),
        "luz": luz,
        "ambiente": {"porta": CFG["ambiente"]["porta"], "cenas": [{"id": c["id"], "nome": c["nome"]} for c in CFG["ambiente"]["cenas"]]},
        "evento": ex.info() if ex and ex.is_alive() else None,
        "proximos": proximos(),
        "cena": CENA_ATUAL["id"],
        "verificacao": VERIFICACAO,
        "protegido": janela_protegida(),
        "relogio": agora().strftime("%H:%M:%S"),
    }


class Handler(BaseHTTPRequestHandler):
    server_version = "OXShow/1.0"
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        pass

    # ---------- respostas
    def _corpo(self, codigo, corpo, tipo):
        self.send_response(codigo)
        self.send_header("Content-Type", tipo)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(corpo)))
        self.end_headers()
        self.wfile.write(corpo)

    def _json(self, codigo, obj):
        self._corpo(codigo, json.dumps(obj, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8")

    def _local(self):
        return self.client_address[0] in ("127.0.0.1", "::1", "::ffff:127.0.0.1")

    def _pin_ok(self):
        pin = str(CFG.get("pin") or "")
        return not pin or self.headers.get("X-Pin", "") == pin or self._local() and not CFG.get("pin_local")

    def _origem(self):
        u = self.headers.get("X-Usuario")
        return f"OX Cloud: {unquote(u)}" if u else "manual"

    def _ler(self):
        n = int(self.headers.get("Content-Length") or 0)
        return json.loads(self.rfile.read(n) or b"{}") if n else {}

    def _arquivo_html(self, nome):
        with open(os.path.join(PASTA, nome), "rb") as f:
            self._corpo(200, f.read(), "text/html; charset=utf-8")

    # ---------- mídia com suporte a Range (o navegador pede pedaços do vídeo)
    def _midia(self, rel):
        try:
            caminho = os.path.abspath(os.path.join(MIDIA, unquote(rel)))
            if not caminho.startswith(MIDIA + os.sep) or not os.path.isfile(caminho):
                return self._json(404, {"erro": "arquivo não encontrado"})
        except ValueError:
            return self._json(404, {"erro": "arquivo não encontrado"})
        tam = os.path.getsize(caminho)
        tipo = mimetypes.guess_type(caminho)[0] or "application/octet-stream"
        ini, fim = 0, tam - 1
        faixa = self.headers.get("Range")
        if faixa:
            m = re.match(r"bytes=(\d*)-(\d*)", faixa)
            if m:
                if m.group(1):
                    ini = int(m.group(1))
                    fim = int(m.group(2)) if m.group(2) else tam - 1
                elif m.group(2):
                    ini = max(0, tam - int(m.group(2)))
            fim = min(fim, tam - 1)
            if ini > fim:
                self.send_response(416)
                self.send_header("Content-Range", f"bytes */{tam}")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
        self.send_response(206 if faixa else 200)
        self.send_header("Content-Type", tipo)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(fim - ini + 1))
        if faixa:
            self.send_header("Content-Range", f"bytes {ini}-{fim}/{tam}")
        self.end_headers()
        with open(caminho, "rb") as f:
            f.seek(ini)
            resta = fim - ini + 1
            try:
                while resta > 0:
                    bloco = f.read(min(256 * 1024, resta))
                    if not bloco:
                        break
                    self.wfile.write(bloco)
                    resta -= len(bloco)
            except (ConnectionError, OSError):
                pass

    # ---------- imagem do vídeo do YouTube no telão (JPEG em sequência, só os quadros do vídeo pedido)
    def _mjpeg(self, id_):
        self.send_response(200)
        self.send_header("Content-Type", "multipart/x-mixed-replace; boundary=oxquadro")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True
        visto = -1
        try:
            while True:
                with QUADRO["cond"]:
                    if QUADRO["n"] == visto:
                        QUADRO["cond"].wait(5)  # sem quadro novo (vídeo parado): repete o último, para notar se o telão saiu
                    n, jpg, de = QUADRO["n"], QUADRO["jpg"], QUADRO["id"]
                visto = n
                if str(YTT.get("id")) != id_:
                    break  # o YouTube saiu do telão: libera a linha (antes ficava presa para sempre)
                if not jpg or str(de) != id_:
                    continue
                self.wfile.write(b"--oxquadro\r\nContent-Type: image/jpeg\r\nContent-Length: " + str(len(jpg)).encode() +
                                 b"\r\n\r\n" + jpg + b"\r\n")
                self.wfile.flush()
        except (ConnectionError, OSError):
            pass

    # ---------- canal do telão (Server-Sent Events)
    def _sse(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "keep-alive")
        self.end_headers()
        self.close_connection = True
        with ESTADO.cond:
            ESTADO.clientes += 1
        ESTADO.ultimo_contato = time.time()
        enviada = -1
        try:
            while True:
                with ESTADO.cond:
                    if ESTADO.versao == enviada:
                        ESTADO.cond.wait(10)
                    versao = ESTADO.versao
                if versao != enviada:
                    dados = json.dumps(ESTADO.foto(), ensure_ascii=False)
                    self.wfile.write(f"data: {dados}\n\n".encode("utf-8"))
                    enviada = versao
                else:
                    self.wfile.write(b": ping\n\n")
                self.wfile.flush()
                ESTADO.ultimo_contato = time.time()
        except (ConnectionError, OSError):
            pass
        finally:
            with ESTADO.cond:
                ESTADO.clientes -= 1

    # ---------- GET
    def do_GET(self):
        url = urlparse(self.path)
        rota = url.path
        if rota in ("/", "/index.html"):
            return self._arquivo_html("painel.html")
        if rota == "/telao":
            return self._arquivo_html("telao.html")
        if rota in ("/sorteio", "/sorteio/"):
            return self._arquivo_html("sorteio.html")
        if rota == "/telao/noticias":
            return self._json(200, {"itens": noticias(), "agora": time.time()}) if self._local() else self._json(403, {"erro": "só no próprio PC"})
        if rota == "/telao/sse":
            return self._sse() if self._local() else self._json(403, {"erro": "só no próprio PC"})
        if rota == "/telao/youtube.mjpg":
            return self._mjpeg((parse_qs(url.query).get("id") or [""])[0]) if self._local() else self._json(403, {"erro": "só no próprio PC"})
        if rota.startswith("/midia/"):
            return self._midia(rota[len("/midia/"):]) if self._local() else self._json(403, {"erro": "só no próprio PC"})
        if not rota.startswith("/api/"):
            return self._json(404, {"erro": "não encontrado"})
        if not self._pin_ok():
            return self._json(401, {"erro": "PIN inválido"})
        if rota == "/api/estado":
            return self._json(200, estado_painel())
        if rota == "/api/videos":
            return self._json(200, lista_videos())
        if rota == "/api/sorteio/ganhadores":
            return self._json(200, sorteio_ganhadores())
        if rota.startswith("/api/sorteio/"):
            try:
                st, corpo = sorteio_api(rota[len("/api/sorteio/"):], "GET", {k: v[0] for k, v in parse_qs(url.query).items()})
            except ValueError as e:
                return self._json(400, {"ok": False, "erro": str(e)})
            return self._corpo(st, corpo, "application/json; charset=utf-8")
        if rota == "/api/youtube-telao/tela":
            try:
                q = parse_qs(url.query)
                return self._json(200, ytl_tela((q.get("v") or [""])[0], (q.get("esperar") or ["0"])[0]))
            except Exception as e:
                return self._json(200, {"aberto": ytl_aberto(), "erro": str(e)})
        if rota == "/api/vymber/tela":
            try:
                q = parse_qs(url.query)
                return self._json(200, vymber_tela((q.get("v") or [""])[0], (q.get("esperar") or ["0"])[0]))
            except Exception as e:
                return self._json(200, {"aberto": vymber_aberto(), "erro": str(e)})
        if rota == "/api/youtube/estado":
            try:
                return self._json(200, youtube_estado())
            except Exception as e:
                return self._json(200, {"aberto": youtube_aberto(), "erro": str(e)})
        if rota == "/api/vymber/estado":
            try:
                return self._json(200, vymber_estado())
            except Exception as e:
                return self._json(200, {"aberto": vymber_aberto(), "erro": str(e)})
        if rota == "/api/previa":
            q = parse_qs(url.query)
            if "largura" in q and self._local():  # captura grande para conferir detalhe (só no próprio PC)
                m = monitor_do_telao()
                jpg, w, h = capturar_monitor(m, max(320, min(1920, int(q["largura"][0]))))
                return self._json(200, {"src": "data:image/jpeg;base64," + base64.b64encode(jpg).decode("ascii"), "w": w, "h": h})
            return self._json(200, previa(com_foto=q.get("foto", ["1"])[0] != "0", janelas="janelas" in q))
        if rota == "/api/dados":
            return self._json(200, {k: DADOS[k] for k in COLECOES})
        if rota == "/api/midia":
            return self._json(200, listar_midia())
        if rota == "/api/registro":
            return self._json(200, REGISTRO[:100])
        if rota == "/api/historico":
            q = parse_qs(url.query)
            try:
                return self._json(200, historico_dia((q.get("dia") or [agora().strftime("%Y-%m-%d")])[0], (q.get("tipo") or [""])[0]))
            except ValueError as e:
                return self._json(400, {"erro": str(e)})
        if rota == "/api/luz":
            pagina = int((parse_qs(url.query).get("pagina") or ["0"])[0])
            try:
                return self._json(200, luz_info(pagina))
            except ConnectionError as e:
                return self._json(200, {"ok": False, "erro": str(e)})
        return self._json(404, {"erro": "não encontrado"})

    # ---------- POST / PUT
    def do_POST(self):
        rota = urlparse(self.path).path
        CTX.origem = "telão" if rota.startswith("/telao/") else self._origem() if rota.startswith("/api/") else None
        try:
            corpo = self._ler()
        except ValueError:
            return self._json(400, {"erro": "JSON inválido"})
        if rota.startswith("/telao/"):
            if not self._local():
                return self._json(403, {"erro": "só no próprio PC"})
            ESTADO.ultimo_contato = time.time()
            if rota == "/telao/fim" and corpo.get("id") == ESTADO.telao.get("id") and ESTADO.telao.get("modo") == "video":
                ESTADO.telao = {"modo": "padrao", "id": proximo_id()}
                ESTADO.publicar()
                atualizar_som_video()
            elif rota == "/telao/fim" and ESTADO.telao.get("modo") == "padrao" and corpo.get("id") == ESTADO.telao_efetivo().get("id"):
                RODIZIO["i"] += 1
                RODIZIO["n"] += 1
                ESTADO.publicar()
                atualizar_som_video()
            elif rota == "/telao/yt-preto" and corpo.get("id") and str(corpo.get("id")) == str(YTT.get("id")):
                YTT["preto_telao"] = YTT.get("id")
            elif rota == "/telao/musica-fim" and corpo.get("id") == ESTADO.musica.get("id"):
                MUSICA.proxima()
            elif rota == "/telao/erro":
                log.warning("telão: %s", corpo.get("msg"))
                if str(corpo.get("msg", "")).startswith("saída de som ok"):
                    SAIDA_OK["em"] = time.time()
                if str(corpo.get("msg", "")).startswith("saída de som ok") and "(microfone)" in str(corpo.get("msg")):
                    threading.Thread(target=vymber_refazer_som, daemon=True).start()
                if corpo.get("musica") and corpo.get("id") == ESTADO.musica.get("id"):
                    MUSICA.proxima()
            return self._json(200, {"ok": True})
        if not self._pin_ok():
            return self._json(401, {"erro": "PIN inválido"})
        if rota not in HIST_SEM_COMANDO and not rota.endswith("/acao"):
            historico("comando", HIST_COMANDOS.get(rota, rota))
        if rota == "/api/sorteio/sync":
            st, resp = sorteio_sync(corpo)
            with SORTEIO_LOCAL_LOCK:
                # só vale o pedido recente: se a página do sorteio não estava aberta, não dispara um teste esquecido depois
                local = [{k: v for k, v in c.items() if k != "em"} for c in SORTEIO_LOCAL if time.time() - c["em"] < 30]
                SORTEIO_LOCAL.clear()
            if local:  # vai junto mesmo se o servidor do sorteio não respondeu (o teste não depende dele)
                try:
                    d = json.loads(resp)
                    if not isinstance(d, dict):
                        raise ValueError
                except ValueError:
                    d = {}
                d["local"] = local
                st, resp = 200, json.dumps(d, ensure_ascii=False).encode("utf-8")
            return self._corpo(st, resp, "application/json; charset=utf-8")
        if rota == "/api/sorteio/teste":
            # sorteio com nomes inventados: mesmo show, luz e volta automática; o ganhador não vale (não é guardado)
            n = max(2, min(300, int(corpo.get("quantos") or 40)))
            abriu = False
            if not sorteio_no_telao():  # não precisa apertar "Mostrar sorteio" antes: abre a cena do sorteio e já sorteia
                try:
                    rodar_cena("sorteio", origem=self._origem() + " (sorteio de teste)")
                    abriu = True
                except Exception as e:
                    return self._json(500, {"ok": False, "erro": f"Não consegui abrir o sorteio no telão: {e}"})
            with SORTEIO_LOCAL_LOCK:
                SORTEIO_LOCAL.append({"cmd": "teste", "quantos": n, "em": time.time()})
            threading.Thread(target=sorteio_musica_baixar, daemon=True).start()
            log.info("sorteio: teste com %d nomes (%s)", n, self._origem())
            return self._json(200, {"ok": True, "quantos": n, "abriu": abriu})
        if rota == "/api/sorteio/ganhou":
            threading.Thread(target=sorteio_musica_voltar, daemon=True).start()  # saiu o ganhador: música no volume normal
            return self._json(200, {"ok": True})
        if rota == "/api/sorteio/fim":
            # 30 s depois do ganhador: telão volta para a programação e luz pelo horário
            threading.Thread(target=rodar_cena, args=("normal",), kwargs={"origem": "Sorteio (fim automático)"}, daemon=True).start()
            return self._json(200, {"ok": True})
        if rota == "/api/sorteio/luz":
            try:
                sorteio_luz(corpo.get("fase"))
            except ValueError as e:
                return self._json(400, {"ok": False, "erro": str(e)})
            return self._json(200, {"ok": True})
        if rota == "/api/sorteio/ganhadores":
            return self._json(200, sorteio_ganhadores(corpo.get("lista") or []))
        if rota.startswith("/api/sorteio/"):
            try:
                params = {k: v[0] for k, v in parse_qs(urlparse(self.path).query).items()}
                params.update({k: v for k, v in corpo.items() if k in ("c", "nome")})
                st, resp = sorteio_api(rota[len("/api/sorteio/"):], "POST", params)
            except ValueError as e:
                return self._json(400, {"ok": False, "erro": str(e)})
            if st == 200 and params.get("c"):
                log.info("sorteio: %s (%s)", params["c"], self._origem())
                if params["c"] in ("geral", "aovivo"):
                    # o som de espera sai quando o sorteio começa; a música do dia continua, mais baixa
                    threading.Thread(target=sorteio_musica_baixar, daemon=True).start()
            return self._corpo(st, resp, "application/json; charset=utf-8")
        try:
            if rota == "/api/executar":
                if janela_protegida() and corpo.get("tipo") != "evento-parar":
                    raise PermissionError("Evento das 21h (REAPER) em andamento: comandos travados alguns minutos.")
                if corpo["tipo"] == "cena":
                    falhas = rodar_cena(corpo["id"], origem=self._origem())
                    if falhas:
                        return self._json(207, {"ok": False, "erro": " | ".join(falhas)})
                elif corpo["tipo"] == "evento":
                    iniciar_evento(corpo["id"], self._origem())
                else:
                    raise ValueError("tipo inválido")
            elif rota == "/api/passo":
                if janela_protegida():
                    raise PermissionError("Evento das 21h (REAPER) em andamento: comandos travados alguns minutos.")
                executar_passo(corpo)
            elif rota == "/api/parar":
                parar_evento()
            elif rota == "/api/videos/enviar":
                return self._json(200, receber_parte(corpo))
            elif rota == "/api/videos/youtube":
                return self._json(200, adicionar_youtube(corpo.get("url", "")))
            elif rota == "/api/videos/duplicar":
                return self._json(200, duplicar_youtube(corpo.get("arquivo", "")))
            elif rota == "/api/videos/apagar":
                apagar_video(corpo.get("arquivo", ""))
            elif rota == "/api/vymber/abrir":
                abrir_vymber()
            elif rota == "/api/vymber/fechar":
                fechar_vymber()
            elif rota == "/api/vymber/acao":
                return self._json(200, vymber_acao(corpo))
            elif rota == "/api/youtube-telao/abrir":
                return self._json(200, abrir_ytl((corpo or {}).get("perfil")))
            elif rota == "/api/youtube-telao/fechar":
                return self._json(200, fechar_ytl())
            elif rota == "/api/youtube-telao/acao":
                return self._json(200, ytl_acao(corpo))
            elif rota == "/api/vymber/comando":
                return self._json(200, vymber_comando(corpo))
            elif rota == "/api/youtube/tocar":
                return self._json(200, abrir_youtube(corpo.get("link", "")))
            elif rota == "/api/youtube/parar":
                return self._json(200, fechar_youtube())
            elif rota == "/api/youtube/comando":
                return self._json(200, youtube_comando(corpo))
            elif rota == "/api/telao/abrir":
                abrir_telao()
            elif rota == "/api/telao/fechar":
                fechar_telao()
            else:
                return self._json(404, {"erro": "não encontrado"})
            return self._json(200, {"ok": True})
        except PermissionError as e:
            return self._json(423, {"ok": False, "erro": str(e)})
        except (KeyError, ValueError, FileNotFoundError) as e:
            return self._json(400, {"ok": False, "erro": str(e)})
        except Exception as e:
            log.warning("%s falhou: %s", rota, e)
            return self._json(502, {"ok": False, "erro": str(e)})

    def do_PUT(self):
        rota = urlparse(self.path).path
        CTX.origem = self._origem()
        if not self._pin_ok():
            return self._json(401, {"erro": "PIN inválido"})
        colecao = rota[len("/api/dados/"):] if rota.startswith("/api/dados/") else ""
        if colecao not in COLECOES:
            return self._json(404, {"erro": "não encontrado"})
        try:
            valor = self._ler()
            validar(colecao, valor)
        except ValueError as e:
            return self._json(400, {"ok": False, "erro": str(e)})
        with DADOS_LOCK:
            antes = json.loads(json.dumps(DADOS.get(colecao)))
            DADOS[colecao] = valor
            gravar_json(DADOS_PATH, DADOS)
        try:
            mud = historico_alteracao(colecao, antes, valor)
            if mud:
                aviso = f" ({len(mud)} itens mudaram de uma vez)" if colecao == "videos" and len(mud) > 2 else ""
                historico("alteração", f"{ROT_COLECAO.get(colecao, colecao)}: " + " | ".join(mud) + aviso)
        except Exception as e:
            log.info("histórico da alteração: %s", e)
        if colecao == "musica":
            MUSICA.acao({"acao": "programacao"})
        if colecao in ("telao_padrao", "videos", "telao_template"):
            ESTADO.publicar()
            atualizar_som_video()
        log.info("dados '%s' salvos pelo painel (%s)", colecao, self._origem())
        return self._json(200, {"ok": True})


# ---------------------------------------------------------- OX Cloud (painel de qualquer rede)
# Conexão de SAÍDA para o OX Cloud (long-poll): busca os comandos do painel de lá, executa aqui
# como se fosse o painel local e devolve a resposta. Não precisa abrir porta no roteador.
VERSAO = "1.7"


class Conexoes:
    """Conexões HTTPS reaproveitadas (keep-alive) com o OX Cloud."""

    def __init__(self, base):
        u = urlparse(base)
        self.https, self.host, self.porta = u.scheme == "https", u.hostname, u.port
        self.prefixo = u.path.rstrip("/")
        self.livres = queue.LifoQueue()

    def _nova(self, timeout):
        cls = http.client.HTTPSConnection if self.https else http.client.HTTPConnection
        return cls(self.host, self.porta, timeout=timeout)

    def pedir(self, metodo, caminho, corpo=None, cab=None, timeout=15):
        for tentativa in (1, 2):
            try:
                c = self.livres.get_nowait() if tentativa == 1 else self._nova(timeout)
            except queue.Empty:
                c = self._nova(timeout)
            try:
                c.timeout = timeout
                if c.sock:
                    c.sock.settimeout(timeout)
                c.request(metodo, self.prefixo + caminho, body=corpo, headers=cab or {})
                r = c.getresponse()
                dados = r.read()
                if r.will_close:
                    c.close()
                else:
                    self.livres.put(c)
                return r.status, dados
            except Exception:
                try:
                    c.close()
                except Exception:
                    pass
                if tentativa == 2:
                    raise


NUVEM_CONEXOES = {}


def laco_nuvem():
    nuvem = CFG.get("nuvem") or {}
    url, token = (nuvem.get("url") or "").rstrip("/"), nuvem.get("token") or ""
    if not url or not token:
        return
    cab = {"X-Agente-Token": token, "X-Agente-Versao": VERSAO, "X-Agente-Maquina": os.environ.get("COMPUTERNAME", "")}
    log.info("OX Cloud: conectando em %s", url)
    fila, respostas = Conexoes(url), Conexoes(url)
    NUVEM_CONEXOES["respostas"] = respostas
    falhas = 0
    while True:
        try:
            st, corpo = fila.pedir("GET", "/api/show/agente/fila", cab=cab, timeout=40)
            if st != 200:
                raise RuntimeError(f"HTTP {st}")
            pedidos = json.loads(corpo or b"{}").get("pedidos") or []
            if falhas:
                log.info("OX Cloud: reconectado")
            falhas = 0
            for p in pedidos:
                threading.Thread(target=atender_nuvem, args=(url, cab, p), daemon=True).start()
        except Exception as e:
            falhas += 1
            if falhas in (1, 10) or falhas % 120 == 0:
                log.warning("OX Cloud sem conexão (%s): %s", falhas, e)
            time.sleep(5)


def atender_nuvem(url, cab, p):
    caminho = str(p.get("caminho") or "")
    if not caminho.startswith("/api/"):
        status, corpo = 403, json.dumps({"erro": "caminho não permitido"})
    else:
        dados = None if p.get("corpo") is None else json.dumps(p["corpo"]).encode("utf-8")
        h = {"X-Pin": str(CFG.get("pin") or ""), "X-Usuario": quote(str(p.get("usuario") or "OX Cloud"))}
        if dados is not None:
            h["Content-Type"] = "application/json"
        porta = int(CFG.get("porta_painel", 8710))
        req = urllib.request.Request(f"http://127.0.0.1:{porta}{caminho}", data=dados, headers=h, method=p.get("metodo") or "GET")
        try:
            with urllib.request.urlopen(req, timeout=15) as r:
                status, corpo = r.status, r.read().decode("utf-8", "replace")
        except urllib.error.HTTPError as e:
            status, corpo = e.code, e.read().decode("utf-8", "replace")
        except Exception as e:
            status, corpo = 502, json.dumps({"erro": f"OX Show não respondeu: {e}"})
    try:
        resp = json.dumps({"id": p.get("id"), "status": status, "corpo": corpo}).encode("utf-8")
        conn = NUVEM_CONEXOES.get("respostas") or Conexoes(url)
        st, _ = conn.pedir("POST", "/api/show/agente/resposta", resp, {**cab, "Content-Type": "application/json"}, timeout=15)
        if st >= 400:
            raise RuntimeError(f"HTTP {st}")
    except Exception as e:
        log.warning("OX Cloud: falha ao devolver resposta: %s", e)


def main():
    for sub in ("videos", "imagens", "musicas", os.path.join("template", "banners"), os.path.join("template", "parceiros")):
        os.makedirs(os.path.join(MIDIA, sub), exist_ok=True)
    prioridade_alta()
    porta = int(CFG.get("porta_painel", 8710))
    srv = ThreadingHTTPServer(("0.0.0.0", porta), Handler)
    srv.daemon_threads = True
    threading.Thread(target=laco_autovigia, daemon=True).start()
    threading.Thread(target=laco_agenda, daemon=True).start()
    threading.Thread(target=laco_insercoes, daemon=True).start()
    threading.Thread(target=laco_historico_telao, daemon=True).start()
    threading.Thread(target=laco_vigia, daemon=True).start()
    threading.Thread(target=laco_lumikit, daemon=True).start()
    threading.Thread(target=laco_ceder_21h, daemon=True).start()
    threading.Thread(target=laco_preparar_show, daemon=True).start()
    threading.Thread(target=laco_vymber_auto, daemon=True).start()
    threading.Thread(target=laco_saida_som, daemon=True).start()
    threading.Thread(target=laco_youtube, daemon=True).start()
    threading.Thread(target=laco_youtube_telao, daemon=True).start()
    threading.Thread(target=laco_nuvem, daemon=True).start()
    if CFG["telao"].get("abrir_automatico"):
        threading.Thread(target=abrir_telao, daemon=True).start()
    log.info("OX Show no ar na porta %s (mídia em %s)", porta, MIDIA)
    srv.serve_forever()


if __name__ == "__main__":
    main()

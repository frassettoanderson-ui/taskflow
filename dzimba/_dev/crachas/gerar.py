# Etiquetas de nome para os crachás do Curso de Corrida (espaço no crachá: 8,5 x 2 cm).
# Puxa da VPS os inscritos pagos/cortesia (sem os ocultos), arruma maiúsculas, ordena e gera
# crachas.pdf em A4: 2 colunas x 12 linhas de 85 x 20 mm, com linha tracejada para cortar.
# As vagas que sobram na última folha saem em branco (para quem se inscrever na hora).
# Rodar: python _dev/crachas/gerar.py   (saída: _dev/crachas/crachas.pdf, fora do git)
import json, os, re, subprocess, html

AQUI = os.path.dirname(os.path.abspath(__file__))
CHROME = r'C:\Program Files\Google\Chrome\Application\chrome.exe'

js = ('const d=require("./data/inscritos.json");'
      'console.log(JSON.stringify(Object.values(d).filter(x=>x.status==="approved"&&!x.oculto).map(x=>x.nome)))')
out = subprocess.run(['ssh', '-o', 'ConnectTimeout=20', 'root@89.117.79.163', f"cd /opt/dzimba-corrida && node -e '{js}'"],
                     capture_output=True, timeout=110)
nomes = json.loads(out.stdout.decode('utf-8'))

MINUSC = {'de', 'da', 'do', 'das', 'dos', 'e'}
def arruma(n):
    p = re.sub(r'\s+', ' ', n.strip()).split(' ')
    return ' '.join(w.lower() if i and w.lower() in MINUSC else w[:1].upper() + w[1:].lower() for i, w in enumerate(p))
nomes = sorted({arruma(n) for n in nomes}, key=lambda s: s.lower())

POR_FOLHA = 24
total = -(-len(nomes) // POR_FOLHA) * POR_FOLHA
cel = ''.join(f'<div class="e"><span>{html.escape(n)}</span></div>' for n in nomes) + '<div class="e vazia"></div>' * (total - len(nomes))

doc = f'''<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8">
<link href="https://fonts.googleapis.com/css2?family=Barlow+Semi+Condensed:wght@700&display=block" rel="stylesheet">
<style>
  @page {{ size: A4; margin: 0; }}
  * {{ box-sizing: border-box; margin: 0; padding: 0; }}
  body {{ font-family: 'Barlow Semi Condensed', sans-serif; }}
  .folha {{ width: 210mm; height: 297mm; padding: 10.5mm 12mm; display: grid; grid-template-columns: 85mm 85mm; grid-auto-rows: 20mm;
           column-gap: 16mm; row-gap: 3mm; justify-content: center; align-content: center; page-break-after: always; }}
  .e {{ width: 85mm; height: 20mm; border: .25mm dashed #9a9a9a; display: flex; align-items: center; justify-content: center; padding: 0 3mm; overflow: hidden; }}
  .e span {{ display: block; width: 100%; text-align: center; font-weight: 700; color: #0a0c09; line-height: 1.02; white-space: nowrap; }}
</style></head><body>
<script>document.write('');</script>
<div id="todas">{cel}</div>
<script>
  // reparte em folhas de {POR_FOLHA} e ajusta a fonte de cada nome à largura (até 2 linhas nos nomes muito longos)
  var es = [].slice.call(document.querySelectorAll('.e')), box = document.getElementById('todas');
  for (var i = 0; i < es.length; i += {POR_FOLHA}) {{
    var f = document.createElement('div'); f.className = 'folha';
    es.slice(i, i + {POR_FOLHA}).forEach(function (e) {{ f.appendChild(e); }});
    document.body.insertBefore(f, box);
  }}
  box.remove();
  document.fonts.ready.then(function () {{
    document.querySelectorAll('.e span').forEach(function (s) {{
      var t = 26;                                   // pt
      s.style.fontSize = t + 'pt';
      while (s.scrollWidth > s.clientWidth && t > 15) {{ t -= .5; s.style.fontSize = t + 'pt'; }}
      if (s.scrollWidth > s.clientWidth) {{         // não coube numa linha: quebra em duas
        s.style.whiteSpace = 'normal'; t = 20; s.style.fontSize = t + 'pt';
        while ((s.scrollHeight > s.parentNode.clientHeight - 4 || s.scrollWidth > s.clientWidth) && t > 9) {{ t -= .5; s.style.fontSize = t + 'pt'; }}
      }}
    }});
  }});
</script></body></html>'''

h = os.path.join(AQUI, 'crachas.html')
open(h, 'w', encoding='utf-8').write(doc)
pdf = os.path.join(AQUI, 'crachas.pdf')
subprocess.run([CHROME, '--headless=new', '--disable-gpu', '--no-pdf-header-footer', '--virtual-time-budget=10000',
                f'--print-to-pdf={pdf}', 'file:///' + h.replace('\\', '/')], capture_output=True, timeout=120)
print(len(nomes), 'nomes,', total // POR_FOLHA, 'folha(s) ->', pdf)
for n in nomes: print(' ', n)

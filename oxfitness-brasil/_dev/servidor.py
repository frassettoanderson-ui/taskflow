"""Servidor local do site OXFITNESS BRASIL: arquivos de site/ + a API do catálogo a partir de equipamentos.json
(cópia do que o OX Cloud devolve em /api/loja/equipamentos). Uso: python _dev/servidor.py [porta]"""
import http.server, os, sys
RAIZ = os.path.dirname(os.path.abspath(__file__))
SITE = os.path.join(RAIZ, "..", "site")
class H(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **k): super().__init__(*a, directory=SITE, **k)
    def do_GET(self):
        if self.path.startswith("/api/loja/equipamentos"):
            dados = open(os.path.join(RAIZ, "equipamentos.json"), "rb").read()
            self.send_response(200); self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(dados))); self.end_headers(); self.wfile.write(dados); return
        return super().do_GET()
    def end_headers(self):
        self.send_header("Cache-Control", "no-store"); super().end_headers()
porta = int(sys.argv[1]) if len(sys.argv) > 1 else 3071
print(f"http://localhost:{porta}")
http.server.ThreadingHTTPServer(("127.0.0.1", porta), H).serve_forever()

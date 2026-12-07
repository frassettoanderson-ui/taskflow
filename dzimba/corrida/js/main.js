/* Curso Treinamento de Corrida de Rua · D'Zimba (v2)
   Rolar = correr. Animações com GSAP + ScrollTrigger (sem GSAP a página aparece inteira, parada).
   Inscrição e pagamento pelo Mercado Pago via api/. */
(function () {
  'use strict';
  var doc = document.documentElement;
  var temGsap = !!(window.gsap && window.ScrollTrigger);
  if (!temGsap) doc.classList.remove('anima');
  var anima = doc.classList.contains('anima');

  var API = 'api/';
  var ZAP = 'https://wa.me/5548999474500?text=';
  var CURSO = new Date('2026-12-12T14:30:00-03:00').getTime();
  var cfg = { enabled: false }, voltouFalha = /[?&]pagamento=falhou/.test(location.search);
  var qs = new URLSearchParams(location.search), refCartao = qs.get('external_reference'), pagCartao = qs.get('payment_id') || qs.get('collection_id');

  var $ = function (s, el) { return (el || document).querySelector(s); };
  var $$ = function (s, el) { return Array.prototype.slice.call((el || document).querySelectorAll(s)); };
  var brl = function (v) { return Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); };
  var desktop = function () { return matchMedia('(min-width: 901px)').matches; };

  /* ---------- vídeo de fundo do manifesto (toca quando aparece) ----------
     Toca mesmo com "reduzir movimento"/economia de dados (pedido do dono: o vídeo faz parte da página).
     Se o aparelho bloquear o autoplay (iPhone em economia de bateria), começa no primeiro toque/rolagem. */
  var celular = matchMedia('(max-width: 700px)').matches;
  function tocar(v) {
    v.muted = true; v.defaultMuted = true; v.playsInline = true;
    var q = v.play();
    if (q && q.catch) q.catch(function () {
      var tenta = function () { v.play().catch(function () {}); ['touchstart', 'click', 'scroll', 'keydown'].forEach(function (ev) { removeEventListener(ev, tenta, true); }); };
      ['touchstart', 'click', 'scroll', 'keydown'].forEach(function (ev) { addEventListener(ev, tenta, { capture: true, passive: true }); });
    });
  }
  var fv = $('.manifesto__video');
  if (fv) {
    var carregar = function () { if (!fv.getAttribute('src')) fv.src = fv.getAttribute(celular ? 'data-src-m' : 'data-src'); };
    if ('IntersectionObserver' in window) {
      new IntersectionObserver(function (es) {
        es.forEach(function (e) { if (e.isIntersecting) { carregar(); tocar(fv); } else fv.pause(); });
      }, { rootMargin: '300px 0px', threshold: 0 }).observe(fv);
    } else { carregar(); tocar(fv); }
  }

  /* ---------- topo + barra de ritmo ---------- */
  var topo = $('.topo'), barra = $('#ritmo-barra'), ultimoY = 0;
  function aoRolar() {
    var y = window.scrollY, max = doc.scrollHeight - innerHeight;
    barra.style.transform = 'scaleX(' + (max > 0 ? Math.min(1, y / max) : 0) + ')';
    topo.classList.toggle('solido', y > 40);
    topo.classList.toggle('some', y > innerHeight && y > ultimoY + 4);
    if (y < ultimoY - 4 || y < innerHeight) topo.classList.remove('some');
    ultimoY = y;
  }
  window.addEventListener('scroll', aoRolar, { passive: true }); aoRolar();

  /* ---------- cronômetro até a largada ---------- */
  var crono = $('#cronometro');
  function tique() {
    var falta = CURSO - Date.now();
    if (falta <= 0) { crono.hidden = true; return; }
    var dois = function (n) { return String(n).padStart(2, '0'); };
    $('[data-c=d]', crono).textContent = Math.floor(falta / 864e5);
    $('[data-c=h]', crono).textContent = dois(Math.floor(falta / 36e5) % 24);
    $('[data-c=m]', crono).textContent = dois(Math.floor(falta / 6e4) % 60);
    $('[data-c=s]', crono).textContent = dois(Math.floor(falta / 1e3) % 60);
  }
  tique(); setInterval(tique, 1000);

  /* ---------- manifesto: quebra em palavras (acendem com a rolagem) ---------- */
  var manifesto = $('#manifesto');
  (function quebrar(el) {
    $$('*', el).concat([el]).forEach(function (no) {
      Array.prototype.slice.call(no.childNodes).forEach(function (t) {
        if (t.nodeType !== 3 || !t.textContent.trim()) return;
        var frag = document.createDocumentFragment();
        t.textContent.split(/(\s+)/).forEach(function (p) {
          if (!p) return;
          if (/^\s+$/.test(p)) { frag.appendChild(document.createTextNode(p)); return; }
          var s = document.createElement('span'); s.className = 'w'; s.textContent = p; frag.appendChild(s);
        });
        no.replaceChild(frag, t);
      });
    });
  })(manifesto);

  /* ---------- parciais: qual tópico está no centro da tela ---------- */
  var splits = $$('.split'), fotos = $$('.parciais__fotos img'), visor = $('#visor-n');
  function ativar(i) {
    splits.forEach(function (s, k) { s.classList.toggle('ativa', k === i); });
    fotos.forEach(function (f, k) { f.classList.toggle('ativa', k === i); });
    visor.textContent = String(i + 1).padStart(2, '0');
  }
  if ('IntersectionObserver' in window) {
    var ioS = new IntersectionObserver(function (es) {
      es.forEach(function (e) { if (e.isIntersecting) ativar(splits.indexOf(e.target)); });
    }, { rootMargin: '-45% 0px -45% 0px' });
    splits.forEach(function (s) { ioS.observe(s); });
  }

  /* ---------- percurso: o corredor anda pela rota no mapa real ---------- */
  var rota = $('#rota'), corredor = $('#corredor'), mapa = $('.mapa'), kmNum = $('#km-num');
  var etapaA = $('.etapa--largada'), etapaB = $('.etapa--chegada');
  var compRota = rota.getTotalLength(), DIST = 4.47;      // km reais (OSRM a pé)
  rota.style.strokeDasharray = compRota;
  function posicionar(p) {
    p = Math.max(0, Math.min(1, p));
    rota.style.strokeDashoffset = compRota * (1 - p);
    var pt = rota.getPointAtLength(compRota * p);
    // o carro aponta para onde a rua vai (média de ±18 unidades para não tremer nos zigue-zagues)
    var L = compRota * p, ant = rota.getPointAtLength(Math.max(0, L - 18)), dep = rota.getPointAtLength(Math.min(compRota, L + 18));
    var ang = Math.atan2(dep.y - ant.y, dep.x - ant.x) * 180 / Math.PI;
    corredor.setAttribute('transform', 'translate(' + pt.x.toFixed(1) + ' ' + pt.y.toFixed(1) + ') rotate(' + ang.toFixed(1) + ')');
    kmNum.textContent = (DIST * p).toFixed(1).replace('.', ',');
    mapa.classList.toggle('chegou', p > .985);
    etapaA.classList.toggle('on', p < .985);
    etapaB.classList.toggle('on', p > .985);
  }
  // câmera: aproxima e segue o carro (s = zoom; 1 = mapa inteiro)
  var cam = $('.mapa__cam');
  function camera(p, s) {
    var W = mapa.clientWidth, H = mapa.clientHeight;
    if (!W || s <= 1.001) { cam.style.transform = ''; return; }
    var pt = rota.getPointAtLength(compRota * Math.max(0, Math.min(1, p)));
    var x = pt.x / 1400 * W, y = pt.y / 1081 * H;
    var tx = Math.min(0, Math.max(W - s * W, W / 2 - s * x)), ty = Math.min(0, Math.max(H - s * H, H / 2 - s * y));
    cam.style.transform = 'translate(' + tx.toFixed(1) + 'px,' + ty.toFixed(1) + 'px) scale(' + s.toFixed(3) + ')';
  }
  posicionar(anima ? 0 : 1);

  /* ---------- nome ao vivo no certificado ---------- */
  var campoNome = $('#vaga-nome'), certNome = $('#cert-nome');
  function titulo(s) {
    return s.toLowerCase().replace(/(^|\s)(\S)/g, function (m, a, b) { return a + b.toUpperCase(); })
      .replace(/\s(D[aeo]s?|E)\s/g, function (m) { return m.toLowerCase(); });
  }
  function ajustarCert() {
    certNome.style.fontSize = '';
    var tam = parseFloat(getComputedStyle(certNome).fontSize), guarda = 0;
    while (certNome.scrollWidth > certNome.clientWidth && tam > 8 && guarda++ < 40) { tam -= .5; certNome.style.fontSize = tam + 'px'; }
  }
  function nomeAoVivo() {
    var n = campoNome.value.replace(/\s+/g, ' ').trim();
    certNome.textContent = n ? titulo(n) : 'Seu nome'; certNome.classList.toggle('vazio', !n);
    ajustarCert();
  }
  campoNome.addEventListener('input', nomeAoVivo);
  nomeAoVivo(); window.addEventListener('resize', ajustarCert);

  /* ---------- foto do Marcos: some sozinha enquanto não houver o arquivo ---------- */
  var fotoM = $('#marcos-foto'), imgM = fotoM && $('img', fotoM);
  if (imgM) {
    var semFoto = function () { fotoM.remove(); if (anima) ScrollTrigger.refresh(); };
    var comFoto = function () { $('.palestrante').classList.add('tem-foto'); if (anima) ScrollTrigger.refresh(); };
    imgM.loading = 'eager';
    if (imgM.complete) { imgM.naturalWidth ? comFoto() : semFoto(); }
    else { imgM.addEventListener('load', comFoto); imgM.addEventListener('error', semFoto); }
  }

  // certificado inclina levemente com o mouse
  var cert = $('#cert');
  if (matchMedia('(hover: hover)').matches && anima) {
    cert.addEventListener('mousemove', function (e) {
      var r = cert.getBoundingClientRect(), x = (e.clientX - r.left) / r.width - .5, y = (e.clientY - r.top) / r.height - .5;
      cert.style.transform = 'perspective(1200px) rotateY(' + (x * 8) + 'deg) rotateX(' + (-y * 8) + 'deg)';
    });
    cert.addEventListener('mouseleave', function () { cert.style.transform = ''; });
  }

  /* =========================================================
     ANIMAÇÕES (GSAP)
     ========================================================= */
  if (anima) {
    gsap.registerPlugin(ScrollTrigger);

    // largada do herói
    var tl = gsap.timeline({ defaults: { ease: 'power4.out' } });
    tl.from('.hero__foto img', { scale: 1.25, duration: 2.2, ease: 'power2.out' }, 0)
      .from('.hero__logo', { y: -30, autoAlpha: 0, duration: .9 }, .15)
      .from('.hero__pre', { y: 20, autoAlpha: 0, duration: .7 }, .35)
      .from('.hero__palavra', { yPercent: 115, skewX: -12, duration: 1.1, stagger: .12 }, .4)
      .from('.hero__mao', { scale: .6, rotate: -12, autoAlpha: 0, duration: .7, ease: 'back.out(2.2)' }, .95)
      .from('.cronometro', { y: 20, autoAlpha: 0, duration: .7 }, 1.1)
      .from('.hero .btn--xl', { y: 24, autoAlpha: 0, duration: .7 }, 1.2)
      .from('.hero__faixa li', { y: 24, autoAlpha: 0, duration: .6, stagger: .08 }, 1.25);

    // herói sai devagar (parallax)
    gsap.to('.hero__foto img', { yPercent: 14, ease: 'none', scrollTrigger: { trigger: '.hero', start: 'top top', end: 'bottom top', scrub: true } });
    gsap.to('.hero__conteudo', { yPercent: -18, autoAlpha: .2, ease: 'none', scrollTrigger: { trigger: '.hero', start: 'top top', end: 'bottom top', scrub: true } });

    // manifesto: as palavras acendem conforme rola
    gsap.to('.manifesto__txt .w', { opacity: 1, stagger: .1, ease: 'none',
      scrollTrigger: { trigger: '.manifesto', start: 'top 75%', end: 'bottom 60%', scrub: true } });
    gsap.from('.manifesto__sub', { y: 30, autoAlpha: 0, duration: .8, scrollTrigger: { trigger: '.manifesto__sub', start: 'top 90%' } });

    // títulos entram de baixo
    $$('.titulo, .palestrante__nome, .final__titulo').forEach(function (t) {
      gsap.from(t, { y: 70, autoAlpha: 0, skewY: 3, duration: 1, ease: 'power4.out', scrollTrigger: { trigger: t, start: 'top 88%' } });
    });

    // percurso: quando a rolagem chega no mapa, o corredor sai do A e vai até o B (câmera aproxima, segue e abre na chegada)
    var cs = { p: 0, s: 1 };
    var render = function () { posicionar(cs.p); camera(cs.p, cs.s); };
    var corrida = gsap.timeline({ paused: true, defaults: { lazy: false }, onUpdate: render })
      .set(cs, { p: 0, s: 1 })
      .to(cs, { s: 2.1, duration: 1.1, ease: 'power2.inOut' })
      .to(cs, { p: 1, duration: 6.5, ease: 'sine.inOut' }, '+=.15')
      .to(cs, { s: 1, duration: 1.3, ease: 'power2.inOut' }, '-=.9');
    render();
    ScrollTrigger.create({ trigger: mapa, start: 'top 72%', onEnter: function () { corrida.restart(); },
      onLeaveBack: function () { corrida.pause(0); render(); } });
    addEventListener('resize', render);
    gsap.from('.etapa', { y: 40, autoAlpha: 0, stagger: .15, duration: .7, clearProps: 'opacity,visibility,transform', scrollTrigger: { trigger: '.etapas', start: 'top 88%' } });

    // palestrante
    gsap.from('.palestrante__pre', { y: 20, autoAlpha: 0, duration: .6, scrollTrigger: { trigger: '.palestrante', start: 'top 70%' } });
    gsap.from('.palestrante__intro', { y: 30, autoAlpha: 0, duration: .8, scrollTrigger: { trigger: '.palestrante__intro', start: 'top 90%' } });
    gsap.from('.palestrante__foto', { y: 80, rotate: -9, autoAlpha: 0, duration: 1.1, ease: 'power4.out', scrollTrigger: { trigger: '.palestrante__corpo', start: 'top 85%' } });
    gsap.from('.credenciais li', { y: 40, autoAlpha: 0, stagger: .12, duration: .8, ease: 'power3.out', scrollTrigger: { trigger: '.credenciais', start: 'top 88%' } });
    // a pista da trajetória acende conforme rola, e cada marco entra na sua vez
    gsap.fromTo('.trajetoria__pista', { '--prog': 0 }, { '--prog': 1, ease: 'none', scrollTrigger: { trigger: '.trajetoria__pista', start: 'top 80%', end: 'bottom 55%', scrub: .5 } });
    gsap.from('.trajetoria__pista li', { y: 30, autoAlpha: 0, stagger: .14, duration: .7, ease: 'power3.out', scrollTrigger: { trigger: '.trajetoria__pista', start: 'top 82%' } });
    gsap.from('.ingresso', { y: 80, autoAlpha: 0, duration: 1, ease: 'power4.out', scrollTrigger: { trigger: '.ingresso', start: 'top 88%' } });
    gsap.from('.marca', { y: 50, autoAlpha: 0, stagger: .15, duration: .9, ease: 'power3.out', clearProps: 'transform', scrollTrigger: { trigger: '.marcas', start: 'top 88%' } });
    gsap.from('.cotas__titulo', { y: 60, autoAlpha: 0, skewY: 3, duration: 1, ease: 'power4.out', scrollTrigger: { trigger: '.cotas__titulo', start: 'top 92%' } });
    gsap.from('.cotas .btn', { y: 30, autoAlpha: 0, duration: .8, scrollTrigger: { trigger: '.cotas .btn', start: 'top 95%' } });

    // certificado chega girando de leve
    gsap.from('.cert', { y: 110, rotate: -8, autoAlpha: 0, duration: 1.2, ease: 'power4.out', clearProps: 'transform,opacity,visibility', scrollTrigger: { trigger: '.vaga__grade', start: 'top 80%' } });
    // o formulário entra como um bloco só: animar o botão direto briga com a transição de transform do CSS e ele fica parado em cima do texto
    gsap.from('.vaga__form', { y: 30, autoAlpha: 0, duration: .8, clearProps: 'transform,opacity,visibility', scrollTrigger: { trigger: '.vaga__grade', start: 'top 75%' } });

    // perguntas e chegada
    gsap.from('.faq details', { y: 24, autoAlpha: 0, stagger: .07, duration: .6, scrollTrigger: { trigger: '.faq', start: 'top 85%' } });
    gsap.fromTo('.final__foto', { yPercent: -8 }, { yPercent: 8, ease: 'none', scrollTrigger: { trigger: '.final', start: 'top bottom', end: 'bottom top', scrub: true } });
    gsap.from('.final__mao, .final .btn', { y: 30, autoAlpha: 0, stagger: .15, duration: .8, scrollTrigger: { trigger: '.final', start: 'top 60%' } });

    // fade in ao rolar em tudo que ainda não tinha entrada própria
    ['.patrocinio__mao', '.cotas__txt', '.percurso__data', '.mapa', '.parciais__sub', '.parciais__fotos', '.splits',
     '.trajetoria__rot', '.vaga__sub', '.investimento p', '.perguntas p', '.rodape__logo', '.rodape p', '.rodape__patro']
      .forEach(function (sel) {
        $$(sel).forEach(function (el) {
          if (el.closest('.hero, .pay, .ingresso, .faq, .final') || gsap.getTweensOf(el).length) return;   // nunca animar 2x o mesmo item (fica deslocado)
          gsap.from(el, { y: 40, autoAlpha: 0, duration: .9, ease: 'power3.out', clearProps: 'transform,opacity,visibility', scrollTrigger: { trigger: el, start: 'top 90%' } });
        });
      });

    window.addEventListener('load', function () { ScrollTrigger.refresh(); });
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { ScrollTrigger.refresh(); });
  }

  /* =========================================================
     INSCRIÇÃO / PAGAMENTO
     ========================================================= */
  var pay = $('#pay'), form = $('#pay-form'), erro = $('.pay__erro', pay), poll = null, ultimoFoco = null;
  function aplicarConfig() {
    // preço: sempre visível (vem do servidor)
    if (cfg.valor) {
      var v = brl(cfg.valor).split(',');
      $('#valor-num').textContent = v[0]; $('#valor-cent').textContent = ',' + v[1];
    }
    // lotes: só o valor do lote atual aparece; os próximos, "valor maior"
    var tot = cfg.totalLotes || 3, la = cfg.lote ? cfg.lote.numero : tot, lis = '';
    for (var n = 1; n <= tot; n++) {
      lis += '<li class="' + (n < la ? 'fechado' : n === la ? 'atual' : '') + '"><b>' + n + 'º lote</b><span>' +
        (n < la ? 'esgotado' : n === la ? 'R$ ' + brl(cfg.valor).replace(',00', '') : 'valor maior') + '</span></li>';
    }
    $('#lotes').innerHTML = lis;
    $('#lote-rot').textContent = la + 'º lote' + (la === tot ? ' · último' : '');
    if (la === tot) $('#lotes-aviso').innerHTML = 'Este é o <b>último lote</b>. Quando ele acabar, as inscrições se encerram.';
    if (cfg.lote && cfg.lote.restantes == null && la < tot) $('#lotes-aviso').innerHTML = 'O <b>' + la + 'º lote está aberto</b>. Quando ele fechar, entra o próximo, e <b>a cada lote o valor aumenta</b>.';
    if (cfg.lote && cfg.lote.restantes != null && cfg.lote.restantes <= 10 && !cfg.esgotado) {
      var rv = $('#vagas'); rv.textContent = cfg.lote.restantes === 1 ? 'resta 1 vaga neste lote!' : 'restam ' + cfg.lote.restantes + ' vagas neste lote'; rv.hidden = false;
    }
    if (cfg.esgotado) {
      $$('[data-cta]').forEach(function (a) { a.querySelector('span').textContent = 'Vagas esgotadas'; a.removeAttribute('href'); a.style.pointerEvents = 'none'; a.style.opacity = '.5'; });
    }
    if (!cfg.enabled) {
      // pagamento online ainda não ligado: o checkout envia a inscrição pelo WhatsApp da academia
      $('#valor-forma').textContent = 'no PIX ou no cartão';
      $('#ingresso-seg').textContent = 'A inscrição vai direto para o WhatsApp da academia';
      $('[data-pix]', form).hidden = true; $('[data-cartao]', form).hidden = true;
      $('[data-zap]', form).hidden = false; $('#pay-aviso').hidden = false;
      if (cfg.valor) $('#preco-zap').textContent = 'R$ ' + brl(cfg.valor);
      return;
    }
    $('#preco-pix').textContent = 'R$ ' + brl(cupom ? cupom.valor : cfg.valor);
    $('#preco-cartao').textContent = '(com juros da maquininha)';   // o valor final depende das parcelas que a pessoa escolher
    var c = $('#valor-cartao');
    c.textContent = 'ou R$ ' + brl(cfg.valorCartao) + ' no cartão' + (cfg.maxParcelas > 1 ? ', em até ' + cfg.maxParcelas + 'x' : '') + ' (com a taxa da operadora)';
    c.hidden = false;
  }
  fetch(API + 'config').then(function (r) { return r.ok ? r.json() : { enabled: false }; })
    .catch(function () { return { enabled: false }; })
    .then(function (c) {
      cfg = c || { enabled: false }; aplicarConfig();
      if (voltouFalha && cfg.enabled) cartaoRecusado();
    });

  function passo(nome) { $$('.pay__passo', pay).forEach(function (p) { p.hidden = p.dataset.step !== nome; }); }
  function abrir() {
    ultimoFoco = document.activeElement;
    if (campoNome.value.trim() && !form.nome.value) form.nome.value = titulo(campoNome.value.replace(/\s+/g, ' ').trim());
    passo('form'); erro.hidden = true; pay.hidden = false; document.body.style.overflow = 'hidden';
    setTimeout(function () { (form.nome.value ? form.whatsapp : form.nome).focus(); }, 60);
  }
  function fechar() { pay.hidden = true; document.body.style.overflow = ''; clearInterval(poll); if (ultimoFoco) ultimoFoco.focus(); }

  document.addEventListener('click', function (e) {
    var cta = e.target.closest('[data-cta]');
    if (cta) {
      e.preventDefault();
      if (!cfg.esgotado) abrir();   // todo botão "Garantir" abre o checkout
      return;
    }
    if (e.target.closest('[data-close]')) fechar();
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !pay.hidden) fechar(); });
  campoNome.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); abrir(); } });

  form.whatsapp.addEventListener('input', function () {
    var d = this.value.replace(/\D/g, '').slice(0, 11), r = d;
    if (d.length > 2) r = '(' + d.slice(0, 2) + ') ' + d.slice(2);
    if (d.length > 7) r = '(' + d.slice(0, 2) + ') ' + d.slice(2, d.length - 4) + '-' + d.slice(-4);
    this.value = r;
  });
  form.cpf.addEventListener('input', function () {
    var d = this.value.replace(/\D/g, '').slice(0, 11);
    this.value = d.replace(/^(\d{3})(\d)/, '$1.$2').replace(/^(\d{3})\.(\d{3})(\d)/, '$1.$2.$3').replace(/\.(\d{3})(\d{1,2})$/, '.$1-$2');
  });
  function cpfValido(c) {
    c = String(c).replace(/\D/g, '');
    if (c.length !== 11 || /^(\d)\1{10}$/.test(c)) return false;
    for (var n = 9; n <= 10; n++) {
      var s = 0;
      for (var i = 0; i < n; i++) s += Number(c[i]) * (n + 1 - i);
      if (((s * 10) % 11) % 10 !== Number(c[n])) return false;
    }
    return true;
  }
  form.nome.addEventListener('input', function () { campoNome.value = this.value; nomeAoVivo(); });

  function dados() {
    var nivel = $('input[name=nivel]:checked', form);
    return { nome: form.nome.value.trim(), whatsapp: form.whatsapp.value, cpf: form.cpf.value, email: form.email.value.trim(), nivel: nivel ? nivel.value : '', patrocinadores: form.patrocinadores.checked, cupom: cupom ? cupom.codigo : '' };
  }

  // cupom de desconto: confere no servidor e troca o valor do PIX; o cartão cobra o valor do cupom + a taxa
  var cupom = null, cupomOk = $('.cupom__ok', form), cupomLinha = $('.cupom__linha', form);
  $('[data-cupom-abre]', form).addEventListener('click', function () { this.hidden = true; cupomLinha.hidden = false; form.cupom.focus(); });
  function aplicarCupom() {
    erro.hidden = true; form.cupom.classList.remove('invalido');
    var c = form.cupom.value.trim();
    if (!c) { cupom = null; cupomOk.hidden = true; aplicarConfig(); return; }
    fetch(API + 'cupom/' + encodeURIComponent(c)).then(function (r) { return r.status === 409 ? { esgotado: true } : r.ok ? r.json() : null; }).then(function (j) {
      if (j && j.esgotado) { cupom = null; cupomOk.hidden = true; aplicarConfig(); form.cupom.classList.add('invalido'); mostraErro('As vagas desse cupom acabaram.'); return; }
      if (!j) { cupom = null; cupomOk.hidden = true; aplicarConfig(); form.cupom.classList.add('invalido'); mostraErro('Cupom não encontrado. Confira o código.'); return; }
      cupom = j; aplicarConfig();
      cupomOk.textContent = 'Cupom ' + j.codigo.toUpperCase() + ' aplicado: R$ ' + brl(j.valor) + ' no PIX';
      cupomOk.hidden = false;
    }).catch(function () { mostraErro('Não deu para conferir o cupom agora. Tente de novo.'); });
  }
  $('[data-cupom-aplica]', form).addEventListener('click', aplicarCupom);
  form.cupom.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); aplicarCupom(); } });
  form.cupom.addEventListener('input', function () { if (cupom) { cupom = null; cupomOk.hidden = true; aplicarConfig(); } });
  function mostraErro(t) { erro.textContent = t; erro.hidden = false; }
  function validar(d) {
    $$('input', form).forEach(function (i) { i.classList.remove('invalido'); });
    var falha = null;
    if (d.nome.split(/\s+/).length < 2) falha = [form.nome, 'Escreva o nome completo, do jeito que vai sair no certificado.'];
    else if (d.whatsapp.replace(/\D/g, '').length < 10) falha = [form.whatsapp, 'Confira o WhatsApp com DDD.'];
    else if (!cpfValido(d.cpf)) falha = [form.cpf, 'Confira o CPF.'];
    else if (!/.+@.+\..+/.test(d.email)) falha = [form.email, 'Confira o e-mail.'];
    if (!falha) return true;
    falha[0].classList.add('invalido'); falha[0].focus(); mostraErro(falha[1]); return false;
  }
  function ocupado(sim) { $$('button', form).forEach(function (b) { b.disabled = sim; }); }
  function post(rota, corpo) {
    return fetch(API + rota, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) })
      .then(function (r) { return r.json().then(function (j) { j._ok = r.ok; return j; }); });
  }
  function falhou(j) {
    if (j && j.error === 'esgotado') return 'As vagas acabaram.';
    if (j && j.error === 'cupom_esgotado') return 'As vagas desse cupom acabaram. Apague o cupom para pagar o valor normal.';
    if (j && j.error === 'cupom_invalido') return 'Esse cupom não vale. Confira o código ou apague para pagar o valor normal.';
    if (j && j.error === 'dados_invalidos') return 'Confira os dados (nome completo, WhatsApp, CPF e e-mail) e tente de novo.';
    return 'Não deu para gerar o pagamento agora. Tente de novo em instantes.';
  }

  var NIVEIS = { iniciante: 'Iniciante', intermediario: 'Intermediário', avancado: 'Avançado' };
  function enviarZap() {
    erro.hidden = true;
    var d = dados(); if (!validar(d)) return;
    var txt = 'Olá! Quero garantir minha vaga no *Curso Treinamento de Corrida de Rua* (12/12).\n\n' +
      'Nome: ' + d.nome + '\nWhatsApp: ' + d.whatsapp + '\nCPF: ' + d.cpf + '\nE-mail: ' + d.email + (d.nivel ? '\nNível: ' + NIVEIS[d.nivel] : '') +
      '\nAutorizo compartilhar meus contatos com os patrocinadores: ' + (d.patrocinadores ? 'SIM' : 'não') +
      (d.cupom ? '\nCupom: ' + d.cupom.toUpperCase() : '') +
      (cfg.valor ? '\n\nValor: R$ ' + brl(cupom ? cupom.valor : cfg.valor) + (cfg.lote ? ' (' + cfg.lote.numero + 'º lote)' : '') : '');
    window.open(ZAP + encodeURIComponent(txt), '_blank', 'noopener');
  }
  $('[data-zap]', form).addEventListener('click', enviarZap);

  form.addEventListener('submit', function (e) {
    e.preventDefault(); erro.hidden = true;
    if (!cfg.enabled) { enviarZap(); return; }
    var d = dados(); if (!validar(d)) return;
    ocupado(true);
    post('inscrever', d).then(function (j) {
      ocupado(false);
      if (!j._ok || !j.qr_code) { mostraErro(falhou(j)); return; }
      mostrarPix(j);
    }).catch(function () { ocupado(false); mostraErro(falhou()); });
  });

  function confirmado(s) {
    var g = $('#pay-grupo');
    if (s.grupo) { g.href = s.grupo; g.hidden = false; }
    passo('ok');
  }
  function mostrarPix(j) {
      $('.pay__qr', pay).src = 'data:image/png;base64,' + j.qr_code_base64;
      var copiar = $('.pay__copiar', pay);
      copiar.textContent = 'Copiar código PIX';
      copiar.onclick = function () {
        var ok = function () { copiar.textContent = 'Código copiado ✓'; };
        if (navigator.clipboard) navigator.clipboard.writeText(j.qr_code).then(ok, function () { prompt('Copie o código:', j.qr_code); });
        else prompt('Copie o código:', j.qr_code);
      };
      passo('pix');
      clearInterval(poll);
      poll = setInterval(function () {
        fetch(API + 'status/' + j.id).then(function (r) { return r.json(); }).then(function (s) {
          if (s.status !== 'approved') return;
          clearInterval(poll);
          confirmado(s);
        }).catch(function () {});
      }, 4000);
  }

  // voltou do Mercado Pago com o cartão recusado: o PIX do mesmo lote já abre pronto
  function cartaoRecusado() {
    try { history.replaceState(null, '', location.pathname + location.hash); } catch (e) {}
    abrir();
    if (!refCartao) { mostraErro('O pagamento no cartão não foi aprovado. Tente de novo ou pague no PIX.'); return; }
    ocupado(true);
    post('pix-do-cartao', { id: refCartao, payment_id: pagCartao }).then(function (j) {
      ocupado(false);
      if (j._ok && j.status === 'approved') { confirmado(j); return; }
      if (!j._ok || !j.qr_code) { mostraErro('O pagamento no cartão não foi aprovado. Preencha de novo e pague no PIX.'); return; }
      $('#pay-recusa').hidden = false;
      mostrarPix(j);
    }).catch(function () { ocupado(false); mostraErro('O pagamento no cartão não foi aprovado. Tente de novo ou pague no PIX.'); });
  }

  $('[data-cartao]', form).addEventListener('click', function () {
    erro.hidden = true;
    var d = dados(); if (!validar(d)) return;
    ocupado(true);
    post('cartao', d).then(function (j) {
      if (!j._ok || !j.init_point) { ocupado(false); mostraErro(falhou(j)); return; }
      location.href = j.init_point;
    }).catch(function () { ocupado(false); mostraErro(falhou()); });
  });
})();

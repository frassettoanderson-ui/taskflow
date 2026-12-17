// Tema claro/escuro — carregado no <head> (antes de pintar a tela, pra não piscar).
// Sem escolha salva, segue o tema do celular/computador. Qualquer botão com [data-trocar-tema] alterna.
(function () {
  var salvo = null;
  try { salvo = localStorage.getItem('tema'); } catch (e) {}
  var tema = salvo || (window.matchMedia && matchMedia('(prefers-color-scheme: light)').matches ? 'claro' : 'escuro');
  document.documentElement.setAttribute('data-tema', tema);

  function icone() {
    var claro = document.documentElement.getAttribute('data-tema') === 'claro';
    document.querySelectorAll('[data-trocar-tema]').forEach(function (b) {
      if (window.ic) b.innerHTML = window.ic(claro ? 'lua' : 'sol'); else b.textContent = claro ? '☾' : '☀';
      b.title = claro ? 'Usar tema escuro' : 'Usar tema claro';
      b.setAttribute('aria-label', b.title);
    });
  }
  window.temaAtual = function () { return document.documentElement.getAttribute('data-tema'); };
  window.trocarTema = function () {
    var novo = temaAtual() === 'claro' ? 'escuro' : 'claro';
    document.documentElement.setAttribute('data-tema', novo);
    try { localStorage.setItem('tema', novo); } catch (e) {}
    icone();
    document.dispatchEvent(new CustomEvent('tema', { detail: novo }));
  };
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-trocar-tema]');
    if (b) { e.preventDefault(); trocarTema(); }
  });
  document.addEventListener('DOMContentLoaded', icone);
})();

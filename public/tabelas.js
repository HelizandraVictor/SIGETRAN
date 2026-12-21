/* tabelas.js — melhora TODAS as tabelas .op-table dos painéis (operador e administrador):
   • paginação automática (8 linhas por página, com "A mostrar 1–8 de N");
   • rótulos (data-label) em cada célula, para a tabela virar "cartões" no telemóvel.
   Funciona sozinho: observa as listas (tbody) e volta a aplicar sempre que o conteúdo muda (pesquisa, filtros, novos dados). */
(function () {
    "use strict";
    var POR_PAGINA = 8;

    function aplicar(tbody) {
        // se a tabela mudou enquanto ainda estava a ser preparada, repete no fim (antes ignorava e as linhas ficavam sem rótulos no telemóvel)
        if (tbody.__ocupado) { tbody.__repetir = true; return; }
        tbody.__ocupado = true;
        try {
            var tabela = tbody.closest("table");
            var wrap = tabela && tabela.closest(".op-table-wrap");
            if (!tabela || !wrap) return;

            var cabecalhos = Array.prototype.map.call(tabela.querySelectorAll("thead th"), function (th) { return th.textContent.trim(); });
            var linhas = Array.prototype.filter.call(tbody.children, function (r) { return r.tagName === "TR"; });
            var dados = linhas.filter(function (r) { return !r.querySelector("td[colspan]"); });

            // 1) rótulos para a vista em cartões (telemóvel)
            dados.forEach(function (r) {
                Array.prototype.forEach.call(r.children, function (td, i) { if (cabecalhos[i]) td.setAttribute("data-label", cabecalhos[i]); });
            });
            // conteúdo de cada célula num único bloco (.op-cel): no telemóvel o rótulo fica à esquerda e o conteúdo, inteiro, à direita
            dados.forEach(function (r) {
                Array.prototype.forEach.call(r.children, function (td) {
                    if (td.children.length === 1 && td.firstElementChild.classList.contains("op-cel")) return;
                    var c = document.createElement("div"); c.className = "op-cel";
                    while (td.firstChild) c.appendChild(td.firstChild);
                    td.appendChild(c);
                });
            });
            tabela.classList.add("is-cards");

            // 2) paginação
            var pager = wrap.querySelector(":scope > .op-pager");
            var total = dados.length;
            var paginas = Math.max(1, Math.ceil(total / POR_PAGINA));
            var pagina = Math.min(tbody.__pagina || 0, paginas - 1);
            if (total !== tbody.__total) { pagina = 0; tbody.__total = total; } // lista mudou (pesquisa/filtro): volta à 1.ª página
            tbody.__pagina = pagina;

            dados.forEach(function (r, i) { r.hidden = !(i >= pagina * POR_PAGINA && i < (pagina + 1) * POR_PAGINA); });

            if (total <= POR_PAGINA) { if (pager) pager.remove(); return; }
            if (!pager) { pager = document.createElement("nav"); pager.className = "op-pager"; pager.setAttribute("aria-label", "Paginação da tabela"); wrap.appendChild(pager); }

            var de = pagina * POR_PAGINA + 1, ate = Math.min(total, (pagina + 1) * POR_PAGINA);
            var botoes = "";
            for (var p = 0; p < paginas; p++) {
                if (paginas > 7 && p !== 0 && p !== paginas - 1 && Math.abs(p - pagina) > 1) { if (!/…$/.test(botoes)) botoes += '<span class="op-pager-gap">…</span>'; continue; }
                botoes += '<button type="button" class="op-pager-btn' + (p === pagina ? " is-on" : "") + '" data-p="' + p + '"' + (p === pagina ? ' aria-current="page"' : "") + ">" + (p + 1) + "</button>";
            }
            pager.innerHTML = '<span class="op-pager-info">A mostrar <b>' + de + "–" + ate + "</b> de <b>" + total + "</b></span>" +
                '<div class="op-pager-nav"><button type="button" class="op-pager-btn" data-p="' + (pagina - 1) + '"' + (pagina === 0 ? " disabled" : "") + ' aria-label="Página anterior">‹</button>' + botoes +
                '<button type="button" class="op-pager-btn" data-p="' + (pagina + 1) + '"' + (pagina >= paginas - 1 ? " disabled" : "") + ' aria-label="Página seguinte">›</button></div>';
            pager.onclick = function (e) {
                var b = e.target.closest("[data-p]");
                if (!b || b.disabled) return;
                tbody.__pagina = Number(b.getAttribute("data-p"));
                aplicar(tbody);
                var topo = wrap.getBoundingClientRect().top;
                if (topo < 0) wrap.scrollIntoView({ block: "start", behavior: "smooth" });
            };
        } finally {
            // liberta depois de o observador processar as alterações feitas por esta função (só atributos e o paginador, fora do tbody)
            setTimeout(function () {
                tbody.__ocupado = false;
                if (tbody.__repetir) { tbody.__repetir = false; aplicar(tbody); }
            }, 0);
        }
    }

    function iniciar() {
        var obs = new MutationObserver(function (lista) {
            var vistos = [];
            lista.forEach(function (m) { if (vistos.indexOf(m.target) < 0) vistos.push(m.target); });
            vistos.forEach(aplicar);
        });
        Array.prototype.forEach.call(document.querySelectorAll(".op-table-wrap tbody"), function (tb) {
            obs.observe(tb, { childList: true });
            aplicar(tb);
        });
    }

    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", iniciar); else iniciar();
})();
// voltar.js — botão «voltar» do telemóvel.
// Com uma janela, um menu ou uma confirmação aberta, «voltar» fecha só o que está aberto e não sai da página.
// Cada camada: { el, aberta(), fechar() }, da mais de cima para a mais de baixo.
(() => {
    "use strict";
    const marcada = () => !!(history.state && history.state.camada);
    window.SIGETRAN_VOLTAR = {
        marcada,
        ligar(camadas, soEm = "(max-width: 900px)") {
            const activa = () => camadas.find((c) => c.aberta());
            const marcar = () => { if (!marcada()) history.pushState({ camada: 1 }, "", location.href); };
            let espera = null;
            const verificar = () => {
                clearTimeout(espera);
                if (activa()) { if (matchMedia(soEm).matches) marcar(); return; }
                // espera um instante: muitas vezes fecha-se uma janela para abrir logo outra
                espera = setTimeout(() => { if (!activa() && marcada()) history.back(); }, 80);
            };
            const obs = new MutationObserver(verificar);
            camadas.forEach((c) => { if (c.el) obs.observe(c.el, c.filhos ? { childList: true } : { attributes: true, attributeFilter: ["hidden", "class"] }); });
            window.addEventListener("popstate", () => {
                if (marcada()) return;
                const c = activa();
                if (!c) return;
                c.fechar();
                if (activa()) marcar(); // ainda há uma janela por baixo (ex.: confirmação sobre um formulário)
            });
            if (marcada() && !activa()) history.replaceState(null, "", location.href); // página recarregada com uma janela aberta
        }
    };
})();

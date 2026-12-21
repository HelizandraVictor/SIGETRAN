"use strict";

/*
 * SIGETRAN — Autenticação e controlo de acesso (sistema interno da DPTC Cabo Delgado)
 * Só o pessoal da DPTC (Administrador, Funcionário de Licenciamento, Director) tem conta.
 * Não há registo público: as contas são criadas pelo Administrador. Páginas: index.html (entrada) e admin.html (painel).
 */

(() => {
    const API_BASE_URL = location.protocol.startsWith("http") && location.port !== "5500" ? "/api/auth" : "http://localhost:3000/api/auth";
    const SESSION_KEY = "sigetran_sessao_demo";
    const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

    const PERFIS = ["Administrador", "Funcionário de Licenciamento", "Director"];

    function elemento(id) {
        return document.getElementById(id);
    }

    /* =========================================================
       1. CONTROLO DO MODAL DE FORMULÁRIOS (LOGIN / REGISTO)
       ========================================================= */
    const FORMS_MODAL = { recover: "recoverForm" };
    const FOCO_MODAL = { recover: "recEmail" };

    window.abrirFormulario = function(tipo, opcoes = {}) {
        const modal = elemento("authModal");
        if (!modal) return;

        // O formulário de login está na própria página; só o foco muda
        if (tipo === "login") {
            window.fecharFormulario();
            elemento("loginUsername")?.focus();
            return;
        }
        if (!FORMS_MODAL[tipo]) tipo = "recover";

        modal.hidden = false;
        modal.style.display = "flex";
        limparMensagens();
        Object.entries(FORMS_MODAL).forEach(([chave, id]) => { const f = elemento(id); if (f) f.hidden = chave !== tipo; });
        if (opcoes.email) {
            const campo = elemento("recEmail");
            if (campo) campo.value = opcoes.email;
        }
        if (opcoes.aviso) mostrarMensagem(opcoes.aviso, "sucesso", "recoverMessage");
        elemento(FOCO_MODAL[tipo])?.focus();
    };

    window.fecharFormulario = function() {
        const modal = elemento("authModal");
        if (modal) {
            modal.hidden = true;
            modal.style.display = "none";
        }
        Object.values(FORMS_MODAL).forEach((id) => { const f = elemento(id); if (f) f.hidden = true; });
        // volta ao 1.º passo da recuperação de palavra-passe
        const p2 = elemento("recoverStep2"), btnRec = elemento("recoverButton"), campoRec = elemento("recEmail");
        if (p2 && !p2.hidden) {
            p2.hidden = true;
            if (campoRec) campoRec.readOnly = false;
            if (btnRec) { btnRec.textContent = "Enviar código"; btnRec.dataset.textoOriginal = "Enviar código"; }
            elemento("recoverIntro").textContent = "Indique o e-mail da sua conta. Enviaremos um código de 6 dígitos para definir uma nova palavra-passe.";
        }
        limparMensagens();
    };

    function configurarEventosModal() {
        const modal = elemento("authModal");
        if (modal) {
            modal.addEventListener("click", (evento) => {
                if (evento.target === modal) {
                    window.fecharFormulario();
                }
            });
        }

        document.addEventListener("keydown", (evento) => {
            if (evento.key === "Escape") {
                window.fecharFormulario();
            }
        });
    }

    /* =========================================================
       2. GESTÃO DE MENSAGENS E SESSÃO
       ========================================================= */
    function mostrarMensagem(mensagem, tipo = "erro", idAlvo = "loginError") {
        const campo = elemento(idAlvo);
        if (!campo) return;

        campo.textContent = mensagem;
        campo.className = `message-box ${tipo === "erro" ? "error" : "success"}`;
        campo.hidden = false;
    }

    /* Estado "a processar" de um botão sem destruir o seu conteúdo (ícone + rótulo) */
    function definirOcupado(botao, ocupado, textoOcupado) {
        if (!botao) return;
        const rotulo = botao.querySelector(".btn-label") || botao;
        if (ocupado) {
            botao.dataset.textoOriginal = rotulo.textContent;
            rotulo.textContent = textoOcupado;
            botao.setAttribute("aria-busy", "true");
            botao.disabled = true;
        } else {
            if (botao.dataset.textoOriginal) rotulo.textContent = botao.dataset.textoOriginal;
            botao.removeAttribute("aria-busy");
            botao.disabled = false;
        }
    }

    function limparMensagens() {
        ["loginError", "recoverMessage"].forEach((id) => {
            const campo = elemento(id);
            if (campo) {
                campo.textContent = "";
                campo.hidden = true;
            }
        });
    }

    function obterSessao() {
        try {
            const dados = sessionStorage.getItem(SESSION_KEY) || localStorage.getItem("sigetran_token_data");
            if (!dados) return null;

            const sessao = JSON.parse(dados);
            if (!sessao || (!sessao.username && !sessao.email) || !sessao.nome || !PERFIS.includes(sessao.perfil)) {
                sessionStorage.removeItem(SESSION_KEY);
                return null;
            }
            // Sessão expirada (o JWT tem 8h): limpar e obrigar a novo login
            if (sessao.token) {
                try {
                    const payload = JSON.parse(atob(sessao.token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
                    if (payload.exp && payload.exp * 1000 < Date.now()) {
                        sessionStorage.removeItem(SESSION_KEY);
                        localStorage.removeItem("sigetran_token");
                        localStorage.removeItem("sigetran_token_data");
                        return null;
                    }
                } catch (_) { /* token ilegível: o servidor decide */ }
            }
            return sessao;
        } catch (erro) {
            console.error("Erro ao ler a sessão:", erro);
            return null;
        }
    }

    function guardarSessao(utilizador, token = null) {
        const sessao = {
            id: utilizador.id,
            username: utilizador.username || utilizador.email,
            email: utilizador.email || utilizador.username,
            nome: utilizador.nome,
            perfil: utilizador.perfil,
            token: token,
            inicio: new Date().toISOString()
        };
        sessionStorage.setItem(SESSION_KEY, JSON.stringify(sessao));
        localStorage.setItem("sigetran_token_data", JSON.stringify(sessao));
        if (token) localStorage.setItem("sigetran_token", token);
        return sessao;
    }

    function atualizarDadosUtilizador(sessao) {
        if (!sessao) return;

        const nome = elemento("userName");
        const perfil = elemento("userRole");
        const avatar = elemento("userAvatar");

        if (nome) nome.textContent = sessao.nome;
        if (perfil) perfil.textContent = sessao.perfil;

        if (avatar && sessao.nome) {
            const iniciais = sessao.nome
                .trim()
                .split(/\s+/)
                .slice(0, 2)
                .map((parte) => parte.charAt(0))
                .join("")
                .toUpperCase();
            avatar.textContent = iniciais || "U";
        }
    }

    function temPermissao(sessao = obterSessao()) {
        return !!sessao && PERFIS.includes(sessao.perfil);
    }

    /* =========================================================
       3. TRANSIÇÃO DE ECRÃS E REDIRECIONAMENTO DE PÁGINAS
       ========================================================= */
    function abrirAplicacao(sessao) {
        if (!sessao) {
            terminarSessao();
            return;
        }

        window.fecharFormulario();
        if (!PERFIS.includes(sessao.perfil)) { terminarSessao(); return; }
        // todo o pessoal trabalha no painel
        if (!naAreaDeTrabalho()) {
            // replace: a página de entrada não fica no histórico, por isso «voltar» nunca regressa a ela
            window.location.replace("admin.html");
        } else {
            atualizarDadosUtilizador(sessao);
        }

        document.dispatchEvent(new CustomEvent("sigetran:login", { detail: sessao }));
    }

    function terminarSessao() {
        // Avisa o servidor para revogar o token (se falhar, o token só deixa de existir neste navegador)
        try {
            const t = localStorage.getItem("sigetran_token");
            if (t) fetch(`${API_BASE_URL}/logout`, { method: "POST", headers: { Authorization: `Bearer ${t}` }, keepalive: true }).catch(() => {});
        } catch (_) { /* sem rede: segue */ }
        try {
            sessionStorage.removeItem(SESSION_KEY);
            localStorage.removeItem("sigetran_token");
            localStorage.removeItem("sigetran_token_data");
        } catch (erro) {
            console.error("Erro ao limpar a sessão:", erro);
        }

        window.fecharFormulario();
        document.dispatchEvent(new CustomEvent("sigetran:logout"));

        if (naAreaDeTrabalho()) {
            irParaEntrada();
        }
    }

    /* =========================================================
       4. PROCESSAMENTO DO LOGIN
       ========================================================= */
    async function processarLogin(evento) {
        evento.preventDefault();
        limparMensagens();

        const campoUtilizador = elemento("loginUsername");
        const campoPassword = elemento("loginPassword");
        const botao = elemento("loginButton");

        if (!campoUtilizador || !campoPassword) {
            mostrarMensagem("Campos de autenticação não encontrados.", "erro", "loginError");
            return;
        }

        const usernameOuEmail = campoUtilizador.value.trim().toLowerCase();
        const password = campoPassword.value;

        if (!usernameOuEmail || !password) {
            mostrarMensagem("Preencha o e-mail (ou nome de utilizador) e a palavra-passe.", "erro", "loginError");
            return;
        }

        definirOcupado(botao, true, "A autenticar...");

        try {
            // Tenta efetuar login na API Node.js
            const resposta = await fetch(`${API_BASE_URL}/login`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ username: usernameOuEmail, password })
            });

            const dados = await resposta.json();

            if (resposta.ok) {
                const sessao = guardarSessao(dados.user, dados.token);
                abrirAplicacao(sessao);
                return;
            } else {
                mostrarMensagem(dados.mensagem || "Credenciais inválidas. Verifique os dados introduzidos.", "erro", "loginError");
                campoPassword.value = "";
                campoPassword.focus();
                return;
            }
        } catch (erroApi) {
            console.warn("Servidor indisponível:", erroApi);
            mostrarMensagem("Não foi possível contactar o servidor. Verifique a ligação e tente novamente.", "erro", "loginError");
        } finally {
            definirOcupado(botao, false);
        }
    }

    /* =========================================================
       5. RECUPERAÇÃO DA PALAVRA-PASSE
       ========================================================= */
    async function postar(caminho, corpo) {
        const resposta = await fetch(`${API_BASE_URL}/${caminho}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(corpo)
        });
        const dados = await resposta.json().catch(() => ({}));
        return { ok: resposta.ok, dados };
    }

    function irParaLogin(email, aviso) {
        window.fecharFormulario();
        const campoUser = elemento("loginUsername");
        if (campoUser && email) campoUser.value = email;
        if (aviso) mostrarMensagem(aviso, "sucesso", "loginError");
        elemento("loginPassword")?.focus();
    }

    // Recuperação em dois passos no mesmo formulário: 1) e-mail → código;  2) código + nova palavra-passe
    async function processarRecuperacao(evento) {
        evento.preventDefault();
        limparMensagens();
        const passo2 = elemento("recoverStep2");
        const email = elemento("recEmail")?.value.trim().toLowerCase();
        const botao = elemento("recoverButton");
        if (!email || !EMAIL_RE.test(email)) { mostrarMensagem("Indique o e-mail da sua conta.", "erro", "recoverMessage"); return; }

        definirOcupado(botao, true, "A processar...");
        try {
            if (passo2.hidden) {
                const { ok, dados } = await postar("recuperar-senha", { email });
                mostrarMensagem(dados.mensagem || "Pedido processado.", ok ? "sucesso" : "erro", "recoverMessage");
                if (ok) {
                    passo2.hidden = false;
                    elemento("recEmail").readOnly = true;
                    elemento("recoverIntro").textContent = "Introduza o código recebido por e-mail e escolha a nova palavra-passe.";
                    const rotulo = botao.querySelector(".btn-label") || botao;
                    rotulo.textContent = "Alterar palavra-passe";
                    botao.dataset.textoOriginal = "Alterar palavra-passe";
                    elemento("recCodigo")?.focus();
                }
            } else {
                const codigo = elemento("recCodigo").value.replace(/\s/g, "");
                const password = elemento("recPassword").value;
                if (!/^\d{6}$/.test(codigo)) { mostrarMensagem("Introduza o código de 6 dígitos.", "erro", "recoverMessage"); return; }
                if (password.length < 8 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) { mostrarMensagem("A palavra-passe deve ter pelo menos 8 caracteres, com letras e números.", "erro", "recoverMessage"); return; }
                if (password !== elemento("recPassword2").value) { mostrarMensagem("As palavras-passe não coincidem. Escreva a mesma nos dois campos.", "erro", "recoverMessage"); elemento("recPassword2").focus(); return; }
                const { ok, dados } = await postar("redefinir-senha", { email, codigo, password });
                if (!ok) { mostrarMensagem(dados.mensagem || "Não foi possível alterar a palavra-passe.", "erro", "recoverMessage"); return; }
                mostrarMensagem(dados.mensagem, "sucesso", "recoverMessage");
                setTimeout(() => {
                    elemento("recoverForm")?.reset();
                    passo2.hidden = true; elemento("recEmail").readOnly = false;
                    irParaLogin(email, "Palavra-passe alterada. Inicie sessão com a nova palavra-passe.");
                }, 1200);
            }
        } catch (_) {
            mostrarMensagem("Não foi possível contactar o servidor. Tente novamente.", "erro", "recoverMessage");
        } finally {
            definirOcupado(botao, false);
        }
    }

    function configurarLogout() {
        document.addEventListener("click", (evento) => {
            const alvo = evento.target.closest("#logoutButton, #utenteLogout, #btnLogout, .logout-btn, [data-action='logout']");
            if (alvo) {
                evento.preventDefault();
                terminarSessao();
            }
        });
    }

    /* =========================================================
       6. INICIALIZAÇÃO E VERIFICAÇÃO DE ROTA PROTEGIDA
       ========================================================= */
    // A sessão guardada no navegador só vale se o servidor a aceitar. Quando o servidor é reiniciado,
    // as sessões antigas deixam de valer: limpa-se tudo e mostra-se a página de entrada.
    function confirmarSessaoNoServidor() {
        const t = localStorage.getItem("sigetran_token");
        if (!t) return;
        fetch(`${API_BASE_URL}/sessao`, { headers: { Authorization: `Bearer ${t}` } }).then((r) => {
            if (r.status !== 401) return;
            try {
                sessionStorage.removeItem(SESSION_KEY);
                localStorage.removeItem("sigetran_token");
                localStorage.removeItem("sigetran_token_data");
            } catch (_) { /* segue */ }
            const painel = elemento("sessaoAtiva");
            if (painel) painel.hidden = true;
            if (naAreaDeTrabalho()) irParaEntrada();
        }).catch(() => { /* servidor desligado: nada a fazer */ });
    }

    // Está na área de trabalho (painel)? Vê-se pelo conteúdo da página e não pelo endereço,
    // para funcionar mesmo que o painel seja aberto por outro caminho.
    const naAreaDeTrabalho = () => !!document.querySelector("[data-tab-panel]") || window.location.pathname.endsWith("admin.html");
    // Volta à página de entrada. Se o painel estiver a ser servido no lugar da página de entrada
    // (ficheiro public/index.html trocado por engano), avisa em vez de entrar num ciclo.
    function irParaEntrada() {
        if (naAreaDeTrabalho() && /\/(index\.html)?$/.test(window.location.pathname)) {
            document.body.innerHTML = '<div style="max-width:640px;margin:80px auto;padding:28px;font:16px/1.6 system-ui,sans-serif;border:2px solid #b3261e;border-radius:16px;background:#fff">' +
                '<h1 style="font-size:22px;color:#b3261e;margin:0 0 10px">A página de entrada foi substituída</h1>' +
                '<p>O ficheiro <b>public/index.html</b> tem o conteúdo do painel (admin.html). Copie de novo o ficheiro <b>index.html</b> correcto para a pasta <b>public</b> e carregue em Ctrl+F5.</p></div>';
            return;
        }
        window.location.replace("index.html");
    }

    function iniciar() {
        const formLogin = elemento("loginForm");
        if (formLogin) formLogin.addEventListener("submit", processarLogin);
        elemento("recoverForm")?.addEventListener("submit", processarRecuperacao);

        configurarEventosModal();
        configurarLogout();

        const sessaoAtiva = obterSessao();
        if (sessaoAtiva) {
            atualizarDadosUtilizador(sessaoAtiva);
            confirmarSessaoNoServidor();
        } else {
            // sem sessão, o painel não abre: volta à página de entrada
            if (naAreaDeTrabalho()) {
                irParaEntrada();
            }
        }
    }

    window.SIGETRAN_AUTH = Object.freeze({
        obterSessao,
        terminarSessao,
        abrirAplicacao,
        temPermissao,
        guardarSessao
    });

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", iniciar, { once: true });
    } else {
        iniciar();
    }
})();
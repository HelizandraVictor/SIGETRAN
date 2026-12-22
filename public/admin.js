"use strict";

/*
 * SIGETRAN — Painel interno da DPTC Cabo Delgado
 * Perfis:
 *   Administrador ............ tudo, incluindo as contas do pessoal
 *   Funcionário de Licenciamento  regista transportadores, viaturas, rotas e licenças; regista a aprovação (parecer do
 *                                 Chefe do DTS e despacho do Director); acompanha cada licença até à entrega; vê e baixa os relatórios
 *                                 (usado pelo Chefe da Repartição de Licenciamento e pelo Chefe do Departamento dos Transportes e Segurança)
 *   Director ................. consulta e relatórios (sem aprovação: as licenças são registos da DPTC)
 * Todos os dados vêm da API (MySQL). Os transportadores não têm conta: são atendidos ao balcão.
 */
(() => {
    // servido pelo próprio servidor Node → caminho relativo; aberto pelo Live Server (porta 5500) ou como ficheiro → servidor na porta 3000
    const API = location.protocol.startsWith("http") && location.port !== "5500" ? "/api" : "http://localhost:3000/api";

    const ABAS = {
        painel: "Painel", consulta: "Consulta rápida", transportadores: "Transportadores", veiculos: "Veículos", licencas: "Licenças", notificacoes: "Notificações",
        rotas: "Rotas", relatorios: "Relatórios", utilizadores: "Contas do pessoal", copias: "Cópias de segurança", auditoria: "Auditoria"
    };
    const PERMISSOES = {
        "Administrador": Object.keys(ABAS),
        "Funcionário de Licenciamento": ["painel", "consulta", "transportadores", "veiculos", "licencas", "rotas", "notificacoes", "relatorios", "auditoria"],
        "Director": ["painel", "consulta", "transportadores", "veiculos", "licencas", "rotas", "notificacoes", "relatorios", "auditoria"]
    };
    const ESTADOS = {
        EM_PREPARACAO: { rotulo: "Em análise", classe: "info" },
        AUTORIZADA: { rotulo: "Autorizada", classe: "warn" },
        INDEFERIDA: { rotulo: "Indeferida", classe: "bad" },
        DISPONIVEL: { rotulo: "Por levantar", classe: "warn" },
        ENTREGUE: { rotulo: "Entregue · válida", classe: "ok" },
        EXPIRADA: { rotulo: "Expirada", classe: "bad" },
        RENOVADA: { rotulo: "Renovada", classe: "na" },
        ANULADA: { rotulo: "Anulada", classe: "na" }
    };
    const VIGENTES = ["EM_PREPARACAO", "AUTORIZADA", "DISPONIVEL", "ENTREGUE"];
    const EM_APROVACAO = ["EM_PREPARACAO"];          // contam para o prazo de 48 horas
    const IMPRIMIVEIS = ["AUTORIZADA", "DISPONIVEL", "ENTREGUE"];        // só depois do despacho do Director
    const PRAZO_HORAS = 48;
    const foraDoPrazo = (l) => EM_APROVACAO.includes(l.estado) && (l.fora_prazo || (l.horas_restantes !== null && l.horas_restantes !== undefined && l.horas_restantes < 0));
    const horasTxt = (h) => { const a = Math.abs(h); return a < 1 ? `${Math.max(1, Math.round(a * 60))} min` : `${Math.floor(a)} h${Math.round((a % 1) * 60) ? ` ${Math.round((a % 1) * 60)} min` : ""}`; };
    const prazoHtml = (l) => !EM_APROVACAO.includes(l.estado) || l.horas_restantes === null || l.horas_restantes === undefined ? ""
        : l.horas_restantes < 0 ? `<small class="op-sub-ref txt-bad">atrasada ${horasTxt(l.horas_restantes)}</small>` : `<small class="op-sub-ref${l.horas_restantes <= 12 ? " txt-bad" : ""}">faltam ${horasTxt(l.horas_restantes)}</small>`;
    const TIPOS_LICENCA = ["Transporte de Passageiros", "Transporte de Cargas", "Autorização de Trabalhadores", "Transporte Ocasional"];
    const CURTO_LICENCA = { "Transporte de Passageiros": "Passageiros", "Transporte de Cargas": "Cargas", "Autorização de Trabalhadores": "Trabalhadores", "Transporte Ocasional": "Ocasional" };
    const VALIDADE = { "Transporte de Passageiros": "1 ano", "Transporte de Cargas": "3 anos", "Autorização de Trabalhadores": "1 ano", "Transporte Ocasional": "7 dias" };
    const VEICULOS_POR_LICENCA = {
        "Transporte de Passageiros": ["Minibus", "Autocarro", "Ligeiro"], "Transporte de Cargas": ["Camiao"],
        "Autorização de Trabalhadores": ["Minibus", "Autocarro"], "Transporte Ocasional": ["Minibus", "Autocarro", "Camiao", "Ligeiro"]
    };
    const TIPOS_VEICULO = { Minibus: "Minibus", Autocarro: "Autocarro", Camiao: "Camião", Ligeiro: "Ligeiro" };
    // Documentos exigidos pela DPTC (lista oficial da Direcção). O B.I. é só para pessoa singular; o Alvará só para empresa.
    const DOCS_EXIGIDOS = [["BI", "Fotocópia do B.I. autenticada (pessoa singular)"], ["ALVARA", "Fotocópia do Alvará autenticada (empresa)"],
        ["LIVRETE", "Fotocópia do Livrete e Título de Registo de Propriedade ou equivalente, autenticados"],
        ["INSPECCAO", "Fotocópia da Inspecção"], ["SEGURO", "Fotocópia da Apólice de Seguro"], ["NUIT", "NUIT"]];
    const docsPara = (t) => DOCS_EXIGIDOS.filter(([c]) => (c === "BI" ? !eColectiva(t) : c === "ALVARA" ? eColectiva(t) : true));
    // Telefones: até três números, um por operadora (guardados como 841234567/821234567/861234567)
    const OPERADORAS = [["VODACOM", "Vodacom", ["84", "85"]], ["TMCEL", "Tmcel", ["82", "83"]], ["MOVITEL", "Movitel", ["86", "87"]]];
    const normTel = (v) => { let d = String(v || "").replace(/\D/g, ""); if (d.length === 12 && d.startsWith("258")) d = d.slice(3); return d; };
    const telefones = (t) => String(t || "").split(/[\/;,]/).map(normTel).filter(Boolean);
    const fmtNum = (d) => (d.length === 9 ? `${d.slice(0, 2)} ${d.slice(2, 5)} ${d.slice(5)}` : d);
    const operadoraDe = (d) => OPERADORAS.find((o) => o[2].includes(d.slice(0, 2)));
    const telTexto = (t) => telefones(t).map(fmtNum).join(" · ");
    const telHtml = (t) => telefones(t).map((d) => { const o = operadoraDe(d); return `<span class="op-tel">${o ? `<b class="op-tel-op op-tel-${o[0].toLowerCase()}">${o[1]}</b>` : ""}<span class="op-mono">${esc(fmtNum(d))}</span></span>`; }).join("");
    const telDaOperadora = (t, op) => { const o = OPERADORAS.find((x) => x[0] === op); return telefones(t).find((d) => o[2].includes(d.slice(0, 2))) || ""; };
    const docsEntregues = (t) => String(t.documentos_entregues || "").split(",").filter(Boolean);
    const docsEmFalta = (t) => { const e = docsEntregues(t); return docsPara(t).filter(([c]) => !e.includes(c)); };
    const DIAS_RENOVACAO = 30;

    const $ = (id) => document.getElementById(id);
    const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
    const ic = (n) => `<svg class="ic"><use href="#i-${n}"/></svg>`;
    const hoje = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
    const fmtData = (v) => { if (!v) return "—"; const d = new Date(String(v).length === 10 ? `${v}T00:00:00` : v); return isNaN(d) ? "—" : d.toLocaleDateString("pt-PT"); };
    const fmtHora = (v) => { const d = new Date(v); return isNaN(d) ? "—" : d.toLocaleString("pt-PT", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }); };
    const diaRel = (n) => { const d = new Date(Date.now() + n * 864e5); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
    const agoraLocal = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };
    const diasAte = (v) => (v ? Math.ceil((new Date(`${String(v).slice(0, 10)}T23:59:59`) - new Date()) / 86400000) : null);
    const expirado = (v) => !!v && diasAte(v) < 0;
    const aExpirar = (v, n = 30) => !!v && !expirado(v) && diasAte(v) <= n;
    const semAcentos = (s) => String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
    const contem = (termo, ...campos) => !termo || campos.some((c) => semAcentos(c).includes(termo));
    const tipoVeic = (t) => TIPOS_VEICULO[t] || t || "—";
    const rotaTxt = (l) => (l.rota_origem ? `${l.rota_origem} – ${l.rota_destino}` : l.rota_nome || "—");
    class ErroApi extends Error {}

    let sessao = null, permitidas = [], eAdmin = false, podeCadastrar = false;
    let transportadores = [], veiculos = [], licencas = [], rotas = [], stats = null, atividades = [], utilizadores = [], distritos = [];
    const filtros = { lic: "todas", veic: "todos" };
    let janela = null; // { tipo, id } — o que está aberto na janela (para actualizar em tempo real)

    const token = () => sessao?.token;

    async function api(caminho, opcoes = {}) {
        let res;
        try {
            res = await fetch(`${API}/${caminho}`, {
                ...opcoes,
                headers: { Authorization: `Bearer ${token()}`, ...(opcoes.body ? { "Content-Type": "application/json" } : {}) }
            });
        } catch (_) { const e = new ErroApi("Sem ligação ao servidor."); e.status = 0; throw e; }
        if (res.status === 401) { window.SIGETRAN_AUTH.terminarSessao(); throw new ErroApi("A sessão terminou. Inicie sessão novamente."); }
        const json = await res.json().catch(() => ({}));
        if (res.status === 404 && json.mensagem === "Recurso não encontrado.") json.mensagem = "Esta função não existe no servidor que está a correr. Substitua os ficheiros da pasta Backend pelos novos e reinicie o servidor (Ctrl+C e depois npm start).";
        if (!res.ok) { const e = new ErroApi(json.mensagem || `Erro ${res.status}`); e.dados = json; e.status = res.status; throw e; }
        return json;
    }
    const enviar = (caminho, metodo, corpo) => api(caminho, { method: metodo, body: JSON.stringify(corpo || {}) });

    function toast(msg, tipo = "sucesso") {
        const c = $("toastContainer"); if (!c) return;
        // Com uma janela aberta, o erro aparece dentro dela, no topo (e não no canto, por trás da janela)
        const modal = $("modal");
        if ((tipo === "erro" || tipo === "aviso") && modal && !modal.hidden) {
            const corpo = $("modalCorpo");
            let caixa = corpo.querySelector(".op-modal-erro");
            if (!caixa) { caixa = document.createElement("div"); caixa.className = "op-modal-erro"; caixa.setAttribute("role", "alert"); corpo.prepend(caixa); }
            caixa.innerHTML = `${ic("alert")}<span>${esc(msg)}</span>`;
            caixa.classList.remove("pisca"); void caixa.offsetWidth; caixa.classList.add("pisca");
            corpo.scrollTo({ top: 0, behavior: "smooth" });
            return;
        }
        const t = document.createElement("div");
        t.className = `op-toast ${tipo}`;
        t.setAttribute("role", tipo === "erro" ? "alert" : "status");
        t.innerHTML = `${ic(tipo === "erro" || tipo === "aviso" ? "alert" : tipo === "info" ? "bell" : "check-circle")}<span>${esc(msg)}</span>`;
        c.appendChild(t);
        setTimeout(() => { t.classList.add("out"); setTimeout(() => t.remove(), 320); }, tipo === "erro" || tipo === "aviso" ? 8000 : 4500);
    }

    /* ======================= Componentes visuais ======================= */
    const iniciais = (n) => String(n || "?").trim().split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]).join("").toUpperCase() || "?";
    const tomAvatar = (n) => { let h = 0; for (const c of String(n || "")) h = (h * 31 + c.charCodeAt(0)) % 6; return h + 1; };
    const avatar = (n) => `<span class="op-av av-${tomAvatar(n)}" aria-hidden="true">${esc(iniciais(n))}</span>`;
    const pessoa = (nome, sub) => `<div class="op-person">${avatar(nome)}<div class="op-cell-main"><strong>${esc(nome || "—")}</strong>${sub ? `<small>${sub}</small>` : ""}</div></div>`;
    const tag = (txt, tom = "na", icone = "") => `<span class="op-tag ${tom}">${icone ? ic(icone) : ""}${esc(txt)}</span>`;
    const badge = (e) => { const i = ESTADOS[e] || { rotulo: e, classe: "info" }; return `<span class="op-badge ${i.classe}">${esc(i.rotulo)}</span>`; };
    const vazio = (cols, txt) => `<tr><td colspan="${cols}" class="op-empty">${esc(txt)}</td></tr>`;
    const validade = (d, rotuloVazio = "—") => !d ? `<span class="op-val na">${esc(rotuloVazio)}</span>` :
        expirado(d) ? `<span class="op-val bad"><b>${esc(fmtData(d))}</b><em>Expirado</em></span>` :
        aExpirar(d) ? `<span class="op-val warn"><b>${esc(fmtData(d))}</b><em>Faltam ${diasAte(d)} dia(s)</em></span>` :
        `<span class="op-val ok"><b>${esc(fmtData(d))}</b><em>Válido</em></span>`;
    const sumario = (itens) => itens.map(([rot, val, tom, icone]) => `<div class="op-sum ${tom}"><span class="op-sum-ic">${ic(icone)}</span><div><b>${val}</b><small>${esc(rot)}</small></div></div>`).join("");
    const contagem = (el, n, total) => { const e = $(el); if (e) e.textContent = n === total ? `${total} registo(s)` : `A mostrar ${n} de ${total}`; };
    const eColectiva = (t) => String(t.tipo_pessoa || "").toUpperCase().startsWith("COLEC");
    const btn = (rotulo, attrs, estilo = "op-btn-line", icone = "") => `<button type="button" class="op-btn ${estilo} op-btn-sm" ${attrs}>${icone ? ic(icone) : ""}${esc(rotulo)}</button>`;
    // Botões de acção das tabelas: só o ícone (o nome aparece ao passar o rato e é lido pelos leitores de ecrã)
    const acao = (icone, titulo, attrs, tom = "") => `<button type="button" class="op-ibtn${tom ? ` ${tom}` : ""}" ${attrs} title="${esc(titulo)}" aria-label="${esc(titulo)}">${ic(icone)}</button>`;
    const acoes = (...b) => `<div class="op-acoes">${b.filter(Boolean).join("")}</div>`;
    const estadoLic = (l) => (VIGENTES.includes(l.estado) && expirado(l.validade) ? "EXPIRADA" : l.estado);
    const numeroLic = (l) => (l.numero_oficial ? `<span class="op-ref">${esc(l.numero_oficial)}</span><small class="op-sub-ref">${esc(l.referencia || "")}</small>` : `<span class="op-ref">${esc(l.referencia || "—")}</span><small class="op-sub-ref">sem número</small>`);
    const opcoes = (lista, sel, vazioTxt) => (vazioTxt !== undefined ? `<option value="">${esc(vazioTxt)}</option>` : "") +
        lista.map((o) => { const [v, r, extra = ""] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(v)}"${String(v) === String(sel ?? "") ? " selected" : ""}${extra}>${esc(r)}</option>`; }).join("");
    const campo = (id, rotulo, html, { obrig = false, ajuda = "", largo = false, attrs = "" } = {}) =>
        `<div class="op-field${largo ? " op-field-largo" : ""}" ${attrs}><label for="${id}">${esc(rotulo)}${obrig ? " <i>*</i>" : ""}</label>${html}${ajuda ? `<small>${ajuda}</small>` : ""}</div>`;
    const input = (id, valor = "", extra = "") => `<input id="${id}" name="${id}" value="${esc(valor ?? "")}" ${extra}>`;
    const dl = (pares) => `<dl class="op-dl op-dl-ficha">${pares.filter(Boolean).map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${v === null || v === undefined || v === "" ? "—" : v}</dd></div>`).join("")}</dl>`;

    /* ======================= Sessão e navegação ======================= */
    function iniciarSessao() {
        const s = window.SIGETRAN_AUTH?.obterSessao?.();
        if (!s) return null;
        const nome = s.nome || "Utilizador", primeiro = nome.trim().split(/\s+/)[0], ini = iniciais(nome);
        $("sideNome").textContent = nome; $("sidePerfil").textContent = s.perfil;
        $("userAvatar").textContent = ini; $("topAvatar").textContent = ini; $("topNome").textContent = primeiro;
        $("saudacao").textContent = boasVindas(s).titulo; $("heroTexto").textContent = boasVindas(s).texto;
        const d = new Intl.DateTimeFormat("pt-PT", { weekday: "long", day: "numeric", month: "long" }).format(new Date());
        $("dataHoje").textContent = d.charAt(0).toUpperCase() + d.slice(1);
        const portal = { "Administrador": "Administrador", "Funcionário de Licenciamento": "Funcionário de Licenciamento", "Director": "Director Provincial" }[s.perfil];
        $("sidePortal").textContent = "DPTC · Cabo Delgado"; void portal; $("crumbBase").textContent = "SIGETRAN";
        $("userPopover").innerHTML = `
            <div class="op-user-pop-head"><div class="op-avatar op-avatar-lg">${esc(ini)}</div>
                <div class="op-user-pop-id"><strong>${esc(nome)}</strong><span class="op-user-pop-badge">${esc(s.perfil)}</span></div></div>
            <ul class="op-user-pop-list">
                <li>${ic("bell")}<div><span>E-mail</span><strong>${esc(s.email || "—")}</strong></div></li>
                <li>${ic("user")}<div><span>Utilizador</span><strong>${esc(s.username || s.email || "—")}</strong></div></li>
                <li>${ic("shield")}<div><span>Entidade</span><strong>DPTC Cabo Delgado</strong></div></li>
            </ul>
            <div class="op-user-pop-actions">
                <button type="button" class="op-user-pop-btn" data-acao="alterar-senha">${ic("key")}Alterar a minha palavra-passe</button>
                <button type="button" class="op-user-pop-btn sair" data-acao="sair">${ic("logout")}Terminar sessão</button>
            </div>`;
        return s;
    }

    function mudarAba(id, semScroll) {
        id = String(id || "").replace("#", "");
        if (!permitidas.includes(id)) id = permitidas[0];
        document.querySelectorAll(".op-nav-item").forEach((a) => {
            const on = a.dataset.tab === id;
            a.classList.toggle("is-active", on);
            on ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current");
        });
        document.querySelectorAll("[data-tab-panel]").forEach((p) => { p.hidden = p.dataset.tabPanel !== id; });
        $("crumbAtual").textContent = ABAS[id];
        fecharMenu(); fecharPopovers();
        if (!semScroll) window.scrollTo({ top: 0 });
        // Cada secção fica no histórico: o botão «voltar» do telemóvel regressa à secção anterior e não à página de entrada
        try {
            const novo = `#${id}`, trocar = semScroll || !location.hash || window.SIGETRAN_VOLTAR.marcada();
            if (location.hash !== novo || history.state) history[trocar ? "replaceState" : "pushState"](null, "", novo);
        } catch (_) {}
        if (id === "copias") carregarCopias();
    }
    const ecraLargo = () => matchMedia("(min-width: 1200px)").matches;
    function atualizarBotaoMenu() {
        const b = $("btnMenu"); if (!b) return;
        const aberto = ecraLargo() ? !document.body.classList.contains("menu-recolhido") : $("sidebar").classList.contains("is-open");
        b.setAttribute("aria-expanded", String(aberto));
        b.setAttribute("aria-label", aberto ? "Esconder o menu" : "Mostrar o menu"); b.title = aberto ? "Esconder o menu" : "Mostrar o menu";
    }
    const abrirMenu = () => { $("sidebar").classList.add("is-open"); $("overlay").classList.add("is-on"); };
    const fecharMenu = () => { $("sidebar")?.classList.remove("is-open"); $("overlay")?.classList.remove("is-on"); };
    function posicionar(pop, botao) { pop.style.top = matchMedia("(max-width: 768px)").matches ? `${Math.round(botao.getBoundingClientRect().bottom + 8)}px` : ""; }
    function alternarPopover(qual) {
        const pares = { notif: ["notifPopover", "btnNotif"], user: ["userPopover", "btnUser"] };
        Object.entries(pares).forEach(([k, [p, b]]) => {
            const abrir = k === qual && $(p).hidden;
            if (abrir) posicionar($(p), $(b));
            $(p).hidden = !abrir; $(b).setAttribute("aria-expanded", String(abrir));
        });
    }
    const fecharPopovers = () => { ["notifPopover", "userPopover"].forEach((p) => { if ($(p)) $(p).hidden = true; }); };

    /* ======================= Carregamento ======================= */
    async function carregarTudo() {
        const pedidos = {
            transportadores: api("transportadores"), veiculos: api("veiculos"), licencas: api("licencas"), rotas: api("rotas"),
            stats: api("admin/estatisticas"), atividades: api("admin/atividades"),
            utilizadores: eAdmin ? api("utilizadores") : null,
            distritos: distritos.length ? null : api("distritos")
        };
        const chaves = Object.keys(pedidos);
        const r = await Promise.allSettled(chaves.map((k) => pedidos[k] || Promise.resolve(null)));
        const g = (k) => { const x = r[chaves.indexOf(k)]; return x.status === "fulfilled" ? x.value : null; };
        if (g("transportadores")) transportadores = g("transportadores");
        if (g("veiculos")) veiculos = g("veiculos");
        if (g("licencas")) licencas = g("licencas");
        if (g("rotas")) rotas = g("rotas");
        if (g("stats")) stats = g("stats");
        if (g("atividades")) atividades = g("atividades");
        if (g("utilizadores")) utilizadores = g("utilizadores");
        if (g("distritos")) { distritos = g("distritos"); $("filtroDistrito").innerHTML = opcoes(distritos, "", "Todos os distritos"); }
        const NOMES = { transportadores: "transportadores", veiculos: "viaturas", licencas: "licenças", rotas: "rotas", stats: "indicadores do painel", atividades: "actividade recente", utilizadores: "contas do pessoal", distritos: "distritos" };
        const falhas = chaves.filter((k, i) => r[i].status === "rejected");
        if (falhas.length) {
            falhas.forEach((k) => console.warn(`[SIGETRAN] Falhou ${k}:`, r[chaves.indexOf(k)].reason));
            const semLigacao = falhas.every((k) => !r[chaves.indexOf(k)].reason.status);
            toast(semLigacao ? "Sem ligação ao servidor. Confirme que o servidor está ligado (npm start)."
                : `Não foi possível carregar: ${falhas.map((k) => NOMES[k] || k).join(", ")}. ${r[chaves.indexOf(falhas[0])].reason.message || ""}`, "erro");
        }
        renderTudo();
        carregarNotificacoes();
    }

    /* ======================= Painel ======================= */
    function calcularAlertas() {
        const a = [];
        const s = stats || {};
        const disp = licencas.filter((l) => l.estado === "DISPONIVEL");
        const antigas = disp.filter((l) => l.data_disponivel && Date.now() - new Date(String(l.data_disponivel).replace(" ", "T")).getTime() > 7 * 864e5).length;
        if (antigas) a.push({ nivel: "warn", titulo: "Licenças por levantar há mais de 7 dias", detalhe: `${antigas} licença(s) prontas que o transportador ainda não levantou.`, ir: "licencas", filtro: "disponiveis" });
        if (s.notificacoesNaoEntregues) a.push({ nivel: "bad", titulo: "Notificações que não chegaram", detalhe: `${s.notificacoesNaoEntregues} aviso(s) sem e-mail ou com falha no envio: contacte por telefone.`, ir: "notificacoes", filtroN: "NAO_ENTREGUE" });
        if (eAdmin && s.copiaEmFalta) a.push({ nivel: "bad", titulo: "Faça uma cópia de segurança", detalhe: s.ultimaCopia ? `A última cópia guardada fora deste computador foi há ${s.diasDesdeCopia} dia(s). Faça uma cópia e guarde-a num disco externo.` : "Ainda não foi feita nenhuma cópia de segurança. Sem livros em papel, uma avaria apagava todo o registo.", ir: "copias" });
        // prazo máximo da DPTC para decidir um pedido (parecer do Chefe do DTS + despacho do Director): 48 horas
        const atrasadas = licencas.filter(foraDoPrazo).length;
        if (atrasadas) a.push({ nivel: "bad", titulo: "Pedidos fora do prazo de 48 horas", detalhe: `${atrasadas} pedido(s) ainda sem decisão passadas ${PRAZO_HORAS} horas do registo.`, ir: "licencas", filtro: "atrasadas" });
        const prep = licencas.filter((l) => l.estado === "EM_PREPARACAO").length;
        if (prep) a.push({ nivel: "warn", titulo: "Pedidos à espera de aprovação", detalhe: `${prep} pedido(s) aguardam o parecer do Chefe do DTS e o despacho do Director.`, ir: "licencas", filtro: "preparacao" });
        const aut = licencas.filter((l) => l.estado === "AUTORIZADA").length;
        if (aut && podeCadastrar) a.push({ nivel: "warn", titulo: "Licenças autorizadas por imprimir", detalhe: `${aut} licença(s) autorizada(s): imprima e marque como disponível para avisar o transportador.`, ir: "licencas", filtro: "autorizadas" });
        const expL = (s.licencasAExpirar || []).length;
        if (expL) a.push({ nivel: "warn", titulo: "Licenças a expirar", detalhe: `${expL} licença(s) terminam nos próximos 30 dias.`, ir: "licencas", filtro: "expirar" });
        const docs = s.veiculosDocumentos || [];
        const vencidos = docs.filter((v) => v.inspecao_vencida || v.seguro_vencido).length;
        if (vencidos) a.push({ nivel: "bad", titulo: "Viaturas com documentos vencidos", detalhe: `${vencidos} viatura(s) com inspecção ou seguro expirado.`, ir: "veiculos", filtroV: "docs" });
        else if (docs.length) a.push({ nivel: "warn", titulo: "Documentos de viaturas a expirar", detalhe: `${docs.length} viatura(s) com inspecção ou seguro a expirar em 30 dias.`, ir: "veiculos", filtroV: "docs" });
        const cheias = rotas.filter((r) => r.limite_veiculos && r.veiculos_licenciados >= r.limite_veiculos).length;
        if (cheias) a.push({ nivel: "warn", titulo: "Rotas no limite", detalhe: `${cheias} rota(s) atingiram o limite de viaturas.`, ir: "rotas" });
        return a;
    }

    // Mensagem de boas-vindas do painel: perfil + nome completo, e o que cada perfil faz no sistema
    const PARTICULAS = new Set(["da", "de", "do", "das", "dos", "e"]);
    const nomeBonito = (n) => String(n || "").trim().toLowerCase().split(/\s+/).filter(Boolean)
        .map((p, i) => (i && PARTICULAS.has(p) ? p : p.charAt(0).toUpperCase() + p.slice(1))).join(" ");
    function boasVindas(s) {
        const nome = nomeBonito(s && s.nome) || "Utilizador";
        const perfil = s && s.perfil;
        const cargo = perfil === "Administrador" ? "Administrador" : perfil === "Director" ? "Director" : "Funcionário";
        const texto = perfil === "Administrador"
            ? "Faça a gestão das contas do pessoal e das cópias de segurança e acompanhe todo o licenciamento: transportadores, viaturas, rotas e licenças."
            : perfil === "Director"
                ? "Acompanhe os transportadores, as licenças emitidas e a ocupação das rotas da província, e consulte os relatórios para a Direcção."
                : "Registe os transportadores, as viaturas e os pedidos de licença, registe a aprovação (parecer do Chefe do Departamento e despacho do Director, em 48 horas) e acompanhe cada licença até à entrega. Os relatórios para a Direcção estão em Relatórios.";
        const jaTemCargo = nome.toLowerCase().startsWith(cargo.toLowerCase());   // ex.: conta «Administrador do Sistema»
        return { titulo: `Seja bem-vindo(a), ${jaTemCargo ? nome : `${cargo} ${nome}`}`, texto };
    }

    function renderPainel() {
        const s = stats || {};
        const bv = boasVindas(sessao);
        $("saudacao").textContent = bv.titulo;
        $("heroTexto").textContent = bv.texto;
        $("kTransportadores").textContent = s.transportadores ?? transportadores.length;
        $("kTransportadoresSub").textContent = `${s.transportadoresAtivos ?? 0} activos`;
        $("kVeiculos").textContent = s.veiculos ?? veiculos.length;
        // "licenciada" = licença já entregue ao transportador e dentro do prazo (as que estão em preparação ou por levantar ainda não circulam)
        const comLic = new Set(licencas.filter((l) => l.estado === "ENTREGUE").map((l) => l.veiculo_id)).size;
        $("kVeiculosSub").textContent = `${comLic} com licença entregue`;
        $("kValidas").textContent = s.entregues ?? 0;
        $("kValidasSub").textContent = `${licencas.filter((l) => l.estado === "ENTREGUE" && l.dias_para_expirar !== null && l.dias_para_expirar <= 30).length} a terminar em 30 dias`;
        $("kDisponiveis").textContent = s.emPreparacao || 0;
        $("kDisponiveisSub").textContent = s.foraPrazo ? `${s.foraPrazo} fora do prazo de ${PRAZO_HORAS} h` : "aguardam aprovação (48 h)";
        $("kDisponiveisSub").classList.toggle("txt-bad", !!s.foraPrazo);
        const disp = (s.emPreparacao || 0) + (s.autorizadas || 0);
        const bl = $("badgeLicencas"); bl.hidden = !disp; bl.textContent = disp;
        const bn = $("badgeNotif"); bn.hidden = !s.notificacoesNaoEntregues; bn.textContent = s.notificacoesNaoEntregues || 0;
        $("heroAcoes").innerHTML = podeCadastrar
            ? `<button type="button" class="op-btn op-btn-gold" data-acao="nova-atribuicao">${ic("file")}Registar licença</button><button type="button" class="op-btn op-btn-ghost" data-acao="novo-transportador">${ic("plus")}Novo transportador</button>`
            : `<button type="button" class="op-btn op-btn-gold" data-go="consulta">${ic("search")}Consulta rápida</button><button type="button" class="op-btn op-btn-ghost" data-go="relatorios">${ic("chart")}Relatórios</button>`;
        // disco: rotas activas que já têm viaturas licenciadas
        const rAtivas = rotas.filter((r) => r.estado === "Ativa"), rUso = rAtivas.filter((r) => Number(r.veiculos_licenciados) > 0).length;
        const pct = rAtivas.length ? Math.round((rUso / rAtivas.length) * 100) : 0;
        $("anelOcupacao").style.setProperty("--p", pct); $("anelValor").textContent = rAtivas.length ? `${pct}%` : "—";
        $("anelTexto").textContent = rAtivas.length ? `${rUso} de ${rAtivas.length} rotas activas têm viaturas licenciadas.` : "Ainda não há rotas activas registadas.";
        const ORDEM_FILA = { EM_PREPARACAO: 0, AUTORIZADA: 1, DISPONIVEL: 2 };
        const fila = licencas.filter((l) => l.estado in ORDEM_FILA)
            .sort((x, y) => (foraDoPrazo(y) - foraDoPrazo(x)) || ORDEM_FILA[x.estado] - ORDEM_FILA[y.estado] || x.id - y.id).slice(0, 8);
        $("tblFila").innerHTML = fila.length ? fila.map((l) => `<tr>
            <td><button type="button" class="op-linkbtn op-ref" data-ver-licenca="${l.id}">${esc(l.numero_oficial || l.referencia)}</button><small class="op-sub-ref">${esc(CURTO_LICENCA[l.tipo_licenca] || l.tipo_licenca)}</small></td>
            <td><strong>${esc(l.transportador_nome || "—")}</strong>${l.transportador_email ? "" : '<small class="op-sub-ref txt-bad">sem e-mail</small>'}</td>
            <td><span class="op-plate">${esc(l.matricula || "—")}</span><small class="op-sub-ref">${esc(l.rota_codigo || "")} ${esc(rotaTxt(l))}</small></td>
            <td>${badge(l.estado)}${prazoHtml(l)}</td>
            <td class="td-acoes">${acaoPrincipal(l, true)}</td></tr>`).join("") : vazio(5, "Não há pedidos em aprovação nem licenças por levantar.");
        const alertas = calcularAlertas();
        $("listaAlertas").innerHTML = (alertas.length ? alertas : [{ nivel: "ok", titulo: "Tudo em ordem", detalhe: "Sem prazos, documentos ou notificações por resolver." }])
            .map((x) => `<button type="button" class="op-alert ${x.nivel} op-alert-btn" ${x.ir ? `data-go="${x.ir}"` : ""} ${x.filtro ? `data-filtro-ir="${x.filtro}"` : ""} ${x.filtroV ? `data-filtro-v="${x.filtroV}"` : ""} ${x.filtroN ? `data-filtro-n="${x.filtroN}"` : ""}>${ic(x.nivel === "ok" ? "check-circle" : "alert")}<div><strong>${esc(x.titulo)}</strong><small>${esc(x.detalhe)}</small></div></button>`).join("");
        renderSino(alertas);
        // No painel mostram-se só as 5 operações mais recentes, sem os inícios de sessão (estão todos em «Auditoria» / «A minha actividade»)
        const recentes = atividades.filter((x) => !/^In[ií]cio de sess[aã]o/i.test(String(x.mensagem || ""))).slice(0, 5);
        const verNome = sessao && sessao.perfil === "Administrador";   // os restantes só vêem a própria actividade: o nome seria repetido
        $("listaAtividade").innerHTML = recentes.length ? recentes.map((x) => `<div class="op-log">${ic("clock")}<div>${esc(x.mensagem)}<small>${verNome ? esc(x.utilizador || "Sistema") + " · " : ""}${esc(fmtHora(x.data_hora))}</small></div></div>`).join("") : '<p class="op-empty">Sem actividade registada.</p>';
    }

    // Sino: notificações que cada pessoa pode apagar (voltam a aparecer se a situação mudar)
    const chaveNotif = (a) => `${a.titulo}|${a.detalhe}`;
    const chaveApagadas = () => `sigetran_notif_${sessao?.email || "anon"}`;
    const lerApagadas = () => { try { return new Set(JSON.parse(localStorage.getItem(chaveApagadas()) || "[]")); } catch (_) { return new Set(); } };
    const gravarApagadas = (s) => { try { localStorage.setItem(chaveApagadas(), JSON.stringify([...s].slice(-200))); } catch (_) {} };
    let ultimosAlertas = [];
    function renderSino(alertas) {
        if (alertas) ultimosAlertas = alertas;
        const apagadas = lerApagadas();
        const vis = ultimosAlertas.filter((a) => !apagadas.has(chaveNotif(a)));
        $("notifDot").hidden = !vis.length;
        $("notifPopover").innerHTML = `<div class="op-pop-head"><h4>Notificações${vis.length ? ` <span class="op-pop-count">${vis.length}</span>` : ""}</h4>${vis.length ? '<button type="button" class="op-pop-clear" data-notif-limpar>Limpar todas</button>' : ""}</div>` +
            (vis.length ? `<div class="op-pop-list">${vis.map((a) => `<div class="op-pop-row">
                <button type="button" class="op-pop-item" data-go="${esc(a.ir)}" ${a.filtro ? `data-filtro-ir="${a.filtro}"` : ""} ${a.filtroV ? `data-filtro-v="${a.filtroV}"` : ""}><span class="op-pop-ic ${a.nivel}">${ic("alert")}</span><span><strong>${esc(a.titulo)}</strong><small>${esc(a.detalhe)}</small></span></button>
                <button type="button" class="op-pop-del" data-notif-apagar="${esc(chaveNotif(a))}" aria-label="Apagar notificação" title="Apagar">&times;</button></div>`).join("")}</div>`
                : `<div class="op-pop-empty">${ic("check-circle")}<span>Sem notificações novas.</span></div>`);
    }

    /* ======================= Transportadores ======================= */
    function renderTransportadores() {
        const t = semAcentos($("buscaTransportadores").value.trim()), d = $("filtroDistrito").value, e = $("filtroEstadoT").value;
        const lista = transportadores.filter((x) => contem(t, x.nome, x.nuit, x.telefone, x.numero_processo, x.email) && (!d || x.distrito === d) && (!e || x.estado === e));
        $("sumTransportadores").innerHTML = sumario([
            ["Transportadores", transportadores.length, "brown", "users"],
            ["Com documentos em falta", transportadores.filter((x) => docsEmFalta(x).length).length, "violet", "file"],
            ["Com licença válida", transportadores.filter((x) => x.licencas_validas > 0).length, "green", "shield"],
            ["Inactivos", transportadores.filter((x) => x.estado === "INATIVO").length, "amber", "alert"]
        ]);
        contagem("cntTransportadores", lista.length, transportadores.length);
        $("tblTransportadores").innerHTML = lista.length ? lista.map((x) => `<tr>
            <td>${pessoa(x.nome, x.nuit ? `NUIT <span class="op-mono">${esc(x.nuit)}</span>` : (x.numero_processo ? `Dossier ${esc(x.numero_processo)}` : "Sem NUIT"))}</td>
            <td>${(() => { const f = docsEmFalta(x).length; return f ? tag(`Faltam ${f}`, "amber", "alert") : tag("Completos", "green", "check"); })()}</td>
            <td>${esc(x.distrito || "—")}</td>
            <td>${x.telefone ? `<div class="op-tels">${telHtml(x.telefone)}</div>` : '<span class="op-val na">—</span>'}</td>
            <td class="op-td-email">${x.email ? esc(x.email) : '<span class="op-val na">—</span>'}</td>
            <td><div class="op-pills">${tag(`${x.total_veiculos} veículo(s)`, x.total_veiculos ? "green" : "na", "truck")}${tag(`${x.licencas_validas} licença(s)`, x.licencas_validas ? "amber" : "na", "shield")}</div></td>
            <td><span class="op-badge ${x.estado === "ATIVO" ? "ok" : "na"}">${x.estado === "ATIVO" ? "Activo" : "Inactivo"}</span></td>
            <td class="td-acoes">${acoes(acao("eye", "Ver ficha", `data-ficha="${x.id}"`, "ouro"), podeCadastrar && acao("edit", "Editar", `data-editar-transportador="${x.id}"`), podeCadastrar && acao("trash", "Eliminar", `data-apagar-transportador="${x.id}"`, "perigo"))}</td></tr>`).join("")
            : vazio(8, transportadores.length ? "Nenhum transportador corresponde à pesquisa." : "Ainda não há transportadores. Carregue em “Novo transportador” e registe o primeiro a partir do dossier.");
    }

    function formTransportador(t = {}) {
        const ed = !!t.id;
        abrirJanela({
            titulo: ed ? `Editar ${t.nome}` : "Novo transportador",
            sub: "Preencha com os dados do processo do transportador. Só o nome é obrigatório.",
            corpo: `<form id="fTransportador" data-id="${t.id || ""}" novalidate>
                <div class="op-form-section"><h4>Identificação</h4><div class="op-grid">
                    ${campo("tNome", "Nome ou designação social", input("tNome", t.nome, 'required maxlength="150" placeholder="ex: Transportes Muanza, Lda"'), { obrig: true, largo: true })}
                    ${campo("tNuit", "NUIT", input("tNuit", t.nuit, 'inputmode="numeric" maxlength="9" placeholder="9 dígitos"'), { ajuda: "Evita registar o mesmo transportador duas vezes." })}
                    ${campo("tDocNum", "N.º do B.I. ou do Alvará", input("tDocNum", t.documento_numero, 'maxlength="40" placeholder="n.º do B.I. ou do Alvará"'), { ajuda: "Pessoa singular: n.º do B.I. Empresa: n.º do Alvará." })}
                    ${campo("tProcesso", "N.º do processo", input("tProcesso", t.numero_processo, 'maxlength="40" placeholder="ex: LV-12/045"'), { ajuda: "Número de entrada do processo na DPTC." })}
                </div></div>
                <div class="op-form-section"><h4>Documentos apresentados</h4>
                    <p class="op-form-ajuda">Lista da DPTC. Marque os documentos que o transportador entregou. O B.I. conta para pessoa singular e o Alvará para empresa (reconhecida pelo nome: Lda, S.A., Sociedade…).</p>
                    <div class="op-docs-grid">${DOCS_EXIGIDOS.map(([c, r]) => `<label class="op-doc-op"><input type="checkbox" name="tDocs" value="${c}" ${docsEntregues(t).includes(c) ? "checked" : ""}><span>${esc(r)}</span></label>`).join("")}</div>
                </div>
                <div class="op-form-section"><h4>Contactos e localização</h4><div class="op-grid">
                    ${OPERADORAS.map(([id, nome, pre]) => campo(`tTel${id}`, `${nome} (${pre.join(" / ")})`, input(`tTel${id}`, fmtNum(telDaOperadora(t.telefone, id)), `type="tel" inputmode="numeric" maxlength="14" placeholder="${pre[0]} 123 4567"`))).join("")}
                    ${campo("tEmail", "E-mail", input("tEmail", t.email, 'type="email" placeholder="para receber os avisos da DPTC"'), { ajuda: "Com e-mail, o transportador é avisado das decisões." })}
                    ${campo("tDistrito", "Distrito", `<select id="tDistrito">${opcoes(distritos, t.distrito, "—")}</select>`)}
                    ${campo("tMorada", "Morada", input("tMorada", t.morada, 'maxlength="255" placeholder="Bairro, rua, n.º"'), { largo: true })}
                    ${ed ? campo("tEstado", "Estado", `<select id="tEstado">${opcoes([["ATIVO", "Activo"], ["INATIVO", "Inactivo (não recebe novas licenças)"]], t.estado)}</select>`) : ""}
                    ${campo("tObs", "Observações", `<textarea id="tObs" rows="2" maxlength="2000">${esc(t.observacoes || "")}</textarea>`, { largo: true })}
                </div></div>
                <div class="op-form-foot"><button type="button" class="op-btn op-btn-line" data-fechar-modal>Cancelar</button><button type="submit" class="op-btn op-btn-gold">${ic("check")}${ed ? "Guardar alterações" : "Registar transportador"}</button></div>
            </form>`
        });
    }
    // Lê os três campos de telefone e confirma o prefixo de cada operadora
    function lerTelefones() {
        const nums = [];
        for (const [id, nome, pre] of OPERADORAS) {
            const bruto = $(`tTel${id}`).value.trim(); if (!bruto) continue;
            const d = normTel(bruto);
            if (d.length !== 9 || !pre.includes(d.slice(0, 2))) throw new ErroApi(`O número ${nome} deve ter 9 algarismos e começar por ${pre.join(" ou ")}.`);
            nums.push(d);
        }
        return nums.join("/");
    }
    async function guardarTransportador(f) {
        const id = f.dataset.id;
        const corpo = {
            nome: $("tNome").value, nuit: $("tNuit").value.replace(/\s/g, ""),
            documentosEntregues: [...f.querySelectorAll('input[name="tDocs"]:checked')].map((x) => x.value),
            documentoNumero: $("tDocNum").value, numeroProcesso: $("tProcesso").value, telefone: lerTelefones(), email: $("tEmail").value,
            distrito: $("tDistrito").value, morada: $("tMorada").value, observacoes: $("tObs").value
        };
        if (id) corpo.estado = $("tEstado").value;
        if (corpo.nome.trim().length < 3) throw new ErroApi("Indique o nome do transportador.");
        const r = id ? await enviar(`transportadores/${id}`, "PATCH", corpo) : await enviar("transportadores", "POST", corpo);
        toast(r.mensagem || "Transportador guardado.");
        try { await carregarTudo(); } catch (err) { console.error("[SIGETRAN] Actualização após gravar:", err); }
        await abrirFicha(id || r.transportadorId);
    }

    async function abrirFicha(id) {
        let t;
        try { t = await api(`transportadores/${id}`); } catch (e) { toast(e.message, "erro"); return; }
        janela = { tipo: "ficha", id: Number(id) };
        const lic = t.licencas.map((l) => ({ ...l, estado: estadoLic(l) }));
        const podeApagar = podeCadastrar;
        abrirJanela({
            titulo: t.nome, largo: true,
            sub: `${eColectiva(t) ? "Empresa" : "Particular"}${t.distrito ? ` · ${t.distrito}` : ""} · ${t.estado === "ATIVO" ? "Activo" : "Inactivo"}`,
            corpo: `
            ${podeCadastrar ? `<div class="op-ficha-acoes">
                ${btn("Registar licença", `data-acao="nova-atribuicao" data-transportador="${t.id}"`, "op-btn-gold", "file")}
                ${btn("Adicionar veículo", `data-acao="novo-veiculo" data-transportador="${t.id}"`, "op-btn-line", "truck")}
                ${btn("Editar dados", `data-editar-transportador="${t.id}"`, "op-btn-line", "edit")}
                ${btn("Imprimir ficha (PDF)", `data-ficha-pdf="${t.id}"`, "op-btn-line", "print")}
                ${podeApagar ? btn("Eliminar", `data-apagar-transportador="${t.id}"`, "op-btn-perigo", "trash") : ""}
            </div>` : `<div class="op-ficha-acoes">${btn("Imprimir ficha (PDF)", `data-ficha-pdf="${t.id}"`, "op-btn-line", "print")}</div>`}
            ${dl([["NUIT", t.nuit ? `<span class="op-mono">${esc(t.nuit)}</span>` : ""], ["Documento de identificação", esc([t.documento_tipo, t.documento_numero].filter(Boolean).join(" "))],
                ["N.º do processo", esc(t.numero_processo || "")], ["Telefones", t.telefone ? `<div class="op-tels">${telHtml(t.telefone)}</div>` : ""], ["E-mail", esc(t.email || "")], ["Morada", esc(t.morada || "")],
                ["Registado em", esc(fmtData(t.criado_em))], t.observacoes ? ["Observações", esc(t.observacoes)] : null])}
            ${(() => { const e = docsEntregues(t), falta = docsEmFalta(t), lista = docsPara(t);
                return `<h4 class="op-sec-tit">${ic("file")}Documentos apresentados (${lista.length - falta.length} de ${lista.length})</h4>
                <div class="op-doc-check">${lista.map(([c, r]) => `<span class="op-doc-chip ${e.includes(c) ? "ok" : "falta"}">${ic(e.includes(c) ? "check" : "alert")}${esc(r)}</span>`).join("")}
                <small>${falta.length ? `Em falta: ${falta.map(([, r]) => r.replace(/ \(.*\)/, "")).join(", ")}.${podeCadastrar ? " Marque-os em “Editar dados” quando forem entregues." : ""}` : "Todos os documentos foram apresentados."}</small></div>`; })()}
            <h4 class="op-sec-tit">${ic("truck")}Veículos (${t.veiculos.length})</h4>
            ${t.veiculos.length ? `<div class="op-table-wrap"><table class="op-table op-table-mini"><thead><tr><th>Matrícula</th><th>Tipo / Modelo</th><th>Lotação / Carga</th><th>Inspecção</th><th>Seguro</th><th></th></tr></thead><tbody>
                ${t.veiculos.map((v) => `<tr><td><span class="op-plate">${esc(v.matricula)}</span></td><td>${esc(tipoVeic(v.tipo))}<small class="op-sub-ref">${esc([v.marca, v.modelo].filter(Boolean).join(" ") || "")}</small></td>
                <td>${v.tipo === "Camiao" ? (v.carga_liquida ? `${v.carga_liquida} t` : "—") : (v.capacidade ? `${v.capacidade} lugares` : "—")}</td><td>${validade(v.validade_inspecao)}</td><td>${validade(v.validade_seguro)}</td>
                <td class="td-acoes">${podeCadastrar ? acoes(acao("edit", "Editar viatura", `data-editar-veiculo="${v.id}"`), acao("trash", "Eliminar viatura", `data-apagar-veiculo="${v.id}"`, "perigo")) : ""}</td></tr>`).join("")}</tbody></table></div>` : '<p class="op-empty">Sem veículos registados.</p>'}
            <h4 class="op-sec-tit">${ic("file")}Licenças (${lic.length})</h4>
            ${lic.length ? `<div class="op-table-wrap"><table class="op-table op-table-mini"><thead><tr><th>N.º / Referência</th><th>Veículo</th><th>Rota</th><th>Tipo</th><th>Validade</th><th>Estado</th><th></th></tr></thead><tbody>
                ${lic.map((l) => `<tr><td>${numeroLic(l)}</td><td><span class="op-plate">${esc(l.matricula || "—")}</span></td><td>${esc(l.rota_codigo || "")} ${esc(rotaTxt(l))}</td><td>${esc(CURTO_LICENCA[l.tipo_licenca] || l.tipo_licenca)}${l.origem === "LIVRO" ? `<small class="op-sub-ref">do livro</small>` : ""}</td>
                <td>${l.validade ? esc(fmtData(l.validade)) : "—"}</td><td>${badge(l.estado)}</td><td class="td-acoes">${acoes(acao("eye", "Ver licença", `data-ver-licenca="${l.id}"`), VIGENTES.includes(l.estado) && acao("download", "Baixar a licença em PDF (para imprimir)", `data-pdf="${l.id}"`), podeCadastrar && !["RENOVADA", "ANULADA"].includes(l.estado) && acao("edit", "Editar licença", `data-editar-licenca="${l.id}"`), podeCadastrar && l.estado !== "RENOVADA" && acao("trash", "Eliminar licença", `data-apagar-licenca="${l.id}"`, "perigo"))}</td></tr>`).join("")}</tbody></table></div>` : '<p class="op-empty">Sem licenças.</p>'}
            <h4 class="op-sec-tit">${ic("bell")}Notificações enviadas (${(t.notificacoes || []).length})</h4>
            ${!t.email ? `<div class="op-aviso warn">${ic("alert")}<div><strong>Sem e-mail na ficha</strong><small>O transportador não recebe os avisos automáticos (licença disponível, a expirar). Acrescente o e-mail ou contacte-o pelo telefone${t.telefone ? ` ${esc(telTexto(t.telefone))}` : ""}.</small></div></div>` : ""}
            ${(t.notificacoes || []).length ? `<div class="op-table-wrap"><table class="op-table op-table-mini"><thead><tr><th>Data</th><th>Licença</th><th>Aviso</th><th>Resultado</th></tr></thead><tbody>
                ${t.notificacoes.map((n) => `<tr><td><span class="op-mono">${esc(fmtHora(n.criado_em))}</span></td><td>${esc(n.numero_oficial || "—")}<small class="op-sub-ref">${esc(n.matricula || "")}</small></td><td>${esc(AVISOS[n.tipo] || n.tipo)}</td><td>${badgeRes(n.estado)}</td></tr>`).join("")}</tbody></table></div>` : '<p class="op-hint">Ainda não foi enviada nenhuma notificação a este transportador.</p>'}
`
        });
    }
    // Eliminar com confirmação. Se o servidor responder que há registos ligados (precisaConfirmar), mostra-os e pede uma 2.ª confirmação.
    async function eliminar(caminho, { titulo, texto, depois }) {
        if (!(await dialogo({ titulo, texto, botao: "Eliminar", perigo: true }))) return false;
        let r;
        try { r = await api(caminho, { method: "DELETE" }); }
        catch (e) {
            if (!e.dados?.precisaConfirmar) { toast(e.message, "erro"); return false; }
            if (!(await dialogo({ titulo: "Há registos ligados", texto: `${e.dados.mensagem} Esta acção não se pode desfazer. Continuar?`, botao: "Eliminar tudo", perigo: true }))) return false;
            try { r = await api(`${caminho}${caminho.includes("?") ? "&" : "?"}confirmar=1`, { method: "DELETE" }); }
            catch (e2) { toast(e2.message, "erro"); return false; }
        }
        toast(r.mensagem || "Registo eliminado.");
        if (depois) await depois();
        return true;
    }
    async function apagarTransportador(id) {
        const t = transportadores.find((x) => x.id === Number(id));
        await eliminar(`transportadores/${id}`, { titulo: "Eliminar transportador", texto: `Eliminar ${t ? t.nome : "este transportador"} da base de dados?`, depois: async () => { if (janela?.tipo === "ficha" || !$("modal").hidden) fecharJanela(); await carregarTudo(); } });
    }

    /* ======================= Veículos ======================= */
    const docsProblema = (v) => expirado(v.validade_inspecao) || expirado(v.validade_seguro) || aExpirar(v.validade_inspecao) || aExpirar(v.validade_seguro);
    function renderVeiculos() {
        const t = semAcentos($("buscaVeiculos").value.trim()), tipo = $("filtroTipoV").value;
        const base = veiculos.filter((v) => contem(t, v.matricula, v.marca, v.modelo, v.transportador_nome, v.transportador_nuit) && (!tipo || v.tipo === tipo));
        const porFiltro = { todos: () => true, licenciados: (v) => !!v.licenca_numero, sem: (v) => !v.licenca_numero, docs: docsProblema };
        const lista = base.filter(porFiltro[filtros.veic] || porFiltro.todos);
        $("cvTodos").textContent = veiculos.length; $("cvLic").textContent = veiculos.filter(porFiltro.licenciados).length;
        $("cvSem").textContent = veiculos.filter(porFiltro.sem).length; $("cvDocs").textContent = veiculos.filter(docsProblema).length;
        document.querySelectorAll("[data-fv]").forEach((c) => c.classList.toggle("is-on", c.dataset.fv === filtros.veic));
        const conta = (tp) => veiculos.filter((v) => v.tipo === tp).length;
        $("sumVeiculos").innerHTML = sumario([["Minibus", conta("Minibus"), "brown", "truck"], ["Autocarros", conta("Autocarro"), "violet", "truck"], ["Camiões", conta("Camiao"), "amber", "truck"], ["Ligeiros", conta("Ligeiro"), "green", "truck"]]);
        contagem("cntVeiculos", lista.length, veiculos.length);
        $("tblVeiculos").innerHTML = lista.length ? lista.map((v) => `<tr>
            <td><span class="op-plate">${esc(v.matricula)}</span></td>
            <td>${esc(tipoVeic(v.tipo))}<small class="op-sub-ref">${esc([v.marca, v.modelo].filter(Boolean).join(" · ") || "—")}</small></td>
            <td>${v.transportador_id ? `<button type="button" class="op-linkbtn" data-ficha="${v.transportador_id}">${esc(v.transportador_nome || "—")}</button>` : '<span class="op-val na">—</span>'}</td>
            <td>${v.tipo === "Camiao" ? (v.carga_liquida ? `${v.carga_liquida} t` : '<span class="op-val na">—</span>') : (v.capacidade ? `${v.capacidade} lugares` : '<span class="op-val na">—</span>')}</td>
            <td>${validade(v.validade_inspecao, "Por registar")}</td><td>${validade(v.validade_seguro, "Por registar")}</td>
            <td>${v.licenca_numero ? `<span class="op-ref">${esc(v.licenca_numero)}</span><small class="op-sub-ref">${esc(v.licenca_rota || "")}</small>` : '<span class="op-val na">Sem licença</span>'}</td>
            <td class="td-acoes">${podeCadastrar ? acoes(!v.licenca_numero && acao("plus", "Registar licença", `data-acao="nova-atribuicao" data-transportador="${v.transportador_id}" data-veiculo="${v.id}"`, "ouro"), acao("edit", "Editar", `data-editar-veiculo="${v.id}"`), acao("trash", "Eliminar", `data-apagar-veiculo="${v.id}"`, "perigo")) : acoes(acao("eye", "Ver ficha do transportador", `data-ficha="${v.transportador_id}"`))}</td></tr>`).join("")
            : vazio(8, veiculos.length ? "Nenhum veículo corresponde à pesquisa." : "Ainda não há veículos registados.");
    }

    function formVeiculo(v = {}, transportadorId) {
        const ed = !!v.id;
        const ativos = transportadores.filter((t) => t.estado === "ATIVO" || t.id === v.transportador_id);
        if (!ativos.length) { toast("Registe primeiro o transportador (dono do veículo).", "erro"); return; }
        const tid = v.transportador_id || transportadorId;
        abrirJanela({
            titulo: ed ? `Editar veículo ${v.matricula}` : "Novo veículo",
            sub: "Dados do livrete, da inspecção e do seguro. Só a matrícula, o tipo e o transportador são obrigatórios.",
            corpo: `<form id="fVeiculo" data-id="${v.id || ""}" novalidate>
                <div class="op-form-section"><h4>Proprietário e identificação</h4><div class="op-grid">
                    ${campo("vTransportador", "Transportador", `<select id="vTransportador" required>${opcoes(ativos.map((t) => [t.id, `${t.nome}${t.nuit ? ` (${t.nuit})` : ""}`]), tid, "Escolha o transportador…")}</select>`, { obrig: true, largo: true })}
                    ${campo("vMatricula", "Matrícula", input("vMatricula", v.matricula, 'required maxlength="20" autocomplete="off" placeholder="ex: AHT-201-MP"'), { obrig: true })}
                    ${campo("vTipo", "Tipo", `<select id="vTipo" required>${opcoes(Object.entries(TIPOS_VEICULO), v.tipo, "Escolha…")}</select>`, { obrig: true })}
                    ${campo("vMarca", "Marca", input("vMarca", v.marca, 'maxlength="50" placeholder="ex: Toyota"'))}
                    ${campo("vModelo", "Modelo", input("vModelo", v.modelo, 'maxlength="50" placeholder="ex: Hiace"'))}
                    ${campo("vCapacidade", "Lotação (lugares)", input("vCapacidade", v.capacidade, 'type="number" min="1" max="200"'), { attrs: 'id="grpCapacidade"' })}
                    ${campo("vCarga", "Carga líquida (toneladas)", input("vCarga", v.carga_liquida, 'type="number" min="0.1" step="0.1"'), { attrs: 'id="grpCarga"', ajuda: "Exigida para licenças de Cargas." })}
                </div></div>
                <div class="op-form-section"><h4>Inspecção e seguro</h4><div class="op-grid">
                    ${campo("vInspecao", "Validade da inspecção", input("vInspecao", v.validade_inspecao, 'type="date"'), { ajuda: "Exigida (e válida) para atribuir rota." })}
                    ${campo("vSeguradora", "Seguradora", input("vSeguradora", v.seguradora, 'maxlength="80" placeholder="ex: EMOSE"'))}
                    ${campo("vSeguro", "Validade do seguro", input("vSeguro", v.validade_seguro, 'type="date"'), { ajuda: "Exigida (e válida) para atribuir rota." })}
                    ${campo("vObs", "Observações", `<textarea id="vObs" rows="2" maxlength="1000">${esc(v.observacoes || "")}</textarea>`, { largo: true })}
                </div></div>
                <div class="op-form-foot">${ed && podeCadastrar ? `<button type="button" class="op-btn op-btn-perigo" data-apagar-veiculo="${v.id}">${ic("trash")}Eliminar</button>` : ""}<span class="op-esp"></span>
                    <button type="button" class="op-btn op-btn-line" data-fechar-modal>Cancelar</button><button type="submit" class="op-btn op-btn-gold">${ic("check")}${ed ? "Guardar alterações" : "Registar veículo"}</button></div>
            </form>`
        });
        const ajustar = () => { const c = $("vTipo").value === "Camiao"; $("grpCarga").hidden = !c; $("grpCapacidade").hidden = c; };
        $("vTipo").addEventListener("change", ajustar); ajustar();
    }
    async function guardarVeiculo(f) {
        const id = f.dataset.id;
        const corpo = {
            transportadorId: Number($("vTransportador").value) || null, matricula: $("vMatricula").value, tipo: $("vTipo").value, marca: $("vMarca").value,
            modelo: $("vModelo").value,
            capacidade: $("vTipo").value === "Camiao" ? "" : $("vCapacidade").value, cargaLiquida: $("vTipo").value === "Camiao" ? $("vCarga").value : "",
            validadeInspecao: $("vInspecao").value, seguradora: $("vSeguradora").value, validadeSeguro: $("vSeguro").value, observacoes: $("vObs").value
        };
        if (!corpo.transportadorId) throw new ErroApi("Escolha o transportador.");
        if (!corpo.matricula.trim() || !corpo.tipo) throw new ErroApi("Indique a matrícula e o tipo do veículo.");
        const r = id ? await enviar(`veiculos/${id}`, "PATCH", corpo) : await enviar("veiculos", "POST", corpo);
        toast(r.mensagem || "Veículo guardado.");
        await carregarTudo();
        abrirFicha(corpo.transportadorId);
    }
    async function apagarVeiculo(id) {
        const v = veiculos.find((x) => x.id === Number(id));
        const ficha = janela?.tipo === "ficha" ? janela.id : null;
        await eliminar(`veiculos/${id}`, { titulo: "Eliminar viatura", texto: `Eliminar a viatura ${v ? v.matricula : ""} da base de dados?`, depois: async () => { if (!$("modal").hidden) fecharJanela(); await carregarTudo(); if (ficha) abrirFicha(ficha); } });
    }

    /* ======================= Licenças ======================= */
    const FILTROS_LIC = {
        todas: () => true,
        preparacao: (l) => l.estado === "EM_PREPARACAO",
        aprovacao: (l) => EM_APROVACAO.includes(l.estado),
        atrasadas: foraDoPrazo,
        autorizadas: (l) => l.estado === "AUTORIZADA",
        disponiveis: (l) => l.estado === "DISPONIVEL",
        validas: (l) => l.estado === "ENTREGUE",   // válida = já entregue ao transportador e dentro do prazo
        expirar: (l) => VIGENTES.includes(l.estado) && l.dias_para_expirar !== null && l.dias_para_expirar <= 30,
        expiradas: (l) => l.estado === "EXPIRADA",
        historico: (l) => ["RENOVADA", "ANULADA", "INDEFERIDA"].includes(l.estado)
    };
    const validadeLic = (l) => !l.validade ? '<span class="op-val na">—</span>'
        : VIGENTES.includes(l.estado) ? validade(l.validade) : `<span class="op-val na">${esc(fmtData(l.validade))}</span>`;
    // botão principal de cada licença conforme o estado (só para quem gere as licenças)
    // passo seguinte de cada estado: [rótulo curto, estado de destino, estilo, ícone, rótulo longo]
    const PASSO = {
        EM_PREPARACAO: ["Aprovação", "APROVACAO", "op-btn-gold", "shield", "Registar aprovação"],
        AUTORIZADA: ["Disponível", "DISPONIVEL", "op-btn-gold", "bell", "Marcar como disponível (notifica o transportador)"],
        DISPONIVEL: ["Entregue", "ENTREGUE", "op-btn-ok", "check", "Registar entrega"]
    };
    function acaoPrincipal(l, compacto = false) {
        const p = PASSO[l.estado];
        if (!podeCadastrar || !p) return btn("Ver", `data-ver-licenca="${l.id}"`);
        const b = btn(p[0], `data-transitar-lista="${p[1]}" data-id="${l.id}"`, p[2], p[3]);
        return compacto ? b : b + btn("Ver", `data-ver-licenca="${l.id}"`);
    }

    function acoesLicenca(l) {
        const p = PASSO[l.estado];
        const prim = podeCadastrar && p ? acao(p[3], p[4], `data-transitar-lista="${p[1]}" data-id="${l.id}"`, p[1] === "ENTREGUE" ? "ok-cheio" : "ouro") : "";
        return acoes(prim, acao("eye", "Ver licença", `data-ver-licenca="${l.id}"`),
            IMPRIMIVEIS.includes(l.estado) && acao("download", "Baixar a licença em PDF (para imprimir)", `data-pdf="${l.id}"`),
            podeCadastrar && !["RENOVADA", "ANULADA", "INDEFERIDA"].includes(l.estado) && acao("edit", "Editar", `data-editar-licenca="${l.id}"`),
            podeCadastrar && l.estado !== "RENOVADA" && acao("trash", "Eliminar", `data-apagar-licenca="${l.id}"`, "perigo"));
    }
    function renderLicencas() {
        const t = semAcentos($("buscaLicencas").value.trim()), tipo = $("filtroTipoL").value;
        const lista = licencas.filter((l) => (FILTROS_LIC[filtros.lic] || FILTROS_LIC.todas)(l) && (!tipo || l.tipo_licenca === tipo) &&
            contem(t, l.numero_oficial, l.referencia, l.matricula, l.transportador_nome, l.transportador_nuit, l.rota_codigo, rotaTxt(l)));
        const c = (k) => licencas.filter(FILTROS_LIC[k]).length;
        [["clTodas", "todas"], ["clPreparacao", "preparacao"], ["clAtrasadas", "atrasadas"], ["clAutorizadas", "autorizadas"], ["clDisponiveis", "disponiveis"], ["clValidas", "validas"], ["clExpirar", "expirar"], ["clExpiradas", "expiradas"], ["clHistorico", "historico"]].forEach(([id, k]) => { $(id).textContent = c(k); });
        document.querySelectorAll("[data-fl]").forEach((b) => b.classList.toggle("is-on", b.dataset.fl === filtros.lic));
        contagem("cntLicencas", lista.length, licencas.length);
        $("tblLicencas").innerHTML = lista.length ? lista.map((l) => `<tr>
                <td><span class="op-ref">${esc(l.numero_oficial || l.referencia)}</span><small class="op-sub-ref">${esc(CURTO_LICENCA[l.tipo_licenca] || l.tipo_licenca)} · ${l.origem === "LIVRO" ? "dos livros" : l.tipo_pedido === "PRORROGACAO" ? "renovação" : "emitida " + esc(fmtData(l.data_emissao))}</small></td>
                <td><strong>${esc(l.transportador_nome || "—")}</strong>${l.transportador_nuit ? `<small class="op-sub-ref">NUIT ${esc(l.transportador_nuit)}</small>` : ""}</td>
                <td><span class="op-plate">${esc(l.matricula || "—")}</span><small class="op-sub-ref">${esc(tipoVeic(l.tipo_veiculo))}</small></td>
                <td><span class="op-code">${esc(l.rota_codigo || "—")}</span><small class="op-sub-ref">${esc(rotaTxt(l))}</small></td>
                <td>${validadeLic(l)}</td>
                <td>${badge(l.estado)}</td>
                <td class="td-acoes">${acoesLicenca(l)}</td></tr>`).join("")
            : vazio(7, licencas.length ? "Nenhuma licença corresponde ao filtro." : "Ainda não há licenças registadas.");
    }

    // Formulário único: licença nova (número automático) ou licença dos livros (número que já tem)
    function formLicenca({ livro = false, transportador, veiculo } = {}) {
        const ativos = transportadores.filter((t) => t.estado === "ATIVO");
        if (!ativos.length) { toast("Registe primeiro o transportador e a viatura.", "erro"); return; }
        abrirJanela({
            titulo: livro ? "Registar licença dos livros" : "Registar licença", largo: true,
            sub: livro ? "Licença já emitida em papel: fica no sistema com o número e as datas originais." : "O sistema atribui o número oficial e calcula a validade. O pedido fica em análise até registar a aprovação (parecer do Chefe do DTS e despacho do Director).",
            corpo: `<form id="fLicenca" data-livro="${livro ? 1 : ""}" novalidate>
                <div class="op-form-section"><h4>Transportador e viatura</h4><div class="op-grid op-grid-2">
                    ${campo("aTransportador", "Transportador", `<select id="aTransportador" required>${opcoes(ativos.map((t) => [t.id, `${t.nome}${t.nuit ? ` — NUIT ${t.nuit}` : ""}`]), transportador, "Escolha o transportador…")}</select>`, { obrig: true, largo: true })}
                    ${campo("aVeiculo", "Viatura", '<select id="aVeiculo" required><option value="">Escolha primeiro o transportador</option></select>', { obrig: true })}
                    ${campo("aTipo", "Tipo de licença", '<select id="aTipo" required><option value="">Escolha primeiro a viatura</option></select>', { obrig: true, ajuda: '<span id="aValidade"></span>' })}
                </div><div id="aAvisoVeiculo"></div></div>
                <div class="op-form-section"><h4>Rota atribuída</h4><div class="op-grid">
                    ${campo("aRota", "Rota", '<select id="aRota" required><option value="">Escolha primeiro o tipo de licença</option></select>', { obrig: true, largo: true, ajuda: "Entre parênteses: viaturas licenciadas na rota / limite." })}
                </div></div>
                <div class="op-form-section"><h4>Dados da licença</h4><div class="op-grid">
                    ${livro ? campo("aNumero", "N.º da licença (como está no livro)", input("aNumero", "", 'required maxlength="40" placeholder="ex: 0007/INIC./DPTC-CD/2025"'), { obrig: true }) : campo("aNumeroAuto", "N.º da licença", '<input id="aNumeroAuto" value="Atribuído automaticamente" readonly>')}
                    ${campo("aEmissao", "Data de emissão", input("aEmissao", livro ? "" : hoje(), `type="date" max="${hoje()}" ${livro ? "required" : ""}`), { obrig: livro })}
                    ${campo("aValidadeData", "Válida até", livro ? input("aValidadeData", "", 'type="date"') : '<input id="aValidadeData" type="text" readonly value="Escolha o tipo de licença" class="op-calc">', { ajuda: livro ? "Como está no livro. Vazio: calculada pelo tipo." : '<span id="aValidadeAjuda">Calculada pelo sistema: data de emissão + prazo do tipo de licença.</span>' })}
                    ${campo("aAssinada", "Assinada por", input("aAssinada", "", 'maxlength="150" placeholder="Director Provincial"'))}
                </div></div>
                ${livro ? `<div class="op-form-section"><h4>Situação</h4>
                    <div class="op-escolha">
                        <label><input type="radio" name="aEstado" value="DISPONIVEL"><span><strong>Disponível para levantamento</strong><small>O transportador é notificado agora.</small></span></label>
                        <label><input type="radio" name="aEstado" value="ENTREGUE" checked><span><strong>Já entregue</strong><small>O transportador já tem a licença.</small></span></label>
                    </div>
                </div>` : `<div class="op-aviso info">${ic("clock")}<div><strong>Circuito de aprovação (prazo: ${PRAZO_HORAS} horas)</strong><small>O pedido fica <b>Em análise</b> até registar a aprovação: o <b>parecer do Chefe do Departamento dos Transportes e Segurança</b> e o <b>despacho do Director Provincial</b>. Só depois da autorização a licença se imprime e se entrega.</small></div></div>`}
                <div class="op-form-section" id="aOcasional" hidden><h4>Viagem ocasional (7 dias)</h4><div class="op-grid">
                    ${campo("oFinalidade", "Finalidade", input("oFinalidade", "", 'maxlength="200" placeholder="ex: excursão escolar"'))}
                    ${campo("oParticipantes", "Participantes", input("oParticipantes", "", 'maxlength="200"'))}
                    ${campo("oDistrito", "Distrito de destino", `<select id="oDistrito">${opcoes(distritos, "", "Escolha…")}</select>`, { obrig: true })}
                    ${campo("oCondutor", "Condutor", input("oCondutor", "", 'maxlength="120"'), { obrig: true })}
                    ${campo("oCarta", "N.º da carta de condução", input("oCarta", "", 'maxlength="40"'), { obrig: true })}
                </div></div>
                <div class="op-grid">${campo("aObs", "Observações", `<textarea id="aObs" rows="2" maxlength="1000" placeholder="${livro ? "ex: Livro 3, folha 42" : ""}"></textarea>`, { largo: true })}</div>
                <div class="op-form-foot"><button type="button" class="op-btn op-btn-line" data-fechar-modal>Cancelar</button><button type="submit" class="op-btn op-btn-gold">${ic("check")}Registar licença</button></div>
            </form>`
        });
        ligarSeletores({ t: "aTransportador", v: "aVeiculo", tipo: "aTipo", r: "aRota", aviso: "aAvisoVeiculo", validade: "aValidade", ocasional: livro ? null : "aOcasional" }, { veiculo }, livro);
    }

    // Liga os campos transportador → viatura → tipo de licença → rota
    function ligarSeletores(ids, pre, livro) {
        const sT = $(ids.t), sV = $(ids.v), sTipo = $(ids.tipo), sR = $(ids.r);
        const encherVeiculos = () => {
            const tid = Number(sT.value);
            const lista = veiculos.filter((v) => v.transportador_id === tid);
            if (!tid) sV.innerHTML = '<option value="">Escolha primeiro o transportador</option>';
            else if (!lista.length) sV.innerHTML = '<option value="">Este transportador não tem viaturas registadas</option>';
            else sV.innerHTML = '<option value="">Escolha a viatura…</option>' + lista.map((v) => `<option value="${v.id}"${String(pre.veiculo) === String(v.id) ? " selected" : ""}>${esc(v.matricula)} · ${esc(tipoVeic(v.tipo))}${v.licenca_numero ? ` — já tem a licença ${esc(v.licenca_numero)}` : ""}</option>`).join("");
            encherTipos();
        };
        const encherTipos = () => {
            const v = veiculos.find((x) => x.id === Number(sV.value));
            // Os quatro tipos de licença aparecem sempre; os que não servem para a viatura escolhida ficam assinalados
            const antes = sTipo.value;
            sTipo.innerHTML = '<option value="">Escolha o tipo de licença…</option>' + TIPOS_LICENCA.map((t) => {
                const naoServe = v && !(VEICULOS_POR_LICENCA[t] || []).includes(v.tipo);
                return `<option value="${esc(t)}"${t === antes ? " selected" : ""}>${esc(t)} (${esc(VALIDADE[t])})${naoServe ? ` — não serve para ${esc(tipoVeic(v.tipo))}` : ""}</option>`;
            }).join("");
            if (!v) { encherRotas(); avisoVeiculo(null); return; }
            avisoVeiculo(v); encherRotas();
        };
        const encherRotas = () => {
            const tipo = sTipo.value;
            const vSel = veiculos.find((x) => x.id === Number(sV.value));
            const naoServe = tipo && vSel && !(VEICULOS_POR_LICENCA[tipo] || []).includes(vSel.tipo);
            if (ids.validade) $(ids.validade).innerHTML = naoServe ? `<span class="txt-bad">Esta licença não serve para ${esc(tipoVeic(vSel.tipo))}. Escolha outra viatura ou outro tipo.</span>` : tipo ? `Validade: ${VALIDADE[tipo]}.` : "";
            calcularValidadeForm();
            if (ids.ocasional) $(ids.ocasional).hidden = tipo !== "Transporte Ocasional";
            if (!tipo) { sR.innerHTML = '<option value="">Escolha primeiro o tipo de licença</option>'; return; }
            const lista = rotas.filter((r) => (livro || r.estado === "Ativa") && rotaAceita(r.tipo, tipo));
            sR.innerHTML = '<option value="">Escolha a rota…</option>' + lista.map((r) => {
                const cheia = !livro && r.limite_veiculos && r.veiculos_licenciados >= r.limite_veiculos;
                return `<option value="${r.id}"${cheia ? " disabled" : ""}>${esc(r.codigo)} · ${esc(r.origem)} – ${esc(r.destino)} (${r.veiculos_licenciados}${r.limite_veiculos ? `/${r.limite_veiculos}` : ""})${cheia ? " — no limite" : ""}${r.estado !== "Ativa" ? ` — ${r.estado}` : ""}</option>`;
            }).join("");
        };
        const avisoVeiculo = (v) => {
            const alvo = $(ids.aviso); if (!alvo) return;
            if (!v || livro) { alvo.innerHTML = ""; return; }
            const falta = [];
            if (!v.validade_inspecao) falta.push("a validade da inspecção"); else if (expirado(v.validade_inspecao)) falta.push(`a inspecção (venceu a ${fmtData(v.validade_inspecao)})`);
            if (!v.validade_seguro) falta.push("a validade do seguro"); else if (expirado(v.validade_seguro)) falta.push(`o seguro (venceu a ${fmtData(v.validade_seguro)})`);
            if (v.tipo === "Camiao" && !v.carga_liquida) falta.push("a carga líquida");
            alvo.innerHTML = falta.length ? `<div class="op-aviso warn">${ic("alert")}<div><strong>Complete a ficha da viatura ${esc(v.matricula)}</strong><small>Falta: ${esc(falta.join(", "))}.</small>
                <button type="button" class="op-linkbtn" data-editar-veiculo="${v.id}">Editar a viatura</button></div></div>` : "";
        };
        // «Válida até» calculada no ecrã (o servidor calcula de novo ao gravar)
        function calcularValidadeForm() {
            const alvo = $("aValidadeData"); if (!alvo || alvo.type === "date") return;
            const tipo = sTipo.value, em = $("aEmissao")?.value;
            if (!tipo) { alvo.value = "Escolha o tipo de licença"; return; }
            if (!em) { alvo.value = "Indique a data de emissão"; return; }
            const [a, m, d] = em.split("-").map(Number), dt = new Date(a, m - 1, d);
            if (tipo === "Transporte Ocasional") dt.setDate(dt.getDate() + 7);
            else { dt.setFullYear(dt.getFullYear() + (tipo === "Transporte de Cargas" ? 3 : 1)); if (dt.getMonth() !== m - 1) dt.setDate(0); }
            const iso = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
            alvo.value = fmtData(iso);
            const aj = $("aValidadeAjuda"); if (aj) aj.textContent = `Calculada pelo sistema: ${fmtData(em)} + ${VALIDADE[tipo]}.`;
        }
        $("aEmissao")?.addEventListener("change", calcularValidadeForm);
        sT.addEventListener("change", () => { pre = {}; encherVeiculos(); });
        sV.addEventListener("change", encherTipos);
        sTipo.addEventListener("change", encherRotas);
        encherVeiculos();
    }
    function rotaAceita(tipoRota, tipoLicenca) {
        const r = String(tipoRota || "Passageiros/Carga").toLowerCase();
        if (tipoLicenca === "Transporte Ocasional") return true;
        if (r === "passageiros") return tipoLicenca === "Transporte de Passageiros" || tipoLicenca === "Autorização de Trabalhadores";
        if (r === "carga") return tipoLicenca === "Transporte de Cargas";
        return true;
    }
    async function guardarLicenca(f) {
        const livro = !!f.dataset.livro;
        const corpo = {
            transportadorId: Number($("aTransportador").value), veiculoId: Number($("aVeiculo").value), tipoLicenca: $("aTipo").value, rotaId: Number($("aRota").value),
            dataEmissao: $("aEmissao").value || undefined, validade: livro ? ($("aValidadeData").value || undefined) : undefined, assinadaPor: $("aAssinada").value,
            estado: (f.querySelector('input[name="aEstado"]:checked') || {}).value, observacoes: $("aObs").value
        };
        if (!corpo.transportadorId || !corpo.veiculoId || !corpo.tipoLicenca || !corpo.rotaId) throw new ErroApi("Escolha o transportador, a viatura, o tipo de licença e a rota.");
        if (livro) { corpo.numeroOficial = $("aNumero").value.trim(); if (!corpo.numeroOficial || !corpo.dataEmissao) throw new ErroApi("Indique o número da licença e a data de emissão."); }
        else if (corpo.tipoLicenca === "Transporte Ocasional") corpo.ocasional = { finalidade: $("oFinalidade").value, participantes: $("oParticipantes").value, distrito: $("oDistrito").value, condutor: $("oCondutor").value, cartaConducao: $("oCarta").value };
        const r = await enviar(livro ? "licencas/existente" : "licencas", "POST", corpo);
        toast(r.mensagem || "Licença registada.", r.notificacao && r.notificacao.estado !== "ENVIADA" ? "aviso" : "sucesso");
        await carregarTudo();
        abrirLicenca(r.licencaId);
    }

    const EVENTOS = { AUTORIZADA: ["Autorizada (parecer do Chefe do DTS e despacho do Director)", "ok"], INDEFERIDA: ["Indeferida", "bad"], REGISTADA: ["Registada", "info"], REGISTO_LIVRO: ["Registada a partir dos livros", "info"], DISPONIVEL: ["Disponível para levantamento", "warn"], ENTREGUE: ["Entregue ao transportador", "ok"], ANULADA: ["Anulada", "bad"], RENOVADA: ["Substituída por renovação", "na"], EDITADA: ["Dados corrigidos", "info"] };
    const AVISOS = { EM_PREPARACAO: "Pedido em análise", INDEFERIDA: "Pedido indeferido", DISPONIVEL: "Licença disponível", EXPIRA: "Licença a expirar", EXPIRADA: "Licença expirada", ANULADA: "Licença anulada", RENOVADA: "Renovação" };
    const RESULTADO = { ENVIADA: ["Enviada", "ok"], FALHOU: ["Falhou", "bad"], SEM_CONTACTO: ["Sem e-mail — contactar por telefone", "warn"] };
    const badgeRes = (e) => { const [r, k] = RESULTADO[e] || [e, "na"]; return `<span class="op-badge ${k}">${esc(r)}</span>`; };

    async function abrirLicenca(id) {
        let l;
        try { l = await api(`licencas/${id}`); } catch (e) { toast(e.message, "erro"); return; }
        janela = { tipo: "licenca", id: Number(id) }; licencaAberta = l;
        const e = l.estado, vigente = VIGENTES.includes(e);
        const podeRenovar = podeCadastrar && l.tipo_licenca !== "Transporte Ocasional" && (e === "EXPIRADA" || (["ENTREGUE", "DISPONIVEL"].includes(e) && l.dias_para_expirar !== null && l.dias_para_expirar <= DIAS_RENOVACAO));
        const podeNotificar = podeCadastrar && (e === "DISPONIVEL" || e === "INDEFERIDA" || EM_APROVACAO.includes(e) || e === "AUTORIZADA" || e === "EXPIRADA" || e === "ANULADA" || (e === "ENTREGUE" && l.dias_para_expirar !== null && l.dias_para_expirar <= DIAS_RENOVACAO));
        const o = l.ocasional;
        const carga = l.tipo_veiculo === "Camiao" ? (l.carga_liquida ? `${l.carga_liquida} t` : "—") : (l.capacidade ? `${l.capacidade} lugares` : "—");
        const principal = [], secundarias = [], perigo = [];
        if (podeCadastrar && PASSO[e]) principal.push(btn(PASSO[e][4], `data-transitar="${PASSO[e][1]}"`, PASSO[e][2], PASSO[e][3]));
        if (podeCadastrar && e === "AUTORIZADA") secundarias.push(btn("Já foi entregue", 'data-transitar="ENTREGUE"', "op-btn-line", "check"));
        if (IMPRIMIVEIS.includes(e)) secundarias.push(btn("Baixar licença (PDF)", `data-pdf="${l.id}"`, "op-btn-line", "download"));
        if (podeNotificar) secundarias.push(btn("Notificar novamente", `data-notificar="${l.id}"`, "op-btn-line", "bell"));
        if (podeRenovar) secundarias.push(btn("Renovar", `data-renovar="${l.id}"`, "op-btn-line", "refresh"));
        if (podeCadastrar && !["RENOVADA", "ANULADA", "INDEFERIDA"].includes(l.estado)) secundarias.push(btn("Editar dados", `data-editar-licenca="${l.id}"`, "op-btn-line", "edit"));
        if (podeCadastrar && vigente) perigo.push(btn("Anular licença", 'data-transitar="ANULADA"', "op-btn-perigo", "x"));
        if (podeCadastrar && l.estado !== "RENOVADA") perigo.push(btn("Eliminar", `data-apagar-licenca="${l.id}"`, "op-btn-perigo", "trash"));
        const acoes = [...principal, ...secundarias];
        let aviso = "";
        if (e === "DISPONIVEL") aviso = `<div class="op-aviso warn">${ic("bell")}<div><strong>À espera de ser levantada</strong><small>Disponível desde ${esc(fmtHora(l.data_disponivel))}. Quando o transportador a levantar, clique em “Registar entrega”.</small></div></div>`;
        else if (EM_APROVACAO.includes(e)) {
            const atras = foraDoPrazo(l), h = l.horas_restantes;
            const prazo = h === null || h === undefined ? "" : atras ? ` Passaram ${horasTxt(h)} do prazo de ${PRAZO_HORAS} horas.` : ` Faltam ${horasTxt(h)} para o fim do prazo de ${PRAZO_HORAS} horas (${fmtHora(l.prazo_limite)}).`;
            aviso = `<div class="op-aviso ${atras ? "bad" : "info"}">${ic("clock")}<div><strong>Em análise: aguarda a aprovação</strong><small>Com o parecer do Chefe do DTS e o despacho do Director assinados, carregue em “Registar aprovação” (autorizada ou indeferida).${esc(prazo)}</small></div></div>`;
        }
        else if (e === "AUTORIZADA") aviso = `<div class="op-aviso warn">${ic("file")}<div><strong>Autorizada pelo Director</strong><small>Imprima a licença (PDF) e, quando estiver pronta, marque-a como disponível: o transportador recebe o aviso.</small></div></div>`;
        else if (e === "INDEFERIDA") aviso = `<div class="op-aviso bad">${ic("x")}<div><strong>Pedido indeferido</strong><small>Motivo: ${esc(l.parecer_texto || l.despacho_texto || l.parecer_chefe || "—")}. A viatura fica livre para um novo pedido.</small></div></div>`;
        else if (vigente && l.dias_para_expirar !== null && l.dias_para_expirar <= DIAS_RENOVACAO) aviso = `<div class="op-aviso warn">${ic("alert")}<div><strong>Termina em ${l.dias_para_expirar} dia(s)</strong><small>Já pode registar a renovação (mantém o mesmo número).</small></div></div>`;
        else if (e === "ANULADA" && l.parecer_texto) aviso = `<div class="op-aviso bad">${ic("x")}<div><strong>Licença anulada</strong><small>Motivo: ${esc(l.parecer_texto)}</small></div></div>`;
        const hist = (l.historico || []).map((h) => { const [r, k] = EVENTOS[h.decisao] || [h.decisao, "info"]; return `<li><span class="op-tl-dot ${k}"></span><div><strong>${esc(r)}</strong><small>${esc(h.utilizador || "Sistema")} · ${esc(fmtHora(h.criado_em))}</small>${h.parecer_texto ? `<p>${esc(h.parecer_texto)}</p>` : ""}</div></li>`; }).join("");
        const notif = (l.notificacoes || []).map((n) => `<tr><td><span class="op-mono">${esc(fmtHora(n.criado_em))}</span></td><td>${esc(AVISOS[n.tipo] || n.tipo)}</td><td>${esc(n.destino || "—")}</td><td>${badgeRes(n.estado)}</td></tr>`).join("");
        const abas = [["resumo", "Resumo"], ["pessoas", "Transportador"], ["viatura", "Viatura e rota"], ["acomp", "Acompanhamento"]];
        const painel = (k, conteudo) => `<section class="op-lic-panel" data-lic-panel="${k}"${k === "resumo" ? "" : " hidden"}>${conteudo}</section>`;
        abrirJanela({
            titulo: `Licença ${l.numero_oficial || l.referencia}`, largo: true,
            sub: `${l.tipo_licenca} · ${l.origem === "LIVRO" ? "registada a partir dos livros" : l.tipo_pedido === "PRORROGACAO" ? "renovação" : "licença inicial"}`,
            corpo: `<div class="op-lic-topo">${badge(e)}${l.validade && e !== "INDEFERIDA" ? `<span class="op-lic-val">${EM_APROVACAO.includes(e) ? "Validade prevista" : "Válida"} de <b>${esc(fmtData(l.data_emissao))}</b> a <b>${esc(fmtData(l.validade))}</b></span>` : ""}</div>
                ${aviso}${acoes.length ? `<div class="op-ficha-acoes">${acoes.join("")}</div>` : ""}
                <nav class="op-lic-tabs" role="tablist">${abas.map(([k, r], i) => `<button type="button" role="tab" class="op-lic-tab${i ? "" : " on"}" data-lic-tab="${k}">${r}</button>`).join("")}</nav>
                ${painel("resumo", `${l.origem === "LIVRO" ? "" : `<h4 class="op-sec-tit">${ic("shield")}Aprovação</h4>${dl([
                    ["Prazo (48 h)", l.prazo_limite ? esc(`${fmtHora(l.prazo_limite)}${l.prazo_cumprido === true ? " · decidido dentro do prazo" : l.prazo_cumprido === false ? " · decidido fora do prazo" : foraDoPrazo(l) ? " · ultrapassado" : ""}`) : ""],
                    ["Parecer do Chefe do DTS", l.parecer_em ? (l.parecer_chefe ? esc(l.parecer_chefe) : "Sem observações") : '<span class="op-val na">Por registar</span>'],
                    ["Despacho do Director", l.despacho_em ? `${esc(l.estado === "INDEFERIDA" ? "Indeferido" : "Autorizado")} · ${esc(fmtData(l.data_despacho))}${l.director_nome ? ` · ${esc(l.director_nome)}` : ""}${l.despacho_texto ? `<br><small>${esc(l.despacho_texto)}</small>` : ""}${l.despacho_por_nome ? `<br><small>registado por ${esc(l.despacho_por_nome)}</small>` : ""}` : '<span class="op-val na">Por registar</span>']])}`}
                    <h4 class="op-sec-tit">${ic("file")}Licença</h4>${dl([
                    ["N.º oficial", `<span class="op-ref op-lic-num">${esc(l.numero_oficial || "—")}</span>`], ["Tipo", esc(l.tipo_licenca)],
                    ["Assinada por", esc(l.director_nome || "")],
                    ["Entregue", l.data_entrega ? esc(`${fmtData(l.data_entrega)}${l.entregue_a ? ` · ${l.entregue_a}` : ""}`) : ""],
                    l.observacoes ? ["Observações", esc(l.observacoes)] : null])}`)}
                ${painel("pessoas", `<h4 class="op-sec-tit">${ic("users")}Titular</h4>${dl([
                    ["Transportador", `<button type="button" class="op-linkbtn" data-ficha="${l.transportador_id}">${esc(l.transportador_nome || "—")}</button>`],
                    ["NUIT", esc(l.transportador_nuit || "")],
                    ["Telefones", l.transportador_telefone ? `<div class="op-tels">${telHtml(l.transportador_telefone)}</div>` : ""],
                    ["E-mail (notificações)", l.transportador_email ? esc(l.transportador_email) : '<span class="txt-bad">Sem e-mail</span>']])}`)}
                ${painel("viatura", `<h4 class="op-sec-tit">${ic("truck")}Viatura e rota</h4>${dl([
                    ["Matrícula", `<span class="op-plate">${esc(l.matricula || "—")}</span>`],
                    ["Viatura", esc([tipoVeic(l.tipo_veiculo), l.marca, l.modelo].filter(Boolean).join(" · "))],
                    ["Lotação / carga", esc(carga)],
                    ["Rota", `<span class="op-code">${esc(l.rota_codigo || "")}</span> ${esc(rotaTxt(l))}`],
                    ["Inspecção", validade(l.validade_inspecao)], ["Seguro", validade(l.validade_seguro)]])}
                    ${o ? `<h4 class="op-sec-tit">${ic("map")}Viagem ocasional</h4>${dl([["Finalidade", esc(o.finalidade)], ["Participantes", esc(o.participantes)], ["Destino", esc(`${o.distrito}, ${o.provincia}`)], ["Condutor", esc(`${o.condutor} (carta ${o.cartaConducao})`)]])}` : ""}`)}
                ${painel("acomp", `<h4 class="op-sec-tit">${ic("bell")}Notificações ao transportador</h4>
                    ${notif ? `<div class="op-table-wrap"><table class="op-table op-table-mini"><thead><tr><th>Data</th><th>Aviso</th><th>Destino</th><th>Resultado</th></tr></thead><tbody>${notif}</tbody></table></div>` : '<p class="op-hint">Ainda não foi enviada nenhuma notificação.</p>'}
                    <h4 class="op-sec-tit">${ic("clock")}Histórico</h4>
                    ${hist ? `<ul class="op-timeline">${hist}</ul>` : '<p class="op-hint">Sem histórico.</p>'}
                    <h4 class="op-sec-tit">${ic("file")}Registo</h4>${dl([["Referência interna", esc(l.referencia)], ["Registada por", esc(`${l.registado_por_nome || "—"} · ${fmtData(l.data_pedido)}`)]])}`)}
                ${perigo.length ? `<div class="op-lic-perigo"><span>Outras acções</span>${perigo.join("")}</div>` : ""}`
        });
        // separadores: mostra só a secção escolhida (o conteúdo é recriado a cada abertura)
        $("modalCorpo").onclick = (ev) => {
            const t = ev.target.closest("[data-lic-tab]"); if (!t) return;
            document.querySelectorAll("#modalCorpo [data-lic-tab]").forEach((b) => b.classList.toggle("on", b === t));
            document.querySelectorAll("#modalCorpo [data-lic-panel]").forEach((p) => { p.hidden = p.dataset.licPanel !== t.dataset.licTab; });
        };
    }

    let licencaAberta = null;
    // Editar os dados de uma licença (correcções). O número só se edita nas licenças dos livros.
    async function formEditarLicenca(id) {
        let l = licencaAberta && licencaAberta.id === Number(id) ? licencaAberta : null;
        if (!l) { try { l = await api(`licencas/${id}`); } catch (e) { toast(e.message, "erro"); return; } }
        const compat = rotas.filter((r) => r.estado === "Ativa" || r.id === l.rota_id);
        const livro = l.origem === "LIVRO";
        abrirJanela({
            titulo: `Editar licença ${l.numero_oficial || l.referencia}`,
            sub: "Corrija os dados registados. Cada alteração fica no histórico da licença.",
            corpo: `<form id="fLicencaEd" data-id="${l.id}" novalidate>
                <div class="op-form-section"><h4>Licença</h4><div class="op-grid">
                    ${campo("eNumero", "N.º oficial", input("eNumero", l.numero_oficial, `maxlength="40" ${livro ? "" : "readonly"}`), { ajuda: livro ? "Como está no livro." : "Atribuído pelo sistema: não se altera." })}
                    ${campo("eRota", "Rota", `<select id="eRota">${opcoes(compat.map((r) => [r.id, `${r.codigo} · ${r.origem} – ${r.destino}`]), l.rota_id)}</select>`, { largo: true })}
                    ${campo("eEmissao", "Data de emissão", input("eEmissao", String(l.data_emissao || "").slice(0, 10), `type="date" max="${hoje()}"`))}
                    ${campo("eValidade", "Válida até", input("eValidade", String(l.validade || "").slice(0, 10), 'type="date"'))}
                    ${campo("eAssinada", "Assinada por", input("eAssinada", l.director_nome, 'maxlength="150" placeholder="ex: O Director Provincial"'))}
                    ${l.estado === "ENTREGUE" ? campo("eEntregueA", "Levantada por", input("eEntregueA", l.entregue_a, 'maxlength="150"')) + campo("eDataEntrega", "Data de entrega", input("eDataEntrega", String(l.data_entrega || "").slice(0, 10), 'type="date"')) : ""}
                    ${campo("eObs", "Observações", `<textarea id="eObs" rows="2" maxlength="1000">${esc(l.observacoes || "")}</textarea>`, { largo: true })}
                </div></div>
                <div class="op-form-foot"><button type="button" class="op-btn op-btn-line" data-fechar-modal>Cancelar</button><button type="submit" class="op-btn op-btn-gold">${ic("check")}Guardar alterações</button></div>
            </form>`
        });
    }
    async function guardarLicencaEd(f) {
        const id = f.dataset.id, l = licencaAberta && licencaAberta.id === Number(id) ? licencaAberta : {};
        const corpo = { rotaId: Number($("eRota").value), dataEmissao: $("eEmissao").value, validade: $("eValidade").value, assinadaPor: $("eAssinada").value, observacoes: $("eObs").value };
        if (l.origem === "LIVRO") corpo.numeroOficial = $("eNumero").value;
        if ($("eEntregueA")) { corpo.entregueA = $("eEntregueA").value; corpo.dataEntrega = $("eDataEntrega").value; }
        const r = await enviar(`licencas/${id}`, "PATCH", corpo);
        toast(r.mensagem || "Licença actualizada.");
        await carregarTudo();
        abrirLicenca(id);
    }
    async function apagarLicenca(id) {
        const l = licencas.find((x) => x.id === Number(id));
        await eliminar(`licencas/${id}`, { titulo: "Eliminar licença", texto: `Eliminar a licença ${l ? l.numero_oficial || l.referencia : ""}${l && l.matricula ? ` (${l.matricula})` : ""}? O histórico e as notificações desta licença também são apagados. Para retirar uma licença válida de circulação, prefira “Anular”.`, depois: async () => { if (!$("modal").hidden) fecharJanela(); await carregarTudo(); } });
    }

    async function transitar(id, estado, { reabrir = true } = {}) {
        if (!id) return;
        if (estado === "APROVACAO") { formDecisao(id, { reabrir }); return; }
        const corpo = { estado };
        if (estado === "ANULADA") {
            const m = await pedirTexto({ titulo: "Anular a licença", texto: "A viatura deixa de estar autorizada na rota. O motivo fica no histórico e é comunicado ao transportador.", rotulo: "Motivo da anulação", botao: "Anular licença" });
            if (m === null) return; corpo.motivo = m;
        }
        if (estado === "ENTREGUE") { formEntrega(id, { reabrir }); return; }
        if (estado === "DISPONIVEL" && !(await confirmar("Marcar a licença como disponível para levantamento? O transportador é notificado agora."))) return;
        try {
            const r = await enviar(`licencas/${id}/estado`, "PATCH", corpo);
            toast(r.mensagem || "Licença actualizada.", r.notificacao && r.notificacao.estado !== "ENVIADA" ? "aviso" : "sucesso");
            await carregarTudo();
            if (reabrir) abrirLicenca(id);
        } catch (e) { toast(e.message, "erro"); }
    }
    // Aprovação num só passo: parecer do Chefe do DTS (1.ª instância) e despacho do Director Provincial (última instância),
    // registados pelo funcionário a partir dos documentos assinados
    async function formDecisao(id, { reabrir = true } = {}) {
        let l = licencas.find((x) => x.id === Number(id));
        try { l = await api(`licencas/${id}`); } catch (_) { /* usa a lista */ }
        if (!l) return;
        abrirJanela({
            titulo: `Registar aprovação — ${l.numero_oficial || l.referencia}`,
            sub: `${l.transportador_nome || ""} · ${l.matricula || ""} · ${CURTO_LICENCA[l.tipo_licenca] || l.tipo_licenca}${l.horas_restantes !== null && l.horas_restantes !== undefined ? ` · ${l.horas_restantes < 0 ? `atrasada ${horasTxt(l.horas_restantes)}` : `faltam ${horasTxt(l.horas_restantes)} do prazo`}` : ""}`,
            corpo: `<form id="fDecisao" data-id="${l.id}" data-reabrir="${reabrir ? 1 : ""}" novalidate>
                <div class="op-form-section"><h4>Decisão do Director</h4>
                    <div class="op-escolha">
                        <label><input type="radio" name="dDecisao" value="AUTORIZADA" checked><span><strong>Autorizada</strong><small>A licença pode ser impressa e entregue.</small></span></label>
                        <label><input type="radio" name="dDecisao" value="INDEFERIDA"><span><strong>Indeferida</strong><small>O transportador é avisado com o motivo.</small></span></label>
                    </div>
                    <div class="op-grid">
                        ${campo("dParecer", "Parecer do Chefe do DTS", `<textarea id="dParecer" rows="2" maxlength="1000" placeholder="ex: Documentação conforme. Parecer favorável."></textarea>`, { largo: true })}
                        ${campo("dData", "Data do despacho", input("dData", hoje(), `type="date" max="${hoje()}"`))}
                        ${campo("dDirector", "Director Provincial", input("dDirector", l.director_nome || "", 'maxlength="150" placeholder="nome de quem assinou"'))}
                        ${campo("dTexto", "Despacho / motivo", `<textarea id="dTexto" rows="2" maxlength="1000" placeholder="Obrigatório se for indeferida (o motivo é enviado ao transportador)."></textarea>`, { largo: true })}
                    </div>
                </div>
                <div class="op-form-foot"><button type="button" class="op-btn op-btn-line" data-fechar-modal>Cancelar</button><button type="submit" class="op-btn op-btn-gold">${ic("check")}Registar aprovação</button></div>
            </form>`
        });
    }
    async function guardarDecisao(f) {
        const novo = (f.querySelector('input[name="dDecisao"]:checked') || {}).value, texto = $("dTexto").value.trim();
        const corpo = { estado: novo, parecer: $("dParecer").value.trim(), dataDespacho: $("dData").value, director: $("dDirector").value };
        if (novo === "INDEFERIDA") { if (texto.length < 5) throw new ErroApi("Escreva o motivo do indeferimento (mínimo 5 caracteres): é comunicado ao transportador."); corpo.motivo = texto; }
        else corpo.despacho = texto;
        if (novo === "INDEFERIDA" && !(await confirmar("Registar o indeferimento? O transportador é avisado e a viatura fica livre para um novo pedido."))) return;
        const r = await enviar(`licencas/${f.dataset.id}/estado`, "PATCH", corpo);
        toast(r.mensagem || "Aprovação registada.", r.notificacao && r.notificacao.estado !== "ENVIADA" ? "aviso" : "sucesso");
        await carregarTudo();
        if (f.dataset.reabrir) abrirLicenca(f.dataset.id); else fecharJanela();
    }
    // Entrega da licença: regista quem levantou e em que data
    async function formEntrega(id, { reabrir = true } = {}) {
        let l = licencas.find((x) => x.id === Number(id));
        try { l = await api(`licencas/${id}`); } catch (_) { /* usa a lista */ }
        if (!l) return;
        abrirJanela({
            titulo: `Registar entrega — ${l.numero_oficial || l.referencia}`,
            sub: `${l.transportador_nome || ""} · ${l.matricula || ""}. Indique quem levantou a licença.`,
            corpo: `<form id="fEntrega" data-id="${l.id}" data-reabrir="${reabrir ? 1 : ""}" novalidate>
                <div class="op-form-section"><h4>Entrega</h4><div class="op-grid">
                    ${campo("eQuem", "Nome de quem levantou", input("eQuem", "", 'maxlength="150" placeholder="o próprio ou o representante"'))}
                    ${campo("eDataEnt", "Data da entrega", input("eDataEnt", hoje(), `type="date" max="${hoje()}"`))}
                </div></div>
                <div class="op-form-foot"><button type="button" class="op-btn op-btn-line" data-fechar-modal>Cancelar</button><button type="submit" class="op-btn op-btn-ok">${ic("check")}Confirmar entrega</button></div>
            </form>`
        });
    }
    async function guardarEntrega(f) {
        const corpo = { estado: "ENTREGUE", entregueA: $("eQuem").value, dataEntrega: $("eDataEnt").value };
        const r = await enviar(`licencas/${f.dataset.id}/estado`, "PATCH", corpo);
        toast(r.mensagem || "Licença entregue.");
        await carregarTudo();
        if (f.dataset.reabrir) abrirLicenca(f.dataset.id); else fecharJanela();
    }
    async function notificarNovamente(id) {
        try { const r = await enviar(`licencas/${id}/notificar`, "POST", {}); toast(r.mensagem); }
        catch (e) { toast(e.message, "aviso"); }
        await carregarNotificacoes();
        if (janela?.tipo === "licenca" && janela.id === Number(id)) abrirLicenca(id);
    }
    async function renovar(id) {
        if (!(await confirmar("Registar a renovação desta licença? Mantém o mesmo número; a nova validade conta a partir do fim da actual."))) return;
        try { const r = await enviar(`licencas/${id}/renovar`, "POST", {}); toast(r.mensagem || "Renovação registada."); await carregarTudo(); abrirLicenca(r.licencaId); }
        catch (e) { toast(e.message, "erro"); }
    }
    // Descarrega um ficheiro do servidor (PDF ou cópia) com a sessão do utilizador
    async function descarregarDe(caminho, nome, botao, msg) {
        if (botao) { botao.disabled = true; botao.classList.add("is-a-gerar"); }
        try {
            const res = await fetch(`${API}/${caminho}`, { headers: { Authorization: `Bearer ${token()}` } });
            if (!res.ok) { const j = await res.json().catch(() => ({})); throw new ErroApi(res.status === 404 && !j.mensagem ? "Função ainda não disponível no servidor: substitua os ficheiros do Backend e reinicie (npm start)." : j.mensagem || "Não foi possível descarregar."); }
            const url = URL.createObjectURL(await res.blob());
            const a = document.createElement("a"); a.href = url; a.download = nome;
            document.body.appendChild(a); a.click(); a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 60000);
            if (msg) toast(msg);
            return true;
        } catch (e) { toast(e instanceof ErroApi ? e.message : "Sem ligação ao servidor.", "erro"); return false; }
        finally { if (botao) { botao.disabled = false; botao.classList.remove("is-a-gerar"); } }
    }
    function baixarFicha(id, botao) {
        const t = transportadores.find((x) => x.id === Number(id));
        const nome = (t ? t.nome : "transportador").normalize("NFD").replace(/[^\w]+/g, "_").replace(/^_|_$/g, "");
        descarregarDe(`relatorios/ficha/${id}`, `Ficha_${nome}.pdf`, botao, "Ficha do transportador descarregada.");
    }
    // Relatórios em PDF (gerados no servidor)
    async function baixarRelatorio(tipo, botao, extra = {}) {
        if (botao && botao.dataset.relPeriodo) {
            const de = $("relDe") && $("relDe").value, ate = $("relAte") && $("relAte").value;
            if (de) extra.de = de; if (ate) extra.ate = ate;
            if (de && ate && de > ate) { toast("A data «De» tem de ser anterior à data «Até».", "aviso"); return; }
        }
        const qs = new URLSearchParams({ tipo, ...extra });
        if (botao) { botao.disabled = true; botao.classList.add("is-a-gerar"); }
        try {
            const res = await fetch(`${API}/relatorios/pdf?${qs}`, { headers: { Authorization: `Bearer ${token()}` } });
            if (!res.ok) {
                const j = await res.json().catch(() => ({}));
                throw new ErroApi(res.status === 404 ? "O servidor ainda não tem os relatórios em PDF: substitua os ficheiros da pasta Backend e reinicie o servidor (npm start)." : j.mensagem || "Não foi possível gerar o relatório.");
            }
            const url = URL.createObjectURL(await res.blob());
            const a = document.createElement("a");
            a.href = url; a.download = `SIGETRAN_${tipo}${extra.estado ? `_${extra.estado}` : ""}_${hoje()}.pdf`;
            document.body.appendChild(a); a.click(); a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 60000);
            toast("Relatório em PDF descarregado.");
        } catch (e) { toast(e instanceof ErroApi ? e.message : "Sem ligação ao servidor.", "erro"); }
        finally { if (botao) { botao.disabled = false; botao.classList.remove("is-a-gerar"); } }
    }
    async function baixarPdf(id) {
        try {
            const res = await fetch(`${API}/licencas/${id}/pdf`, { headers: { Authorization: `Bearer ${token()}` } });
            if (!res.ok) { const j = await res.json().catch(() => ({})); throw new ErroApi(j.mensagem || "Não foi possível gerar o PDF."); }
            const url = URL.createObjectURL(await res.blob());
            const l = licencas.find((x) => x.id === Number(id));
            const a = document.createElement("a");
            a.href = url; a.download = `licenca-${String(l?.numero_oficial || l?.referencia || id).replace(/[^\w.-]+/g, "-")}.pdf`;
            document.body.appendChild(a); a.click(); a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 60000);
        } catch (e) { toast(e instanceof ErroApi ? e.message : "Sem ligação ao servidor.", "erro"); }
    }

    /* ======================= Rotas ======================= */
    const TOM_VIAS = { Boa: "green", "Razoável": "amber", Degradada: "red" };
    const TOM_SEG = { Segura: "green", "Atenção": "amber", Risco: "red" };
    function renderRotas() {
        const t = semAcentos($("buscaRotas").value.trim()), e = $("filtroEstadoR").value;
        const lista = rotas.filter((r) => contem(t, r.codigo, r.origem, r.destino) && (!e || r.estado === e));
        $("sumRotas").innerHTML = sumario([
            ["Rotas", rotas.length, "brown", "map"], ["Activas", rotas.filter((r) => r.estado === "Ativa").length, "green", "check-circle"],
            ["Veículos licenciados", rotas.reduce((s, r) => s + r.veiculos_licenciados, 0), "violet", "truck"],
            ["Rotas no limite", rotas.filter((r) => r.limite_veiculos && r.veiculos_licenciados >= r.limite_veiculos).length, "amber", "alert"]
        ]);
        contagem("cntRotas", lista.length, rotas.length);
        $("listaRotas").innerHTML = lista.length ? lista.map((r) => {
            const ativa = r.estado === "Ativa";
            const ocup = r.limite_veiculos ? Math.min(100, Math.round((r.veiculos_licenciados / r.limite_veiculos) * 100)) : null;
            const cond = [r.estado_vias && `Vias: ${r.estado_vias}`, r.fluxo_passageiros && `Fluxo: ${r.fluxo_passageiros}`, r.seguranca && `Segurança: ${r.seguranca}`, r.requer_transporte_maritimo && "Travessia marítima"].filter(Boolean);
            return `<tr>
                <td><span class="op-code">${esc(r.codigo)}</span></td>
                <td class="td-percurso"><strong>${esc(r.origem)} – ${esc(r.destino)}</strong>${r.trecho_registado ? `<small class="op-sub-ref">${esc(r.trecho_registado)}</small>` : ""}</td>
                <td>${r.distancia ? `${String(r.distancia).replace(".", ",")} km` : '<span class="op-val na">—</span>'}</td>
                <td>${esc(r.tipo)}</td>
                <td>${cond.length ? `<small class="op-sub-ref" style="margin:0">${esc(cond.join(" · "))}</small>` : '<span class="op-val na">—</span>'}</td>
                <td><b>${r.veiculos_licenciados}</b>${r.limite_veiculos ? ` / ${r.limite_veiculos}` : ""}${ocup !== null ? `<span class="op-bar slim" style="max-width:120px"><i class="${ocup >= 100 ? "bad" : ocup >= 80 ? "warn" : "ok"}" style="width:${ocup}%"></i></span>` : '<small class="op-sub-ref">sem limite</small>'}${r.pedidos_pendentes ? `<small class="op-sub-ref">${r.pedidos_pendentes} em análise</small>` : ""}</td>
                <td><span class="op-badge ${ativa ? "ok" : r.estado === "Pendente" ? "warn" : "na"}">${esc(ativa ? "Activa" : r.estado === "Inativa" ? "Inactiva" : r.estado)}</span></td>
                <td class="td-acoes">${acoes(acao("truck", "Viaturas licenciadas nesta rota", `data-rota-veiculos="${r.id}"`), podeCadastrar && acao("edit", "Editar", `data-editar-rota="${r.id}"`),
                    podeCadastrar && acao(ativa ? "ban" : "check", ativa ? "Desactivar" : "Activar", `data-rota-estado="${r.id}" data-novo="${ativa ? "Inativa" : "Ativa"}"`, ativa ? "" : "ok"),
                    podeCadastrar && acao("trash", "Eliminar", `data-apagar-rota="${r.id}"`, "perigo"))}</td></tr>`;
        }).join("") : vazio(8, rotas.length ? "Nenhuma rota corresponde à pesquisa." : "Sem rotas registadas.");
    }
    function proximoCodigo() {
        const n = rotas.map((r) => Number((/^R-?(\d+)$/i.exec(r.codigo) || [])[1] || 0)).reduce((a, b) => Math.max(a, b), 0);
        return `R-${String(n + 1).padStart(2, "0")}`;
    }
    function formRota(r = {}) {
        const ed = !!r.id;
        abrirJanela({
            titulo: ed ? `Editar rota ${r.codigo}` : "Nova rota",
            sub: "As condições da rota (vias, fluxo e segurança) ficam registadas para orientar a atribuição.",
            corpo: `<form id="fRota" data-id="${r.id || ""}" novalidate>
                <div class="op-form-section"><h4>Percurso</h4><div class="op-grid">
                    ${campo("rCodigo", "Código", input("rCodigo", r.codigo || proximoCodigo(), 'required maxlength="20"'), { obrig: true })}
                    ${campo("rOrigem", "Origem", input("rOrigem", r.origem, 'required maxlength="100" placeholder="ex: Pemba"'), { obrig: true })}
                    ${campo("rDestino", "Destino", input("rDestino", r.destino, 'required maxlength="100" placeholder="ex: Montepuez"'), { obrig: true })}
                    ${campo("rDistancia", "Distância (km)", input("rDistancia", r.distancia, 'type="number" min="0.1" step="0.1"'))}
                    ${campo("rTipo", "Tipo de transporte", `<select id="rTipo">${opcoes(["Passageiros", "Carga", "Misto", "Passageiros/Carga"], r.tipo || "Passageiros/Carga")}</select>`)}
                    ${campo("rEstado", "Estado", `<select id="rEstado">${opcoes([["Ativa", "Activa"], ["Inativa", "Inactiva"], ["Pendente", "Pendente"]], r.estado || "Ativa")}</select>`)}
                    ${campo("rLimite", "Limite de veículos", input("rLimite", r.limite_veiculos, 'type="number" min="1" placeholder="sem limite"'), { ajuda: "Opcional. Impede novas licenças quando a rota está cheia." })}
                    ${campo("rTrecho", "Trecho registado", input("rTrecho", r.trecho_registado, 'maxlength="255" placeholder="ex: via N1 – N14"'), { largo: true })}
                </div></div>
                <div class="op-form-section"><h4>Condições</h4><div class="op-grid">
                    ${campo("rVias", "Estado das vias", `<select id="rVias">${opcoes([["Boa", "Boa"], ["Razoável", "Razoável"], ["Degradada", "Degradada"]], r.estado_vias, "—")}</select>`)}
                    ${campo("rFluxo", "Fluxo de passageiros", `<select id="rFluxo">${opcoes(["Baixo", "Médio", "Alto"], r.fluxo_passageiros, "—")}</select>`)}
                    ${campo("rSeg", "Segurança", `<select id="rSeg">${opcoes([["Segura", "Segura"], ["Atenção", "Atenção"], ["Risco", "Risco"]], r.seguranca, "—")}</select>`)}
                    <div class="op-field op-field-check"><label><input type="checkbox" id="rMaritimo"${r.requer_transporte_maritimo ? " checked" : ""}> Inclui travessia marítima</label></div>
                    ${campo("rObs", "Observações", `<textarea id="rObs" rows="2" maxlength="1000">${esc(r.observacoes_ine || "")}</textarea>`, { largo: true })}
                </div></div>
                <div class="op-form-foot"><button type="button" class="op-btn op-btn-line" data-fechar-modal>Cancelar</button><button type="submit" class="op-btn op-btn-gold">${ic("check")}${ed ? "Guardar alterações" : "Criar rota"}</button></div>
            </form>`
        });
    }
    async function guardarRota(f) {
        const id = f.dataset.id;
        const corpo = {
            codigo: $("rCodigo").value, origem: $("rOrigem").value, destino: $("rDestino").value, distancia: $("rDistancia").value, tipo: $("rTipo").value,
            estado: $("rEstado").value, limiteVeiculos: $("rLimite").value, trechoRegistado: $("rTrecho").value, estadoVias: $("rVias").value,
            fluxoPassageiros: $("rFluxo").value, seguranca: $("rSeg").value, maritimo: $("rMaritimo").checked, observacoes: $("rObs").value
        };
        const r = id ? await enviar(`rotas/${id}`, "PATCH", corpo) : await enviar("rotas", "POST", corpo);
        toast(r.mensagem || "Rota guardada."); fecharJanela(); carregarTudo();
    }
    async function alterarEstadoRota(id, estado) {
        if (estado === "Inativa" && !(await confirmar("Desactivar a rota? Deixa de aceitar novas licenças; as licenças válidas mantêm-se até expirarem."))) return;
        try { const r = await enviar(`rotas/${id}`, "PATCH", { estado }); toast(r.mensagem || "Rota actualizada."); carregarTudo(); }
        catch (e) { toast(e.message, "erro"); }
    }
    async function apagarRota(id) {
        const r = rotas.find((x) => x.id === Number(id));
        await eliminar(`rotas/${id}`, { titulo: "Eliminar rota", texto: `Eliminar a rota ${r ? `${r.codigo} (${r.origem} – ${r.destino})` : ""}? Se só quer deixar de a usar, prefira “Desactivar”.`, depois: carregarTudo });
    }
    async function veiculosDaRota(id) {
        const r = rotas.find((x) => x.id === Number(id));
        let lista;
        try { lista = await api(`rotas/${id}/veiculos`); } catch (e) { toast(e.message, "erro"); return; }
        abrirJanela({
            titulo: `${r.codigo} · ${r.origem} – ${r.destino}`, largo: true,
            sub: `${lista.length} veículo(s) com licença válida nesta rota${r.limite_veiculos ? ` (limite: ${r.limite_veiculos})` : ""}.`,
            corpo: lista.length ? `<div class="op-table-wrap"><table class="op-table op-table-mini"><thead><tr><th>Matrícula</th><th>Transportador</th><th>Licença</th><th>Tipo</th><th>Validade</th><th></th></tr></thead><tbody>
                ${lista.map((v) => `<tr><td><span class="op-plate">${esc(v.matricula || "—")}</span><small class="op-sub-ref">${esc(tipoVeic(v.tipo_veiculo))}${v.capacidade ? ` · ${v.capacidade} lugares` : ""}</small></td>
                <td><button type="button" class="op-linkbtn" data-ficha="${v.transportador_id}">${esc(v.transportador_nome || "—")}</button></td>
                <td><span class="op-ref">${esc(v.numero_oficial || "—")}</span></td><td>${esc(CURTO_LICENCA[v.tipo_licenca] || v.tipo_licenca)}</td><td>${validade(v.validade)}</td>
                <td class="td-acoes">${btn("Ver", `data-ver-licenca="${v.licenca_id}"`)}</td></tr>`).join("")}</tbody></table></div>` : '<p class="op-empty">Nenhum veículo com licença válida nesta rota.</p>'
        });
    }

    function descarregar(nome, conteudo, tipo = "text/csv;charset=utf-8") {
        const url = URL.createObjectURL(new Blob(["﻿" + conteudo], { type: tipo }));
        const a = document.createElement("a"); a.href = url; a.download = nome; document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
    }
    const celulaCsv = (v) => { const s = String(v ?? ""); return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    function exportarLicencas() {
        const cab = ["N.º oficial", "Referência", "Estado", "Tipo de licença", "Tipo de pedido", "Origem", "Transportador", "NUIT", "Matrícula", "Tipo de veículo", "Rota", "Data de emissão", "Válida até"];
        const linhas = licencas.map((l) => [l.numero_oficial, l.referencia, (ESTADOS[l.estado] || {}).rotulo || l.estado, l.tipo_licenca, l.tipo_pedido === "PRORROGACAO" ? "Renovação" : "Inicial", l.origem === "LIVRO" ? "Livro" : "Sistema",
            l.transportador_nome, l.transportador_nuit, l.matricula, tipoVeic(l.tipo_veiculo), `${l.rota_codigo || ""} ${rotaTxt(l)}`.trim(), fmtData(l.data_emissao), fmtData(l.validade)]);
        descarregar(`licencas-sigetran-${hoje()}.csv`, [cab, ...linhas].map((l) => l.map((v) => celulaCsv(v === "—" ? "" : v)).join(";")).join("\r\n"));
    }

    /* ======================= Relatórios ======================= */
    function barras(obj, rotulo = (k) => k, classe = () => "info") {
        const pares = Object.entries(obj || {}).sort((a, b) => b[1] - a[1]);
        if (!pares.length) return '<p class="op-empty">Sem dados.</p>';
        const max = Math.max(1, ...pares.map((p) => p[1]));
        return pares.map(([k, v]) => `<div class="op-bar-row"><span>${esc(rotulo(k))}</span><span class="op-bar"><i class="${classe(k)}" style="width:${(v / max) * 100}%"></i></span><b>${v}</b></div>`).join("");
    }
    function renderRelatorios() {
        const alvo = $("relatoriosCorpo");
        if (!stats) { alvo.innerHTML = '<p class="op-empty">Sem dados.</p>'; return; }
        const s = stats;
        const topRotas = s.topRotas.length ? s.topRotas.map((r, i) => `<li><span class="op-rank">${i + 1}</span><div class="op-cell-main"><strong>${esc(r.rota)}</strong><small>${esc(r.codigo)}${r.limite ? ` · limite ${r.limite}` : ""}</small><span class="op-bar slim"><i class="${r.limite && r.total >= r.limite ? "bad" : "info"}" style="width:${(r.total / Math.max(1, r.limite || s.topRotas[0].total)) * 100}%"></i></span></div><b>${r.total}</b></li>`).join("") : '<li class="op-empty-li">Sem licenças válidas.</li>';
        const expL = s.licencasAExpirar.length ? s.licencasAExpirar.map((l) => `<li><span class="op-plate">${esc(l.matricula || "—")}</span><div class="op-cell-main"><strong>${esc(l.numero_oficial || l.referencia)} · ${esc(l.transportador_nome || "—")}</strong><small>${esc(CURTO_LICENCA[l.tipo_licenca] || l.tipo_licenca)} · até ${esc(fmtData(l.validade))} (${l.dias} dia(s))</small></div><button type="button" class="op-linkbtn" data-ver-licenca="${l.id}">Ver</button></li>`).join("") : '<li class="op-empty-li">Nenhuma licença termina nos próximos 30 dias.</li>';
        const docs = s.veiculosDocumentos.length ? s.veiculosDocumentos.map((v) => `<li><span class="op-plate">${esc(v.matricula)}</span><div class="op-cell-main"><strong>${esc(v.transportador_nome || "—")}</strong><small>Inspecção ${esc(fmtData(v.validade_inspecao))}${v.inspecao_vencida ? " (vencida)" : ""} · Seguro ${esc(fmtData(v.validade_seguro))}${v.seguro_vencido ? " (vencido)" : ""}</small></div></li>`).join("") : '<li class="op-empty-li">Nenhum veículo com documentos a expirar.</li>';
        const pm = s.porMes || [], maxM = Math.max(1, ...pm.map((m) => m.emitidas + m.renovadas)), mesAt = new Date().getMonth();
        const grafMes = pm.length ? `<section class="op-card op-rep-full"><div class="op-card-head"><div><h3>${ic("chart")}Licenças por mês — ${s.ano}</h3><p>Emitidas e renovadas em cada mês.</p></div></div>
            <div class="op-meses">${pm.map((m, i) => `<div class="op-mes${i === mesAt ? " atual" : ""}" title="${esc(`${m.nome}: ${m.emitidas} emitida(s), ${m.renovadas} renovada(s), ${m.anuladas} anulada(s)`)}">
                <b>${m.emitidas + m.renovadas || ""}</b><span class="barra"><i class="ren" style="height:${(m.renovadas / maxM) * 100}%"></i><i class="emi" style="height:${(m.emitidas / maxM) * 100}%"></i></span><small>${esc(m.nome.slice(0, 3))}</small></div>`).join("")}</div>
            <div class="op-legenda"><span><i class="emi"></i>Emitidas</span><span><i class="ren"></i>Renovadas</span></div></section>` : "";
        alvo.innerHTML = `
            <div class="op-rep-cabecalho"><strong>DPTC Cabo Delgado · SIGETRAN</strong><span>Relatório de ${esc(new Date().toLocaleDateString("pt-PT", { day: "numeric", month: "long", year: "numeric" }))}</span></div>
            <div class="op-sumario">${sumario([
                ["Transportadores", s.transportadores, "brown", "users"], ["Veículos", s.veiculos, "green", "truck"],
                ["Licenças entregues", s.entregues, "violet", "shield"], ["Rotas activas", `${s.rotasAtivas}/${s.rotas}`, "amber", "map"],
                ["Em análise", s.emPreparacao || 0, "brown", "clock"], ["Fora do prazo de 48 h", s.foraPrazo || 0, s.foraPrazo ? "red" : "green", "alert"]
            ])}</div>
            ${grafMes}
            <div class="op-rep-grid">
                <section class="op-card"><div class="op-card-head"><div><h3>${ic("chart")}Licenças por estado</h3><p>Todas as licenças registadas (${s.licencasTotal}).</p></div></div>${barras(s.licencasPorEstado, (k) => (ESTADOS[k] || {}).rotulo || k, (k) => (ESTADOS[k] || {}).classe || "info")}</section>
                <section class="op-card"><div class="op-card-head"><div><h3>${ic("file")}Licenças activas por tipo</h3><p>Em aprovação, autorizadas, por levantar e entregues.</p></div></div>${barras(s.licencasPorTipo, (k) => CURTO_LICENCA[k] || k)}</section>
                <section class="op-card"><div class="op-card-head"><div><h3>${ic("map")}Licenças válidas por distrito</h3><p>Distrito do transportador.</p></div></div>${barras(s.licencasPorDistrito)}</section>
                <section class="op-card"><div class="op-card-head"><div><h3>${ic("users")}Transportadores por distrito</h3><p>Cadastro da DPTC.</p></div></div>${barras(s.transportadoresPorDistrito)}</section>
                <section class="op-card"><div class="op-card-head"><div><h3>${ic("truck")}Ocupação das rotas</h3><p>Veículos com licença válida por rota.</p></div></div><ul class="op-ranking">${topRotas}</ul></section>
                <section class="op-card"><div class="op-card-head"><div><h3>${ic("clock")}Licenças a expirar</h3><p>Terminam nos próximos 30 dias.</p></div></div><ul class="op-ranking plain">${expL}</ul></section>
            </div>

            <section class="op-card op-rep-full"><div class="op-card-head"><div><h3>${ic("alert")}Veículos com inspecção ou seguro a rever</h3><p>Expirados ou a expirar em 30 dias.</p></div></div><ul class="op-ranking plain op-ranking-col">${docs}</ul></section>`;
    }

    /* ======================= Consulta rápida ======================= */
    // Encontra transportadores (nome, NUIT, dossier, telefone) e viaturas (matrícula) e mostra a rota de cada viatura
    const normMat = (m) => String(m || "").toUpperCase().replace(/[\s-]/g, "");
    function licencaDoVeiculo(vid) {
        const ls = licencas.filter((l) => l.veiculo_id === vid);
        return ls.find((l) => VIGENTES.includes(l.estado)) ||  ls[0] || null;
    }
    function renderConsulta() {
        const alvo = $("resultadosConsulta"); if (!alvo) return;
        const bruto = $("buscaConsulta").value.trim(), t = semAcentos(bruto), m = normMat(bruto);
        if (t.length < 2) {
            alvo.innerHTML = `<div class="op-consulta-vazia">${ic("search")}<strong>Quem tem que rota?</strong><span>${transportadores.length} transportadores, ${veiculos.length} viaturas e ${licencas.filter((l) => VIGENTES.includes(l.estado)).length} licenças válidas na base de dados.</span></div>`;
            return;
        }
        const porVeiculo = new Set(veiculos.filter((v) => m.length >= 3 && normMat(v.matricula).includes(m)).map((v) => v.transportador_id));
        const achados = transportadores.filter((x) => porVeiculo.has(x.id) || contem(t, x.nome, x.nuit, x.numero_processo, x.telefone)).slice(0, 20);
        if (!achados.length) { alvo.innerHTML = `<p class="op-empty">Nada encontrado para “${esc(bruto)}”. Verifique a matrícula ou o nome.</p>`; return; }
        alvo.innerHTML = achados.map((x) => {
            const frota = veiculos.filter((v) => v.transportador_id === x.id);
            const linhas = frota.map((v) => {
                const l = licencaDoVeiculo(v.id), destaque = m.length >= 3 && normMat(v.matricula).includes(m);
                const rota = l ? `<span class="op-code">${esc(l.rota_codigo || "—")}</span> <b>${esc(rotaTxt(l))}</b>` : '<span class="op-val na">Sem rota atribuída</span>';
                return `<tr class="${destaque ? "op-linha-destaque" : ""}">
                    <td><span class="op-plate">${esc(v.matricula)}</span></td>
                    <td>${esc(tipoVeic(v.tipo))}<small class="op-sub-ref">${esc([v.marca, v.modelo].filter(Boolean).join(" ") || "—")}</small></td>
                    <td>${v.tipo === "Camiao" ? (v.carga_liquida ? `${v.carga_liquida} t` : "—") : (v.capacidade ? `${v.capacidade} lugares` : "—")}</td>
                    <td>${rota}</td>
                    <td>${l ? `${badge(l.estado)}${l.numero_oficial ? `<small class="op-sub-ref">${esc(l.numero_oficial)}${l.validade ? ` · até ${esc(fmtData(l.validade))}` : ""}</small>` : ""}` : "—"}</td>
                    <td class="td-acoes">${l ? btn("Licença", `data-ver-licenca="${l.id}"`) : ""}</td></tr>`;
            }).join("");
            return `<article class="op-card op-consulta">
                <div class="op-consulta-cab">${pessoa(x.nome, [x.nuit ? `NUIT ${esc(x.nuit)}` : "", x.numero_processo ? `Dossier ${esc(x.numero_processo)}` : "", esc(x.distrito || "")].filter(Boolean).join(" · "))}
                    <div class="op-consulta-dados">${x.telefone ? `<span>${ic("bell")}${esc(telTexto(x.telefone))}</span>` : ""}<span class="op-badge ${x.estado === "ATIVO" ? "ok" : "na"}">${x.estado === "ATIVO" ? "Activo" : "Inactivo"}</span>${btn("Ficha completa", `data-ficha="${x.id}"`)}</div></div>
                ${frota.length ? `<div class="op-table-wrap"><table class="op-table op-table-mini"><thead><tr><th>Matrícula</th><th>Viatura</th><th>Lotação / carga</th><th>Rota atribuída</th><th>Licença</th><th></th></tr></thead><tbody>${linhas}</tbody></table></div>` : '<p class="op-empty">Sem viaturas registadas.</p>'}
            </article>`;
        }).join("");
    }

    /* ======================= Cópias de segurança (Administrador) ======================= */
    async function carregarCopias() {
        const alvo = $("copiasCorpo"); if (!alvo) return;
        let c;
        try { c = await api("admin/copias"); } catch (e) { alvo.innerHTML = `<p class="op-empty">${esc(e.message)}</p>`; return; }
        const tipoTxt = { COPIA: ["Descarregada", "green"], AUTOMATICA: ["Automática (servidor)", "brown"], REPOSICAO: ["Dados repostos", "amber"] };
        alvo.innerHTML = `
            <div class="op-aviso ${c.copiaEmFalta ? "bad" : "ok"} op-copia-estado">${ic(c.copiaEmFalta ? "alert" : "check-circle")}<div>
                <strong>${c.ultimaCopia ? `Última cópia descarregada: ${esc(fmtData(c.ultimaCopia))} às ${esc(String(c.ultimaCopia).slice(11, 16))}${c.ultimaCopiaPor ? ` por ${esc(c.ultimaCopiaPor)}` : ""}` : "Ainda não foi descarregada nenhuma cópia"}</strong>
                <small>${c.copiaEmFalta ? `Recomenda-se uma cópia pelo menos de ${c.diasAviso} em ${c.diasAviso} dias, guardada num disco externo ou pen.` : "A cópia está em dia. Guarde o ficheiro fora deste computador."}</small></div></div>
            <section class="op-card op-rel-pdf">
                <h2 class="op-rel-grupo"><span>1</span>Fazer uma cópia agora</h2>
                <div class="op-rel-lista"><div class="op-rel-linha">
                    <span class="op-rel-ico">${ic("download")}</span>
                    <div class="op-rel-txt"><strong>Descarregar cópia completa</strong><span>Um ficheiro com todos os dados: transportadores, viaturas, rotas, licenças, notificações, contas e auditoria. Copie-o para um disco externo ou pen e guarde-o num lugar seguro.</span></div>
                    <button type="button" class="op-btn op-btn-gold op-btn-lg" data-copia>${ic("download")}Fazer cópia agora</button>
                </div></div>
                <h2 class="op-rel-grupo"><span>2</span>Cópias automáticas do servidor</h2>
                <p class="op-form-ajuda">O sistema guarda sozinho uma cópia por dia neste computador (ficam as últimas 14). Servem se alguém apagar dados por engano; se o computador avariar, só a cópia descarregada (passo 1) salva os dados.</p>
                ${c.automaticas.length ? `<div class="op-table-wrap"><table class="op-table op-table-mini"><thead><tr><th>Data</th><th>Tamanho</th><th>Acções</th></tr></thead><tbody>
                    ${c.automaticas.map((x) => `<tr><td><strong>${esc(x.data)}</strong></td><td>${esc(tamanhoTxt(x.tamanho))}</td><td class="td-acoes">${acoes(acao("download", "Descarregar", `data-baixar-auto="${esc(x.ficheiro)}"`), acao("refresh", "Repor estes dados", `data-repor-auto="${esc(x.ficheiro)}"`, "perigo"))}</td></tr>`).join("")}
                </tbody></table></div>` : '<p class="op-empty">Ainda não há cópias automáticas (a primeira é feita no arranque do servidor).</p>'}
                <h2 class="op-rel-grupo"><span>3</span>Repor dados a partir de uma cópia</h2>
                <div class="op-aviso warn">${ic("alert")}<div><strong>Atenção: repor substitui todos os dados actuais pelos da cópia.</strong><small>Use só em caso de avaria ou erro grave. Antes de repor, o sistema guarda automaticamente o estado actual, para poder voltar atrás.</small></div></div>
                <div class="op-repor"><label class="op-btn op-btn-line op-btn-lg">${ic("upload")}Escolher ficheiro da cópia…<input type="file" id="ficheiroCopia" accept=".json,application/json" hidden></label><span id="nomeCopia" class="op-hint">Nenhum ficheiro escolhido</span>
                    <button type="button" class="op-btn op-btn-perigo op-btn-lg" id="btnReporCopia" disabled>${ic("refresh")}Repor dados</button></div>
            </section>
            <h2 class="op-rel-grupo op-rel-grupo-fora"><span>4</span>Histórico</h2>
            ${c.historico.length ? `<div class="op-table-wrap op-table-pro"><table class="op-table"><thead><tr><th>Data e hora</th><th>Tipo</th><th>Registos</th><th>Feita por</th></tr></thead><tbody>
                ${c.historico.map((h) => `<tr><td>${esc(fmtData(h.criado_em))} ${esc(String(h.criado_em).slice(11, 16))}</td><td>${tag(...(tipoTxt[h.tipo] || [h.tipo, "brown"]))}</td><td>${h.registos}</td><td>${esc(h.utilizador || "Sistema")}</td></tr>`).join("")}
            </tbody></table></div>` : '<p class="op-empty">Sem cópias registadas.</p>'}`;
        $("ficheiroCopia").addEventListener("change", (e) => { const f = e.target.files[0]; $("nomeCopia").textContent = f ? `${f.name} (${tamanhoTxt(f.size)})` : "Nenhum ficheiro escolhido"; $("btnReporCopia").disabled = !f; });
        $("btnReporCopia").addEventListener("click", () => reporCopia({ ficheiroLocal: $("ficheiroCopia").files[0] }));
        alvo.querySelectorAll("[data-baixar-auto]").forEach((b) => b.addEventListener("click", () => descarregarDe(`admin/copias/${encodeURIComponent(b.dataset.baixarAuto)}`, `SIGETRAN_${b.dataset.baixarAuto}`, b, "Cópia descarregada.")));
    }
    const tamanhoTxt = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1).replace(".", ",")} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
    async function fazerCopia(botao) {
        const d = new Date(), p2 = (n) => String(n).padStart(2, "0");
        const ok = await descarregarDe("admin/copia", `SIGETRAN_copia_${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}_${p2(d.getHours())}${p2(d.getMinutes())}.json`, botao, "Cópia descarregada. Guarde o ficheiro num disco externo ou pen.");
        if (ok) { await carregarTudo(); carregarCopias(); }
    }
    async function reporCopia({ ficheiro, ficheiroLocal }) {
        if (!ficheiro && !ficheiroLocal) return;
        const conf = await dialogo({ titulo: "Repor dados a partir da cópia", texto: "TODOS os dados actuais vão ser substituídos pelos da cópia. O estado actual fica guardado no servidor antes da reposição. Para confirmar, escreva REPOR.", rotulo: "Escreva REPOR", botao: "Repor dados", comTexto: true, minimo: 5, perigo: true });
        if (conf === null) return;
        if (String(conf).trim().toUpperCase() !== "REPOR") { toast("Reposição cancelada: não escreveu REPOR.", "aviso"); return; }
        try {
            const corpo = ficheiroLocal ? await ficheiroLocal.text() : "";
            const res = await fetch(`${API}/admin/copia/repor${ficheiro ? `?ficheiro=${encodeURIComponent(ficheiro)}` : ""}`, { method: "POST", headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/octet-stream" }, body: corpo });
            const j = await res.json().catch(() => ({}));
            if (!res.ok) throw new ErroApi(j.mensagem || "Não foi possível repor a cópia.");
            await dialogo({ titulo: "Dados repostos", texto: j.mensagem, botao: "Entrar novamente" });
            window.SIGETRAN_AUTH.terminarSessao();
        } catch (e) { toast(e instanceof ErroApi ? e.message : "Sem ligação ao servidor.", "erro"); }
    }

    /* ======================= Guia de ajuda ======================= */
    const AJUDA = [
        ["Registar um transportador", ["Abra <b>Transportadores</b> e carregue em <b>Novo transportador</b>.", "Preencha o nome (obrigatório), o NUIT, o n.º do documento e os contactos a partir do processo.", "Marque os <b>documentos apresentados</b>. Os que faltam aparecem na ficha.", "Carregue em <b>Registar transportador</b>."]],
        ["Registar uma viatura", ["Abra a ficha do transportador e carregue em <b>Adicionar veículo</b> (ou use <b>Veículos → Novo veículo</b>).", "Preencha a matrícula, o tipo, a marca, o modelo e a lotação (ou a carga, nos camiões).", "Indique as validades da <b>inspecção</b> e do <b>seguro</b>: são exigidas para atribuir rota."]],
        ["Registar um pedido de licença (atribuir rota)", ["Carregue em <b>Registar licença</b> (no painel, na ficha do transportador ou em Licenças).", "Escolha o transportador, a viatura, o tipo de licença e a <b>rota</b>.", "O sistema dá o número oficial e calcula a validade. O pedido fica <b>Em análise</b> e começa a contar o prazo de <b>48 horas</b>."]],
        ["Registar a aprovação", ["Com o parecer do Chefe do DTS e o despacho do Director assinados, abra o pedido e carregue em <b>Registar aprovação</b>.", "Escreva o parecer do Chefe, a data do despacho e o nome do Director.", "<b>Autorizada</b>: a licença pode ser impressa (botão <b>PDF</b>). <b>Indeferida</b>: escreva o motivo; o transportador é avisado."]],
        ["Avisar o transportador e entregar a licença", ["Com a licença autorizada e impressa, carregue no sino <b>Disponível</b>: o transportador recebe um e-mail.", "Quando ele vier, carregue no visto <b>Entregue</b> e escreva o nome de quem levantou."]],
        ["Cumprir o prazo de 48 horas", ["No painel, o cartão <b>Em aprovação</b> mostra os pedidos em análise e quantos passaram do prazo.", "Em Licenças, o filtro <b>Fora das 48 h</b> lista os atrasados; em cada pedido aparece o tempo que falta."]],
        ["Renovar ou anular uma licença", ["Abra a licença (ícone do olho).", "<b>Renovar</b>: aparece nos últimos dias de validade; mantém o mesmo número.", "<b>Anular</b>: escreva o motivo; o transportador é avisado e a rota fica livre."]],
        ["Encontrar uma informação depressa", ["Use a <b>Consulta rápida</b>: escreva a matrícula, o nome, o NUIT ou o n.º da licença.", "Nas listas, use a caixa de pesquisa e os filtros (por exemplo, \"A expirar\")."]],
        ["Tirar relatórios para a Direcção", ["Abra <b>Relatórios</b>. Os chefes (perfil Funcionário) vêem e baixam todos os relatórios.", "Escolha o período (<b>De</b> / <b>Até</b>) para os relatórios de passageiros e carga, licenças emitidas e prazo.", "Carregue em <b>Baixar PDF</b>: o ficheiro fica na pasta <b>Transferências</b> do computador."]],
        ["Corrigir ou eliminar um registo", ["Em qualquer tabela: o botão do lápis <b>edita</b> e o do caixote do lixo <b>elimina</b> (pede confirmação).", "Para retirar uma licença válida de circulação, prefira <b>Anular</b> a eliminar."]],
        ["Letra pequena?", ["Use os botões <b>A−</b> e <b>A+</b> no topo do ecrã. O computador lembra-se da escolha."]],
        ["Cópias de segurança (Administrador)", ["Abra <b>Cópias de segurança</b> e carregue em <b>Fazer cópia agora</b>.", "Copie o ficheiro para um disco externo ou pen, pelo menos uma vez por semana.", "Em caso de avaria, use <b>Repor dados</b> com esse ficheiro."]]
    ];
    function abrirAjuda(i) {
        abrirJanela({
            titulo: "Guia do SIGETRAN", sub: "Passo a passo das tarefas do dia-a-dia. Carregue num tema para ver os passos.",
            corpo: `<div class="op-ajuda">${AJUDA.map(([t, passos], k) => `<details ${String(k) === String(i) || (i === "" && k === 0) ? "open" : ""}><summary>${esc(t)}</summary><ol>${passos.map((x) => `<li>${x}</li>`).join("")}</ol></details>`).join("")}</div>
                <p class="op-hint" style="margin-top:14px">Dúvidas que não estejam aqui? Fale com o Administrador do sistema.</p>`
        });
    }

    /* ======================= Contas do pessoal ======================= */
    const PERFIS_CONTA = ["Funcionário de Licenciamento", "Director", "Administrador"];
    function renderUtilizadores() {
        if (!eAdmin) return;
        const ativos = utilizadores.filter((u) => u.estado === "ATIVO");
        $("sumUtilizadores").innerHTML = sumario([
            ["Contas activas", ativos.length, "green", "check-circle"], ["Funcionários", ativos.filter((u) => u.perfil === "Funcionário de Licenciamento").length, "brown", "users"],
            ["Directores", ativos.filter((u) => u.perfil === "Director").length, "violet", "shield"], ["Bloqueadas", utilizadores.filter((u) => u.estado !== "ATIVO").length, "amber", "alert"]
        ]);
        contagem("cntUtilizadores", utilizadores.length, utilizadores.length);
        $("tblUtilizadores").innerHTML = utilizadores.length ? utilizadores.map((u) => {
            const eu = u.id === sessao.id, ativo = u.estado === "ATIVO", staff = PERFIS_CONTA.includes(u.perfil);
            return `<tr>
                <td>${pessoa(u.nome, esc(u.email))}</td>
                <td>${staff ? tag(u.perfil, u.perfil === "Administrador" ? "red" : u.perfil === "Director" ? "violet" : "brown") : tag("Sem acesso (conta antiga)", "na")}</td>
                <td>${u.telefone ? `<span class="op-mono">${esc(u.telefone)}</span>` : '<span class="op-val na">—</span>'}</td>
                <td><span class="op-badge ${ativo ? "ok" : "bad"}">${ativo ? "Activa" : "Bloqueada"}</span></td>
                <td>${esc(fmtData(u.criado_em))}</td>
                <td class="td-acoes">${acoes(acao("edit", "Editar", `data-editar-utilizador="${u.id}"`), !eu && acao("key", "Repor palavra-passe", `data-repor-senha="${u.id}"`),
                    !eu && acao(ativo ? "ban" : "check", ativo ? "Bloquear" : "Activar", `data-estado-utilizador="${u.id}" data-novo="${ativo ? "BLOQUEADO" : "ATIVO"}"`, ativo ? "" : "ok"),
                    !eu && acao("trash", "Eliminar conta", `data-apagar-utilizador="${u.id}"`, "perigo"))}</td></tr>`;
        }).join("") : vazio(6, "Sem contas.");
        $("cfgEmail").textContent = stats ? (stats.emailConfigurado ? "Configurado (SMTP)" : "Não configurado — defina SMTP_USER e SMTP_PASS em Backend/.env") : "—";
    }
    async function apagarUtilizador(id) {
        const u = utilizadores.find((x) => x.id === Number(id));
        await eliminar(`utilizadores/${id}`, { titulo: "Eliminar conta", texto: `Eliminar a conta de ${u ? `${u.nome} (${u.email})` : "esta pessoa"}? A pessoa deixa de poder entrar; o que registou fica no sistema. Para suspender o acesso sem apagar, prefira “Bloquear”.`, depois: carregarTudo });
    }
    function formUtilizador(u = {}) {
        const ed = !!u.id, eu = u.id === sessao.id;
        abrirJanela({
            titulo: ed ? `Editar ${u.nome}` : "Nova conta",
            sub: ed ? "Mudar o perfil ou bloquear termina a sessão da pessoa." : "Se não definir a palavra-passe, o sistema gera uma temporária para entregar à pessoa.",
            corpo: `<form id="fUtilizador" data-id="${u.id || ""}" novalidate><div class="op-grid">
                ${campo("uNome", "Nome completo", input("uNome", u.nome, 'required maxlength="150"'), { obrig: true, largo: true })}
                ${campo("uEmail", "E-mail", input("uEmail", u.email, `type="email" required ${ed ? "readonly" : ""}`), { obrig: true, ajuda: ed ? "O e-mail identifica a conta e não se altera." : "Usado para entrar e recuperar a palavra-passe." })}
                ${campo("uTelefone", "Telefone", input("uTelefone", u.telefone, 'type="tel"'))}
                ${campo("uPerfil", "Perfil", `<select id="uPerfil" ${eu ? "disabled" : ""}>${opcoes(PERFIS_CONTA, PERFIS_CONTA.includes(u.perfil) ? u.perfil : "Funcionário de Licenciamento")}</select>`, { obrig: true, ajuda: eu ? "Não pode alterar o seu próprio perfil." : "" })}
                ${ed ? "" : campo("uSenha", "Palavra-passe inicial (opcional)", input("uSenha", "", 'type="text" autocomplete="off" placeholder="gerada automaticamente"'), { ajuda: "8+ caracteres, com letras e números." })}
            </div>
            <div class="op-perfis-ajuda"><p><b>Funcionário de Licenciamento</b>: regista transportadores, viaturas, rotas e licenças; marca as licenças como disponíveis (o transportador é notificado) e entregues.</p><p><b>Director</b>: consulta todos os dados, notificações e relatórios.</p><p><b>Administrador</b>: tudo, incluindo as contas do pessoal.</p></div>
            <div class="op-form-foot"><button type="button" class="op-btn op-btn-line" data-fechar-modal>Cancelar</button><button type="submit" class="op-btn op-btn-gold">${ic("check")}${ed ? "Guardar" : "Criar conta"}</button></div></form>`
        });
    }
    async function guardarUtilizador(f) {
        const id = f.dataset.id;
        const corpo = { nome: $("uNome").value, telefone: $("uTelefone").value };
        if (!$("uPerfil").disabled) corpo.perfil = $("uPerfil").value;
        let r;
        if (id) r = await enviar(`utilizadores/${id}`, "PATCH", corpo);
        else { corpo.email = $("uEmail").value; if ($("uSenha").value) corpo.password = $("uSenha").value; r = await enviar("utilizadores", "POST", corpo); }
        await carregarTudo();
        if (r.senhaTemporaria) mostrarSenha(corpo.email || "", r.senhaTemporaria, r.mensagem);
        else { toast(r.mensagem || "Conta guardada."); fecharJanela(); }
    }
    function mostrarSenha(email, senha, msg) {
        abrirJanela({
            titulo: "Palavra-passe temporária", sub: msg || "Entregue-a à pessoa. Só é mostrada esta vez.",
            corpo: `<div class="op-senha-temp"><span>${esc(email)}</span><code id="senhaTemp">${esc(senha)}</code><button type="button" class="op-btn op-btn-line op-btn-sm" data-copiar="senhaTemp">${ic("file")}Copiar</button></div>
                <p class="op-hint">Peça à pessoa para a alterar no menu do utilizador › “Alterar a minha palavra-passe”, depois de entrar.</p>
                <div class="op-form-foot"><button type="button" class="op-btn op-btn-gold" data-fechar-modal>Concluído</button></div>`
        });
    }
    async function estadoUtilizador(id, estado) {
        if (estado === "BLOQUEADO" && !(await confirmar("Bloquear esta conta? A pessoa deixa de conseguir entrar e a sessão actual termina."))) return;
        try { const r = await enviar(`utilizadores/${id}`, "PATCH", { estado }); toast(r.mensagem || "Conta actualizada."); carregarTudo(); }
        catch (e) { toast(e.message, "erro"); }
    }
    async function reporSenha(id) {
        const u = utilizadores.find((x) => x.id === Number(id));
        if (!(await confirmar(`Gerar uma nova palavra-passe temporária para ${u?.nome || "esta conta"}? A actual deixa de funcionar.`))) return;
        try { const r = await enviar(`utilizadores/${id}/repor-senha`, "POST", {}); mostrarSenha(u?.email || "", r.senhaTemporaria, r.mensagem); }
        catch (e) { toast(e.message, "erro"); }
    }
    function formAlterarSenha() {
        fecharPopovers();
        abrirJanela({
            titulo: "Alterar a minha palavra-passe", sub: "Depois de alterar, tem de iniciar sessão novamente.",
            corpo: `<form id="fSenha" novalidate><div class="op-grid">
                ${campo("sAtual", "Palavra-passe actual", '<input id="sAtual" type="password" autocomplete="current-password" required>', { obrig: true, largo: true })}
                ${campo("sNova", "Nova palavra-passe", '<input id="sNova" type="password" autocomplete="new-password" required>', { obrig: true, ajuda: "8+ caracteres, com letras e números." })}
                ${campo("sNova2", "Confirmar a nova", '<input id="sNova2" type="password" autocomplete="new-password" required>', { obrig: true })}
            </div><div class="op-form-foot"><button type="button" class="op-btn op-btn-line" data-fechar-modal>Cancelar</button><button type="submit" class="op-btn op-btn-gold">${ic("key")}Alterar</button></div></form>`
        });
    }
    async function guardarSenha() {
        const atual = $("sAtual").value, nova = $("sNova").value;
        if (nova !== $("sNova2").value) throw new ErroApi("A confirmação não coincide com a nova palavra-passe.");
        if (nova.length < 8 || !/[A-Za-z]/.test(nova) || !/\d/.test(nova)) throw new ErroApi("A nova palavra-passe deve ter pelo menos 8 caracteres, com letras e números.");
        const r = await enviar("auth/alterar-senha", "POST", { atual, nova });
        toast(r.mensagem || "Palavra-passe alterada.");
        setTimeout(() => window.SIGETRAN_AUTH.terminarSessao(), 1500);
    }

    /* ======================= Notificações ======================= */
    let notificacoes = [], filtroNotif = "";
    async function carregarNotificacoes() {
        try { notificacoes = await api("notificacoes"); renderNotificacoes(); } catch (_) { /* sem permissão ou sem rede */ }
    }
    function renderNotificacoes() {
        if (!$("tblNotif")) return;
        const t = semAcentos($("buscaNotif").value.trim());
        const lista = notificacoes.filter((n) => (!filtroNotif || (filtroNotif === "NAO_ENTREGUE" ? n.estado !== "ENVIADA" : n.estado === filtroNotif)) && contem(t, n.transportador_nome, n.matricula, n.numero_oficial, n.destino));
        document.querySelectorAll("[data-fn]").forEach((c) => c.classList.toggle("is-on", c.dataset.fn === filtroNotif));
        $("sumNotif").innerHTML = sumario([
            ["Notificações registadas", notificacoes.length, "brown", "bell"], ["Enviadas por e-mail", notificacoes.filter((n) => n.estado === "ENVIADA").length, "green", "check-circle"],
            ["Sem e-mail (telefonar)", notificacoes.filter((n) => n.estado === "SEM_CONTACTO").length, "amber", "alert"], ["Falharam", notificacoes.filter((n) => n.estado === "FALHOU").length, "red", "x"]
        ]);
        contagem("cntNotif", lista.length, notificacoes.length);
        $("tblNotif").innerHTML = lista.length ? lista.map((n) => `<tr>
            <td><span class="op-mono">${esc(fmtHora(n.criado_em))}</span></td>
            <td>${n.transportador_id ? `<button type="button" class="op-linkbtn" data-ficha="${n.transportador_id}">${esc(n.transportador_nome || "—")}</button>` : "—"}${n.transportador_telefone ? `<small class="op-sub-ref">Tel. ${esc(telTexto(n.transportador_telefone))}</small>` : ""}</td>
            <td>${n.licenca_id ? `<button type="button" class="op-linkbtn" data-ver-licenca="${n.licenca_id}">${esc(n.numero_oficial || n.referencia || "—")}</button>` : "—"}<small class="op-sub-ref">${esc(n.matricula || "")}</small></td>
            <td>${esc(AVISOS[n.tipo] || n.tipo)}</td>
            <td>${esc(n.estado === "SEM_CONTACTO" ? "—" : n.destino || "—")}</td>
            <td>${badgeRes(n.estado)}${n.estado === "FALHOU" && n.detalhe ? `<small class="op-sub-ref">${esc(n.detalhe)}</small>` : ""}</td>
            <td class="td-acoes">${podeCadastrar ? acoes(n.licenca_id && n.estado !== "ENVIADA" && acao("refresh", "Reenviar a notificação", `data-notificar="${n.licenca_id}"`), acao("trash", "Eliminar registo", `data-apagar-notificacao="${n.id}"`, "perigo")) : ""}</td></tr>`).join("")
            : vazio(7, notificacoes.length ? "Nenhuma notificação corresponde ao filtro." : "Ainda não foi enviada nenhuma notificação.");
    }

    async function apagarNotificacao(id) {
        await eliminar(`notificacoes/${id}`, { titulo: "Eliminar notificação", texto: "Eliminar este registo de notificação? O aviso já enviado ao transportador não é afectado.", depois: carregarNotificacoes });
    }

    /* ======================= Auditoria ======================= */
    function renderAuditoria() {
        const t = semAcentos($("buscaAuditoria").value.trim());
        const lista = atividades.filter((a) => contem(t, a.mensagem, a.utilizador));
        contagem("cntAuditoria", lista.length, atividades.length);
        $("tblAuditoria").innerHTML = lista.length ? lista.map((a) => `<tr><td><span class="op-mono">${esc(fmtHora(a.data_hora))}</span></td><td>${pessoa(a.utilizador || "Sistema", "")}</td><td>${esc(a.mensagem)}</td><td class="td-acoes">${acoes(acao("trash", "Eliminar este registo", `data-apagar-atividade="${a.id}"`, "perigo"))}</td></tr>`).join("") : vazio(4, "Sem registos.");
    }
    async function limparAuditoria() {
        const txt = eAdmin ? "Apagar todo o registo de actividade de todos os utilizadores? Esta acção não se pode desfazer."
            : "Apagar toda a sua actividade registada? Só são apagados os registos da sua conta. Esta acção não se pode desfazer.";
        if (!(await dialogo({ titulo: eAdmin ? "Limpar registo" : "Apagar a minha actividade", texto: txt, botao: "Apagar", perigo: true }))) return;
        try { const r = await api("admin/atividades", { method: "DELETE" }); toast(`${r.mensagem} (${r.removidas} registo(s))`); carregarTudo(); } catch (e) { toast(e.message, "erro"); }
    }
    async function apagarAtividade(id) {
        await eliminar(`admin/atividades/${id}`, { titulo: "Eliminar registo", texto: "Eliminar este registo de actividade? Esta acção não se pode desfazer.", depois: carregarTudo });
    }

    function renderTudo() {
        [renderPainel, renderConsulta, renderTransportadores, renderVeiculos, renderLicencas, renderRotas, renderRelatorios, renderUtilizadores, renderAuditoria]
            .forEach((desenhar) => { try { desenhar(); } catch (err) { console.error(`[SIGETRAN] Falhou ao mostrar ${desenhar.name}:`, err); } });
    }

    /* ======================= Janela (modal) ======================= */
    let focoAnterior = null;
    function abrirJanela({ titulo, sub = "", corpo, largo = false }) {
        const m = $("modal");
        if (m.hidden) focoAnterior = document.activeElement;
        $("modalTitulo").textContent = titulo; $("modalSub").textContent = sub;
        $("modalCorpo").innerHTML = corpo;
        $("modalCaixa").classList.toggle("is-wide", largo);
        m.hidden = false; document.body.style.overflow = "hidden";
        $("modalCorpo").scrollTop = 0;
        setTimeout(() => { (m.querySelector("form input:not([readonly]):not([type=hidden]), form select, textarea") || $("modalCaixa")).focus(); }, 40);
    }
    function fecharJanela() {
        $("modal").hidden = true; document.body.style.overflow = ""; janela = null;
        if (focoAnterior && document.contains(focoAnterior)) focoAnterior.focus();
    }
    // Confirmação e pedido de texto, sem as janelas do navegador (bloqueiam a página)
    function dialogo({ titulo, texto, rotulo, botao = "Confirmar", comTexto = false, minimo = 5, perigo = false }) {
        return new Promise((resolver) => {
            const d = document.createElement("div");
            d.className = `op-confirma${perigo ? " is-perigo" : ""}`;
            d.innerHTML = `<div class="op-confirma-caixa" role="alertdialog" aria-modal="true"><h4>${esc(titulo)}</h4><p>${esc(texto || "")}</p>
                ${comTexto ? `<div class="op-field"><label for="dlgTexto">${esc(rotulo || "Texto")}</label><textarea id="dlgTexto" rows="${minimo ? 3 : 1}" maxlength="500"></textarea><small class="txt-bad" id="dlgErro" hidden>Escreva pelo menos ${minimo} caracteres.</small></div>` : ""}
                <div class="op-form-foot"><button type="button" class="op-btn op-btn-line" data-r="0">Cancelar</button><button type="button" class="op-btn ${perigo ? "op-btn-perigo" : "op-btn-gold"}" data-r="1">${perigo ? ic("trash") : ""}${esc(botao)}</button></div></div>`;
            document.body.appendChild(d);
            const fim = (v) => { d.remove(); document.removeEventListener("keydown", tecla, true); resolver(v); };
            const tecla = (e) => { if (e.key === "Escape") { e.stopPropagation(); fim(comTexto ? null : false); } };
            document.addEventListener("keydown", tecla, true);
            d.addEventListener("click", (e) => {
                const b = e.target.closest("[data-r]"); if (!b) return;
                if (b.dataset.r === "0") return fim(comTexto ? null : false);
                if (comTexto) { const v = d.querySelector("#dlgTexto").value.trim(); if (v.length < minimo) { d.querySelector("#dlgErro").hidden = false; return; } return fim(v); }
                fim(true);
            });
            setTimeout(() => (d.querySelector("textarea") || d.querySelector('[data-r="1"]')).focus(), 30);
        });
    }
    const confirmar = (texto) => dialogo({ titulo: "Confirmar", texto });
    const pedirTexto = (o) => dialogo({ ...o, comTexto: true });

    const FORMULARIOS = { fTransportador: guardarTransportador, fVeiculo: guardarVeiculo, fLicenca: guardarLicenca, fRota: guardarRota, fUtilizador: guardarUtilizador, fSenha: guardarSenha, fLicencaEd: guardarLicencaEd, fEntrega: guardarEntrega, fDecisao: guardarDecisao };

    /* ======================= Tempo real ======================= */
    let temporizador = null;
    function agendarAtualizacao() {
        clearTimeout(temporizador);
        temporizador = setTimeout(async () => {
            await carregarTudo();
            // actualiza a ficha/licença aberta (os formulários abertos não se tocam, para não perder o que se está a escrever)
            if (janela?.tipo === "licenca") abrirLicenca(janela.id);
            else if (janela?.tipo === "ficha") abrirFicha(janela.id);
        }, 500);
    }
    function ligarTempoReal() {
        if (!window.WebSocket || !token()) return;
        let ws;
        try { ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host || "localhost:3000"}/ws?token=${encodeURIComponent(token())}`); } catch (_) { return; }
        ws.onmessage = (ev) => {
            let m; try { m = JSON.parse(ev.data); } catch (_) { return; }
            if (["NOVA_SUBMISSAO_LICENCA", "LICENCA_DECISAO", "MUDANCA"].includes(m.tipo)) agendarAtualizacao();
        };
        // Ao perder a ligação (por exemplo, servidor reiniciado), confirma se a sessão ainda vale;
        // se não valer, api() termina a sessão e volta à página de entrada.
        ws.onclose = () => { api("auth/sessao").catch(() => {}); setTimeout(ligarTempoReal, 8000); };
    }

    /* ======================= Eventos ======================= */
    function eventos() {
        $("btnMenu").addEventListener("click", () => {
            if (ecraLargo()) { document.body.classList.toggle("menu-recolhido"); atualizarBotaoMenu(); return; }
            $("sidebar").classList.contains("is-open") ? fecharMenu() : abrirMenu();
            atualizarBotaoMenu();
        });
        // Ao entrar, o menu lateral começa sempre escondido; aparece quando se carrega no botão ☰
        document.body.classList.add("menu-recolhido");
        try { localStorage.removeItem("sigetran_menu_recolhido"); } catch (_) {}
        atualizarBotaoMenu();
        $("overlay").addEventListener("click", fecharMenu);
        // Tamanho da letra (A− / A+): 5 níveis, guardado neste computador
        const aplicarFonte = (n) => { n = Math.max(-1, Math.min(3, n)); document.documentElement.style.setProperty("--fs-step", `${n * 1.5}px`); try { localStorage.setItem("sigetran_fonte", String(n)); } catch (_) {} return n; };
        let nivelFonte = 0; try { nivelFonte = Number(localStorage.getItem("sigetran_fonte")) || 0; } catch (_) {}
        nivelFonte = aplicarFonte(nivelFonte);
        $("btnFonteMais").addEventListener("click", () => { nivelFonte = aplicarFonte(nivelFonte + 1); });
        $("btnFonteMenos").addEventListener("click", () => { nivelFonte = aplicarFonte(nivelFonte - 1); });
        $("btnNotif").addEventListener("click", (e) => { e.stopPropagation(); alternarPopover("notif"); });
        $("btnUser").addEventListener("click", (e) => { e.stopPropagation(); alternarPopover("user"); });
        [["buscaTransportadores", renderTransportadores], ["filtroDistrito", renderTransportadores], ["filtroEstadoT", renderTransportadores], ["buscaVeiculos", renderVeiculos], ["filtroTipoV", renderVeiculos],
            ["buscaConsulta", renderConsulta], ["buscaNotif", renderNotificacoes],
            ["buscaLicencas", renderLicencas], ["filtroTipoL", renderLicencas], ["buscaRotas", renderRotas], ["filtroEstadoR", renderRotas], ["buscaAuditoria", renderAuditoria]]
            .forEach(([id, fn]) => $(id).addEventListener($(id).tagName === "SELECT" ? "change" : "input", fn));
        $("filtroTipoL").innerHTML = opcoes(TIPOS_LICENCA.map((t) => [t, CURTO_LICENCA[t]]), "", "Todos os tipos");


        document.addEventListener("submit", async (e) => {
            const f = e.target; const fn = FORMULARIOS[f.id]; if (!fn) return;
            e.preventDefault();
            const b = f.querySelector('button[type="submit"]'); if (b) b.disabled = true;
            try { await fn(f); } catch (err) { toast(err instanceof ErroApi ? err.message : `Ocorreu um erro inesperado: ${err && err.message ? err.message : err}. Veja a consola (F12).`, "erro"); if (!(err instanceof ErroApi)) console.error(err); }
            finally { if (b && document.contains(b)) b.disabled = false; }
        });

        document.addEventListener("keydown", (e) => {
            if (e.key === "Escape") { if (!$("modal").hidden) fecharJanela(); fecharMenu(); fecharPopovers(); }
            if ((e.key === "Enter" || e.key === " ") && e.target.matches(".op-kpi[data-go]")) { e.preventDefault(); e.target.click(); }
        });

        document.addEventListener("click", (e) => {
            const a = e.target.closest("[data-transitar-lista],[data-notificar],[data-fn],[data-consulta],[data-tab],[data-go],[data-fl],[data-fv],[data-acao],[data-ficha],[data-editar-transportador],[data-apagar-transportador],[data-editar-veiculo],[data-apagar-veiculo],[data-ver-licenca],[data-transitar],[data-renovar],[data-pdf],[data-editar-rota],[data-rota-estado],[data-rota-veiculos],[data-editar-utilizador],[data-estado-utilizador],[data-repor-senha],[data-ficha-pdf],[data-copia],[data-repor-auto],[data-ajuda],[data-relatorio],[data-editar-licenca],[data-apagar-licenca],[data-apagar-rota],[data-apagar-utilizador],[data-apagar-notificacao],[data-apagar-atividade],[data-notif-apagar],[data-notif-limpar],[data-copiar],[data-fechar-modal]");
            if (!a) { if (!e.target.closest(".op-popover-wrap")) fecharPopovers(); return; }
            const d = a.dataset;
            if (d.transitarLista) { transitar(Number(d.id), d.transitarLista, { reabrir: false }); return; }
            if (d.notificar) { notificarNovamente(d.notificar); return; }
            if (d.fn !== undefined) { filtroNotif = d.fn; renderNotificacoes(); return; }
            if (d.consulta !== undefined) { $("buscaConsulta").value = d.consulta; mudarAba("consulta"); renderConsulta(); return; }
            if (a.matches(".op-nav-item")) { e.preventDefault(); mudarAba(d.tab); return; }
            if (d.notifApagar) { const s = lerApagadas(); s.add(d.notifApagar); gravarApagadas(s); renderSino(); return; }
            if (d.notifLimpar !== undefined) { const s = lerApagadas(); ultimosAlertas.forEach((x) => s.add(chaveNotif(x))); gravarApagadas(s); renderSino(); return; }
            if (d.go) { if (d.filtroIr) filtros.lic = d.filtroIr; if (d.filtroV) filtros.veic = d.filtroV; if (d.filtroN !== undefined) { filtroNotif = d.filtroN; renderNotificacoes(); } renderLicencas(); renderVeiculos(); if (!$("modal").hidden) fecharJanela(); mudarAba(d.go); return; }
            if (d.fl) { filtros.lic = d.fl; renderLicencas(); return; }
            if (d.fv) { filtros.veic = d.fv; renderVeiculos(); return; }
            if (d.fecharModal !== undefined) { fecharJanela(); return; }
            if (d.ficha) { abrirFicha(d.ficha); return; }
            if (d.editarTransportador) { formTransportador(transportadores.find((t) => t.id === Number(d.editarTransportador))); return; }
            if (d.apagarTransportador) { apagarTransportador(d.apagarTransportador); return; }
            if (d.editarVeiculo) { const v = veiculos.find((x) => x.id === Number(d.editarVeiculo)); if (v) formVeiculo(v); return; }
            if (d.apagarVeiculo) { apagarVeiculo(d.apagarVeiculo); return; }
            if (d.verLicenca) { abrirLicenca(d.verLicenca); return; }
            if (d.fichaPdf) { baixarFicha(d.fichaPdf, a); return; }
            if (d.copia !== undefined) { fazerCopia(a); return; }
            if (d.reporAuto) { reporCopia({ ficheiro: d.reporAuto }); return; }
            if (d.ajuda !== undefined) { abrirAjuda(d.ajuda); return; }
            if (d.relatorio) { baixarRelatorio(d.relatorio, a, d.relEstado ? { estado: d.relEstado } : {}); return; }
            if (d.editarLicenca) { formEditarLicenca(d.editarLicenca); return; }
            if (d.apagarLicenca) { apagarLicenca(d.apagarLicenca); return; }
            if (d.apagarRota) { apagarRota(d.apagarRota); return; }
            if (d.apagarUtilizador) { apagarUtilizador(d.apagarUtilizador); return; }
            if (d.apagarNotificacao) { apagarNotificacao(d.apagarNotificacao); return; }
            if (d.apagarAtividade) { apagarAtividade(d.apagarAtividade); return; }
            if (d.transitar) { transitar(janela?.id, d.transitar); return; }
            if (d.renovar) { renovar(d.renovar); return; }
            if (d.pdf) { baixarPdf(d.pdf); return; }
            if (d.editarRota) { formRota(rotas.find((r) => r.id === Number(d.editarRota))); return; }
            if (d.rotaEstado) { alterarEstadoRota(d.rotaEstado, d.novo); return; }
            if (d.rotaVeiculos) { veiculosDaRota(d.rotaVeiculos); return; }
            if (d.editarUtilizador) { formUtilizador(utilizadores.find((u) => u.id === Number(d.editarUtilizador))); return; }
            if (d.estadoUtilizador) { estadoUtilizador(d.estadoUtilizador, d.novo); return; }
            if (d.reporSenha) { reporSenha(d.reporSenha); return; }
            if (d.copiar) { const t = $(d.copiar)?.textContent || ""; navigator.clipboard?.writeText(t).then(() => toast("Copiado."), () => toast("Seleccione e copie manualmente.", "erro")); return; }
            switch (d.acao) {
                case "sair": window.SIGETRAN_AUTH.terminarSessao(); break;
                case "alterar-senha": formAlterarSenha(); break;
                case "novo-transportador": formTransportador(); break;
                case "novo-veiculo": formVeiculo({}, Number(d.transportador) || undefined); break;
                case "nova-atribuicao": formLicenca({ transportador: d.transportador, veiculo: d.veiculo }); break;
                case "licenca-livro": formLicenca({ livro: true, transportador: d.transportador, veiculo: d.veiculo }); break;
                case "nova-rota": formRota(); break;
                case "novo-utilizador": formUtilizador(); break;
                case "testar-email": enviar("admin/testar-email", "POST", {}).then((r) => toast(r.mensagem)).catch((err) => toast(err.message, "erro")); break;
                case "limpar-auditoria": limparAuditoria(); break;
                case "exportar-licencas": exportarLicencas(); break;
                case "imprimir": window.print(); break;
                default: break;
            }
        });
    }

    function iniciar() {
        sessao = iniciarSessao();
        if (!sessao) return;
        permitidas = PERMISSOES[sessao.perfil] || [];
        if (!permitidas.length) { window.SIGETRAN_AUTH.terminarSessao(); return; }
        eAdmin = sessao.perfil === "Administrador";
        podeCadastrar = eAdmin || sessao.perfil === "Funcionário de Licenciamento";
        document.querySelectorAll(".op-nav-item").forEach((a) => { a.hidden = !permitidas.includes(a.dataset.tab); });
        document.querySelectorAll("[data-cadastro]").forEach((el) => { el.hidden = !podeCadastrar; });
        document.querySelectorAll("[data-so-admin]").forEach((el) => { el.hidden = !eAdmin; });
        // O Funcionário e o Director vêem só a sua própria actividade; o Administrador vê a de todos
        if (!eAdmin) {
            ABAS.auditoria = "A minha actividade";
            const nav = document.querySelector('.op-nav-item[data-tab="auditoria"] span'); if (nav) nav.textContent = "A minha actividade";
            const cab = document.querySelector('[data-tab-panel="auditoria"] .op-page-head h1'); if (cab) { cab.textContent = "A minha actividade"; cab.nextElementSibling.textContent = "As acções que fez no sistema com a sua conta, da mais recente para a mais antiga."; }
            const bl = $("txtLimparAuditoria"); if (bl) bl.textContent = "Apagar a minha actividade";
            const card = document.querySelector("#listaAtividade")?.closest(".op-card")?.querySelector("h3"); if (card) card.lastChild.textContent = "A minha actividade recente";
        }
        eventos();
        window.SIGETRAN_VOLTAR.ligar([
            { el: document.body, filhos: true, aberta: () => !!document.querySelector(".op-confirma"), fechar: () => document.querySelector('.op-confirma [data-r="0"]').click() },
            { el: $("modal"), aberta: () => !$("modal").hidden, fechar: fecharJanela },
            { el: $("userPopover"), aberta: () => !$("userPopover").hidden, fechar: fecharPopovers },
            { el: $("notifPopover"), aberta: () => !$("notifPopover").hidden, fechar: fecharPopovers },
            { el: $("sidebar"), aberta: () => $("sidebar").classList.contains("is-open"), fechar: fecharMenu }
        ]);
        window.addEventListener("hashchange", () => { if (!$("modal").hidden) fecharJanela(); mudarAba(location.hash.slice(1)); });
        mudarAba((location.hash || `#${permitidas[0]}`).slice(1), true);
        carregarTudo();
        ligarTempoReal();
    }

    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", iniciar, { once: true });
    else iniciar();
})();
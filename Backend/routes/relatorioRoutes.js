// relatorioRoutes.js — relatórios em PDF (para imprimir, arquivar ou enviar à Direcção)
//   GET /api/relatorios/pdf?tipo=geral|licencas|transportadores|veiculos|rotas[&estado=validas|...]
//   GET /api/relatorios/ficha/:id     ficha do transportador em PDF (comprovativo de registo)
// Consulta: todo o pessoal da DPTC (Administrador, Funcionário de Licenciamento e Director).
const path = require('path');
const fs = require('fs');
const PDFDocument = require('pdfkit');
const { PERFIS_LEITURA, ESTADOS_VIGENTES, dia, diasAte, expirado, DOCUMENTOS_EXIGIDOS } = require('../rules');
const auditoria = require('../services/auditoria');

const CASTANHO = '#4a2511', OURO = '#c28138', CINZA = '#6a5546', LINHA = '#e9d8bd', CREME = '#fbf5ec', ZEBRA = '#fdf9f1';
const VERDE = '#0b7a54', VERMELHO = '#b42318', LARANJA = '#a15c07';
const EMBLEMA = path.join(__dirname, '..', '..', 'public', 'images', 'emblema.png');

const ROTULO_ESTADO = { EM_PREPARACAO: 'Em preparação', DISPONIVEL: 'Por levantar', ENTREGUE: 'Entregue (válida)', EXPIRADA: 'Expirada', RENOVADA: 'Renovada', ANULADA: 'Anulada' };
const CURTO = { 'Transporte de Passageiros': 'Passageiros', 'Transporte de Cargas': 'Cargas', 'Autorização de Trabalhadores': 'Trabalhadores', 'Transporte Ocasional': 'Ocasional' };
const TIPO_V = { Camiao: 'Camião' };
const TITULOS = {
    geral: 'Relatório geral do licenciamento', licencas: 'Lista de licenças', transportadores: 'Transportadores registados',
    veiculos: 'Viaturas registadas', rotas: 'Rotas e ocupação'
};

const dataPt = (v) => { const d = dia(v); return d ? d.split('-').reverse().join('/') : '—'; };
const hojeIso = () => dia(new Date());
const estadoEf = (l) => (ESTADOS_VIGENTES.includes(l.estado) && l.validade && expirado(l.validade) ? 'EXPIRADA' : l.estado);
const textoDH = (v) => {
    if (v instanceof Date) { const p = (n) => String(n).padStart(2, '0'); return `${p(v.getDate())}/${p(v.getMonth() + 1)}/${v.getFullYear()} ${p(v.getHours())}:${p(v.getMinutes())}`; }
    const s = String(v || ''); return s.length >= 16 ? `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)} ${s.slice(11, 16)}` : s;
};

// ---------------- Desenho do documento ----------------
function criarDoc(res, { titulo, sub, paisagem = false, nomeFicheiro }) {
    const doc = new PDFDocument({ size: 'A4', layout: paisagem ? 'landscape' : 'portrait', margins: { top: 40, bottom: 50, left: 40, right: 40 }, bufferPages: true, info: { Title: titulo, Author: 'DPTC Cabo Delgado — SIGETRAN' } });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${nomeFicheiro}"`);
    doc.pipe(res);
    const L = doc.page.margins.left, W = doc.page.width - L * 2;
    // cabeçalho institucional
    let x = L;
    if (fs.existsSync(EMBLEMA)) { try { doc.image(EMBLEMA, L, 36, { width: 42 }); x = L + 52; } catch (_) { /* imagem inválida */ } }
    doc.fillColor(CASTANHO).font('Helvetica-Bold').fontSize(10).text('REPÚBLICA DE MOÇAMBIQUE', x, 38, { width: W - (x - L) });
    doc.font('Helvetica').fontSize(8.5).fillColor(CINZA).text('Conselho Executivo Provincial de Cabo Delgado · Direcção Provincial dos Transportes e Comunicações', x, doc.y, { width: W - (x - L) });
    doc.font('Helvetica-Bold').fontSize(8.5).fillColor(OURO).text('SIGETRAN — Sistema de Emissão de Licenças e Gestão de Rotas de Transporte', x, doc.y, { width: W - (x - L) });
    doc.moveTo(L, 86).lineTo(L + W, 86).lineWidth(1.2).stroke(OURO);
    doc.fillColor(CASTANHO).font('Helvetica-Bold').fontSize(16).text(titulo, L, 98, { width: W });
    doc.fillColor(CINZA).font('Helvetica').fontSize(9).text(sub, L, doc.y + 2, { width: W });
    doc.y += 10;
    return doc;
}

function rodapes(doc, quem) {
    const range = doc.bufferedPageRange();
    const emitido = `Emitido em ${textoDH(new Date())}${quem ? ` por ${quem}` : ''}`;
    for (let i = range.start; i < range.start + range.count; i++) {
        doc.switchToPage(i);
        const L = doc.page.margins.left, W = doc.page.width - L * 2, y = doc.page.height - 36;
        const mb = doc.page.margins.bottom; doc.page.margins.bottom = 0;
        doc.moveTo(L, y - 6).lineTo(L + W, y - 6).lineWidth(0.5).stroke(LINHA);
        doc.fillColor(CINZA).font('Helvetica').fontSize(7.5).text(`DPTC Cabo Delgado · SIGETRAN · ${emitido}`, L, y, { width: W * 0.75, lineBreak: false });
        doc.text(`Página ${i - range.start + 1} de ${range.count}`, L, y, { width: W, align: 'right', lineBreak: false });
        doc.page.margins.bottom = mb;
    }
}

function secao(doc, texto) {
    const L = doc.page.margins.left, W = doc.page.width - L * 2;
    if (doc.y > doc.page.height - 130) doc.addPage();
    doc.y += 8;
    doc.rect(L, doc.y, 3, 14).fill(OURO);
    doc.fillColor(CASTANHO).font('Helvetica-Bold').fontSize(11.5).text(texto, L + 10, doc.y + 1, { width: W - 10 });
    doc.y += 6;
}

// Cartões de números (KPI)
function cartoes(doc, itens) {
    const L = doc.page.margins.left, W = doc.page.width - L * 2, gap = 8;
    const n = Math.min(itens.length, 4), w = (W - gap * (n - 1)) / n, h = 46;
    for (let i = 0; i < itens.length; i += n) {
        if (doc.y + h > doc.page.height - 60) doc.addPage();
        const y = doc.y;
        itens.slice(i, i + n).forEach(([rot, val, cor], j) => {
            const x = L + j * (w + gap);
            doc.roundedRect(x, y, w, h, 6).fillAndStroke(CREME, LINHA);
            doc.fillColor(cor || CASTANHO).font('Helvetica-Bold').fontSize(16).text(String(val), x + 10, y + 7, { width: w - 20 });
            doc.fillColor(CINZA).font('Helvetica').fontSize(8).text(rot, x + 10, y + 28, { width: w - 20 });
        });
        doc.y = y + h + gap;
    }
}

// Tabela com cabeçalho repetido em cada página, linhas alternadas e cor por célula opcional
function tabela(doc, colunas, linhas, { vazio = 'Sem registos.', totais = null } = {}) {
    const L = doc.page.margins.left, W = doc.page.width - L * 2;
    const soma = colunas.reduce((s, c) => s + c.w, 0);
    const cols = colunas.map((c) => ({ ...c, w: (c.w / soma) * W }));
    const pad = 5, fs1 = 8.2;
    const cabecalho = () => {
        const y = doc.y;
        doc.font('Helvetica-Bold').fontSize(7.4);
        const h = Math.max(...cols.map((c) => doc.heightOfString(c.t.toUpperCase(), { width: c.w - pad * 2 }))) + pad * 2;
        doc.rect(L, y, W, h).fill('#f5ead9');
        let x = L;
        cols.forEach((c) => { doc.fillColor(CASTANHO).text(c.t.toUpperCase(), x + pad, y + pad, { width: c.w - pad * 2, align: c.a || 'left' }); x += c.w; });
        doc.y = y + h;
    };
    if (doc.y > doc.page.height - 110) doc.addPage();
    cabecalho();
    if (!linhas.length) {
        doc.fillColor(CINZA).font('Helvetica-Oblique').fontSize(fs1).text(vazio, L + pad, doc.y + 8, { width: W - pad * 2 });
        doc.y += 10; return;
    }
    linhas.forEach((ln, i) => {
        doc.font('Helvetica').fontSize(fs1);
        const h = Math.max(...cols.map((c, k) => {
            const cel = ln[k]; const txt = cel && typeof cel === 'object' ? cel.v : cel;
            doc.font(cel && cel.b ? 'Helvetica-Bold' : 'Helvetica');
            return doc.heightOfString(String(txt ?? '—'), { width: c.w - pad * 2 });
        })) + pad * 2;
        if (doc.y + h > doc.page.height - 55) { doc.addPage(); cabecalho(); }
        const y = doc.y;
        if (i % 2) doc.rect(L, y, W, h).fill(ZEBRA);
        let x = L;
        cols.forEach((c, k) => {
            const cel = ln[k]; const txt = cel && typeof cel === 'object' ? cel.v : cel;
            doc.fillColor(cel && cel.c ? cel.c : '#2b1409').font(cel && cel.b ? 'Helvetica-Bold' : 'Helvetica').fontSize(fs1)
                .text(String(txt ?? '—'), x + pad, y + pad, { width: c.w - pad * 2, align: c.a || 'left' });
            x += c.w;
        });
        doc.moveTo(L, y + h).lineTo(L + W, y + h).lineWidth(0.4).stroke(LINHA);
        doc.y = y + h;
    });
    if (totais) {
        const y = doc.y, h = 18;
        if (y + h > doc.page.height - 55) doc.addPage();
        doc.rect(L, doc.y, W, h).fill(CREME);
        doc.fillColor(CASTANHO).font('Helvetica-Bold').fontSize(8.2).text(totais, L + pad, doc.y + 5, { width: W - pad * 2 });
        doc.y += h;
    }
    doc.y += 6;
}

const corEstado = (e) => ({ ENTREGUE: VERDE, DISPONIVEL: LARANJA, EM_PREPARACAO: '#1d5fa0', EXPIRADA: VERMELHO, ANULADA: CINZA, RENOVADA: CINZA }[e] || CASTANHO);
const validadeCel = (d, vigente = true) => {
    if (!d) return { v: 'Por registar', c: CINZA };
    if (!vigente) return dataPt(d);
    const n = diasAte(d);
    if (n < 0) return { v: `${dataPt(d)} (vencida)`, c: VERMELHO, b: true };
    if (n <= 30) return { v: `${dataPt(d)} (${n} d)`, c: LARANJA, b: true };
    return dataPt(d);
};

// ---------------- Dados ----------------
const SQL_LIC = `SELECT l.id, l.referencia, l.numero_oficial, l.tipo_licenca, l.origem, l.estado, l.data_emissao, l.validade, l.data_entrega,
        t.nome AS transportador_nome, t.nuit, t.distrito, v.matricula, v.tipo AS tipo_veiculo, r.codigo AS rota_codigo, r.origem AS rota_origem, r.destino AS rota_destino
    FROM licencas l LEFT JOIN transportadores t ON t.id = l.transportador_id LEFT JOIN veiculos v ON v.id = l.veiculo_id LEFT JOIN rotas r ON r.id = l.rota_id`;

async function lerLicencas(db) {
    const [rows] = await db.execute(`${SQL_LIC} ORDER BY l.id DESC`);
    return rows.map((l) => ({ ...l, estado: estadoEf(l) }));
}
async function lerVeiculos(db) {
    const [vs] = await db.execute(`SELECT v.*, t.nome AS transportador_nome FROM veiculos v LEFT JOIN transportadores t ON t.id = v.transportador_id ORDER BY t.nome, v.matricula`);
    const ls = await lerLicencas(db);
    return vs.map((v) => ({ ...v, licenca: ls.find((l) => l.matricula === v.matricula && ESTADOS_VIGENTES.includes(l.estado)) || null }));
}
async function lerTransportadores(db) {
    const [ts] = await db.execute('SELECT * FROM transportadores ORDER BY nome');
    const [vs] = await db.execute('SELECT transportador_id, COUNT(*) AS n FROM veiculos GROUP BY transportador_id');
    const ls = await lerLicencas(db);
    const nv = new Map(vs.map((x) => [Number(x.transportador_id), Number(x.n)]));
    return ts.map((t) => ({ ...t, veiculos: nv.get(Number(t.id)) || 0, validas: ls.filter((l) => l.transportador_nome === t.nome && ESTADOS_VIGENTES.includes(l.estado)).length }));
}
async function lerRotas(db) {
    const [rs] = await db.execute('SELECT * FROM rotas ORDER BY codigo');
    const ls = await lerLicencas(db);
    return rs.map((r) => ({ ...r, ocupacao: ls.filter((l) => l.rota_codigo === r.codigo && ESTADOS_VIGENTES.includes(l.estado)).length }));
}
// Licenças emitidas, renovadas e anuladas em cada mês de um ano
const MESES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
// Telefones guardados como 841234567/821234567 → «Vodacom 84 123 4567 · Tmcel 82 123 4567»
function telPdf(t) {
    const { operadoraDe, OPERADORAS } = require('../rules');
    return String(t || '').split('/').filter(Boolean).map((d) => {
        const op = operadoraDe(d); const f = d.length === 9 ? `${d.slice(0, 2)} ${d.slice(2, 5)} ${d.slice(5)}` : d;
        return op ? `${OPERADORAS[op].nome} ${f}` : f;
    }).join(' · ');
}

async function porMes(db, ano) {
    const meses = MESES.map((nome, i) => ({ mes: i + 1, nome, emitidas: 0, renovadas: 0, anuladas: 0 }));
    const [ls] = await db.execute('SELECT data_emissao, tipo_pedido FROM licencas');
    for (const l of ls) {
        const de = dia(l.data_emissao);
        if (de && de.startsWith(`${ano}-`)) meses[Number(de.slice(5, 7)) - 1][l.tipo_pedido === 'PRORROGACAO' ? 'renovadas' : 'emitidas']++;
    }
    try {
        const [an] = await db.execute("SELECT criado_em FROM pareceres_tecnicos WHERE decisao = 'ANULADA'");
        for (const a of an) { const d = a.criado_em instanceof Date ? dia(a.criado_em) : String(a.criado_em || '').slice(0, 10); if (d.startsWith(`${ano}-`)) meses[Number(d.slice(5, 7)) - 1].anuladas++; }
    } catch (_) { /* sem histórico */ }
    return meses;
}

// Gráfico de barras simples (licenças emitidas + renovadas por mês)
function grafico(doc, meses) {
    const L = doc.page.margins.left, W = doc.page.width - L * 2, H = 120;
    if (doc.y + H + 40 > doc.page.height - 60) doc.addPage();
    const y0 = doc.y + 8, base = y0 + H, max = Math.max(1, ...meses.map((m) => m.emitidas + m.renovadas));
    const passo = W / 12, larg = passo * 0.55;
    doc.moveTo(L, base).lineTo(L + W, base).lineWidth(0.6).stroke(LINHA);
    meses.forEach((m, i) => {
        const x = L + i * passo + (passo - larg) / 2;
        const he = (m.emitidas / max) * (H - 18), hr = (m.renovadas / max) * (H - 18);
        if (he) doc.rect(x, base - he, larg, he).fill(OURO);
        if (hr) doc.rect(x, base - he - hr, larg, hr).fill(CASTANHO);
        const tot = m.emitidas + m.renovadas;
        if (tot) doc.fillColor(CASTANHO).font('Helvetica-Bold').fontSize(8).text(String(tot), x - 6, base - he - hr - 11, { width: larg + 12, align: 'center' });
        doc.fillColor(CINZA).font('Helvetica').fontSize(7.5).text(m.nome.slice(0, 3), L + i * passo, base + 4, { width: passo, align: 'center' });
    });
    doc.rect(L, base + 20, 8, 8).fill(OURO); doc.fillColor(CINZA).font('Helvetica').fontSize(7.5).text('Emitidas', L + 12, base + 20.5);
    doc.rect(L + 70, base + 20, 8, 8).fill(CASTANHO); doc.fillColor(CINZA).text('Renovadas', L + 82, base + 20.5);
    doc.y = base + 36;
}

const contar = (lista, f) => lista.reduce((m, x) => { const k = f(x) || '—'; m[k] = (m[k] || 0) + 1; return m; }, {});
const ordenar = (obj) => Object.entries(obj).sort((a, b) => b[1] - a[1]);

// ---------------- Relatórios ----------------
async function relGeral(doc, db, q) {
    const [ls, vs, ts, rs] = [await lerLicencas(db), await lerVeiculos(db), await lerTransportadores(db), await lerRotas(db)];
    const validas = ls.filter((l) => ESTADOS_VIGENTES.includes(l.estado));
    cartoes(doc, [
        ['Transportadores', ts.length], ['Viaturas registadas', vs.length], ['Licenças entregues (válidas)', ls.filter((l) => l.estado === 'ENTREGUE').length, VERDE], ['Rotas activas', `${rs.filter((r) => r.estado === 'Ativa').length} de ${rs.length}`],
        ['Em preparação', ls.filter((l) => l.estado === 'EM_PREPARACAO').length, '#1d5fa0'], ['Por levantar', ls.filter((l) => l.estado === 'DISPONIVEL').length, LARANJA],
        ['Expiradas', ls.filter((l) => l.estado === 'EXPIRADA').length, VERMELHO], ['Viaturas sem licença', vs.filter((v) => !v.licenca).length]
    ]);
    secao(doc, 'Licenças por estado');
    tabela(doc, [{ t: 'Estado', w: 3 }, { t: 'Quantidade', w: 1, a: 'right' }, { t: '% do total', w: 1, a: 'right' }],
        ordenar(contar(ls, (l) => l.estado)).map(([k, n]) => [{ v: ROTULO_ESTADO[k] || k, c: corEstado(k), b: true }, n, ls.length ? `${Math.round((n / ls.length) * 100)}%` : '—']),
        { totais: `Total: ${ls.length} licença(s) registada(s)` });
    secao(doc, 'Licenças activas por tipo (em preparação, por levantar e entregues)');
    tabela(doc, [{ t: 'Tipo de licença', w: 3 }, { t: 'Quantidade', w: 1, a: 'right' }], ordenar(contar(validas, (l) => l.tipo_licenca)).map(([k, n]) => [k, n]), { vazio: 'Não há licenças activas.' });
    secao(doc, 'Ocupação das rotas (viaturas com licença activa)');
    tabela(doc, [{ t: 'Código', w: 0.8 }, { t: 'Percurso', w: 3 }, { t: 'Viaturas', w: 0.9, a: 'right' }, { t: 'Limite', w: 0.9, a: 'right' }, { t: 'Estado', w: 1 }],
        rs.filter((r) => r.ocupacao > 0 || r.limite_veiculos).sort((a, b) => b.ocupacao - a.ocupacao).map((r) => [{ v: r.codigo, b: true }, `${r.origem} – ${r.destino}`, r.ocupacao, r.limite_veiculos || 'sem limite', r.estado === 'Ativa' ? 'Activa' : 'Inactiva']),
        { vazio: 'Ainda nenhuma rota tem viaturas licenciadas.' });
    const ano = new Date().getFullYear();
    const meses = await porMes(db, ano), anterior = await porMes(db, ano - 1);
    const soma = (lista, k) => lista.reduce((n, m) => n + m[k], 0);
    secao(doc, `Licenças por mês — ${ano}`);
    grafico(doc, meses);
    tabela(doc, [{ t: 'Mês', w: 1.6 }, { t: 'Emitidas', w: 1, a: 'right' }, { t: 'Renovadas', w: 1, a: 'right' }, { t: 'Anuladas', w: 1, a: 'right' }],
        meses.filter((m) => m.mes <= new Date().getMonth() + 1).map((m) => [m.nome, m.emitidas, m.renovadas, m.anuladas]),
        { totais: `Total ${ano}: ${soma(meses, 'emitidas')} emitida(s), ${soma(meses, 'renovadas')} renovada(s), ${soma(meses, 'anuladas')} anulada(s) · Ano ${ano - 1}: ${soma(anterior, 'emitidas')} emitida(s), ${soma(anterior, 'renovadas')} renovada(s)` });
    secao(doc, 'Licenças que terminam nos próximos 30 dias');
    tabela(doc, [{ t: 'N.º da licença', w: 1.8 }, { t: 'Transportador', w: 2 }, { t: 'Matrícula', w: 1.1 }, { t: 'Rota', w: 1.8 }, { t: 'Válida até', w: 1.2 }],
        validas.filter((l) => l.validade && diasAte(l.validade) <= 30).map((l) => [l.numero_oficial || l.referencia, l.transportador_nome || '—', l.matricula || '—', l.rota_codigo ? `${l.rota_codigo} ${l.rota_origem} – ${l.rota_destino}` : '—', validadeCel(l.validade)]),
        { vazio: 'Nenhuma licença termina nos próximos 30 dias.' });
    secao(doc, 'Viaturas com inspecção ou seguro a rever');
    const docs = vs.filter((v) => [v.validade_inspecao, v.validade_seguro].some((d) => d && diasAte(d) <= 30));
    tabela(doc, [{ t: 'Matrícula', w: 1.1 }, { t: 'Transportador', w: 2.2 }, { t: 'Inspecção', w: 1.4 }, { t: 'Seguro', w: 1.4 }],
        docs.map((v) => [{ v: v.matricula, b: true }, v.transportador_nome || '—', validadeCel(v.validade_inspecao), validadeCel(v.validade_seguro)]), { vazio: 'Nenhuma viatura com documentos a expirar.' });

}

async function relLicencas(doc, db, q) {
    let ls = await lerLicencas(db);
    const filtros = { validas: (l) => l.estado === 'ENTREGUE', activas: (l) => ESTADOS_VIGENTES.includes(l.estado), preparacao: (l) => l.estado === 'EM_PREPARACAO', disponiveis: (l) => l.estado === 'DISPONIVEL', expiradas: (l) => l.estado === 'EXPIRADA' };
    if (filtros[q.estado]) ls = ls.filter(filtros[q.estado]);
    tabela(doc, [{ t: 'N.º da licença', w: 1.9 }, { t: 'Tipo', w: 1 }, { t: 'Transportador', w: 2.2 }, { t: 'NUIT', w: 0.95 }, { t: 'Matrícula', w: 1.1 }, { t: 'Rota', w: 2.1 }, { t: 'Emissão', w: 0.95 }, { t: 'Válida até', w: 1.2 }, { t: 'Estado', w: 1.15 }],
        ls.map((l) => [{ v: l.numero_oficial || l.referencia, b: true }, `${CURTO[l.tipo_licenca] || l.tipo_licenca}${l.origem === 'LIVRO' ? ' (livro)' : ''}`, l.transportador_nome || '—', l.nuit || '—', l.matricula || '—',
            l.rota_codigo ? `${l.rota_codigo} ${l.rota_origem} – ${l.rota_destino}` : '—', dataPt(l.data_emissao), validadeCel(l.validade, ESTADOS_VIGENTES.includes(l.estado)), { v: ROTULO_ESTADO[l.estado] || l.estado, c: corEstado(l.estado), b: true }]),
        { vazio: 'Não há licenças registadas.', totais: `Total: ${ls.length} licença(s) · válidas: ${ls.filter((l) => ESTADOS_VIGENTES.includes(l.estado)).length}` });
}

// "4 de 5" documentos apresentados (B.I. para pessoa singular, Alvará para empresa)
function docsCel(t) {
    const e = String(t.documentos_entregues || '').split(',').filter(Boolean);
    const exigidos = require('../rules').documentosExigidosPara(t.tipo_pessoa);
    const n = exigidos.filter((c) => e.includes(c)).length;
    return n === exigidos.length ? { v: 'Completos', c: VERDE, b: true } : { v: `${n} de ${exigidos.length}`, c: LARANJA, b: true };
}
async function relTransportadores(doc, db) {
    const ts = await lerTransportadores(db);
    tabela(doc, [{ t: 'Nome / designação', w: 2.6 }, { t: 'Documentos', w: 1.1 }, { t: 'NUIT', w: 1 }, { t: 'N.º do processo', w: 1.1 }, { t: 'Distrito', w: 1.1 }, { t: 'Telefone', w: 1.1 }, { t: 'E-mail', w: 1.8 }, { t: 'Viaturas', w: 0.75, a: 'right' }, { t: 'Lic. válidas', w: 0.8, a: 'right' }, { t: 'Estado', w: 0.85 }],
        ts.map((t) => [{ v: t.nome, b: true }, docsCel(t), t.nuit || '—', t.numero_processo || '—', t.distrito || '—', telPdf(t.telefone) || '—', t.email || '—', t.veiculos, t.validas,
            t.estado === 'ATIVO' ? { v: 'Activo', c: VERDE } : { v: 'Inactivo', c: CINZA }]),
        { vazio: 'Não há transportadores registados.', totais: `Total: ${ts.length} transportador(es) · ${ts.reduce((n, t) => n + t.veiculos, 0)} viatura(s)` });
}

async function relVeiculos(doc, db) {
    const vs = await lerVeiculos(db);
    tabela(doc, [{ t: 'Matrícula', w: 1.1 }, { t: 'Tipo / marca / modelo', w: 2.2 }, { t: 'Transportador', w: 2 }, { t: 'Lotação / carga', w: 1 }, { t: 'Inspecção', w: 1.2 }, { t: 'Seguro', w: 1.2 }, { t: 'Licença / rota', w: 2.2 }],
        vs.map((v) => [{ v: v.matricula, b: true }, [TIPO_V[v.tipo] || v.tipo, v.marca, v.modelo].filter(Boolean).join(' · '), v.transportador_nome || '—',
            v.tipo === 'Camiao' ? (v.carga_liquida ? `${Number(v.carga_liquida)} t` : '—') : (v.capacidade ? `${v.capacidade} lugares` : '—'), validadeCel(v.validade_inspecao), validadeCel(v.validade_seguro),
            v.licenca ? `${v.licenca.numero_oficial || v.licenca.referencia} · ${v.licenca.rota_codigo || ''} ${v.licenca.rota_origem ? `${v.licenca.rota_origem} – ${v.licenca.rota_destino}` : ''}` : { v: 'Sem licença válida', c: CINZA }]),
        { vazio: 'Não há viaturas registadas.', totais: `Total: ${vs.length} viatura(s) · com licença activa: ${vs.filter((v) => v.licenca).length}` });
}

async function relRotas(doc, db) {
    const rs = await lerRotas(db);
    tabela(doc, [{ t: 'Código', w: 0.7 }, { t: 'Percurso', w: 2.6 }, { t: 'Distância', w: 0.9, a: 'right' }, { t: 'Tipo', w: 1.3 }, { t: 'Vias', w: 0.9 }, { t: 'Segurança', w: 0.9 }, { t: 'Viaturas licenciadas', w: 1.1, a: 'right' }, { t: 'Limite', w: 0.8, a: 'right' }, { t: 'Estado', w: 0.8 }],
        rs.map((r) => [{ v: r.codigo, b: true }, `${r.origem} – ${r.destino}${r.requer_transporte_maritimo ? ' (travessia marítima)' : ''}`, r.distancia ? `${String(r.distancia).replace('.', ',')} km` : '—', r.tipo || '—', r.estado_vias || '—', r.seguranca || '—',
            r.limite_veiculos && r.ocupacao >= r.limite_veiculos ? { v: r.ocupacao, c: VERMELHO, b: true } : r.ocupacao, r.limite_veiculos || '—', r.estado === 'Ativa' ? { v: 'Activa', c: VERDE } : { v: r.estado === 'Inativa' ? 'Inactiva' : r.estado, c: CINZA }]),
        { totais: `Total: ${rs.length} rota(s) · activas: ${rs.filter((r) => r.estado === 'Ativa').length} · viaturas licenciadas: ${rs.reduce((n, r) => n + r.ocupacao, 0)}` });
}

// Ficha do transportador (comprovativo de registo na DPTC)
async function fichaTransportador(doc, db, id) {
    const [ts] = await db.execute('SELECT * FROM transportadores WHERE id = ?', [id]);
    const t = ts[0];
    const [vs] = await db.execute('SELECT * FROM veiculos WHERE transportador_id = ? ORDER BY matricula', [id]);
    const ls = (await lerLicencas(db)).filter((l) => l.transportador_nome === t.nome && vs.some((v) => v.matricula === l.matricula));
    const L = doc.page.margins.left, W = doc.page.width - L * 2;
    secao(doc, 'Identificação');
    const linhas = [['Nome / designação', t.nome], ['Categoria', String(t.tipo_pessoa || '').toUpperCase().startsWith('COLEC') ? 'Empresa' : 'Particular'], ['NUIT', t.nuit], ['Documento de identificação', [t.documento_tipo, t.documento_numero].filter(Boolean).join(' ')],
        ['N.º do processo', t.numero_processo], ['Telefones', telPdf(t.telefone)], ['E-mail', t.email], ['Distrito', t.distrito], ['Morada', t.morada], ['Registado em', dataPt(t.criado_em)], ['Situação', t.estado === 'ATIVO' ? 'Activo' : 'Inactivo']];
    const col = W / 2;
    linhas.forEach(([k, v], i) => {
        if (i % 2 === 0 && doc.y > doc.page.height - 80) doc.addPage();
        const x = L + (i % 2) * col, y = i % 2 === 0 ? doc.y : doc.y - 30;
        doc.fillColor(CINZA).font('Helvetica-Bold').fontSize(7.2).text(k.toUpperCase(), x, y, { width: col - 10 });
        doc.fillColor('#2b1409').font('Helvetica').fontSize(10).text(v ? String(v) : '—', x, y + 10, { width: col - 10 });
        doc.y = y + 30;
    });
    secao(doc, 'Documentos apresentados');
    const e = String(t.documentos_entregues || '').split(',').filter(Boolean);
    tabela(doc, [{ t: 'Documento', w: 4 }, { t: 'Situação', w: 1.2 }],
        require('../rules').documentosExigidosPara(t.tipo_pessoa).map((c) => [c, DOCUMENTOS_EXIGIDOS[c]]).map(([c, r]) => [r, e.includes(c) ? { v: 'Entregue', c: VERDE, b: true } : { v: 'Em falta', c: LARANJA, b: true }]));
    secao(doc, `Viaturas (${vs.length})`);
    tabela(doc, [{ t: 'Matrícula', w: 1.1 }, { t: 'Tipo / marca / modelo', w: 2 }, { t: 'Lotação / carga', w: 1.1 }, { t: 'Inspecção', w: 1.2 }, { t: 'Seguro', w: 1.2 }],
        vs.map((v) => [{ v: v.matricula, b: true }, [TIPO_V[v.tipo] || v.tipo, v.marca, v.modelo].filter(Boolean).join(' · '), v.tipo === 'Camiao' ? (v.carga_liquida ? `${Number(v.carga_liquida)} t` : '—') : (v.capacidade ? `${v.capacidade} lugares` : '—'), validadeCel(v.validade_inspecao), validadeCel(v.validade_seguro)]),
        { vazio: 'Sem viaturas registadas.' });
    secao(doc, `Licenças (${ls.length})`);
    tabela(doc, [{ t: 'N.º da licença', w: 1.9 }, { t: 'Matrícula', w: 1 }, { t: 'Rota', w: 2 }, { t: 'Válida até', w: 1.2 }, { t: 'Estado', w: 1.1 }],
        ls.map((l) => [{ v: l.numero_oficial || l.referencia, b: true }, l.matricula || '—', l.rota_codigo ? `${l.rota_codigo} ${l.rota_origem} – ${l.rota_destino}` : '—', validadeCel(l.validade, ESTADOS_VIGENTES.includes(l.estado)), { v: ROTULO_ESTADO[l.estado] || l.estado, c: corEstado(l.estado), b: true }]),
        { vazio: 'Sem licenças.' });
    if (doc.y > doc.page.height - 120) doc.addPage();
    doc.y += 30;
    doc.moveTo(L + W - 220, doc.y + 30).lineTo(L + W, doc.y + 30).lineWidth(0.6).stroke(CINZA);
    doc.fillColor(CINZA).font('Helvetica').fontSize(8.5).text('O(A) Funcionário(a) da DPTC', L + W - 220, doc.y + 35, { width: 220, align: 'center' });
}

const GERADORES = { geral: relGeral, licencas: relLicencas, transportadores: relTransportadores, veiculos: relVeiculos, rotas: relRotas };
const PAISAGEM = new Set(['licencas', 'transportadores', 'veiculos', 'rotas']);

function registar(app, { db, verificarToken, exigirPerfil }) {
    app.get('/api/relatorios/pdf', verificarToken, exigirPerfil(...PERFIS_LEITURA), async (req, res) => {
        const tipo = GERADORES[req.query.tipo] ? req.query.tipo : 'geral';
        const sub = `Situação em ${dataPt(hojeIso())}${req.query.estado === 'validas' ? ' · só licenças entregues e dentro do prazo' : ''}`;
        let doc;
        try {
            const [u] = await db.execute('SELECT nome FROM utilizadores WHERE id = ?', [req.user.id]);
            doc = criarDoc(res, { titulo: TITULOS[tipo], sub, paisagem: PAISAGEM.has(tipo), nomeFicheiro: `SIGETRAN_${tipo}_${hojeIso()}.pdf` });
            await GERADORES[tipo](doc, db, req.query);
            rodapes(doc, u[0] ? u[0].nome : '');
            doc.end();
            auditoria.registarAtividade(db, req.user.id, `Relatório em PDF: ${TITULOS[tipo]}`, req.ip).catch(() => {});
        } catch (err) {
            console.error('[ERRO] Relatório PDF:', err);
            if (!res.headersSent) return res.status(500).json({ mensagem: 'Erro ao gerar o relatório.' });
            try { doc.end(); } catch (_) { /* já fechado */ }
        }
    });

    app.get('/api/relatorios/ficha/:id', verificarToken, exigirPerfil(...PERFIS_LEITURA), async (req, res) => {
        const id = Number(req.params.id);
        if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ mensagem: 'Identificador inválido.' });
        let doc;
        try {
            const [ts] = await db.execute('SELECT nome FROM transportadores WHERE id = ?', [id]);
            if (!ts[0]) return res.status(404).json({ mensagem: 'Transportador não encontrado.' });
            const [u] = await db.execute('SELECT nome FROM utilizadores WHERE id = ?', [req.user.id]);
            const nomeF = ts[0].nome.normalize('NFD').replace(/[^\w]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'transportador';
            doc = criarDoc(res, { titulo: 'Ficha do transportador', sub: `${ts[0].nome} · comprovativo de registo na DPTC · ${dataPt(hojeIso())}`, nomeFicheiro: `Ficha_${nomeF}.pdf` });
            await fichaTransportador(doc, db, id);
            rodapes(doc, u[0] ? u[0].nome : '');
            doc.end();
            auditoria.registarAtividade(db, req.user.id, `Ficha em PDF do transportador ${ts[0].nome}`, req.ip).catch(() => {});
        } catch (err) {
            console.error('[ERRO] Ficha PDF:', err);
            if (!res.headersSent) return res.status(500).json({ mensagem: 'Erro ao gerar a ficha.' });
            try { doc.end(); } catch (_) { /* já fechado */ }
        }
    });
}

module.exports = { registar, porMes };
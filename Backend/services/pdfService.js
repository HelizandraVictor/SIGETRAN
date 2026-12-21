// pdfService.js — gera a licença em PDF para imprimir e entregar ao transportador (sistema interno: sem QR).
// Todas as licenças seguem o modelo de caderneta da DPTC: Ocasional (capa + credencial + lista de passageiros)
// e Passageiros, Carga e Trabalhadores (capa + identificação + validade, prorrogações e rotas autorizadas).
const path = require('path');
const fs = require('fs');
const PDFDocument = require('pdfkit');
const { rotuloValidade, sequenciaDoNumero } = require('../rules');

const CASTANHO = '#4a2511';
const OURO = '#c28138';
const CINZA = '#7a6a5d';
const EMBLEMA = path.join(__dirname, '..', '..', 'public', 'images', 'emblema.png');

const dataPt = (v) => {
    if (!v) return '—';
    const [a, m, d] = String(v).slice(0, 10).split('-');
    return a && m && d ? `${d}/${m}/${a}` : String(v);
};

// Director Provincial: o nome que aparece na assinatura das licenças (pode ser alterado sem mexer no código)
const DIRECTOR_PROVINCIAL = (process.env.DIRECTOR_PROVINCIAL || 'Nelson Victor Pereira').trim();
const TIPO_CADERNETA = { 'Transporte de Passageiros': 'Passageiros', 'Transporte de Cargas': 'Carga', 'Autorização de Trabalhadores': 'Trabalhadores' };

// Modelo em caderneta (igual ao da Ocasional): capa, identificação com assinatura, e validade, prorrogações e rotas.
// Usado por Passageiros, Carga e Trabalhadores.
async function gerarLicencaPdf(res, l) {
    if (l.tipo_licenca === 'Transporte Ocasional') return gerarLicencaOcasionalPdf(res, l);
    const numero = l.numero_oficial || l.referencia;
    const tipo = TIPO_CADERNETA[l.tipo_licenca] || l.tipo_licenca;
    const doc = new PDFDocument({ size: 'A4', margin: 60, info: { Title: `Licença ${numero}`, Author: 'DPTC Cabo Delgado' } });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="Licenca_${String(numero).replace(/[^\w-]/g, '_')}.pdf"`);
    doc.pipe(res);
    const W = doc.page.width, H = doc.page.height, M = 60, CW = W - 2 * M;
    const molduraPreta = () => molduraTricolor(doc); // mesma moldura das licenças
    // rótulo pequeno, valor em destaque e linha por baixo (como nos campos impressos da caderneta)
    const campo = (x, y, w, rotulo, valor) => {
        doc.fillColor(CINZA).font('Helvetica').fontSize(9).text(rotulo, x, y, { width: w });
        doc.fillColor(CASTANHO).font('Helvetica-Bold').fontSize(11).text(String(valor || ''), x, y + 13, { width: w, height: 14, ellipsis: true });
        doc.moveTo(x, y + 32).lineTo(x + w, y + 32).lineWidth(0.5).stroke(OURO);
    };

    // Página 1 — capa
    molduraPreta();
    if (fs.existsSync(EMBLEMA)) doc.image(EMBLEMA, (W - 78) / 2, 90, { fit: [78, 78] });
    doc.fillColor(CASTANHO).font('Helvetica').fontSize(11).text('República de Moçambique', 0, 182, { align: 'center', width: W });
    doc.fontSize(9.5).text('Conselho Executivo Provincial de Cabo Delgado', 0, 200, { align: 'center', width: W });
    doc.font('Helvetica-Bold').fontSize(10).text('DIRECÇÃO PROVINCIAL DOS TRANSPORTES E COMUNICAÇÕES', 0, 216, { align: 'center', width: W });
    doc.font('Helvetica').fontSize(26).text('Caderneta', 0, 320, { align: 'center', width: W });
    doc.fontSize(16).text('de', 0, 366, { align: 'center', width: W });
    doc.fontSize(22).text('Transporte Rodoviário', 0, 392, { align: 'center', width: W });
    doc.fontSize(22).text(`de ${tipo}`, 0, 424, { align: 'center', width: W });
    doc.font('Helvetica-Bold').fontSize(13).text(`Licença N.º ${numero}`, 0, 590, { align: 'center', width: W });
    doc.font('Helvetica').fontSize(8).fillColor(CINZA).text(`Ref. interna SIGETRAN: ${l.referencia}`, 0, H - 110, { align: 'center', width: W });

    // Página 2 — identificação do titular e da viatura, com a assinatura do Director Provincial
    doc.addPage(); molduraPreta();
    doc.font('Helvetica-Bold').fontSize(12).fillColor(CASTANHO).text('DECRETO 35/2019 DE 10 DE MAIO', M, 70, { align: 'center', width: CW });
    const linhas = [
        ['1. Nome da pessoa ou entidade', l.operador],
        ['2. Sede/Delegação ou local de residência', l.morada_requerente],
        ['3. Viatura Marca', [l.marca, l.modelo].filter(Boolean).join(' ')],
        ['4. Matrícula N.º', l.matricula],
        [l.carga_liquida ? '5. Carga líquida' : '5. Lotação', l.carga_liquida ? `${Number(l.carga_liquida).toLocaleString('pt-PT')} toneladas` : (l.capacidade ? `${l.capacidade} lugares` : '')]
    ];
    let y = 130;
    linhas.forEach(([r, v]) => { campo(M, y, CW, r, v); y += 62; });
    const ys = 560;
    doc.moveTo(M + 60, ys).lineTo(W - M - 60, ys).lineWidth(0.6).stroke(OURO);
    doc.fillColor(CINZA).font('Helvetica').fontSize(9).text('Assinatura da Entidade Emissora', M, ys + 6, { width: CW, align: 'center' });
    doc.fillColor(CASTANHO).font('Helvetica-Bold').fontSize(12).text(DIRECTOR_PROVINCIAL, M, ys + 30, { width: CW, align: 'center' });
    doc.font('Helvetica').fontSize(10).text('O Director Provincial', M, ys + 48, { width: CW, align: 'center' });
    doc.fillColor(CINZA).font('Helvetica').fontSize(8.5).text('A falsificação é punível nos termos da lei vigente.', M, H - 110, { align: 'center', width: CW });

    // Página 3 — validade, prorrogações e rotas autorizadas
    doc.addPage(); molduraPreta();
    const larg = 220, dirX = M + 250, larguraDir = CW - 250;
    campo(M, 90, larg, 'Data de emissão', dataPt(l.data_emissao));
    campo(M, 140, larg, 'Validade', `${dataPt(l.validade)}  (${rotuloValidade(l.tipo_licenca)})`);
    doc.font('Helvetica-Bold').fontSize(11).fillColor(CASTANHO).text('PRORROGAÇÕES', M, 200, { width: larg, align: 'center' });
    [0, 1].forEach((i) => {
        const p = (l.prorrogacoes || []).slice(-2)[i], by = 236 + i * 110;
        doc.font('Helvetica').fontSize(9).fillColor(CINZA).text('De', M, by);
        doc.font('Helvetica-Bold').fontSize(10).fillColor(CASTANHO).text(p ? `${dataPt(p.de)}  a  ${dataPt(p.ate)}` : '___/___/_____  a  ___/___/_____', M + 16, by, { width: larg - 16 });
        doc.moveTo(M, by + 44).lineTo(M + larg, by + 44).lineWidth(0.5).stroke(OURO);
        doc.font('Helvetica').fontSize(9).fillColor(CINZA).text('Assinatura', M, by + 48, { width: larg, align: 'center' });
    });
    doc.font('Helvetica-Bold').fontSize(11).fillColor(CASTANHO).text('ROTAS AUTORIZADAS', dirX, 90, { width: larguraDir, align: 'center' });
    const topo = 118, altura = 26, linhasT = 14, colD = larguraDir * 0.55;
    doc.lineWidth(0.6).strokeColor(OURO);
    doc.rect(dirX, topo, larguraDir, altura * (linhasT + 1)).stroke();
    doc.moveTo(dirX + colD, topo).lineTo(dirX + colD, topo + altura * (linhasT + 1)).stroke();
    for (let i = 1; i <= linhasT; i++) doc.moveTo(dirX, topo + altura * i).lineTo(dirX + larguraDir, topo + altura * i).stroke();
    doc.font('Helvetica-Bold').fontSize(9).fillColor(CASTANHO).text('Distritos', dirX + 6, topo + 8, { width: colD - 12 });
    doc.text('Assinatura', dirX + colD + 6, topo + 8, { width: larguraDir - colD - 12 });
    [l.rota_origem, l.rota_destino].filter(Boolean).forEach((nome, i) => {
        doc.font('Helvetica').fontSize(9.5).fillColor(CASTANHO).text(nome, dirX + 6, topo + altura * (i + 1) + 8, { width: colD - 12, height: 12, ellipsis: true });
    });
    doc.fillColor(CINZA).font('Helvetica').fontSize(9).text(`Rota autorizada: ${l.rota_codigo ? l.rota_codigo + ' · ' : ''}${l.rota_origem || ''} – ${l.rota_destino || ''}`, dirX, topo + altura * (linhasT + 1) + 10, { width: larguraDir });
    doc.fillColor(CINZA).fontSize(7.5).text(`Documento emitido pelo SIGETRAN — DPTC Cabo Delgado · Ref. interna ${l.referencia}`, M, H - 110, { align: 'center', width: CW });
    doc.end();
}

// ---------- Licença Ocasional: capa + credencial + lista de passageiros (modelo em papel da DPTC) ----------
function molduraTricolor(doc) {
    const W = doc.page.width, H = doc.page.height;
    [['#1e7a3c', 24, 1.6], ['#111111', 29, 1.6], ['#d9532c', 34, 1.2]].forEach(([cor, m, e]) => doc.rect(m, m, W - 2 * m, H - 2 * m).lineWidth(e).stroke(cor));
}
function cabecalhoOficial(doc, y, tamanho = 62) {
    const W = doc.page.width;
    if (fs.existsSync(EMBLEMA)) doc.image(EMBLEMA, (W - tamanho) / 2, y, { fit: [tamanho, tamanho] });
    doc.fillColor('#111').font('Helvetica').fontSize(11).text('República de Moçambique', 0, y + tamanho + 8, { align: 'center', width: W });
    doc.font('Helvetica-Bold').fontSize(10.5).text('CONSELHO EXECUTIVO PROVINCIAL DE CABO DELGADO', { align: 'center', width: W });
    doc.text('DIRECÇÃO PROVINCIAL DOS TRANSPORTES E COMUNICAÇÕES', { align: 'center', width: W });
}
async function gerarLicencaOcasionalPdf(res, l) {
    const numero = l.numero_oficial || l.referencia;
    const seq = sequenciaDoNumero(numero);
    const ano = (String(numero).match(/(\d{4})$/) || [])[1] || String((l.data_emissao || '').slice(0, 4));
    const doc = new PDFDocument({ size: 'A4', margin: 60, info: { Title: `Licença Ocasional ${numero}`, Author: 'DPTC Cabo Delgado' } });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="Licenca_${String(numero).replace(/[^\w-]/g, '_')}.pdf"`);
    doc.pipe(res);
    const W = doc.page.width, H = doc.page.height, M = 60, CW = W - 2 * M;
    const o = l.ocasional || {};

    // Página 1 — capa
    molduraTricolor(doc);
    cabecalhoOficial(doc, 95, 78);
    doc.fillColor('#111').font('Helvetica-Bold').fontSize(19).text(`LICENÇA OCASIONAL Nº. ${seq ? String(seq).padStart(4, '0') : numero} / ${ano}`, M, 380, { align: 'center', width: CW });
    doc.fillColor('#555').font('Helvetica').fontSize(8).text('Decreto n.º 35/2019, de 10 de Maio', M, 410, { align: 'center', width: CW });
    doc.fillColor('#555').fontSize(7.5).text(`Ref. interna SIGETRAN: ${l.referencia}`, M, H - 100, { align: 'center', width: CW });

    // Página 2 — credencial
    doc.addPage(); molduraTricolor(doc);
    doc.fillColor('#111').font('Helvetica-Bold').fontSize(15).text('CREDENCIAL', M, 60, { align: 'center', width: CW });
    doc.font('Helvetica').fontSize(10.5).text('Nos termos de alínea b), do artigo 71 do Regulamento de Transporte em veículos automóveis e reboques aprovado pelo Decreto nº. 35/2019, de 10 de Maio, está devidamente autorizado o', M, 100, { width: CW, align: 'justify', lineGap: 3 });
    doc.y += 10;
    const campo = (rotulo, valor, x = M, w = CW) => {
        const topo = doc.y;
        doc.fillColor('#111').font('Helvetica').fontSize(10.5).text(rotulo, x, topo, { continued: false, width: w });
        const lw = doc.widthOfString(rotulo + ' ');
        doc.font('Helvetica-Bold').fontSize(10.5).text(String(valor || ''), x + lw, topo, { width: w - lw });
        const fim = Math.max(doc.y, topo + 14);
        doc.moveTo(x + lw - 2, fim).lineTo(x + w, fim).lineWidth(0.4).stroke('#444');
        doc.y = fim + 12;
    };
    // tudo preenchido automaticamente: operador, lotação, província e distrito têm valores por omissão
    campo('Transporte de', l.operador);
    campo('Vão participar', o.participantes || o.finalidade || (l.capacidade ? `${l.capacidade} passageiros` : 'Passageiros'));
    campo('Na Província de', o.provincia || 'Cabo Delgado');
    campo('Distrito', o.distrito || 'Pemba');
    campo('Viatura de Marca', [l.marca, l.modelo].filter(Boolean).join(' '), M, CW / 2 - 6);
    doc.y -= 26; // Matrícula ao lado da marca
    campo('Matrícula', l.matricula, M + CW / 2 + 6, CW / 2 - 6);
    campo('Nome do Condutor', o.condutor || l.operador);
    campo('Portador de carta de Condução nº.', o.cartaConducao || '—');
    campo('Emitido em', dataPt(l.data_emissao), M, CW / 2 - 6); doc.y -= 26;
    campo('Válido até', dataPt(l.validade), M + CW / 2 + 6, CW / 2 - 6);
    doc.y += 8;
    doc.font('Helvetica-Bold').fontSize(10.5).fillColor('#111').text('* Os passageiros devem viajar sentados.', M, doc.y);
    doc.moveDown(0.6);
    doc.text('* Não deve exceder ______ km/hora.', M);
    doc.moveDown(0.6);
    doc.font('Helvetica').text(`A presente guia é válida de ${dataPt(l.data_emissao)} à ${dataPt(l.validade)}`, M);
    doc.moveDown(1.4);
    doc.text(`Pemba, ${dataPt(l.data_despacho || l.data_emissao)}`, M, doc.y, { width: CW, align: 'center' });
    doc.moveDown(0.8);
    doc.text('Entidade Emissora', M, doc.y, { width: CW, align: 'center' });
    const ys = doc.y + 46;
    doc.moveTo(W / 2 - 100, ys).lineTo(W / 2 + 100, ys).lineWidth(0.6).stroke('#111');
    doc.font('Helvetica-Bold').text(DIRECTOR_PROVINCIAL, M, ys + 5, { width: CW, align: 'center' });

    // Página 3 — lista de passageiros
    doc.addPage(); molduraTricolor(doc);
    doc.fillColor('#111').font('Helvetica-Bold').fontSize(14).text('LISTA DE PASSAGEIROS', M, 56, { align: 'center', width: CW });
    const cols = [M, M + 38, M + CW - 130], topo = 90, alt = 24, linhas = 24;
    const lista = []; // a lista de passageiros imprime-se em branco, para preencher à mão
    doc.lineWidth(0.6).strokeColor('#111');
    doc.rect(M, topo, CW, alt * (linhas + 1)).stroke();
    ['Nº.', 'Nome dos Passageiros', 'Contacto'].forEach((t, i) => doc.fillColor('#111').font('Helvetica-Bold').fontSize(10).text(t, cols[i] + 6, topo + 7, { width: i === 1 ? cols[2] - cols[1] - 12 : 80 }));
    for (let i = 0; i <= linhas; i++) doc.moveTo(M, topo + alt * (i + 1)).lineTo(M + CW, topo + alt * (i + 1)).stroke();
    doc.moveTo(cols[1], topo).lineTo(cols[1], topo + alt * (linhas + 1)).stroke();
    doc.moveTo(cols[2], topo).lineTo(cols[2], topo + alt * (linhas + 1)).stroke();
    for (let i = 0; i < linhas; i++) {
        const yy = topo + alt * (i + 1) + 7, p = lista[i];
        doc.fillColor('#555').font('Helvetica').fontSize(9).text(String(i + 1), cols[0] + 6, yy, { width: 28 });
        if (p) {
            doc.fillColor('#111').fontSize(9.5).text(p.nome, cols[1] + 6, yy, { width: cols[2] - cols[1] - 12, height: 12, ellipsis: true });
            doc.text(p.contacto || '', cols[2] + 6, yy, { width: 118, height: 12, ellipsis: true });
        }
    }
    doc.fillColor('#555').fontSize(7.5).text(`Licença Ocasional n.º ${numero}  ·  Ref. ${l.referencia || ''}`, M, H - 78, { align: 'center', width: CW });
    doc.end();
}

module.exports = { gerarLicencaPdf, gerarLicencaOcasionalPdf };
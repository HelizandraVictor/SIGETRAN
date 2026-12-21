// copiaRoutes.js — cópias de segurança da base de dados (só o Administrador)
//   GET  /api/admin/copias                 estado: última cópia, histórico e cópias automáticas guardadas no servidor
//   GET  /api/admin/copia                  descarrega agora uma cópia completa (ficheiro .json)
//   GET  /api/admin/copias/:ficheiro       descarrega uma das cópias automáticas do servidor
//   POST /api/admin/copia/repor            repõe os dados a partir de uma cópia (corpo = conteúdo do ficheiro)
// Além disso, o servidor guarda sozinho uma cópia por dia em Backend/backups/ (ficam as últimas 14).
const fs = require('fs');
const path = require('path');
const express = require('express');
const { PERFIS } = require('../rules');
const { lerSchema, colunas } = require('../migrations');
const { comTransacao, ErroNegocio } = require('../services/transacao');
const auditoria = require('../services/auditoria');

const PASTA = path.resolve(process.env.BACKUPS_DIR || path.join(__dirname, '..', 'backups'));
const MANTER_AUTOMATICAS = 14;
const DIAS_AVISO = 7;
const NOME_AUTO = /^copia-automatica_\d{4}-\d{2}-\d{2}_\d{4}\.json$/;

// Tabelas pela ordem de schema.sql (as "pais" antes das "filhas"); o registo das cópias não entra na cópia
function tabelasDaCopia() {
    return lerSchema().tabelas.map((sql) => (sql.match(/CREATE TABLE IF NOT EXISTS\s+(\w+)/i) || [])[1]).filter((t) => t && t !== 'copias_seguranca');
}
const dois = (n) => String(n).padStart(2, '0');
const dataHora = (d) => `${d.getFullYear()}-${dois(d.getMonth() + 1)}-${dois(d.getDate())} ${dois(d.getHours())}:${dois(d.getMinutes())}:${dois(d.getSeconds())}`;
const carimbo = (d = new Date()) => `${d.getFullYear()}-${dois(d.getMonth() + 1)}-${dois(d.getDate())}_${dois(d.getHours())}${dois(d.getMinutes())}`;
// Datas do MySQL (objectos Date) passam a texto "AAAA-MM-DD hh:mm:ss", que se volta a inserir sem conversões
const limpar = (row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v instanceof Date ? dataHora(v) : Buffer.isBuffer(v) ? v.toString('utf8') : v]));

async function gerarCopia(db) {
    const tabelas = {};
    let registos = 0;
    for (const t of tabelasDaCopia()) {
        try { const [rows] = await db.execute(`SELECT * FROM ${t}`); tabelas[t] = rows.map(limpar); registos += rows.length; }
        catch (_) { tabelas[t] = []; }
    }
    return { sistema: 'SIGETRAN', descricao: 'Cópia de segurança da base de dados do SIGETRAN — DPTC Cabo Delgado', versao: 1, criada_em: dataHora(new Date()), registos, tabelas };
}

async function registarCopia(db, { tipo, registos, tamanho, ficheiro = null, utilizadorId = null }) {
    try { await db.execute('INSERT INTO copias_seguranca (tipo, registos, tamanho, ficheiro, utilizador_id) VALUES (?, ?, ?, ?, ?)', [tipo, registos, tamanho, ficheiro, utilizadorId]); }
    catch (e) { console.warn('[AVISO] Registo da cópia:', e.message); }
}

// Cópia automática no servidor (uma por dia). Chamada no arranque e de hora a hora pela manutenção.
async function copiaAutomatica(db) {
    try {
        fs.mkdirSync(PASTA, { recursive: true });
        const hoje = carimbo().slice(0, 10);
        const existentes = fs.readdirSync(PASTA).filter((f) => NOME_AUTO.test(f)).sort();
        if (existentes.some((f) => f.includes(`_${hoje}_`))) return null;
        const copia = await gerarCopia(db);
        const nome = `copia-automatica_${carimbo()}.json`;
        const texto = JSON.stringify(copia);
        fs.writeFileSync(path.join(PASTA, nome), texto);
        await registarCopia(db, { tipo: 'AUTOMATICA', registos: copia.registos, tamanho: Buffer.byteLength(texto), ficheiro: nome });
        const todas = fs.readdirSync(PASTA).filter((f) => NOME_AUTO.test(f)).sort();
        for (const velha of todas.slice(0, Math.max(0, todas.length - MANTER_AUTOMATICAS))) fs.unlinkSync(path.join(PASTA, velha));
        console.log(`[CÓPIA] Cópia automática guardada: ${nome} (${copia.registos} registos).`);
        return nome;
    } catch (e) {
        console.warn('[AVISO] Cópia automática falhou:', e.message);
        return null;
    }
}

// Última cópia descarregada pelo Administrador (é a que está guardada fora deste computador)
async function estadoCopias(db) {
    try {
        const [r] = await db.execute("SELECT c.criado_em, u.nome FROM copias_seguranca c LEFT JOIN utilizadores u ON u.id = c.utilizador_id WHERE c.tipo = 'COPIA' ORDER BY c.id DESC LIMIT 1");
        const ultima = r[0] ? (r[0].criado_em instanceof Date ? dataHora(r[0].criado_em) : String(r[0].criado_em)) : null;
        const dias = ultima ? Math.floor((Date.now() - new Date(ultima.replace(' ', 'T')).getTime()) / 864e5) : null;
        return { ultimaCopia: ultima, ultimaCopiaPor: r[0] ? r[0].nome : null, diasDesdeCopia: dias, copiaEmFalta: dias === null || dias > DIAS_AVISO };
    } catch (_) { return { ultimaCopia: null, diasDesdeCopia: null, copiaEmFalta: true }; }
}

function registar(app, { db, verificarToken, exigirPerfil }) {
    const soAdmin = [verificarToken, exigirPerfil(PERFIS.ADMIN)];

    app.get('/api/admin/copias', ...soAdmin, async (req, res) => {
        try {
            const estado = await estadoCopias(db);
            const [hist] = await db.execute(`SELECT c.id, c.tipo, c.registos, c.tamanho, c.ficheiro, c.criado_em, u.nome AS utilizador
                FROM copias_seguranca c LEFT JOIN utilizadores u ON u.id = c.utilizador_id ORDER BY c.id DESC LIMIT 30`);
            let automaticas = [];
            try {
                automaticas = fs.readdirSync(PASTA).filter((f) => NOME_AUTO.test(f)).sort().reverse()
                    .map((f) => ({ ficheiro: f, tamanho: fs.statSync(path.join(PASTA, f)).size, data: f.slice(17, 27).split('-').reverse().join('/') + ' ' + f.slice(28, 30) + ':' + f.slice(30, 32) }));
            } catch (_) { /* pasta ainda não existe */ }
            res.json({ ...estado, diasAviso: DIAS_AVISO, pasta: PASTA, historico: hist.map(limpar), automaticas });
        } catch (err) {
            console.error('[ERRO] Estado das cópias:', err);
            res.status(500).json({ mensagem: 'Erro ao obter as cópias de segurança.' });
        }
    });

    app.get('/api/admin/copia', ...soAdmin, async (req, res) => {
        try {
            const copia = await gerarCopia(db);
            const texto = JSON.stringify(copia, null, 1);
            const nome = `SIGETRAN_copia_${carimbo()}.json`;
            await registarCopia(db, { tipo: 'COPIA', registos: copia.registos, tamanho: Buffer.byteLength(texto), ficheiro: nome, utilizadorId: req.user.id });
            await auditoria.registarAtividade(db, req.user.id, `Cópia de segurança descarregada (${copia.registos} registos)`, req.ip);
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.setHeader('Content-Disposition', `attachment; filename="${nome}"`);
            res.send(texto);
        } catch (err) {
            console.error('[ERRO] Fazer cópia:', err);
            res.status(500).json({ mensagem: 'Erro ao fazer a cópia de segurança.' });
        }
    });

    app.get('/api/admin/copias/:ficheiro', ...soAdmin, (req, res) => {
        const nome = String(req.params.ficheiro);
        if (!NOME_AUTO.test(nome)) return res.status(400).json({ mensagem: 'Ficheiro inválido.' });
        const f = path.join(PASTA, nome);
        if (!fs.existsSync(f)) return res.status(404).json({ mensagem: 'Essa cópia já não existe no servidor.' });
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="SIGETRAN_${nome}"`);
        fs.createReadStream(f).pipe(res);
    });

    // Repor: substitui TODOS os dados pelos da cópia. Antes disso, guarda no servidor uma cópia do estado actual.
    app.post('/api/admin/copia/repor', ...soAdmin, express.text({ type: () => true, limit: '80mb' }), async (req, res) => {
        let copia;
        try {
            const fonte = req.query.ficheiro ? String(req.query.ficheiro) : null;
            if (fonte) {
                if (!NOME_AUTO.test(fonte) || !fs.existsSync(path.join(PASTA, fonte))) return res.status(400).json({ mensagem: 'Cópia do servidor não encontrada.' });
                copia = JSON.parse(fs.readFileSync(path.join(PASTA, fonte), 'utf8'));
            } else copia = JSON.parse(String(req.body || ''));
        } catch (_) { return res.status(400).json({ mensagem: 'O ficheiro escolhido não é uma cópia de segurança válida do SIGETRAN.' }); }
        const conhecidas = tabelasDaCopia();
        if (!copia || copia.sistema !== 'SIGETRAN' || typeof copia.tabelas !== 'object') return res.status(400).json({ mensagem: 'O ficheiro escolhido não é uma cópia de segurança do SIGETRAN.' });
        const users = Array.isArray(copia.tabelas.utilizadores) ? copia.tabelas.utilizadores : [];
        const { perfilDaBd } = require('../rules');
        if (!users.some((u) => perfilDaBd(u.perfil) === PERFIS.ADMIN && String(u.estado || 'ATIVO').toUpperCase() === 'ATIVO')) {
            return res.status(400).json({ mensagem: 'A cópia não tem nenhum Administrador activo: se fosse reposta, ninguém conseguiria entrar. Escolha outra cópia.' });
        }
        try {
            // 1. guarda o estado actual (para poder voltar atrás)
            fs.mkdirSync(PASTA, { recursive: true });
            const antes = await gerarCopia(db);
            const nomeAntes = `antes-de-repor_${carimbo()}.json`;
            fs.writeFileSync(path.join(PASTA, nomeAntes), JSON.stringify(antes));
            // 2. substitui as tabelas (filhas apagadas primeiro, pais inseridos primeiro)
            let total = 0;
            await comTransacao(db, async (conn) => {
                try { await conn.execute('SET FOREIGN_KEY_CHECKS = 0'); } catch (_) { /* SQLite dos testes */ }
                for (const t of [...inverter(conhecidas)]) await conn.execute(`DELETE FROM ${t}`);
                for (const t of conhecidas) {
                    const linhas = Array.isArray(copia.tabelas[t]) ? copia.tabelas[t] : [];
                    if (!linhas.length) continue;
                    const existentes = await colunas(conn, t);
                    const cols = Object.keys(linhas[0]).filter((c) => /^\w+$/.test(c) && existentes.has(c.toLowerCase()));
                    if (!cols.length) continue;
                    for (let i = 0; i < linhas.length; i += 200) {
                        const lote = linhas.slice(i, i + 200);
                        await conn.execute(`INSERT INTO ${t} (${cols.join(', ')}) VALUES ${lote.map(() => `(${cols.map(() => '?').join(', ')})`).join(', ')}`,
                            lote.flatMap((r) => cols.map((c) => (r[c] === undefined ? null : r[c]))));
                    }
                    total += linhas.length;
                }
                try { await conn.execute('SET FOREIGN_KEY_CHECKS = 1'); } catch (_) { /* SQLite dos testes */ }
            });
            await registarCopia(db, { tipo: 'REPOSICAO', registos: total, tamanho: 0, ficheiro: req.query.ficheiro ? String(req.query.ficheiro) : null, utilizadorId: req.user.id });
            await auditoria.registarAtividade(db, req.user.id, `Dados repostos a partir da cópia de ${copia.criada_em || 'data desconhecida'} (${total} registos). Estado anterior guardado em ${nomeAntes}`, req.ip).catch(() => {});
            res.json({ mensagem: `Dados repostos a partir da cópia de ${copia.criada_em || '—'} (${total} registos). O estado anterior foi guardado no servidor (${nomeAntes}). Volte a entrar no sistema.`, registos: total, copiaAnterior: nomeAntes });
        } catch (err) {
            if (err instanceof ErroNegocio) return res.status(err.status).json({ mensagem: err.message });
            console.error('[ERRO] Repor cópia:', err);
            res.status(500).json({ mensagem: `Não foi possível repor a cópia: ${err.message}. Nada foi alterado.` });
        }
    });
}
const inverter = (lista) => [...lista].reverse();

module.exports = { registar, copiaAutomatica, estadoCopias, gerarCopia };
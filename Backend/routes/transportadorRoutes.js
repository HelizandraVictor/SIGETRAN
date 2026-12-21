// transportadorRoutes.js — cadastro dos transportadores (operadores de transporte) pela DPTC
// Os transportadores não têm conta no sistema: são registos introduzidos pelo pessoal, a partir dos livros existentes.
const rules = require('../rules');
const { paginar } = require('../services/paginacao');
const auditoria = require('../services/auditoria');
const { validarVeiculo } = require('./veiculoRoutes');
const { PERFIS_STAFF, PERFIS_CADASTRO, DISTRITOS, normalizarDistrito, normalizarTipoPessoa, nuitValido, dia, DOCUMENTOS_EXIGIDOS, pareceEmpresa } = rules;

const vazio = (x) => x === undefined || x === null || String(x).trim() === '';
const txt = (x, max) => (vazio(x) ? null : String(x).trim().slice(0, max));
const idValido = (v) => Number.isInteger(Number(v)) && Number(v) > 0;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;

// Valida os dados de um transportador. parcial = actualização. Devolve { erro } ou { valores }
function validarTransportador(b, parcial = false) {
    const v = {};
    if (!parcial || b.nome !== undefined) {
        const n = String(b.nome || '').trim().replace(/\s+/g, ' ');
        if (n.length < 3) return { erro: 'Indique o nome completo ou a razão social (mínimo 3 caracteres).' };
        v.nome = n.slice(0, 150);
    }
    // Particular ou empresa: deduz-se do nome (Lda, S.A., Sociedade...), sem perguntar ao funcionário
    if (b.tipoPessoa !== undefined && b.tipoPessoa !== '') {
        const t = normalizarTipoPessoa(b.tipoPessoa);
        if (!t) return { erro: 'Tipo de transportador inválido.' };
        v.tipo_pessoa = t;
    } else if (v.nome) v.tipo_pessoa = pareceEmpresa(v.nome) ? 'COLECTIVA' : 'SINGULAR';
    if (!parcial || b.documentosEntregues !== undefined) {
        const lista = Array.isArray(b.documentosEntregues) ? b.documentosEntregues : String(b.documentosEntregues || '').split(',');
        const cods = [...new Set(lista.map((x) => String(x).trim().toUpperCase()).filter(Boolean)
            .map((c) => (c in rules.DOCUMENTOS_ANTIGOS ? rules.DOCUMENTOS_ANTIGOS[c] : c)).filter(Boolean))];
        const errado = cods.find((c) => !DOCUMENTOS_EXIGIDOS[c]);
        if (errado) return { erro: `Documento desconhecido: ${errado}.` };
        v.documentos_entregues = cods.length ? Object.keys(DOCUMENTOS_EXIGIDOS).filter((c) => cods.includes(c)).join(',') : null;
    }
    if (!parcial || b.nuit !== undefined) {
        const n = String(b.nuit || '').replace(/\s/g, '');
        if (n && !nuitValido(n)) return { erro: 'O NUIT deve ter exactamente 9 dígitos.' };
        v.nuit = n || null;
    }
    if (!parcial || b.distrito !== undefined) {
        if (vazio(b.distrito)) v.distrito = null;
        else {
            const d = normalizarDistrito(b.distrito);
            if (!d) return { erro: `Distrito desconhecido: "${b.distrito}". Use um dos distritos de Cabo Delgado.` };
            v.distrito = d;
        }
    }
    if (!parcial || b.email !== undefined) {
        const e = String(b.email || '').trim().toLowerCase();
        if (e && !EMAIL_RE.test(e)) return { erro: 'E-mail inválido.' };
        v.email = e || null;
    }
    if (!parcial || b.telefone !== undefined) {
        // Até três números (um por operadora: Vodacom 84/85, Tmcel 82/83, Movitel 86/87), guardados como 841234567/821234567/861234567
        const partes = String(b.telefone || '').split(/[\/;,]/).map((x) => x.trim()).filter(Boolean);
        const nums = [];
        for (const p of partes) {
            const n = rules.normalizarTelefone(p);
            if (!n) return { erro: `Número de telefone inválido: «${p}». Use 9 algarismos de Vodacom (84/85), Tmcel (82/83) ou Movitel (86/87).` };
            if (!nums.includes(n)) nums.push(n);
        }
        if (nums.length > 3) return { erro: 'Indique no máximo três números (um por operadora).' };
        v.telefone = nums.length ? nums.join('/') : null;
    }
    for (const [campo, coluna, max] of [['documentoTipo', 'documento_tipo', 30], ['documentoNumero', 'documento_numero', 40], ['morada', 'morada', 255],
        ['numeroProcesso', 'numero_processo', 40], ['observacoes', 'observacoes', 2000]]) {
        if (!parcial || b[campo] !== undefined) v[coluna] = txt(b[campo], max);
    }
    if (parcial && b.estado !== undefined) {
        const e = String(b.estado || '').toUpperCase();
        if (!['ATIVO', 'INATIVO'].includes(e)) return { erro: 'Estado inválido: use ATIVO ou INATIVO.' };
        v.estado = e;
    }
    return { valores: v };
}

const SQL_LISTA = `SELECT t.id, t.nome, t.tipo_pessoa, t.nuit, t.documento_tipo, t.documento_numero, t.documentos_entregues, t.telefone, t.email, t.morada, t.distrito,
        t.numero_processo, t.observacoes, t.estado, t.criado_em,
        (SELECT COUNT(*) FROM veiculos v WHERE v.transportador_id = t.id) AS total_veiculos,
        (SELECT COUNT(*) FROM licencas l WHERE l.transportador_id = t.id AND l.estado IN ('EM_PREPARACAO', 'DISPONIVEL', 'ENTREGUE') AND (l.validade IS NULL OR l.validade >= CURDATE())) AS licencas_validas
    FROM transportadores t`;

function registar(app, ctx) {
    const { db, verificarToken, exigirPerfil } = ctx;
    const staff = [verificarToken, exigirPerfil(...require('../rules').PERFIS_LEITURA)];
    const cadastro = [verificarToken, exigirPerfil(...PERFIS_CADASTRO)];

    // Lista com pesquisa: ?q= (nome, NUIT, n.º de processo, telefone) · ?distrito= · ?estado=ATIVO|INATIVO
    app.get('/api/transportadores', ...staff, async (req, res) => {
        try {
            const where = [], p = [];
            const q = String(req.query.q || '').trim().toLowerCase();
            if (q) { where.push('(LOWER(t.nome) LIKE ? OR t.nuit LIKE ? OR LOWER(t.numero_processo) LIKE ? OR t.telefone LIKE ?)'); p.push(...Array(4).fill(`%${q}%`)); }
            if (req.query.distrito) { const d = normalizarDistrito(req.query.distrito); if (d) { where.push('t.distrito = ?'); p.push(d); } }
            if (['ATIVO', 'INATIVO'].includes(String(req.query.estado || '').toUpperCase())) { where.push('t.estado = ?'); p.push(String(req.query.estado).toUpperCase()); }
            const [rows] = await db.execute(`${SQL_LISTA}${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY t.nome`, p);
            res.json(paginar(req, res, rows).map((r) => ({ ...r, total_veiculos: Number(r.total_veiculos), licencas_validas: Number(r.licencas_validas) })));
        } catch (err) {
            console.error('[ERRO] Listar transportadores:', err);
            res.status(500).json({ mensagem: 'Erro ao obter os transportadores.' });
        }
    });

    app.get('/api/distritos', ...staff, (req, res) => res.json(DISTRITOS));

    // Ficha completa: dados, veículos e licenças (histórico)
    app.get('/api/transportadores/:id', ...staff, async (req, res) => {
        if (!idValido(req.params.id)) return res.status(400).json({ mensagem: 'Identificador inválido.' });
        const id = Number(req.params.id);
        try {
            const [t] = await db.execute(`${SQL_LISTA} WHERE t.id = ?`, [id]);
            if (!t[0]) return res.status(404).json({ mensagem: 'Transportador não encontrado.' });
            const [veiculos] = await db.execute(
                'SELECT id, matricula, tipo, marca, modelo, capacidade, carga_liquida, validade_inspecao, validade_seguro FROM veiculos WHERE transportador_id = ? ORDER BY matricula', [id]);
            const [licencas] = await db.execute(
                `SELECT l.id, l.referencia, l.numero_oficial, l.tipo_licenca, l.tipo_pedido, l.origem, l.estado, l.data_emissao, l.validade,
                        v.matricula, r.codigo AS rota_codigo, r.origem AS rota_origem, r.destino AS rota_destino
                 FROM licencas l LEFT JOIN veiculos v ON v.id = l.veiculo_id LEFT JOIN rotas r ON r.id = l.rota_id
                 WHERE l.transportador_id = ? ORDER BY l.id DESC`, [id]);
            let notificacoes = [];
            try {
                const [ns] = await db.execute(
                    `SELECT n.tipo, n.destino, n.estado, n.detalhe, n.criado_em, l.numero_oficial, v.matricula FROM notificacoes n
                     LEFT JOIN licencas l ON l.id = n.licenca_id LEFT JOIN veiculos v ON v.id = l.veiculo_id WHERE n.transportador_id = ? ORDER BY n.id DESC LIMIT 15`, [id]);
                notificacoes = ns;
            } catch (_) { /* tabela ainda não criada */ }
            res.json({
                notificacoes,
                ...t[0], total_veiculos: Number(t[0].total_veiculos), licencas_validas: Number(t[0].licencas_validas),
                veiculos: veiculos.map((x) => ({ ...x, carga_liquida: x.carga_liquida === null ? null : Number(x.carga_liquida), validade_inspecao: dia(x.validade_inspecao) || null, validade_seguro: dia(x.validade_seguro) || null })),
                licencas: licencas.map((x) => ({ ...x, data_emissao: dia(x.data_emissao) || null, validade: dia(x.validade) || null }))
            });
        } catch (err) {
            console.error('[ERRO] Ficha do transportador:', err);
            res.status(500).json({ mensagem: 'Erro ao obter o transportador.' });
        }
    });

    app.post('/api/transportadores', ...cadastro, async (req, res) => {
        const { erro, valores: v } = validarTransportador(req.body || {});
        if (erro) return res.status(400).json({ mensagem: erro });
        try {
            const campos = Object.keys(v);
            const [r] = await db.execute(
                `INSERT INTO transportadores (${campos.join(', ')}, criado_por) VALUES (${campos.map(() => '?').join(', ')}, ?)`,
                [...campos.map((c) => v[c]), req.user.id]
            );
            await auditoria.registarAtividade(db, req.user.id, `Transportador registado: ${v.nome}${v.nuit ? ` (NUIT ${v.nuit})` : ''}`, req.ip);
            res.status(201).json({ mensagem: `Transportador ${v.nome} registado.`, transportadorId: r.insertId });
        } catch (err) {
            if (err.code === 'ER_DUP_ENTRY') return res.status(409).json({ mensagem: 'Já existe um transportador com este NUIT.' });
            console.error('[ERRO] Registar transportador:', err);
            res.status(500).json({ mensagem: 'Erro interno ao registar o transportador.' });
        }
    });

    app.patch('/api/transportadores/:id', ...cadastro, async (req, res) => {
        if (!idValido(req.params.id)) return res.status(400).json({ mensagem: 'Identificador inválido.' });
        const { erro, valores } = validarTransportador(req.body || {}, true);
        if (erro) return res.status(400).json({ mensagem: erro });
        const campos = Object.keys(valores);
        if (!campos.length) return res.status(400).json({ mensagem: 'Nada para actualizar.' });
        try {
            const [ex] = await db.execute('SELECT nome FROM transportadores WHERE id = ?', [Number(req.params.id)]);
            if (!ex[0]) return res.status(404).json({ mensagem: 'Transportador não encontrado.' });
            await db.execute(`UPDATE transportadores SET ${campos.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, [...campos.map((c) => valores[c]), Number(req.params.id)]);
            const acao = valores.estado ? (valores.estado === 'ATIVO' ? 'reactivado' : 'desactivado') : 'actualizado';
            await auditoria.registarAtividade(db, req.user.id, `Transportador ${valores.nome || ex[0].nome} ${acao}`, req.ip);
            res.json({ mensagem: `Transportador ${acao}.` });
        } catch (err) {
            if (err.code === 'ER_DUP_ENTRY') return res.status(409).json({ mensagem: 'Já existe um transportador com este NUIT.' });
            console.error('[ERRO] Actualizar transportador:', err);
            res.status(500).json({ mensagem: 'Erro ao actualizar o transportador.' });
        }
    });

    // Eliminar. Sem veículos nem licenças apaga logo. Com eles, devolve 409 + precisaConfirmar (com as contagens);
    // o pedido repetido com ?confirmar=1 apaga também os veículos e as licenças (as saídas ficam no histórico, sem ligação).
    app.delete('/api/transportadores/:id', ...cadastro, async (req, res) => {
        if (!idValido(req.params.id)) return res.status(400).json({ mensagem: 'Identificador inválido.' });
        const id = Number(req.params.id);
        const confirmar = ['1', 'true', 'sim'].includes(String(req.query.confirmar || '').toLowerCase());
        try {
            const [ex] = await db.execute('SELECT nome FROM transportadores WHERE id = ?', [id]);
            if (!ex[0]) return res.status(404).json({ mensagem: 'Transportador não encontrado.' });
            const [[v], [l]] = await Promise.all([
                db.execute('SELECT COUNT(*) AS n FROM veiculos WHERE transportador_id = ?', [id]),
                db.execute('SELECT COUNT(*) AS n FROM licencas WHERE transportador_id = ?', [id])
            ]);
            const veiculos = Number(v[0].n), licencas = Number(l[0].n);
            if ((veiculos || licencas) && !confirmar) {
                return res.status(409).json({ precisaConfirmar: true, veiculos, licencas, mensagem: `${ex[0].nome} tem ${veiculos} viatura(s) e ${licencas} licença(s) registadas. Ao eliminar, também são apagadas.` });
            }
            const { comTransacao } = require('../services/transacao');
            const { apagarLicencas } = require('./licencaRoutes');
            await comTransacao(db, async (conn) => {
                const [ls] = await conn.execute('SELECT id FROM licencas WHERE transportador_id = ? OR veiculo_id IN (SELECT id FROM veiculos WHERE transportador_id = ?)', [id, id]);
                await apagarLicencas(conn, ls.map((x) => x.id));
                await conn.execute('DELETE FROM veiculos WHERE transportador_id = ?', [id]);
                await conn.execute('DELETE FROM transportadores WHERE id = ?', [id]);
            });
            await auditoria.registarAtividade(db, req.user.id, `Transportador eliminado: ${ex[0].nome}${veiculos || licencas ? ` (com ${veiculos} viatura(s) e ${licencas} licença(s))` : ''}`, req.ip);
            res.json({ mensagem: 'Transportador eliminado.' });
        } catch (err) {
            console.error('[ERRO] Apagar transportador:', err);
            res.status(500).json({ mensagem: 'Erro ao eliminar o transportador.' });
        }
    });


}

module.exports = { registar, validarTransportador };
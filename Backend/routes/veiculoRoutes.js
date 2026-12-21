// veiculoRoutes.js — veículos dos transportadores, registados pela DPTC
// Ao registar só a matrícula, o tipo e o transportador são obrigatórios (os livros nem sempre têm tudo);
// inspeção, seguro, ano e carga líquida são exigidos quando se atribui uma rota (licença) — ver licencaRoutes.
const rules = require('../rules');
const { paginar } = require('../services/paginacao');
const auditoria = require('../services/auditoria');
const { PERFIS_STAFF, PERFIS_CADASTRO, ESTADOS_VIGENTES, normalizarTipoVeiculo, dia, dataValida } = rules;

const ANO_MS = 1000 * 60 * 60 * 24 * 366;
const vazio = (x) => x === undefined || x === null || String(x).trim() === '';
const txt = (x, max) => (vazio(x) ? null : String(x).trim().slice(0, max));
const idValido = (v) => Number.isInteger(Number(v)) && Number(v) > 0;

// Valida os dados de um veículo. parcial = actualização (só os campos enviados). Devolve { erro } ou { valores }
function validarVeiculo(b, parcial = false) {
    const v = {};
    if (!parcial || b.matricula !== undefined) {
        const m = String(b.matricula || '').trim().toUpperCase().replace(/\s+/g, '');
        if (!/^[A-Z0-9][A-Z0-9-]{4,13}$/.test(m)) return { erro: 'Matrícula inválida. Use letras, números e hífens (ex.: AAA-123-MC).' };
        v.matricula = m;
    }
    if (!parcial || b.tipo !== undefined) {
        const t = normalizarTipoVeiculo(b.tipo);
        if (!t) return { erro: 'Tipo de veículo inválido. Escolha Minibus, Autocarro, Camião ou Ligeiro.' };
        v.tipo = t;
    }
    if (!parcial || b.transportadorId !== undefined) {
        if (!idValido(b.transportadorId)) return { erro: 'Indique o transportador (proprietário) do veículo.' };
        v.transportador_id = Number(b.transportadorId);
    }
    if (b.capacidade !== undefined || !parcial) {
        if (vazio(b.capacidade)) v.capacidade = null;
        else {
            const c = Number(b.capacidade);
            if (!Number.isInteger(c) || c < 1 || c > 500) return { erro: 'A lotação deve ser um número inteiro entre 1 e 500.' };
            v.capacidade = c;
        }
    }
    if (b.cargaLiquida !== undefined || !parcial) {
        if (vazio(b.cargaLiquida)) v.carga_liquida = null;
        else {
            const c = Number(String(b.cargaLiquida).replace(',', '.'));
            if (!(c > 0) || c > 200) return { erro: 'A carga líquida deve ser um valor em toneladas entre 0,1 e 200.' };
            v.carga_liquida = c;
        }
    }
    for (const [campo, coluna, rotulo] of [['validadeInspecao', 'validade_inspecao', 'da inspeção'], ['validadeSeguro', 'validade_seguro', 'do seguro']]) {
        if (b[campo] === undefined && parcial) continue;
        if (vazio(b[campo])) { v[coluna] = null; continue; }
        const d = String(b[campo]).slice(0, 10);
        if (!dataValida(d)) return { erro: `A validade ${rotulo} deve ser uma data válida (AAAA-MM-DD).` };
        const t = new Date(`${d}T00:00:00`).getTime();
        if (t < Date.now() - 15 * ANO_MS || t > Date.now() + 10 * ANO_MS) return { erro: `A validade ${rotulo} está fora do intervalo razoável.` };
        v[coluna] = d;
    }
    for (const [campo, coluna, max] of [['marca', 'marca', 100], ['modelo', 'modelo', 100],
        ['seguradora', 'seguradora', 100], ['observacoes', 'observacoes', 1000]]) {
        if (!parcial || b[campo] !== undefined) v[coluna] = txt(b[campo], max);
    }
    return { valores: v };
}

// A licença actual de cada viatura vem de uma só passagem pela tabela (antes era uma subconsulta por viatura: 1,3 s com 2000 viaturas)
const SELECT_VEICULO = `SELECT v.id, v.transportador_id, v.matricula, v.tipo, v.marca, v.modelo,
        v.capacidade, v.carga_liquida, v.validade_inspecao, v.seguradora, v.validade_seguro, v.observacoes, v.criado_em,
        t.nome AS transportador_nome, t.nuit AS transportador_nuit,
        lv.numero_oficial AS licenca_numero, rv.codigo AS licenca_rota
    FROM veiculos v
    LEFT JOIN transportadores t ON v.transportador_id = t.id
    LEFT JOIN (SELECT veiculo_id, MAX(id) AS id FROM licencas WHERE estado IN ('EM_PREPARACAO', 'DISPONIVEL', 'ENTREGUE') GROUP BY veiculo_id) ult ON ult.veiculo_id = v.id
    LEFT JOIN licencas lv ON lv.id = ult.id
    LEFT JOIN rotas rv ON rv.id = lv.rota_id`;

const formatar = (r) => ({
    ...r,
    carga_liquida: r.carga_liquida === null || r.carga_liquida === undefined ? null : Number(r.carga_liquida),
    validade_inspecao: dia(r.validade_inspecao) || null,
    validade_seguro: dia(r.validade_seguro) || null
});

function registar(app, { db, verificarToken, exigirPerfil }) {
    const staff = [verificarToken, exigirPerfil(...require('../rules').PERFIS_LEITURA)];
    const cadastro = [verificarToken, exigirPerfil(...PERFIS_CADASTRO)];

    // Lista com pesquisa: ?q= (matrícula, marca, transportador) · ?transportadorId= · ?alerta=documentos (inspeção/seguro vencidos ou a vencer em 30 dias)
    app.get('/api/veiculos', ...staff, async (req, res) => {
        try {
            const where = [], p = [];
            const q = String(req.query.q || '').trim().toLowerCase();
            if (q) { where.push('(LOWER(v.matricula) LIKE ? OR LOWER(v.marca) LIKE ? OR LOWER(v.modelo) LIKE ? OR LOWER(t.nome) LIKE ?)'); p.push(...Array(4).fill(`%${q}%`)); }
            if (idValido(req.query.transportadorId)) { where.push('v.transportador_id = ?'); p.push(Number(req.query.transportadorId)); }
            if (req.query.tipo) { const t = normalizarTipoVeiculo(req.query.tipo); if (t) { where.push('v.tipo = ?'); p.push(t); } }
            if (req.query.alerta === 'documentos') where.push('(v.validade_inspecao IS NULL OR v.validade_seguro IS NULL OR v.validade_inspecao <= DATE_ADD(CURDATE(), INTERVAL 30 DAY) OR v.validade_seguro <= DATE_ADD(CURDATE(), INTERVAL 30 DAY))');
            const [rows] = await db.execute(`${SELECT_VEICULO}${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY v.id DESC`, p);
            res.json(paginar(req, res, rows).map(formatar));
        } catch (err) {
            console.error('[ERRO] Listar veículos:', err);
            res.status(500).json({ mensagem: 'Erro ao obter os veículos.' });
        }
    });

    app.get('/api/veiculos/:id', ...staff, async (req, res) => {
        if (!idValido(req.params.id)) return res.status(400).json({ mensagem: 'Identificador inválido.' });
        try {
            const [rows] = await db.execute(`${SELECT_VEICULO} WHERE v.id = ?`, [Number(req.params.id)]);
            if (!rows[0]) return res.status(404).json({ mensagem: 'Veículo não encontrado.' });
            res.json(formatar(rows[0]));
        } catch (err) {
            console.error('[ERRO] Obter veículo:', err);
            res.status(500).json({ mensagem: 'Erro ao obter o veículo.' });
        }
    });

    app.post('/api/veiculos', ...cadastro, async (req, res) => {
        const { erro, valores: v } = validarVeiculo(req.body || {});
        if (erro) return res.status(400).json({ mensagem: erro });
        try {
            const [t] = await db.execute('SELECT id, nome, estado FROM transportadores WHERE id = ?', [v.transportador_id]);
            if (!t[0]) return res.status(400).json({ mensagem: 'O transportador indicado não existe.' });
            if (String(t[0].estado).toUpperCase() !== 'ATIVO') return res.status(409).json({ mensagem: `O transportador ${t[0].nome} está inactivo. Reactive-o antes de lhe registar veículos.` });
            const campos = Object.keys(v);
            const [r] = await db.execute(
                `INSERT INTO veiculos (${campos.join(', ')}, criado_por) VALUES (${campos.map(() => '?').join(', ')}, ?)`,
                [...campos.map((c) => v[c]), req.user.id]
            );
            await auditoria.registarAtividade(db, req.user.id, `Veículo ${v.matricula} registado (transportador: ${t[0].nome})`, req.ip);
            res.status(201).json({ mensagem: `Veículo ${v.matricula} registado.`, veiculoId: r.insertId });
        } catch (err) {
            if (err.code === 'ER_DUP_ENTRY') return res.status(409).json({ mensagem: 'Já existe um veículo registado com esta matrícula.' });
            console.error('[ERRO] Registar veículo:', err);
            res.status(500).json({ mensagem: 'Erro interno ao registar o veículo.' });
        }
    });

    app.patch('/api/veiculos/:id', ...cadastro, async (req, res) => {
        if (!idValido(req.params.id)) return res.status(400).json({ mensagem: 'Identificador inválido.' });
        const id = Number(req.params.id);
        const { erro, valores } = validarVeiculo(req.body || {}, true);
        if (erro) return res.status(400).json({ mensagem: erro });
        const campos = Object.keys(valores);
        if (!campos.length) return res.status(400).json({ mensagem: 'Nada para actualizar.' });
        try {
            const [ex] = await db.execute('SELECT id, matricula, transportador_id FROM veiculos WHERE id = ?', [id]);
            if (!ex[0]) return res.status(404).json({ mensagem: 'Veículo não encontrado.' });
            if (valores.transportador_id && valores.transportador_id !== ex[0].transportador_id) {
                const [t] = await db.execute('SELECT id FROM transportadores WHERE id = ?', [valores.transportador_id]);
                if (!t[0]) return res.status(400).json({ mensagem: 'O transportador indicado não existe.' });
                const [lic] = await db.execute(`SELECT id FROM licencas WHERE veiculo_id = ? AND estado IN (${ESTADOS_VIGENTES.map(() => '?').join(', ')}) LIMIT 1`, [id, ...ESTADOS_VIGENTES]);
                if (lic.length) return res.status(409).json({ mensagem: 'Este veículo tem uma licença em curso ou válida: anule-a antes de mudar o proprietário.' });
            }
            await db.execute(`UPDATE veiculos SET ${campos.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, [...campos.map((c) => valores[c]), id]);
            await auditoria.registarAtividade(db, req.user.id, `Veículo ${valores.matricula || ex[0].matricula} actualizado`, req.ip);
            res.json({ mensagem: 'Veículo actualizado.' });
        } catch (err) {
            if (err.code === 'ER_DUP_ENTRY') return res.status(409).json({ mensagem: 'Já existe um veículo registado com esta matrícula.' });
            console.error('[ERRO] Actualizar veículo:', err);
            res.status(500).json({ mensagem: 'Erro ao actualizar o veículo.' });
        }
    });

    // Eliminar. Com licenças no histórico pede confirmação (409 + precisaConfirmar); com ?confirmar=1 apaga também as licenças.
    app.delete('/api/veiculos/:id', ...cadastro, async (req, res) => {
        if (!idValido(req.params.id)) return res.status(400).json({ mensagem: 'Identificador inválido.' });
        const id = Number(req.params.id);
        const confirmar = ['1', 'true', 'sim'].includes(String(req.query.confirmar || '').toLowerCase());
        try {
            const [ex] = await db.execute('SELECT matricula FROM veiculos WHERE id = ?', [id]);
            if (!ex[0]) return res.status(404).json({ mensagem: 'Veículo não encontrado.' });
            const [lic] = await db.execute('SELECT id FROM licencas WHERE veiculo_id = ?', [id]);
            if (lic.length && !confirmar) {
                return res.status(409).json({ precisaConfirmar: true, licencas: lic.length, mensagem: `A viatura ${ex[0].matricula} tem ${lic.length} licença(s) registada(s). Ao eliminar, também são apagadas.` });
            }
            const { comTransacao } = require('../services/transacao');
            const { apagarLicencas } = require('./licencaRoutes');
            await comTransacao(db, async (conn) => {
                await apagarLicencas(conn, lic.map((x) => x.id));
                await conn.execute('DELETE FROM veiculos WHERE id = ?', [id]);
            });
            await auditoria.registarAtividade(db, req.user.id, `Veículo ${ex[0].matricula} eliminado${lic.length ? ` (com ${lic.length} licença(s))` : ''}`, req.ip);
            res.json({ mensagem: 'Veículo eliminado.' });
        } catch (err) {
            console.error('[ERRO] Apagar veículo:', err);
            res.status(500).json({ mensagem: 'Erro ao eliminar o veículo.' });
        }
    });
}

module.exports = { registar, validarVeiculo };
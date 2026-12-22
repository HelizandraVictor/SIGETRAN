// rotaRoutes.js — gestão das rotas pela DPTC (é a DPTC que cria as rotas e as atribui aos veículos dos transportadores)
// Consulta: todo o pessoal. Criar/editar: Funcionário de Licenciamento e Administrador.
const { PERFIS_STAFF, PERFIS_ROTAS, dia } = require('../rules');
const auditoria = require('../services/auditoria');

const ESTADOS_ROTA = ['Ativa', 'Inativa', 'Pendente'];
const TIPOS_ROTA = ['Passageiros', 'Carga', 'Misto', 'Passageiros/Carga'];
const ESTADO_VIAS = ['Boa', 'Razoável', 'Degradada'];
const FLUXO = ['Baixo', 'Médio', 'Alto'];
const SEGURANCA = ['Segura', 'Atenção', 'Risco'];
const idValido = (v) => Number.isInteger(Number(v)) && Number(v) > 0;
const vazio = (x) => x === undefined || x === null || String(x).trim() === '';

// Valida os dados de uma rota. parcial = actualização. Devolve { erro } ou { valores }
function validarRota(b, parcial = false) {
    const v = {};
    if (!parcial || b.codigo !== undefined) {
        const c = String(b.codigo || '').trim().toUpperCase();
        if (!/^[A-Z0-9][A-Z0-9-]{1,19}$/.test(c)) return { erro: 'Código da rota inválido (ex.: R-17).' };
        v.codigo = c;
    }
    for (const [campo, rotulo] of [['origem', 'a origem'], ['destino', 'o destino']]) {
        if (!parcial || b[campo] !== undefined) {
            const t = String(b[campo] || '').trim().replace(/\s+/g, ' ');
            if (t.length < 2) return { erro: `Indique ${rotulo} da rota.` };
            v[campo] = t.slice(0, 100);
        }
    }
    if (v.origem && v.destino && v.origem.toLowerCase() === v.destino.toLowerCase()) return { erro: 'A origem e o destino têm de ser diferentes.' };
    if (!parcial || b.distancia !== undefined) {
        if (vazio(b.distancia)) v.distancia = null;
        else {
            const d = Number(String(b.distancia).replace(',', '.'));
            if (!(d > 0) || d > 3000) return { erro: 'A distância deve ser um valor em km entre 0,1 e 3000.' };
            v.distancia = d;
        }
    }
    const escolha = (campo, coluna, lista, rotulo, padrao) => {
        if (parcial && b[campo] === undefined) return null;
        const x = vazio(b[campo]) ? padrao : b[campo];
        if (x !== null && !lista.includes(x)) return `${rotulo} inválido. Use: ${lista.join(', ')}.`;
        v[coluna] = x;
        return null;
    };
    for (const e of [
        escolha('tipo', 'tipo', TIPOS_ROTA, 'Tipo', 'Passageiros/Carga'),
        escolha('estado', 'estado', ESTADOS_ROTA, 'Estado', 'Ativa'),
        escolha('estadoVias', 'estado_vias', ESTADO_VIAS, 'Estado das vias', null),
        escolha('fluxoPassageiros', 'fluxo_passageiros', FLUXO, 'Fluxo de passageiros', null),
        escolha('seguranca', 'seguranca', SEGURANCA, 'Segurança', null)
    ]) if (e) return { erro: e };
    if (!parcial || b.limiteVeiculos !== undefined) {
        if (vazio(b.limiteVeiculos)) v.limite_veiculos = null;
        else {
            const n = Number(b.limiteVeiculos);
            if (!Number.isInteger(n) || n < 1 || n > 10000) return { erro: 'O limite de veículos deve ser um número inteiro (ou vazio, sem limite).' };
            v.limite_veiculos = n;
        }
    }
    if (!parcial || b.maritimo !== undefined) v.requer_transporte_maritimo = b.maritimo ? 1 : 0;
    if (!parcial || b.trechoRegistado !== undefined) v.trecho_registado = vazio(b.trechoRegistado) ? null : String(b.trechoRegistado).trim().slice(0, 255);
    if (!parcial || b.observacoes !== undefined) v.observacoes_ine = vazio(b.observacoes) ? null : String(b.observacoes).trim().slice(0, 1000);
    return { valores: v };
}

function registar(app, { db, verificarToken, exigirPerfil }) {
    const staff = [verificarToken, exigirPerfil(...require('../rules').PERFIS_LEITURA)];
    const gestao = [verificarToken, exigirPerfil(...PERFIS_ROTAS)];

    // Rotas com o n.º de veículos que nelas têm licença válida (para gerir a ocupação de cada rota)
    app.get('/api/rotas', ...staff, async (req, res) => {
        try {
            const [rows] = await db.execute(
                `SELECT r.id, r.codigo, r.origem, r.destino, r.distancia, r.tipo, r.requer_transporte_maritimo, r.observacoes_ine, r.estado,
                        r.estado_vias, r.fluxo_passageiros, r.seguranca, r.trecho_registado, r.limite_veiculos,
                        (SELECT COUNT(*) FROM licencas l WHERE l.rota_id = r.id AND l.estado IN ${require('../rules').SQL_ESTADOS_VIGENTES} AND (l.validade IS NULL OR l.validade >= CURDATE())) AS veiculos_licenciados,
                        (SELECT COUNT(*) FROM licencas l WHERE l.rota_id = r.id AND l.estado = 'EM_PREPARACAO') AS pedidos_pendentes
                 FROM rotas r ORDER BY r.codigo`
            );
            res.json(rows.map((r) => ({
                ...r, distancia: r.distancia === null ? null : Number(r.distancia), requer_transporte_maritimo: !!Number(r.requer_transporte_maritimo),
                veiculos_licenciados: Number(r.veiculos_licenciados), pedidos_pendentes: Number(r.pedidos_pendentes)
            })));
        } catch (err) {
            console.error('[ERRO] Listar rotas:', err);
            res.status(500).json({ mensagem: 'Erro ao obter as rotas.' });
        }
    });

    // Veículos atribuídos a uma rota (licenças válidas)
    app.get('/api/rotas/:id/veiculos', ...staff, async (req, res) => {
        if (!idValido(req.params.id)) return res.status(400).json({ mensagem: 'Identificador inválido.' });
        try {
            const [rows] = await db.execute(
                `SELECT l.id AS licenca_id, l.numero_oficial, l.tipo_licenca, l.validade, l.estado, v.matricula, v.tipo AS tipo_veiculo, v.capacidade, t.id AS transportador_id, t.nome AS transportador_nome
                 FROM licencas l LEFT JOIN veiculos v ON v.id = l.veiculo_id LEFT JOIN transportadores t ON t.id = l.transportador_id
                 WHERE l.rota_id = ? AND l.estado IN ${require('../rules').SQL_ESTADOS_VIGENTES} AND (l.validade IS NULL OR l.validade >= CURDATE())
                 ORDER BY t.nome, v.matricula`, [Number(req.params.id)]);
            res.json(rows.map((r) => ({ ...r, validade: dia(r.validade) || null })));
        } catch (err) {
            console.error('[ERRO] Veículos da rota:', err);
            res.status(500).json({ mensagem: 'Erro ao obter os veículos da rota.' });
        }
    });

    app.post('/api/rotas', ...gestao, async (req, res) => {
        const { erro, valores: v } = validarRota(req.body || {});
        if (erro) return res.status(400).json({ mensagem: erro });
        try {
            const [igual] = await db.execute("SELECT codigo FROM rotas WHERE LOWER(origem) = ? AND LOWER(destino) = ? AND estado <> 'Inativa'", [v.origem.toLowerCase(), v.destino.toLowerCase()]);
            if (igual[0]) return res.status(409).json({ mensagem: `A rota ${v.origem} – ${v.destino} já existe (${igual[0].codigo}).` });
            const campos = Object.keys(v);
            const [r] = await db.execute(`INSERT INTO rotas (${campos.join(', ')}) VALUES (${campos.map(() => '?').join(', ')})`, campos.map((c) => v[c]));
            await auditoria.registarAtividade(db, req.user.id, `Rota criada: ${v.codigo} ${v.origem} – ${v.destino}`, req.ip);
            res.status(201).json({ mensagem: `Rota ${v.codigo} criada.`, rotaId: r.insertId });
        } catch (err) {
            if (err.code === 'ER_DUP_ENTRY') return res.status(409).json({ mensagem: 'Já existe uma rota com este código.' });
            console.error('[ERRO] Criar rota:', err);
            res.status(500).json({ mensagem: 'Erro ao criar a rota.' });
        }
    });

    app.patch('/api/rotas/:id', ...gestao, async (req, res) => {
        if (!idValido(req.params.id)) return res.status(400).json({ mensagem: 'Identificador inválido.' });
        const id = Number(req.params.id);
        const { erro, valores } = validarRota(req.body || {}, true);
        if (erro) return res.status(400).json({ mensagem: erro });
        const campos = Object.keys(valores);
        if (!campos.length) return res.status(400).json({ mensagem: 'Nada para actualizar.' });
        try {
            const [ex] = await db.execute('SELECT codigo, origem, destino FROM rotas WHERE id = ?', [id]);
            if (!ex[0]) return res.status(404).json({ mensagem: 'Rota não encontrada.' });
            await db.execute(`UPDATE rotas SET ${campos.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, [...campos.map((c) => valores[c]), id]);
            const desc = valores.estado && campos.length === 1 ? `Rota ${ex[0].codigo} passou a ${valores.estado}` : `Rota ${ex[0].codigo} actualizada`;
            await auditoria.registarAtividade(db, req.user.id, desc, req.ip);
            res.json({ mensagem: valores.estado === 'Inativa' && campos.length === 1 ? 'Rota desactivada: deixa de aceitar novas licenças (as licenças válidas mantêm-se até expirarem).' : 'Rota actualizada.' });
        } catch (err) {
            if (err.code === 'ER_DUP_ENTRY') return res.status(409).json({ mensagem: 'Já existe uma rota com este código.' });
            console.error('[ERRO] Actualizar rota:', err);
            res.status(500).json({ mensagem: 'Erro ao actualizar a rota.' });
        }
    });

    // Eliminar uma rota. Com viaturas licenciadas em vigor, não: desactive-a ou mude a rota dessas licenças.
    // Só com licenças antigas (histórico), pede confirmação; essas licenças ficam registadas sem rota.
    app.delete('/api/rotas/:id', ...gestao, async (req, res) => {
        if (!idValido(req.params.id)) return res.status(400).json({ mensagem: 'Identificador inválido.' });
        const id = Number(req.params.id);
        const confirmar = ['1', 'true', 'sim'].includes(String(req.query.confirmar || '').toLowerCase());
        try {
            const [ex] = await db.execute('SELECT codigo, origem, destino FROM rotas WHERE id = ?', [id]);
            if (!ex[0]) return res.status(404).json({ mensagem: 'Rota não encontrada.' });
            const [[vig], [tot]] = await Promise.all([
                db.execute(`SELECT COUNT(*) AS n FROM licencas WHERE rota_id = ? AND estado IN ${require('../rules').SQL_ESTADOS_VIGENTES} AND (validade IS NULL OR validade >= CURDATE())`, [id]),
                db.execute('SELECT COUNT(*) AS n FROM licencas WHERE rota_id = ?', [id])
            ]);
            if (Number(vig[0].n)) return res.status(409).json({ mensagem: `A rota ${ex[0].codigo} tem ${vig[0].n} viatura(s) com licença em vigor. Desactive a rota, ou mude a rota dessas licenças, antes de a eliminar.` });
            if (Number(tot[0].n) && !confirmar) return res.status(409).json({ precisaConfirmar: true, licencas: Number(tot[0].n), mensagem: `A rota ${ex[0].codigo} aparece em ${tot[0].n} licença(s) antigas. Ao eliminar, essas licenças ficam sem rota indicada.` });
            await db.execute('UPDATE licencas SET rota_id = NULL WHERE rota_id = ?', [id]);
            await db.execute('DELETE FROM rotas WHERE id = ?', [id]);
            await auditoria.registarAtividade(db, req.user.id, `Rota eliminada: ${ex[0].codigo} ${ex[0].origem} – ${ex[0].destino}`, req.ip);
            res.json({ mensagem: `Rota ${ex[0].codigo} eliminada.` });
        } catch (err) {
            console.error('[ERRO] Eliminar rota:', err);
            res.status(500).json({ mensagem: 'Erro ao eliminar a rota.' });
        }
    });
}

module.exports = { registar, validarRota, TIPOS_ROTA, ESTADOS_ROTA };